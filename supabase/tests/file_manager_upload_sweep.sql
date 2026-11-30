-- F436: abandoned uploads are swept, behind the file_upload_sweep switch.
-- Disposable fixture.
-- run.sh's chain: file_manager_page_holds' chain, then 20261130100000_file_manager_upload_sweep, all migrations as a
-- non-superuser.
-- Without the migration: user_file_sweep_candidates does not exist (check 1 fails first).
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAIL %', label; end if; raise notice 'PASS %', label; end$$;

insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000a');
-- Old pending (swept), new pending (kept: under 24 hours), old uploaded (kept: completed).
insert into public.user_files (id, user_id, name, storage_path, mime_type, size_bytes, upload_status, created_at) values
  ('aaaaaaaa-0000-0000-0000-000000000a01', '00000000-0000-0000-0000-00000000000a', 'old.pdf',
   '00000000-0000-0000-0000-00000000000a/a01/old.pdf', 'application/pdf', 1000, 'pending_upload', now() - interval '3 days'),
  ('aaaaaaaa-0000-0000-0000-000000000a02', '00000000-0000-0000-0000-00000000000a', 'new.pdf',
   '00000000-0000-0000-0000-00000000000a/a02/new.pdf', 'application/pdf', 1000, 'pending_upload', now() - interval '3 hours'),
  ('aaaaaaaa-0000-0000-0000-000000000a03', '00000000-0000-0000-0000-00000000000a', 'done.pdf',
   '00000000-0000-0000-0000-00000000000a/a03/done.pdf', 'application/pdf', 1000, 'uploaded', now() - interval '3 days');

-- 1. With the switch absent, the sweep finds nothing and forgets nothing.
set local role service_role;
select pg_temp.ok((select count(*) from public.user_file_sweep_candidates(24, 100)) = 0, '1a no switch: no candidates');
select pg_temp.ok(public.user_file_sweep_forget(array['aaaaaaaa-0000-0000-0000-000000000a01']::uuid[]) = 0, '1b no switch: nothing forgotten');
reset role;
select pg_temp.ok((select count(*) from public.user_files) = 3, '1c all three rows remain');

-- 2. Switched on: only the old pending row is a candidate, with its storage path.
insert into public.app_flags (key, value) values ('file_upload_sweep', 'true'::jsonb);
set local role service_role;
select pg_temp.ok((select array_agg(storage_path) from public.user_file_sweep_candidates(24, 100))
  = array['00000000-0000-0000-0000-00000000000a/a01/old.pdf'], '2a only the old pending upload is a candidate');

-- 3. Forget removes only old pending rows, whatever ids are passed.
select pg_temp.ok(public.user_file_sweep_forget(array['aaaaaaaa-0000-0000-0000-000000000a01', 'aaaaaaaa-0000-0000-0000-000000000a02',
  'aaaaaaaa-0000-0000-0000-000000000a03']::uuid[]) = 1, '3a one row forgotten');
reset role;
select pg_temp.ok((select array_agg(name order by name) from public.user_files) = array['done.pdf', 'new.pdf'],
  '3b the new pending row and the uploaded row remain');

-- 4. Arguments are bounded.
set local role service_role;
do $$ begin perform * from public.user_file_sweep_candidates(1, 100); raise exception 'FAIL 4a';
exception when sqlstate '22023' then raise notice 'PASS 4a an age under 24 hours is refused'; end $$;
do $$ begin perform * from public.user_file_sweep_candidates(24, 501); raise exception 'FAIL 4b';
exception when sqlstate '22023' then raise notice 'PASS 4b more than 500 is refused'; end $$;
reset role;

-- 5. Only service_role may call them.
select pg_temp.ok(not has_function_privilege('authenticated', 'public.user_file_sweep_candidates(integer, integer)', 'execute')
  and not has_function_privilege('anon', 'public.user_file_sweep_candidates(integer, integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.user_file_sweep_forget(uuid[])', 'execute')
  and not has_function_privilege('anon', 'public.user_file_sweep_forget(uuid[])', 'execute')
  and has_function_privilege('service_role', 'public.user_file_sweep_forget(uuid[])', 'execute'),
  '5 only service_role may sweep');

rollback;
