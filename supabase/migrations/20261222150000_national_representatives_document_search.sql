-- F566. Extend indexed document search to MP profiles and Cabinet releases.
create or replace function retrieval_internal.document_collection_scope(p_collection text)
returns table (tier text, feature text)
language sql immutable
set search_path = pg_catalog, pg_temp
as $$
  select s.tier, s.feature
  from (values ('questions', 'national', 'Parliamentary Question Database'),
               ('law', 'law', 'NCLT / NCLAT (Insolvency)'),
               ('regulatory', 'national', 'Regulatory Body Watch (RBI SEBI TRAI CCI)'),
               ('mp-profiles', 'national', 'MP Profiles & Performance (MPLAD attendance debates)'),
               ('cabinet', 'national', 'Cabinet Decisions')) s(key, tier, feature)
  where s.key = p_collection
$$;
revoke all on function retrieval_internal.document_collection_scope(text) from public, anon, authenticated, service_role;
grant execute on function retrieval_internal.document_collection_scope(text) to authenticated;

create or replace function public.search_indexed_document_collection(p_collection text, p_query text)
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
           nullif(case p_collection
             when 'law' then d.metadata#>>'{citation,case_number}'
             when 'questions' then d.metadata#>>'{citation,question_no}'
             when 'regulatory' then d.metadata#>>'{citation,id}'
             when 'mp-profiles' then d.metadata#>>'{citation,mpsno}'
             when 'cabinet' then d.metadata#>>'{citation,prid}'
           end, '') as ref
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
