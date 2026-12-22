-- F562. Run with the hybrid fixture's policy and corpus chain on disposable Postgres.
\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions;
create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$
begin
  if v is distinct from true then raise exception 'FAIL: %', label; end if;
  raise notice 'PASS: %', label;
end $$;

select pg_temp.ok(to_regprocedure('public.search_national_bill_documents(text)') is not null,
  'the bill document search RPC exists');
select pg_temp.ok(has_function_privilege('authenticated','public.search_national_bill_documents(text)','execute')
  and not has_function_privilege('anon','public.search_national_bill_documents(text)','execute'),
  'only authenticated search is offered');

insert into documents (source_key, title, desk_tier, desk_feature, ocr_text, content_sha256, chunker_version, indexed_at, metadata)
select v.key, v.title, v.tier, 'Bill Passage Probability Index', v.body, v.key, 4,
       case when v.key <> 'draft-bill' then now() end, v.metadata::jsonb
from (values
  ('privacy-bill','The Digital Personal Data Protection Bill, 2023','national','Privacy obligations apply.',
    '{"document_role":"as_passed_both_houses"}'),
  ('health-bill','Digital Health Records (Mandatory Use) Bill, 2025','national','Rules for processing of personal data apply.', '{}'),
  ('water-bill','Water Resources Management Bill, 2025','national','Water storage policy.', '{}'),
  ('rti-bill','Right to Information Bill, 2004','national','The right to information is set out below.', '{}'),
  ('draft-bill','Unindexed Bill','national','Rules for processing of personal data apply.', '{}'),
  ('state-bill','Different desk Bill','state','Rules for processing of personal data apply.', '{}'),
  ('law:trib:IBBI_NCLT:bill-search-hidden','Hidden Personal Data Bill','national',
    'Rules for processing of personal data apply.', '{"origin":"supplied-text"}')
) v(key,title,tier,body,metadata);

with fixtures as (
  select d.*, source_key in ('health-bill', 'draft-bill', 'state-bill', 'law:trib:IBBI_NCLT:bill-search-hidden') as near
  from documents d
)
insert into document_chunks (document_id, desk_feature, chunk_hash, chunk_index, char_from, char_to, content, chunker_version, embedding)
select id, desk_feature, source_key, 0, 0, length(ocr_text), ocr_text, 4,
       (array[(near::int)::real, ((not near)::int)::real] || array_fill(0::real, array[1534]))::vector
from fixtures;
update law_listing_settings set seeded = true, active = true;

set local role authenticated;
select pg_temp.ok((select count(*)=1 and min(title)='The Digital Personal Data Protection Bill, 2023'
  and min(match_kind)='alias' and min(document_role)='as_passed_both_houses'
  from search_national_bill_documents('D.P.D.P. Act, 2023')), 'punctuated acronym resolves to the correct Bill and keeps its version');
select pg_temp.ok((select count(*)=1 and min(match_kind)='alias' from search_national_bill_documents('WRM Bill')),
  'aliases derive from titles beyond the DPDP example');
select pg_temp.ok((select count(*)=1 and min(match_kind)='alias' from search_national_bill_documents('RTI')),
  'an established acronym can retain a connector such as to');
select pg_temp.ok(not exists(select 1 from search_national_bill_documents('DPDP Act 2024')),
  'an explicit year constrains alias results');
select pg_temp.ok((select count(*)=1 and min(match_kind)='title' from search_national_bill_documents('Digital Personal Data Protection')),
  'the official long name finds the indexed Bill by title');
select pg_temp.ok((select count(*)=1 and min(title)='Digital Health Records (Mandatory Use) Bill, 2025'
    and min(match_kind)='passage' and bool_and(excerpt like '%personal data%' and chunk_id is not null
      and text_hash = encode(sha256(convert_to('Rules for processing of personal data apply.', 'UTF8')), 'hex'))
    from search_national_bill_documents('personal data') where match_kind = 'passage'),
  'a body-only match returns a passage and excludes hidden, other-tier and unindexed documents');
select pg_temp.ok((select count(*) = 2 from search_national_bill_documents('personal data')),
  'the title and differently titled passage both appear');
select pg_temp.ok(not exists(select 1 from search_national_bill_documents('data personal')),
  'body phrase matches preserve word order');
select pg_temp.ok(not exists(select 1 from search_national_bill_documents(repeat('personal data ',30))),
  'overlong queries are ignored');
select pg_temp.ok((
  select count(*) = 4 and bool_and(m.desk_tier = 'national')
    and count(*) filter (where m.ordinality = 1 and m.title = 'Digital Health Records (Mandatory Use) Bill, 2025') = 1
  from match_documents(
    (array[1::real, 0::real] || array_fill(0::real, array[1534]))::vector,
    24, null, 'national', 'Bill Passage Probability Index'
  ) with ordinality m
), 'the existing RAG vector RPC ranks the matching bill first and excludes equally close hidden, other-tier and unindexed documents');
do $$
declare before_gin bigint;
begin
  select coalesce(sum(pg_stat_get_xact_numscans(k.oid)), 0) into before_gin
    from pg_class k where k.relname like 'document_chunks_bills%to_tsvector_idx';
  perform count(*) from retrieval_internal.national_bill_passage_ids('personal data');
  perform pg_temp.ok((select coalesce(sum(pg_stat_get_xact_numscans(k.oid)), 0) > before_gin
    from pg_class k where k.relname like 'document_chunks_bills%to_tsvector_idx'),
    'an authenticated passage search uses the existing bill partition GIN index');
end $$;

reset role;
create policy block5_test_drift on public.documents as restrictive for select to authenticated using (false);
set local role authenticated;
do $$
begin
  begin
    perform count(*) from retrieval_internal.national_bill_passage_ids('personal data');
  exception when sqlstate '55000' then
    raise notice 'PASS: a changed policy fails the keyword candidate search closed';
    return;
  end;
  raise exception 'FAIL: a changed policy must fail the candidate search closed';
end $$;
rollback;
