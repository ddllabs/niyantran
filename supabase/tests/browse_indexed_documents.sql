-- F569. The browse catalogue shares search's collection and publication rules.
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$
begin
  if v is distinct from true then raise exception 'FAIL: %', label; end if;
end $$;

select pg_temp.ok(to_regprocedure('public.browse_indexed_documents(text,text,uuid)') is not null, 'the browse RPC is installed');
select pg_temp.ok(not has_function_privilege('anon','public.browse_indexed_documents(text,text,uuid)','execute'),
  'signed-out callers cannot browse');

create temporary table browse_scopes (collection text, tier text, feature text);
insert into browse_scopes values
  ('bills','national','Bill Passage Probability Index'),
  ('questions','national','Parliamentary Question Database'),
  ('law','law','NCLT / NCLAT (Insolvency)'),
  ('regulatory','national','Regulatory Body Watch (RBI SEBI TRAI CCI)'),
  ('mp-profiles','national','MP Profiles & Performance (MPLAD attendance debates)'),
  ('cabinet','national','Cabinet Decisions'),
  ('budget','national','Budget Utilisation & Schemes'),
  ('industry','national','Industry Updates (Ministry Data)'),
  ('transfers','national','Bureaucratic Transfers — AGMUT Cadre');
grant select on browse_scopes to authenticated;

insert into documents (source_key,title,desk_tier,desk_feature,ocr_text,content_sha256,chunker_version,indexed_at,metadata)
select case when collection='law' then 'law:trib:IBBI_NCLT:visible' else collection end,
  collection,tier,feature,'Document body',collection,4,now(),
  case when collection='law' then '{"origin":"supplied-text"}'::jsonb else '{}'::jsonb end
from browse_scopes;

insert into documents (id,source_key,title,desk_tier,desk_feature,file_url,ocr_text,content_sha256,chunker_version,indexed_at,metadata)
select ('a1000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
  'bill-' || n, case when n % 2 = 0 then 'A duplicate title' else 'a Duplicate Title' end,
  'national','Bill Passage Probability Index',
  case when n=1 then 'https://example.org/bill.pdf' end,
  case when n=1 then '' else 'Document body' end,'bill-' || n,4,now(),'{}'::jsonb
from generate_series(1,12) n;

insert into documents (source_key,title,desk_tier,desk_feature,ocr_text,content_sha256,chunker_version,indexed_at,metadata)
values ('law:trib:IBBI_NCLT:hidden','Hidden order','law','NCLT / NCLAT (Insolvency)','Hidden','hidden',4,now(),'{"origin":"supplied-text"}'),
       ('unindexed','Unavailable draft','national','Budget Utilisation & Schemes','Pending','unindexed',4,null,'{}'),
       ('off-scope','Off scope','global','Alliances','Off scope','off-scope',4,now(),'{}');

insert into law_records (id,row_key,record_type,forum,order_date,source_url,row_data,visible)
values ('a1000000-0000-4000-8000-000000000099','visible','tribunal_order','NCLT','2025-01-15',
  'https://ibbi.gov.in/uploads/order/fixture.pdf','{}',true);
insert into law_document_links (document_id,record_id,text_sha256,evidence_sha256)
select id,'a1000000-0000-4000-8000-000000000099',content_sha256,repeat('c',64)
from documents where source_key='law:trib:IBBI_NCLT:visible';
update law_listing_settings set seeded=true, active=true;

set local role authenticated;
select pg_temp.ok((select bool_and(exists (
  select 1 from browse_indexed_documents(s.collection) p where p.title=s.collection
)) from browse_scopes s where s.collection <> 'bills'), 'all eight non-Bill collections use their existing scope');
select pg_temp.ok((select count(*)=1 and min(title)='law' from browse_indexed_documents('law')), 'unpublished Law orders are excluded');
select pg_temp.ok((select count(*)=1 from browse_indexed_documents('budget')), 'unindexed documents are excluded');
select pg_temp.ok(not exists(select from browse_indexed_documents('all')) and not exists(select from browse_indexed_documents('Alliances')),
  'unsupported collection keys cannot widen the catalogue');
select pg_temp.ok((select count(*)=11 from browse_indexed_documents('bills')), 'the RPC returns at most ten results and a lookahead');
select pg_temp.ok((select array_agg(document_id order by ord) = array(
  select ('a1000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid from generate_series(1,11) n
) from browse_indexed_documents('bills') with ordinality p(document_id,title,file_url,document_role,has_text,ord)),
  'titles are alphabetized without case and repeated titles sort by id');
select pg_temp.ok((select count(*)=3 and count(*) filter(where title='bills')=1
  from browse_indexed_documents('bills','A duplicate title','a1000000-0000-4000-8000-000000000010')),
  'the next page includes the lookahead and has no overlap with the displayed page');
select pg_temp.ok(not exists(select from browse_indexed_documents('bills','A duplicate title')),
  'a partial cursor cannot restart the first page');
select pg_temp.ok((select count(*)=1 and bool_and(file_url='https://example.org/bill.pdf' and not has_text)
  from browse_indexed_documents('bills') where document_id='a1000000-0000-4000-8000-000000000001'),
  'file links are distinct from stored text');
select pg_temp.ok((select count(*)=1 and bool_and(file_url is null and has_text)
  from browse_indexed_documents('bills') where document_id='a1000000-0000-4000-8000-000000000002'),
  'stored text is available even without a file link');
rollback;
