-- F567. Match qualified references and Cabinet aliases without widening document access.
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$
begin
  if v is distinct from true then raise exception 'FAIL: %', label; end if;
end $$;

insert into documents (source_key,title,desk_tier,desk_feature,ocr_text,content_sha256,chunker_version,indexed_at,metadata)
select key,title,tier,feature,'Fixture text',key,4,now(),metadata::jsonb
from (values
  ('cabinet-policy','Cabinet approves National Digital Communications Policy-2018','national','Cabinet Decisions','{"citation":{"prid":"1547309"}}'),
  ('cabinet-other','Cabinet approves National Digital Communications Policy-2024','national','Cabinet Decisions','{}'),
  ('pq-lok','Lok Sabha Unstarred Question No. 1402: Broadband Policy','national','Parliamentary Question Database','{"citation":{"question_no":"1402","house":"Lok Sabha","question_type":"UNSTARRED"}}'),
  ('pq-rajya','Rajya Sabha Starred Question No. 1402: School Enrolment','national','Parliamentary Question Database','{"citation":{"question_no":"1402","house":"Rajya Sabha","question_type":"STARRED"}}'),
  ('trai-25','TRAI_archived-press-release__PR_No.46of2025','national','Regulatory Body Watch (RBI SEBI TRAI CCI)','{}'),
  ('trai-26','TRAI: TRAI press-release — PR No.46of2026','national','Regulatory Body Watch (RBI SEBI TRAI CCI)','{}'),
  ('non-trai','SEBI PR No.46of2025','national','Regulatory Body Watch (RBI SEBI TRAI CCI)','{}'),
  ('law:trib:IBBI_NCLT:published','Published airway order','law','NCLT / NCLAT (Insolvency)','{"origin":"supplied-text","citation":{"case_number":"IA 3687/2022 in C.P. (IB)/2205(MB)2019"}}'),
  ('law:trib:IBBI_NCLT:hidden','Unpublished airway order','law','NCLT / NCLAT (Insolvency)','{"origin":"supplied-text","citation":{"case_number":"IA 3687/2022 in C.P. (IB)/2205(MB)2019"}}')
) v(key,title,tier,feature,metadata);

insert into law_records (id,row_key,record_type,forum,order_date,source_url,row_data,visible)
values ('e1000000-0000-4000-8000-000000000001','published','tribunal_order','NCLT','2025-01-15',
 'https://ibbi.gov.in/uploads/order/fixture.pdf','{}',true);
insert into law_document_links (document_id,record_id,text_sha256,evidence_sha256)
select id,'e1000000-0000-4000-8000-000000000001',content_sha256,repeat('c',64)
from documents where source_key='law:trib:IBBI_NCLT:published';
update law_listing_settings set seeded=true, active=true;

set local role authenticated;
select pg_temp.ok((select count(*)=2 and bool_and(match_kind='alias') from search_indexed_document_collection('cabinet','NDCP')),
 'Cabinet policy initials match both eligible releases');
select pg_temp.ok((select count(*)=1 and min(title) like '%2018' and min(match_kind)='alias'
 from search_indexed_document_collection('cabinet','N.D.C.P. 2018')), 'a supplied year filters Cabinet aliases');
select pg_temp.ok((select count(*)=1 and min(source_reference)='1402' and min(title) like 'Lok Sabha%'
 from search_indexed_document_collection('questions','Lok Sabha question 1402')), 'the House qualifier disambiguates question numbers');
select pg_temp.ok(not exists(select 1 from search_indexed_document_collection('questions','Lok Sabha Starred Question No. 1402')),
 'the requested question type is respected');
select pg_temp.ok((select count(*)=1 and min(title)='Published airway order' and min(match_kind)='reference'
 from search_indexed_document_collection('law','IA No. 3687/2022')), 'a short IA number still obeys publication rules');
select pg_temp.ok((select count(*)=1 and min(title)='Published airway order'
 from search_indexed_document_collection('law','IA 3687/2022 in C.P. (IB)/2205(MB)2019')), 'the full case number still works');
select pg_temp.ok((select count(*)=1 and min(title)='TRAI_archived-press-release__PR_No.46of2025'
 and min(source_reference)='46/2025' and min(match_kind)='reference'
 from search_indexed_document_collection('regulatory','TRAI 46/2025')), 'TRAI release number preserves the issuer and year');
rollback;
