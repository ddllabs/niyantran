-- F563. Uses existing chunk partitions and the publication-policy chain.
\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$
begin
  if v is distinct from true then raise exception 'FAIL: %', label; end if;
  raise notice 'PASS: %', label;
end $$;

select pg_temp.ok(to_regprocedure('public.search_indexed_document_collection(text,text)') is not null,
  'the scoped document search RPC exists');
select pg_temp.ok(has_function_privilege('authenticated','public.search_indexed_document_collection(text,text)','execute')
  and not has_function_privilege('anon','public.search_indexed_document_collection(text,text)','execute')
  and not has_function_privilege('anon','retrieval_internal.document_collection_passage_ids(text,text)','execute'),
  'anonymous callers cannot search or retrieve candidate IDs');

insert into documents (source_key,title,desk_tier,desk_feature,ocr_text,content_sha256,chunker_version,indexed_at,metadata)
select v.key,v.title,v.tier,v.feature,v.body,v.key,4,
       case when v.key <> 'pq-draft' then now() end,v.metadata::jsonb
from (values
  ('pq-water','Lok Sabha Unstarred Question No. 1402: Rural Water Supply','national','Parliamentary Question Database',
   'The Ministry approved diagnostic testing under the programme.', '{"citation":{"question_no":"1402","house":"Lok Sabha"}}'),
  ('pq-health','Rajya Sabha Question: Public Health Infrastructure','national','Parliamentary Question Database',
   'Remote facilities received mobile water laboratories for district testing.', '{"citation":{"question_no":"6302","house":"Rajya Sabha"}}'),
  ('pq-draft','Question still processing','national','Parliamentary Question Database',
   'Remote facilities received mobile water laboratories for district testing.', '{}'),
  ('unrelated-indexed','National Bill','national','Bill Passage Probability Index',
   'Remote facilities received mobile water laboratories for district testing.', '{}')
) v(key,title,tier,feature,body,metadata);

insert into document_chunks (document_id,desk_feature,chunk_hash,chunk_index,char_from,char_to,content,chunker_version,embedding)
select id,desk_feature,source_key,0,0,length(ocr_text),ocr_text,4,
       (array[case when source_key='pq-water' then 0::real else 1::real end,
        case when source_key='pq-water' then 1::real else 0::real end] || array_fill(0::real,array[1534]))::vector
from documents;

set local role authenticated;
select pg_temp.ok((select count(*)=1 and min(match_kind)='title'
  from search_indexed_document_collection('questions','Rural Water Supply')),
 'question subjects match their indexed titles');
select pg_temp.ok((select count(*)=1 and min(match_kind)='reference'
   and min(source_reference)='6302' from search_indexed_document_collection('questions','6302')),
 'question numbers match citation metadata even when absent from the title');
select pg_temp.ok((select count(*)=1 and min(match_kind)='passage'
   and bool_and(chunk_id is not null and excerpt like '%mobile water laboratories%')
   from search_indexed_document_collection('questions','mobile water laboratories')),
 'Parliament passage matches exclude unindexed documents and other features');
select pg_temp.ok(not exists(select 1 from search_indexed_document_collection('questions','water mobile laboratories')),
 'phrase queries retain their word order');
select pg_temp.ok(not exists(select 1 from search_indexed_document_collection('other','mobile water laboratories')),
 'unsupported collections return no documents');
select pg_temp.ok((select count(*)=2 and
   count(*) filter (where m.ordinality=1 and m.title='Rajya Sabha Question: Public Health Infrastructure')=1
   from match_documents((array[1::real,0::real] || array_fill(0::real,array[1534]))::vector,
    24,null,'national','Parliamentary Question Database') with ordinality m),
 'the existing vector RPC keeps the Parliamentary Questions scope and ranks the relevant question first');

do $$
declare before_gin bigint;
begin
  select coalesce(sum(pg_stat_get_xact_numscans(k.oid)),0) into before_gin
    from pg_class k where k.relname like 'document_chunks_default%to_tsvector_idx';
  perform count(*) from retrieval_internal.document_collection_passage_ids('questions','mobile water laboratories');
  perform pg_temp.ok((select coalesce(sum(pg_stat_get_xact_numscans(k.oid)),0)>before_gin
    from pg_class k where k.relname like 'document_chunks_default%to_tsvector_idx'),
    'Parliament searches use the existing default-partition GIN index');
end $$;

reset role;
insert into law_records (id,row_key,record_type,forum,order_date,source_url,row_data,visible)
values ('e1000000-0000-4000-8000-000000000001','ql-visible','tribunal_order','NCLT','2025-01-15',
        'https://ibbi.gov.in/uploads/order/fixture.pdf','{}',true);

insert into documents (source_key,title,desk_tier,desk_feature,ocr_text,content_sha256,chunker_version,indexed_at,metadata)
select v.key,v.title,'law',v.feature,v.body,v.key,4,now(),v.metadata::jsonb
from (values
  ('law:trib:IBBI_NCLT:ql-published','In the matter of Coastal Airways','NCLT / NCLAT (Insolvency)',
   'The resolution plan requires consent from secured creditors.',
   '{"origin":"supplied-text","citation":{"case_number":"CP(IB)/12/2025"}}'),
  ('law:trib:IBBI_NCLT:ql-unpublished','Unpublished Coastal order','NCLT / NCLAT (Insolvency)',
   'The unpublished plan requires consent from secured creditors.',
   '{"origin":"supplied-text","citation":{"case_number":"CP(IB)/12/2025"}}'),
  ('law:ql-other-module','Other court ruling','Constitutional Bench Orders',
   'The same rule requires consent from secured creditors.', '{}')
) v(key,title,feature,body,metadata);

insert into law_document_links (document_id,record_id,text_sha256,evidence_sha256)
select id,'e1000000-0000-4000-8000-000000000001',content_sha256,repeat('c',64)
from documents where source_key='law:trib:IBBI_NCLT:ql-published';
update law_listing_settings set seeded=true, active=true;

insert into document_chunks (document_id,desk_feature,chunk_hash,chunk_index,char_from,char_to,content,chunker_version,embedding)
select id,desk_feature,source_key,0,0,length(ocr_text),ocr_text,4,
       (array[1::real,0::real] || array_fill(0::real,array[1534]))::vector
from documents where desk_tier='law';

set local role authenticated;
select pg_temp.ok((select count(*)=1 and min(match_kind)='reference' and min(title)='In the matter of Coastal Airways'
    from search_indexed_document_collection('law','cp(ib)/12/2025')),
  'Law resolves the case number without disclosing an unpublished order with the same reference');
select pg_temp.ok((select count(*)=1 and min(match_kind)='passage' and min(title)='In the matter of Coastal Airways'
    from search_indexed_document_collection('law','consent from secured creditors')),
  'Law passages exclude both unpublished orders and other Law features');
select pg_temp.ok((select count(*)=1 from retrieval_internal.document_collection_passage_ids('law','consent from secured creditors')),
  'even the private candidate helper cannot return an unpublished order');
select pg_temp.ok((select count(*)=1 and min(title)='In the matter of Coastal Airways'
    from match_documents((array[1::real,0::real] || array_fill(0::real,array[1534]))::vector,
       24,null,'law','NCLT / NCLAT (Insolvency)')),
  'the Law vector path is limited to published orders in the selected feature');
select pg_temp.ok((select count(*)=1 and min(title)='In the matter of Coastal Airways'
    from match_documents_hybrid((array[1::real,0::real] || array_fill(0::real,array[1534]))::vector,
       'Coastal Airways secured creditors',24,null,'law','NCLT / NCLAT (Insolvency)')),
  'the existing Law hybrid RPC preserves the same publication and feature boundary');

do $$
declare before_gin bigint;
begin
  select coalesce(sum(pg_stat_get_xact_numscans(k.oid)),0) into before_gin
    from pg_class k where k.relname like 'document_chunks_nclt%to_tsvector_idx';
  perform count(*) from retrieval_internal.document_collection_passage_ids('law','consent from secured creditors');
  perform pg_temp.ok((select coalesce(sum(pg_stat_get_xact_numscans(k.oid)),0)>before_gin
    from pg_class k where k.relname like 'document_chunks_nclt%to_tsvector_idx'),
    'Law searches use the existing NCLT partition GIN index');
end $$;

reset role;
create policy ql_search_test_drift on public.documents as restrictive for select to authenticated using (false);
set local role authenticated;
do $$
begin
  begin
    perform count(*) from retrieval_internal.document_collection_passage_ids('law','consent from secured creditors');
  exception when sqlstate '55000' then
    raise notice 'PASS: Law refuses keyword retrieval if the publication policies change';
    return;
  end;
  raise exception 'FAIL: changed publication policies must fail closed';
end $$;
rollback;
