-- F564. Reuse the Regulatory partition, corpus and caller permissions.
\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$
begin
  if v is distinct from true then raise exception 'FAIL: %', label; end if;
  raise notice 'PASS: %', label;
end $$;

insert into documents (source_key,title,desk_tier,desk_feature,ocr_text,content_sha256,chunker_version,indexed_at,metadata)
select v.key,v.title,'national',v.feature,v.body,v.key,4,
       case when v.key <> 'reg-draft' then now() end,v.metadata::jsonb
from (values
  ('reg-reference','Digital Lending Directions','Regulatory Body Watch (RBI SEBI TRAI CCI)',
   'Lenders must disclose fees.', '{"citation":{"id":"12588"}}'),
  ('reg-passage','Payment Aggregator Obligations','Regulatory Body Watch (RBI SEBI TRAI CCI)',
   'Payment firms must maintain segregated settlement accounts.', '{}'),
  ('reg-draft','Draft Obligations','Regulatory Body Watch (RBI SEBI TRAI CCI)',
   'The document covers segregated settlement accounts.', '{"citation":{"id":"12588"}}'),
  ('reg-other','Unrelated Bill','Bill Passage Probability Index',
   'This record also mentions segregated settlement accounts.', '{"citation":{"id":"12588"}}')
) v(key,title,feature,body,metadata);

insert into document_chunks (document_id,desk_feature,chunk_hash,chunk_index,char_from,char_to,content,chunker_version,embedding)
select id,desk_feature,source_key,0,0,length(ocr_text),ocr_text,4,
       (array[case when source_key='reg-reference' then 0::real else 1::real end,
        case when source_key='reg-reference' then 1::real else 0::real end] || array_fill(0::real,array[1534]))::vector
from documents;

set local role authenticated;
select pg_temp.ok((select count(*)=1 and min(title)='Digital Lending Directions' and min(match_kind)='title'
  from search_indexed_document_collection('regulatory','Digital Lending')),
 'Regulatory title search returns an indexed notice');
select pg_temp.ok((select count(*)=1 and min(match_kind)='reference' and min(source_reference)='12588'
  from search_indexed_document_collection('regulatory',' 12588 ')),
 'source IDs match without crossing feature or index status');
select pg_temp.ok((select count(*)=1 and min(title)='Payment Aggregator Obligations' and min(match_kind)='passage'
   and bool_and(file_url is null and chunk_id is not null and excerpt like '%segregated settlement accounts%')
   from search_indexed_document_collection('regulatory','segregated settlement accounts')),
 'body-only matches return passages even without file links and exclude drafts and other features');
select pg_temp.ok(not exists(select 1 from search_indexed_document_collection('regulatory','settlement segregated accounts')),
 'body phrases retain word order');
select pg_temp.ok((select count(*)=2 and
   count(*) filter (where m.ordinality=1 and m.title='Payment Aggregator Obligations')=1
   from match_documents((array[1::real,0::real] || array_fill(0::real,array[1534]))::vector,
    24,null,'national','Regulatory Body Watch (RBI SEBI TRAI CCI)') with ordinality m),
 'existing vector retrieval ranks the expected result and remains in Regulatory');

do $$
declare before_gin bigint;
begin
  select pg_stat_get_xact_numscans('public.document_chunks_regulatory_to_tsvector_idx'::regclass) into before_gin;
  perform count(*) from retrieval_internal.document_collection_passage_ids('regulatory','segregated settlement accounts');
  perform pg_temp.ok(pg_stat_get_xact_numscans('public.document_chunks_regulatory_to_tsvector_idx'::regclass)>before_gin,
    'Regulatory passage search uses the existing GIN index');
end $$;

select pg_temp.ok(not has_function_privilege('anon','public.search_indexed_document_collection(text,text)','execute'),
 'the extended search RPC still requires a signed-in caller');
rollback;
