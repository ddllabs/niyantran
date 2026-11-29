-- F414: an upload is completed by the server with the stored object's real size, and a signed-in user cannot write a
-- file's size, status or index fields directly. Disposable fixture.
-- run.sh's chain: file_manager_write_grants' chain (F411 schema, F412 grants, the credit stand-ins, F413, F429), then
-- 20261129140000_file_manager_upload_integrity, all migrations as a non-superuser.
-- Spec: docs/specs/2026-11-29-file-manager-upload-integrity.md.
-- Without the migration: completion marks an upload done with no stored object (check 2 fails first), keeps the stated
-- size, and A can insert a file row or set its size directly.
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAIL %', label; end if; raise notice 'PASS %', label; end$$;

-- Records a statement's SQLSTATE (or 'ok'), so a check can name the expected refusal.
create function pg_temp.outcome(q text) returns text language plpgsql as $$
begin
  execute q;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end$$;
grant execute on function pg_temp.outcome(text) to authenticated, anon;

insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');
-- user_storage_quota_bytes reads the plan from public.user_profiles, which this chain does not create: a stand-in with
-- the two columns it reads gives A the default (free) quota.
create table if not exists public.user_profiles (user_id uuid primary key, plan text);
insert into public.user_profiles (user_id, plan) values ('00000000-0000-0000-0000-00000000000a', 'free');
insert into storage.buckets (id, name) values ('user-files', 'user-files') on conflict (id) do nothing;
-- B has one uploaded file, written the way the definer functions write it.
insert into public.user_files (id, user_id, name, storage_path, mime_type, size_bytes, upload_status) values
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 'b.pdf',
   '00000000-0000-0000-0000-00000000000b/b1/b.pdf', 'application/pdf', 10, 'pending_upload');

create temp table r (k text primary key, v text);
grant all on r to authenticated;

select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-0000-0000-00000000000a"}', true);
set local role authenticated;

-- 1. Prepare states 100 bytes.
insert into r select 'f1', public.user_file_prepare_upload('a.pdf', 100, 'application/pdf') ->> 'file_id';
insert into r select 'p1', storage_path from public.user_files where id = (select v::uuid from r where k = 'f1');
select pg_temp.ok((select upload_status = 'pending_upload' and size_bytes = 100 from public.user_files
                   where id = (select v::uuid from r where k = 'f1')), '1 prepare reserves the stated size, pending');

-- 2. Completion with nothing stored is refused.
insert into r select 'c2', pg_temp.outcome(format('select public.user_file_complete_upload(%L)', (select v from r where k = 'f1')));
select pg_temp.ok((select v like 'P0002 object_missing%' from r where k = 'c2'),
  '2 completion with no stored object is refused (object_missing)');

-- 3. The stored object is 5,000,000 bytes; completion records that, not the stated 100.
reset role;
insert into storage.objects (bucket_id, name, owner, metadata)
  values ('user-files', (select v from r where k = 'p1'), '00000000-0000-0000-0000-00000000000a', '{"size": 5000000}');
set local role authenticated;
select pg_temp.ok((select (public.user_file_complete_upload((select v::uuid from r where k = 'f1'), repeat('a', 64)) ->> 'size_bytes')::bigint = 5000000),
  '3a completion returns the stored size');
select pg_temp.ok((select upload_status = 'uploaded' and size_bytes = 5000000 from public.user_files
                   where id = (select v::uuid from r where k = 'f1')), '3b the file is uploaded with its real size');
select pg_temp.ok((select (public.user_file_complete_upload((select v::uuid from r where k = 'f1')) ->> 'status') = 'uploaded'),
  '3c a second completion returns the file unchanged');

-- 4. An object over 50 MB is refused.
insert into r select 'f4', public.user_file_prepare_upload('big.pdf', 100, 'application/pdf') ->> 'file_id';
reset role;
insert into storage.objects (bucket_id, name, owner, metadata)
  select 'user-files', storage_path, user_id, '{"size": 52428801}' from public.user_files where id = (select v::uuid from r where k = 'f4');
set local role authenticated;
insert into r select 'c4', pg_temp.outcome(format('select public.user_file_complete_upload(%L)', (select v from r where k = 'f4')));
select pg_temp.ok((select v like '22023 file_too_large%' from r where k = 'c4'), '4 an object over 50 MB is refused (file_too_large)');

-- 5. An object that would pass the quota with its real size is refused, though its stated size fitted.
insert into r select 'q', public.user_storage_quota_bytes('00000000-0000-0000-0000-00000000000a')::text;
reset role;
-- A's other uploaded files fill the quota to 1,000 bytes below it (written as the definer functions would).
-- A row holds at most 50 MB, so the filler is as many full rows as fit, then the remainder.
with need as (select (select v::bigint from r where k = 'q') - 5000000 - 1000 as b),
     parts as (select g, case when g < b / 52428800 then 52428800 else b % 52428800 end as s
               from need, generate_series(0, (select b / 52428800 from need)) g)
insert into public.user_files (user_id, name, storage_path, mime_type, size_bytes, upload_status)
  select '00000000-0000-0000-0000-00000000000a', 'filler' || g, '00000000-0000-0000-0000-00000000000a/fill/' || g,
         'application/pdf', s, 'uploaded'
  from parts where s > 0;
select pg_temp.ok((select sum(size_bytes) = (select v::bigint from r where k = 'q') - 1000 from public.user_files
                   where user_id = '00000000-0000-0000-0000-00000000000a' and upload_status = 'uploaded'),
  '5 setup: A''s uploaded files are 1,000 bytes below the quota');
set local role authenticated;
insert into r select 'f5', public.user_file_prepare_upload('fits.pdf', 500, 'application/pdf') ->> 'file_id';
reset role;
insert into storage.objects (bucket_id, name, owner, metadata)
  select 'user-files', storage_path, user_id, '{"size": 2000}' from public.user_files where id = (select v::uuid from r where k = 'f5');
set local role authenticated;
insert into r select 'c5', pg_temp.outcome(format('select public.user_file_complete_upload(%L)', (select v from r where k = 'f5')));
select pg_temp.ok((select v like '54000 quota_exceeded%' from r where k = 'c5'),
  '5 an object over the quota with its real size is refused (quota_exceeded), though its stated size fitted');

-- 6. Another user's reservation is not found.
insert into r select 'c6', pg_temp.outcome('select public.user_file_complete_upload(''00000000-0000-0000-0000-0000000000b1'')');
select pg_temp.ok((select v like 'P0002 file_not_found%' from r where k = 'c6'), '6 A cannot complete B''s upload');

-- 7. Direct writes of size, status and index fields, and direct inserts, are refused.
insert into r select 'w1', pg_temp.outcome($q$insert into public.user_files (user_id, name, storage_path, mime_type, size_bytes, upload_status)
  values ('00000000-0000-0000-0000-00000000000a', 'x.pdf', '00000000-0000-0000-0000-00000000000a/x/x.pdf', 'application/pdf', 1, 'uploaded')$q$);
insert into r select 'w2', pg_temp.outcome(format('update public.user_files set size_bytes = 1 where id = %L', (select v from r where k = 'f1')));
insert into r select 'w3', pg_temp.outcome(format('update public.user_files set upload_status = ''uploaded'' where id = %L', (select v from r where k = 'f5')));
insert into r select 'w4', pg_temp.outcome(format('update public.user_files set index_status = ''indexed'' where id = %L', (select v from r where k = 'f1')));
select pg_temp.ok((select bool_and(v like '42501%') from r where k in ('w1', 'w2', 'w3', 'w4')),
  '7 A cannot insert a file row, or set size_bytes, upload_status or index_status');

-- 8. What the website edits still works: rename, move to trash, restore, and the index check.
update public.user_files set name = 'renamed.pdf', updated_at = now() where id = (select v::uuid from r where k = 'f1');
update public.user_files set deleted_at = now() where id = (select v::uuid from r where k = 'f1');
select pg_temp.ok((select name = 'renamed.pdf' and deleted_at is not null from public.user_files
                   where id = (select v::uuid from r where k = 'f1')), '8a A renames and trashes its own file');
select public.user_file_restore((select v::uuid from r where k = 'f1'));
select pg_temp.ok((select deleted_at is null from public.user_files where id = (select v::uuid from r where k = 'f1')),
  '8b user_file_restore still restores it');
select pg_temp.ok((select (public.user_file_verify_index_validity((select v::uuid from r where k = 'f1')) ->> 'ok')::boolean),
  '8c user_file_verify_index_validity still runs for its owner');
reset role;

-- 9. The three functions run with their owner's rights, and their grants are F412's.
select pg_temp.ok((select bool_and(prosecdef) from pg_proc where pronamespace = 'public'::regnamespace
  and proname in ('user_file_prepare_upload', 'user_file_complete_upload', 'user_file_verify_index_validity')),
  '9a prepare, complete and verify are SECURITY DEFINER');
select pg_temp.ok(not has_function_privilege('anon', 'public.user_file_complete_upload(uuid, text)', 'execute')
  and has_function_privilege('authenticated', 'public.user_file_complete_upload(uuid, text)', 'execute'),
  '9b complete: authenticated yes, anon no');
rollback;
