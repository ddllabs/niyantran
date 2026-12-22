-- F563. Search only the indexed document collections listed here.
create function retrieval_internal.document_collection_scope(p_collection text)
returns table (tier text, feature text)
language sql immutable
set search_path = pg_catalog, pg_temp
as $$
  select s.tier, s.feature
  from (values ('questions', 'national', 'Parliamentary Question Database'),
               ('law', 'law', 'NCLT / NCLAT (Insolvency)')) s(key, tier, feature)
  where s.key = p_collection
$$;
revoke all on function retrieval_internal.document_collection_scope(text) from public, anon, authenticated, service_role;
grant execute on function retrieval_internal.document_collection_scope(text) to authenticated;

-- The helper follows the existing hybrid publication guard. It returns only
-- candidate IDs; the public RPC reads their source rows through caller RLS.
create function retrieval_internal.document_collection_passage_ids(p_collection text, p_query text)
returns table (chunk_id uuid)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
set plan_cache_mode = force_custom_plan
set enable_seqscan = off
set enable_indexscan = off
as $$
declare
  v_feature text;
  v_tier text;
  v_relation text;
  v_phrase tsquery;
begin
  if p_query is null or char_length(p_query) not between 2 and 160 then return; end if;
  select s.tier, s.feature into v_tier, v_feature from retrieval_internal.document_collection_scope(p_collection) s;
  if not found then return; end if;
  v_phrase := phraseto_tsquery('simple', p_query);
  if numnode(v_phrase) = 0 then return; end if;

  -- A collection can be served by its own partition or the default partition.
  -- Derive the identifier from the catalog, never from the request.
  select format('%I.%I', n.nspname, c.relname) into v_relation
  from pg_inherits i
  join pg_class c on c.oid = i.inhrelid
  join pg_namespace n on n.oid = c.relnamespace
  where i.inhparent = 'public.document_chunks'::regclass and n.nspname = 'public'
    and pg_get_expr(c.relpartbound, c.oid) in (format('FOR VALUES IN (%L)', v_feature), 'DEFAULT')
  order by pg_get_expr(c.relpartbound, c.oid) = 'DEFAULT'
  limit 1;
  if v_relation is null then return; end if;

  return query execute format($sql$
    with hidden as materialized (select unnest(retrieval_internal.hidden_document_ids()) as id),
    hits as materialized (
      select c.id, c.document_id, c.chunk_index
      from %s c
      where to_tsvector('simple'::regconfig, c.content) @@ $1
        and (c.desk_feature || '') = $3 and (c.desk_tier || '') = $2
        and not exists (select 1 from hidden h where h.id = c.document_id)
    )
    select distinct on (c.document_id) c.id
    from hits c join public.documents d on d.id = c.document_id
    where d.desk_tier = $2 and d.desk_feature = $3 and d.indexed_at is not null
    order by c.document_id, c.chunk_index, c.id
    limit 24
  $sql$, v_relation) using v_phrase, v_tier, v_feature;
end
$$;
revoke all on function retrieval_internal.document_collection_passage_ids(text,text) from public, anon, authenticated, service_role;
grant execute on function retrieval_internal.document_collection_passage_ids(text,text) to authenticated;

create function public.search_indexed_document_collection(p_collection text, p_query text)
returns table (
  document_id uuid,
  title text,
  file_url text,
  source_reference text,
  match_kind text,
  excerpt text,
  chunk_id uuid,
  text_hash text,
  char_from integer,
  char_to integer
)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  v_query text := btrim(p_query);
  v_phrase tsquery;
  v_tier text;
  v_feature text;
begin
  if v_query is null or char_length(v_query) not between 2 and 160 then return; end if;
  select s.tier, s.feature into v_tier, v_feature from retrieval_internal.document_collection_scope(p_collection) s;
  if not found then return; end if;
  v_phrase := phraseto_tsquery('simple', v_query);
  if numnode(v_phrase) = 0 then return; end if;

  return query
  with docs as materialized (
    select d.id, d.title, d.file_url,
           case when p_collection = 'law' then nullif(d.metadata#>>'{citation,case_number}', '')
                else nullif(d.metadata#>>'{citation,question_no}', '') end as ref
    from public.documents d
    where d.desk_tier = v_tier and d.desk_feature = v_feature and d.indexed_at is not null
  ),
  metadata_matches as (
    select d.id,
           case when regexp_replace(lower(d.ref), '\s+', '', 'g') = regexp_replace(lower(v_query), '\s+', '', 'g') then 0
                when to_tsvector('simple'::regconfig, d.title) @@ v_phrase then 1 end as priority
    from docs d
  ),
  matches as (
    select t.id, t.priority, null::uuid as chunk from metadata_matches t where t.priority is not null
    union all
    select c.document_id, 2, c.id
    from retrieval_internal.document_collection_passage_ids(p_collection, v_query) p
    join public.document_chunks c on c.id = p.chunk_id and c.desk_feature = v_feature
    join docs d on d.id = c.document_id
  ),
  best as (
    select distinct on (m.id) m.id, m.priority, m.chunk
    from matches m order by m.id, m.priority
  )
  select d.id, d.title, d.file_url, d.ref,
         case b.priority when 0 then 'reference' when 1 then 'title' else 'passage' end,
         case when c.id is not null then left(replace(replace(ts_headline('simple', c.content, v_phrase,
           'StartSel=<mark>, StopSel=</mark>, MaxWords=26, MinWords=12, MaxFragments=1'), '<mark>', ''), '</mark>', ''), 400) end,
         c.id, encode(sha256(convert_to(btrim(regexp_replace(c.content,
           U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+', ' ', 'g')), 'UTF8')), 'hex'),
         c.char_from, c.char_to
  from best b
  join docs d on d.id = b.id
  left join public.document_chunks c on c.id = b.chunk and c.desk_feature = v_feature
  -- Preserve space for body hits when a phrase also appears in many titles.
  order by row_number() over (partition by (b.priority = 2) order by b.priority, d.title, d.id) > 12,
           b.priority, d.title, d.id
  limit 24;
end
$$;
revoke all on function public.search_indexed_document_collection(text,text) from public, anon, authenticated, service_role;
grant execute on function public.search_indexed_document_collection(text,text) to authenticated;
