-- F562. Keep the keyword index usable under RLS by reusing the hybrid
-- policy check for an IDs-only candidate query. Re-read the rows as the caller.
create function retrieval_internal.national_bill_passage_ids(p_query text)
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
  v_phrase tsquery;
begin
  if p_query is null or char_length(p_query) not between 2 and 160 then return; end if;
  v_phrase := phraseto_tsquery('simple', p_query);
  if numnode(v_phrase) = 0 then return; end if;
  return query
  with hidden as materialized (select unnest(retrieval_internal.hidden_document_ids()) as id),
  hits as materialized (
    -- Isolate the indexed predicate so the planner cannot replace it with a scan by document ID.
    select c.id, c.document_id, c.chunk_index
      from public.document_chunks_bills c
     where to_tsvector('simple'::regconfig, c.content) @@ v_phrase
       and not exists (select 1 from hidden h where h.id = c.document_id)
  )
  select distinct on (c.document_id) c.id
    from hits c
    join public.documents d on d.id = c.document_id
   where d.desk_tier = 'national' and d.desk_feature = 'Bill Passage Probability Index'
     and d.indexed_at is not null
   order by c.document_id, c.chunk_index, c.id
   limit 24;
end
$$;
revoke all on function retrieval_internal.national_bill_passage_ids(text) from public, anon, authenticated, service_role;
grant execute on function retrieval_internal.national_bill_passage_ids(text) to authenticated;

create function public.search_national_bill_documents(p_query text)
returns table (
  document_id uuid,
  title text,
  file_url text,
  document_role text,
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
  v_alias text[];
begin
  if v_query is null or char_length(v_query) not between 2 and 160 then return; end if;
  v_phrase := phraseto_tsquery('simple', v_query);
  if numnode(v_phrase) = 0 then return; end if;

  -- Parse only a short string of initials, optionally qualified by type and year.
  -- Match indexed Bill titles and preserve each document's original type.
  v_alias := regexp_match(lower(v_query),
    '^([a-z](?:\.?[a-z]){1,9})\.?(?:\s+(?:act|bill))?(?:,?\s+([0-9]{4}))?$');

  return query
  with docs as materialized (
    select d.id, d.title, d.file_url, d.metadata,
           case when v_alias is not null then regexp_replace(
             lower(coalesce(nullif(d.metadata#>>'{citation,bill_name}', ''), d.title)),
             '\m(the|a|an|bill|act)\M', ' ', 'g') end as alias_title
      from public.documents d
     where d.desk_tier = 'national' and d.desk_feature = 'Bill Passage Probability Index' and d.indexed_at is not null
  ),
  title_candidates as (
    select d.id,
           case when to_tsvector('simple'::regconfig, d.title) @@ v_phrase then 0
                when v_alias is not null and
                  (v_alias[2] is null or v_alias[2] = coalesce(d.metadata#>>'{citation,bill_year}', substring(d.title from '\m[0-9]{4}\M'))) and
                  replace(v_alias[1], '.', '') in (
                    regexp_replace(d.alias_title, '([a-z])[a-z]*|[^a-z]+', '\1', 'g'),
                    regexp_replace(regexp_replace(d.alias_title, '\m(of|for|in|and|to)\M', ' ', 'g'),
                                   '([a-z])[a-z]*|[^a-z]+', '\1', 'g'))
                then 1 end as priority
      from docs d
  ),
  matches as (
    select t.id, t.priority, null::uuid as chunk
      from title_candidates t where t.priority is not null
    union all
    select c.document_id, 2, c.id
      from retrieval_internal.national_bill_passage_ids(v_query) p
      join public.document_chunks c on c.id = p.chunk_id and c.desk_feature = 'Bill Passage Probability Index'
      join docs d on d.id = c.document_id
  ),
  best as (
    select distinct on (m.id) m.id, m.priority, m.chunk
      from matches m order by m.id, m.priority
  )
  select d.id, d.title, d.file_url, coalesce(d.metadata->>'document_role', d.metadata#>>'{citation,document_role}'),
         case b.priority when 0 then 'title' when 1 then 'alias' else 'passage' end,
         case when c.id is not null then left(replace(replace(ts_headline('simple', c.content, v_phrase,
           'StartSel=<mark>, StopSel=</mark>, MaxWords=26, MinWords=12, MaxFragments=1'), '<mark>', ''), '</mark>', ''), 400) end,
         -- SourceReader verifies SHA-256 of the full chunk after JS whitespace normalisation.
         c.id, encode(sha256(convert_to(btrim(regexp_replace(c.content,
           U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+', ' ', 'g')), 'UTF8')), 'hex'),
         c.char_from, c.char_to
    from best b
    join docs d on d.id = b.id
    left join public.document_chunks c on c.id = b.chunk and c.desk_feature = 'Bill Passage Probability Index'
   -- Let each group supply up to half the first page before filling unused slots.
   order by row_number() over (partition by (b.priority = 2) order by b.priority, d.title, d.id) > 12,
            b.priority, d.title, d.id
   limit 24;
end
$$;
revoke all on function public.search_national_bill_documents(text) from public, anon, authenticated, service_role;
grant execute on function public.search_national_bill_documents(text) to authenticated;
