-- F440: the file manager stores only files the indexing worker can read.
-- Disposable fixture.
-- run.sh's chain: file_manager_ocr_pages' chain, then 20261129220000_file_manager_indexable_uploads, all migrations as
-- a non-superuser. Spec: docs/specs/2026-11-29-ingest-worker-file-contract.md.
-- Without the migration: prepare accepts photo.png (check 2 fails first; check 1 passes either way).
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAIL %', label; end if; raise notice 'PASS %', label; end$$;
create function pg_temp.outcome(sql text) returns text language plpgsql as $$begin
  execute sql; return 'ok';
exception when others then return sqlstate || ' ' || sqlerrm;
end$$;
grant execute on function pg_temp.outcome(text) to authenticated;

insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000a');
create table if not exists public.user_profiles (user_id uuid primary key, plan text);
insert into public.user_profiles (user_id, plan) values ('00000000-0000-0000-0000-00000000000a', 'free');

create temp table r (k text primary key, v text);
grant all on r to authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-0000-0000-00000000000a"}', true);
set local role authenticated;

-- 1. Every type the worker reads is accepted, whatever the case of the extension, with its canonical MIME type.
insert into r select 'n' || n, public.user_file_prepare_upload(n, 10, 'application/octet-stream') ->> 'file_id'
  from unnest(array['a.pdf','B.DOCX','c.xlsx','d.xls','e.xlsm','f.csv','g.txt','h.md']) n;
select pg_temp.ok((select count(*) = 8 from public.user_files where user_id = '00000000-0000-0000-0000-00000000000a'),
  '1a the eight readable types are accepted');
select pg_temp.ok((select mime_type = 'application/pdf' from public.user_files where name = 'a.pdf')
  and (select mime_type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' from public.user_files where name = 'B.DOCX')
  and (select mime_type = 'text/markdown' from public.user_files where name = 'h.md'),
  '1b the stored type is the canonical one for the extension, not the declared one');

-- 2. Anything else is refused with unsupported_file_type, and nothing is stored.
insert into r select 'x' || n, pg_temp.outcome(format('select public.user_file_prepare_upload(%L, 10, %L)', n, 'application/pdf'))
  from unnest(array['photo.png','page.html','notes','archive.pdf.zip','slides.pptx','old.doc']) n;
select pg_temp.ok((select bool_and(v like '22023 unsupported_file_type%') from r where k like 'x%'),
  '2a an image, a web page, a name without extension, a zip, slides and an old .doc are refused');
select pg_temp.ok((select count(*) = 8 from public.user_files where user_id = '00000000-0000-0000-0000-00000000000a'),
  '2b no row was stored for them');
reset role;

-- 3. The function stays security definer, and anon still cannot call it.
select pg_temp.ok((select prosecdef from pg_proc where oid = 'public.user_file_prepare_upload(text, bigint, text, uuid)'::regprocedure)
  and not has_function_privilege('anon', 'public.user_file_prepare_upload(text, bigint, text, uuid)', 'execute'),
  '3 still security definer, and not for anon');
rollback;
