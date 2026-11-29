-- F451: a private file's OCR pages are kept between worker slices, for the worker only.
-- Disposable fixture.
-- run.sh's chain: file_manager_resume_slices' chain, then 20261129210000_file_manager_ocr_pages, all migrations as a
-- non-superuser. Spec: docs/specs/2026-11-29-ingest-worker-file-contract.md.
-- Without the migration: public.user_file_ocr_pages does not exist (check 1 fails first).
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAIL %', label; end if; raise notice 'PASS %', label; end$$;

insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000b');
insert into public.user_files (id, user_id, name, storage_path, mime_type, size_bytes, upload_status) values
  ('bbbbbbbb-0000-0000-0000-000000000901', '00000000-0000-0000-0000-00000000000b', 'long.pdf',
   '00000000-0000-0000-0000-00000000000b/f/long.pdf', 'application/pdf', 5000000, 'uploaded');

-- 1. The worker saves pages and reads them back in order; saving a page again replaces it.
set local role service_role;
insert into public.user_file_ocr_pages (file_id, page_number, raw) values
  ('bbbbbbbb-0000-0000-0000-000000000901', 2, '{"text":"two"}'),
  ('bbbbbbbb-0000-0000-0000-000000000901', 1, '{"text":"one"}');
insert into public.user_file_ocr_pages (file_id, page_number, raw) values
  ('bbbbbbbb-0000-0000-0000-000000000901', 2, '{"text":"two again"}')
  on conflict (file_id, page_number) do update set raw = excluded.raw;
select pg_temp.ok((select array_agg(raw->>'text' order by page_number) = array['one','two again']
                   from public.user_file_ocr_pages where file_id = 'bbbbbbbb-0000-0000-0000-000000000901'),
  '1 the worker saves and reads a file''s pages, and a page saved again is replaced');
reset role;

-- 2. A signed-in user (even the file's owner) and anon cannot read or write them.
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-0000-0000-00000000000b"}', true);
set local role authenticated;
do $$ begin
  perform 1 from public.user_file_ocr_pages;
  raise exception 'FAIL 2a the owner read the OCR pages';
exception when insufficient_privilege then raise notice 'PASS 2a the owner cannot read the OCR pages';
end $$;
do $$ begin
  insert into public.user_file_ocr_pages (file_id, page_number, raw) values ('bbbbbbbb-0000-0000-0000-000000000901', 3, '{}');
  raise exception 'FAIL 2b the owner wrote an OCR page';
exception when insufficient_privilege then raise notice 'PASS 2b the owner cannot write an OCR page';
end $$;
reset role;
select pg_temp.ok(not has_table_privilege('anon', 'public.user_file_ocr_pages', 'select'), '2c anon cannot read them');

-- 3. A page number below 1 is refused.
set local role service_role;
do $$ begin
  insert into public.user_file_ocr_pages (file_id, page_number, raw) values ('bbbbbbbb-0000-0000-0000-000000000901', 0, '{}');
  raise exception 'FAIL 3 page 0 was stored';
exception when check_violation then raise notice 'PASS 3 page 0 is refused';
end $$;
reset role;

-- 4. A file's pages go with the file.
delete from public.user_files where id = 'bbbbbbbb-0000-0000-0000-000000000901';
select pg_temp.ok((select count(*) = 0 from public.user_file_ocr_pages), '4 deleting the file deletes its OCR pages');
rollback;
