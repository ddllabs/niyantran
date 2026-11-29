-- F414 (remaining part): a signed-in user stores an object in user-files only for their own file row waiting for its
-- upload, and cannot replace an uploaded file's object. Disposable fixture.
-- run.sh's chain: file_manager_hold_for_job_life's chain, then 20261129190000_file_manager_storage_pending_row, all
-- migrations as a non-superuser. Spec: docs/specs/2026-11-29-file-manager-storage-pending-row.md.
-- Without the migration: an object with no file row is stored (check 1 fails first), and an uploaded file's object can
-- be replaced.
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAIL %', label; end if; raise notice 'PASS %', label; end$$;
create function pg_temp.outcome(q text) returns text language plpgsql as $$
begin
  execute q;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end$$;
grant execute on function pg_temp.outcome(text) to authenticated;

insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');
-- user_storage_quota_bytes reads the plan from public.user_profiles, which this chain does not create.
create table if not exists public.user_profiles (user_id uuid primary key, plan text);
insert into public.user_profiles (user_id, plan) values ('00000000-0000-0000-0000-00000000000a', 'free');
insert into storage.buckets (id, name) values ('user-files', 'user-files') on conflict (id) do nothing;
-- B has a pending upload of its own.
insert into public.user_files (id, user_id, name, storage_path, mime_type, size_bytes, upload_status) values
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 'b.pdf',
   '00000000-0000-0000-0000-00000000000b/b1/b.pdf', 'application/pdf', 10, 'pending_upload');
create temp table r (k text primary key, v text);
grant all on r to authenticated;

select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-0000-0000-00000000000a"}', true);
set local role authenticated;

-- 1. An object in A's own folder with no file row is refused.
insert into r select 'c1', pg_temp.outcome($q$insert into storage.objects (bucket_id, name, owner, metadata)
  values ('user-files', '00000000-0000-0000-0000-00000000000a/stray/x.bin', '00000000-0000-0000-0000-00000000000a', '{"size": 40000000}')$q$);
select pg_temp.ok((select v like '42501%' from r where k = 'c1'), '1 an object with no file row is refused (42501)');

-- 2. After prepare, the object for that pending row is accepted.
insert into r select 'f2', public.user_file_prepare_upload('a.pdf', 100, 'application/pdf') ->> 'file_id';
insert into r select 'p2', storage_path from public.user_files where id = (select v::uuid from r where k = 'f2');
insert into r select 'c2', pg_temp.outcome(format($q$insert into storage.objects (bucket_id, name, owner, metadata)
  values ('user-files', %L, '00000000-0000-0000-0000-00000000000a', '{"size": 100}')$q$, (select v from r where k = 'p2')));
select pg_temp.ok((select v = 'ok' from r where k = 'c2'), '2 the object for a pending file row is accepted');

-- 3. While still pending, the client may replace it (an upsert of the same upload).
insert into r select 'c3', pg_temp.outcome(format($q$update storage.objects set metadata = '{"size": 120}' where name = %L$q$,
  (select v from r where k = 'p2')));
select pg_temp.ok((select v = 'ok' from r where k = 'c3'), '3 a pending upload''s object can be replaced');

-- 4. Once completed, the uploaded file's object can no longer be replaced.
select public.user_file_complete_upload((select v::uuid from r where k = 'f2'));
insert into r select 'c4', pg_temp.outcome(format($q$update storage.objects set metadata = '{"size": 52000000}' where name = %L$q$,
  (select v from r where k = 'p2')));
select pg_temp.ok((select v like '42501%' from r where k = 'c4'), '4 an uploaded file''s object cannot be replaced (42501)');

-- 5. B's pending path is still another user's folder.
insert into r select 'c5', pg_temp.outcome($q$insert into storage.objects (bucket_id, name, owner, metadata)
  values ('user-files', '00000000-0000-0000-0000-00000000000b/b1/b.pdf', '00000000-0000-0000-0000-00000000000a', '{"size": 10}')$q$);
select pg_temp.ok((select v like '42501%' from r where k = 'c5'), '5 A cannot store an object at B''s pending path');

-- 6. A trashed pending row admits no object.
insert into r select 'f6', public.user_file_prepare_upload('t.pdf', 100, 'application/pdf') ->> 'file_id';
update public.user_files set deleted_at = now() where id = (select v::uuid from r where k = 'f6');
insert into r select 'c6', pg_temp.outcome(format($q$insert into storage.objects (bucket_id, name, owner, metadata)
  values ('user-files', %L, '00000000-0000-0000-0000-00000000000a', '{"size": 100}')$q$,
  (select storage_path from public.user_files where id = (select v::uuid from r where k = 'f6'))));
select pg_temp.ok((select v like '42501%' from r where k = 'c6'), '6 a trashed file row admits no object');

-- 7. A can still read and delete its own object.
select pg_temp.ok((select count(*) = 1 from storage.objects where name = (select v from r where k = 'p2')), '7a A reads its object');
delete from storage.objects where name = (select v from r where k = 'p2');
reset role;
select pg_temp.ok((select count(*) = 0 from storage.objects where name = (select v from r where k = 'p2')), '7b A deletes its object');
rollback;
