-- F567. Match scoped aliases and identifiers using the existing document and passage indexes.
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
  v_short_query text;
  v_question text[];
  v_ia text[];
  v_release text[];
  v_alias text[];
begin
  if v_query is null or char_length(v_query) not between 2 and 160 then return; end if;
  select s.tier, s.feature into v_tier, v_feature from retrieval_internal.document_collection_scope(p_collection) s;
  if not found then return; end if;

  v_short_query := regexp_replace(lower(v_query), '\s+', ' ', 'g');
  case p_collection
    when 'questions' then
      v_question := regexp_match(v_short_query,
        '^(?:(lok sabha|rajya sabha) )?(?:(unstarred|starred) )?question(?: (?:no\.?|number))? ([0-9]+)$');
    when 'law' then
      v_ia := regexp_match(v_short_query,
        '^i\.?a\.?(?: no\.?)? *([0-9]+) */ *([0-9]{4})$');
    when 'regulatory' then
      v_release := regexp_match(v_short_query,
        '^trai(?: (?:press )?release(?: (?:no\.?|number))?)? ([0-9]+) *(?:/|of) *((?:19|20)[0-9]{2})$');
    when 'cabinet' then
      v_alias := regexp_match(v_short_query,
        '^([a-z](?:\.?[a-z]){1,9})\.?(?: +((?:19|20)[0-9]{2}))?$');
    else null;
  end case;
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
           end, '') as ref,
           d.metadata#>>'{citation,house}' as house,
           d.metadata#>>'{citation,question_type}' as question_type,
           case when v_release is not null and d.title ~* '^trai[: _]'
             then regexp_match(replace(lower(d.title), '_', ' '),
               '\mpr[ .]*no[ .]*([0-9]+)[ .]*(?:of[ .]*|/[ .]*)([0-9]{4})\M')
           end as release_parts
    from public.documents d
    where d.desk_tier = v_tier and d.desk_feature = v_feature and d.indexed_at is not null
  ),
  metadata_matches as (
    select d.id,
           case
             when regexp_replace(lower(d.ref), '\s+', '', 'g') = regexp_replace(v_short_query, '\s+', '', 'g')
               or (v_question is not null and d.ref = v_question[3]
                 and (v_question[1] is null or lower(d.house) = v_question[1])
                 and (v_question[2] is null or lower(d.question_type) = v_question[2]))
               or (v_ia is not null and v_ia = regexp_match(lower(d.ref),
                 '^\s*i\.?a\.?(?:\s+no\.?)?\s*([0-9]+)\s*/\s*([0-9]{4})(?:\s+in\s+.+)?\s*$'))
               or (v_release is not null and d.release_parts = v_release)
               then 0
             when to_tsvector('simple'::regconfig, d.title) @@ v_phrase then 1
             when v_alias is not null
               and (v_alias[2] is null or d.title ~ ('\m' || v_alias[2] || '\M'))
               and replace(v_alias[1], '.', '') = regexp_replace(
                 regexp_replace(
                   regexp_replace(lower(d.title), '^\s*(?:union\s+)?cabinet\s+approves?\s+', ''),
                   '\m(the|a|an|of|for|in|and|to)\M', ' ', 'g'),
                 '([a-z])[a-z]*|[^a-z]+', '\1', 'g')
               then 2
           end as priority
    from docs d
  ),
  matches as (
    select t.id, t.priority, null::uuid as chunk from metadata_matches t where t.priority is not null
    union all
    select c.document_id, 3, c.id
    from retrieval_internal.document_collection_passage_ids(p_collection, v_query) p
    join public.document_chunks c on c.id = p.chunk_id and c.desk_feature = v_feature
    join docs d on d.id = c.document_id
  ),
  best as (
    select distinct on (m.id) m.id, m.priority, m.chunk
    from matches m order by m.id, m.priority
  )
  select d.id, d.title, d.file_url,
         coalesce(d.ref, case when d.release_parts = v_release then array_to_string(v_release, '/') end),
         case b.priority when 0 then 'reference' when 1 then 'title' when 2 then 'alias' else 'passage' end,
         case when c.id is not null then left(replace(replace(ts_headline('simple', c.content, v_phrase,
           'StartSel=<mark>, StopSel=</mark>, MaxWords=26, MinWords=12, MaxFragments=1'), '<mark>', ''), '</mark>', ''), 400) end,
         c.id, encode(sha256(convert_to(btrim(regexp_replace(c.content,
           U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+', ' ', 'g')), 'UTF8')), 'hex'),
         c.char_from, c.char_to
  from best b
  join docs d on d.id = b.id
  left join public.document_chunks c on c.id = b.chunk and c.desk_feature = v_feature
  -- Preserve space for body hits when a phrase also appears in many titles.
  order by row_number() over (partition by (b.priority = 3) order by b.priority, d.title, d.id) > 12,
           b.priority, d.title, d.id
  limit 24;
end
$$;
revoke all on function public.search_indexed_document_collection(text,text) from public, anon, authenticated, service_role;
grant execute on function public.search_indexed_document_collection(text,text) to authenticated;
