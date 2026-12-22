-- F566. Search MP profiles and Cabinet releases through the existing document indexes.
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
       case when v.key <> 'mp-draft' then now() end,v.metadata::jsonb
from (values
  ('mp-profile','Profile of Maya Narayan','MP Profiles & Performance (MPLAD attendance debates)',
   'She raised questions about solar cold storage in the House.', '{"citation":{"mpsno":"9187"}}'),
  ('mp-draft','Profile pending indexing','MP Profiles & Performance (MPLAD attendance debates)',
   'She raised questions about solar cold storage in the House.', '{"citation":{"mpsno":"9187"}}'),
  ('cabinet-release','Rural Logistics Programme','Cabinet Decisions',
   'The Cabinet approved solar cold storage facilities.', '{"citation":{"prid":"2071801","mpsno":"9187"}}')
) v(key,title,feature,body,metadata);

insert into document_chunks (document_id,desk_feature,chunk_hash,chunk_index,char_from,char_to,content,chunker_version,embedding)
select id,desk_feature,source_key,0,0,length(ocr_text),ocr_text,4,
       (array[1::real] || array_fill(0::real,array[1535]))::vector
from documents;

set local role authenticated;
select pg_temp.ok((select count(*)=1 and min(match_kind)='title' and min(title)='Profile of Maya Narayan'
  from search_indexed_document_collection('mp-profiles','maya narayan')),
 'the MP profile matches the member name in its title');
select pg_temp.ok((select count(*)=1 and min(match_kind)='reference' and min(source_reference)='9187'
  from search_indexed_document_collection('mp-profiles',' 9187 ')),
 'the MP number finds only the indexed profile in this collection');
select pg_temp.ok((select count(*)=1 and min(match_kind)='title' and min(title)='Rural Logistics Programme'
  from search_indexed_document_collection('cabinet','Rural Logistics')),
 'Cabinet title search finds the published programme');
select pg_temp.ok((select count(*)=1 and min(match_kind)='reference' and min(source_reference)='2071801'
  from search_indexed_document_collection('cabinet','2071801')),
 'the PIB release ID finds the Cabinet document');
select pg_temp.ok(not exists (select 1 from search_indexed_document_collection('cabinet','9187')),
 'Cabinet does not match an MP number stored in unrelated metadata');

do $$
declare
  v record;
  v_scans bigint;
  v_gin regclass := 'public.document_chunks_default_to_tsvector_idx'::regclass;
  v_query text := 'solar cold storage';
  v_embedding vector(1536) := (array[1::real] || array_fill(0::real,array[1535]))::vector;
begin
  for v in select * from (values
    ('mp-profiles','MP Profiles & Performance (MPLAD attendance debates)','Profile of Maya Narayan'),
    ('cabinet','Cabinet Decisions','Rural Logistics Programme')
  ) t(collection,feature,title) loop
    v_scans := pg_stat_get_xact_numscans(v_gin);
    perform pg_temp.ok((select count(*)=1 and min(match_kind)='passage' and min(title)=v.title
       and bool_and(chunk_id is not null and excerpt like '%solar cold storage%')
       from search_indexed_document_collection(v.collection,v_query)),
      v.collection || ' isolated indexed body phrase with source span');
    perform pg_temp.ok(pg_stat_get_xact_numscans(v_gin)>v_scans,
      v.collection || ' uses the default partition GIN index');
    perform pg_temp.ok((select count(*)=1 and min(title)=v.title
       from match_documents(v_embedding,24,null,'national',v.feature)),
      v.collection || ' uses existing scoped vector retrieval');
  end loop;
end $$;

select pg_temp.ok(not has_function_privilege('anon','public.search_indexed_document_collection(text,text)','execute'),
 'document search remains authenticated');
rollback;
