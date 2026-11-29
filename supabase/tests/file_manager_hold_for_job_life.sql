-- F415 part 1: a file job's credit hold lasts the life of the job, and the worker starts only billed, reserved work.
-- Disposable fixture.
-- run.sh's chain: file_manager_upload_integrity's chain, then 20261129180000_file_manager_hold_for_job_life, all
-- migrations as a non-superuser. Spec: docs/specs/2026-11-29-file-manager-hold-for-job-life.md.
-- Without the migration: enqueue holds for 30 minutes (check 1 fails first), claim ignores the flag and the hold,
-- advance leaves the hold to lapse, and user_file_heartbeat does not exist.
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAIL %', label; end if; raise notice 'PASS %', label; end$$;
create function pg_temp.near(t timestamptz, want interval) returns boolean language sql
  as $$ select t between now() + want - interval '1 minute' and now() + want + interval '1 minute' $$;
create function pg_temp.hold(p_job bigint) returns public.credit_holds language sql
  as $$ select * from public.credit_holds where turn_key = 'file_job:' || p_job $$;

insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b'),
  ('00000000-0000-0000-0000-00000000000c');
insert into public.credit_wallets (user_id, balance) values ('00000000-0000-0000-0000-00000000000a', 10000),
  ('00000000-0000-0000-0000-00000000000b', 10000), ('00000000-0000-0000-0000-00000000000c', 10);
insert into public.user_files (id, user_id, name, storage_path, mime_type, size_bytes, upload_status) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'a.pdf',
   '00000000-0000-0000-0000-00000000000a/f/a.pdf', 'application/pdf', 120000, 'uploaded'),
  ('bbbbbbbb-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000b', 'b.pdf',
   '00000000-0000-0000-0000-00000000000b/f/b.pdf', 'application/pdf', 60000, 'uploaded'),
  ('cccccccc-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000c', 'c.pdf',
   '00000000-0000-0000-0000-00000000000c/f/c.pdf', 'application/pdf', 60000, 'uploaded');
create temp table r (k text primary key, v text);
grant all on r to authenticated, service_role;

-- 1. A queued job's hold lasts while it waits: 24 hours, not 30 minutes.
insert into public.app_flags (key, value) values ('file_indexing_billing', 'true'::jsonb);
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-0000-0000-00000000000a"}', true);
set local role authenticated;
insert into r select 'a', public.user_file_enqueue_indexing('aaaaaaaa-0000-0000-0000-000000000001') ->> 'job_id';
reset role;
select pg_temp.ok(pg_temp.near((pg_temp.hold((select v::bigint from r where k = 'a'))).expires_at, interval '24 hours'),
  '1 a queued job''s hold lasts 24 hours');

-- 2. With the billing flag off, the worker is handed nothing, and the job stays queued.
update public.app_flags set value = 'false'::jsonb where key = 'file_indexing_billing';
set local role service_role;
select pg_temp.ok((select count(*) = 0 from public.user_file_claim('w1', 1)), '2a claim returns nothing while the flag is off');
reset role;
select pg_temp.ok((select status = 'queued' from public.user_file_jobs where id = (select v::bigint from r where k = 'a')),
  '2b the job stays queued');
update public.app_flags set value = 'true'::jsonb where key = 'file_indexing_billing';

-- 3. Claimed, the hold follows the lease: it expires 10 minutes after it (300 + 600 seconds).
set local role service_role;
select pg_temp.ok((select count(*) = 1 from public.user_file_claim('w1', 1)), '3a claim takes job a with the flag on');
reset role;
select pg_temp.ok(pg_temp.near((pg_temp.hold((select v::bigint from r where k = 'a'))).expires_at, interval '15 minutes'),
  '3b the claimed job''s hold expires 10 minutes after its lease');

-- 4. Advancing renews the hold with the lease.
update public.credit_holds set expires_at = now() + interval '1 minute' where turn_key = 'file_job:' || (select v from r where k = 'a');
set local role service_role;
select public.user_file_advance((select v::bigint from r where k = 'a'), 'w1', 'ocr', 'running');
reset role;
select pg_temp.ok(pg_temp.near((pg_temp.hold((select v::bigint from r where k = 'a'))).expires_at, interval '15 minutes'),
  '4 advance renews the hold with the lease');

-- 5. The heartbeat renews the lease and the hold for the worker holding the job, and fences out any other.
update public.credit_holds set expires_at = now() + interval '1 minute' where turn_key = 'file_job:' || (select v from r where k = 'a');
update public.user_file_jobs set lease_expires_at = now() + interval '1 minute' where id = (select v::bigint from r where k = 'a');
set local role service_role;
select public.user_file_heartbeat((select v::bigint from r where k = 'a'), 'w1');
do $$ begin
  perform public.user_file_heartbeat((select v::bigint from r where k = 'a'), 'w2');
  raise exception 'FAIL 5c another worker renewed job a';
exception when sqlstate '55P03' then raise notice 'PASS 5c another worker is fenced out';
end $$;
reset role;
select pg_temp.ok(pg_temp.near((select lease_expires_at from public.user_file_jobs where id = (select v::bigint from r where k = 'a')),
  interval '5 minutes'), '5a the heartbeat renews the lease');
select pg_temp.ok(pg_temp.near((pg_temp.hold((select v::bigint from r where k = 'a'))).expires_at, interval '15 minutes'),
  '5b the heartbeat renews the hold');
select pg_temp.ok(not has_function_privilege('authenticated', 'public.user_file_heartbeat(bigint, text)', 'execute')
  and has_function_privilege('service_role', 'public.user_file_heartbeat(bigint, text)', 'execute'),
  '5d the heartbeat is service_role only');
update public.user_file_jobs set status = 'completed', lease_expires_at = now() where id = (select v::bigint from r where k = 'a');

-- 6. A lapsed hold is reserved again when the balance covers it.
insert into public.user_file_jobs (id, file_id, user_id, status, step, credits_hold_paise)
  overriding system value values (602, 'bbbbbbbb-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000b', 'queued', 'ocr', 40);
insert into public.credit_holds (user_id, turn_key, credits, inr_per_credit, expires_at, shadow_blocked)
  values ('00000000-0000-0000-0000-00000000000b', 'file_job:602', 40, 0.01, now() - interval '1 minute', false);
set local role service_role;
select pg_temp.ok((select array_agg(id) = array[602::bigint] from public.user_file_claim('w1', 1)),
  '6a claim takes job 602 though its hold had lapsed');
reset role;
select pg_temp.ok((select settled_at is null and swept_at is null and credits = 40 from pg_temp.hold(602))
  and pg_temp.near((pg_temp.hold(602)).expires_at, interval '15 minutes'),
  '6b its 40 credits are reserved again, following the lease');
update public.user_file_jobs set status = 'completed', lease_expires_at = now() where id = 602;

-- 7. A lapsed hold the balance no longer covers: the job fails, the hold is released, nothing is charged.
insert into public.user_file_jobs (id, file_id, user_id, status, step, credits_hold_paise)
  overriding system value values (703, 'cccccccc-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000c', 'queued', 'ocr', 40);
insert into public.credit_holds (user_id, turn_key, credits, inr_per_credit, expires_at, shadow_blocked)
  values ('00000000-0000-0000-0000-00000000000c', 'file_job:703', 40, 0.01, now() - interval '1 minute', false);
set local role service_role;
select pg_temp.ok((select count(*) = 0 from public.user_file_claim('w1', 1)), '7a claim does not hand job 703 to the worker');
reset role;
select pg_temp.ok((select status = 'failed' and error_message like 'credits_exhausted:%' from public.user_file_jobs where id = 703),
  '7b job 703 fails with credits_exhausted');
select pg_temp.ok((select settled_at is not null from pg_temp.hold(703)), '7c its hold is released');
select pg_temp.ok((select count(*) = 0 from public.credit_ledger where turn_key = 'file_job:703')
  and (select balance = 10 from public.credit_wallets where user_id = '00000000-0000-0000-0000-00000000000c'),
  '7d nothing is charged');
select pg_temp.ok((select index_status = 'indexing_failed' from public.user_files where id = 'cccccccc-0000-0000-0000-000000000001'),
  '7e the file shows the indexing failed');
rollback;
