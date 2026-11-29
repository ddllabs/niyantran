-- F434: a long file is indexed over several worker slices without spending its attempts or waiting out its lease.
-- Disposable fixture.
-- run.sh's chain: file_manager_storage_pending_row's chain, then 20261129200000_file_manager_resume_slices, all
-- migrations as a non-superuser. Spec: docs/specs/2026-11-29-file-manager-resume-slices.md.
-- Without the migration: user_file_checkpoint does not exist (check 1 fails first); a paused job waits for its lease
-- and each slice counts as an attempt, so after three slices it is never claimed again.
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAIL %', label; end if; raise notice 'PASS %', label; end$$;
create function pg_temp.job() returns public.user_file_jobs language sql as $$ select * from public.user_file_jobs where id = 801 $$;

insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000a');
insert into public.credit_wallets (user_id, balance) values ('00000000-0000-0000-0000-00000000000a', 10000);
insert into public.app_flags (key, value) values ('file_indexing_billing', 'true'::jsonb);
insert into public.user_files (id, user_id, name, storage_path, mime_type, size_bytes, upload_status) values
  ('aaaaaaaa-0000-0000-0000-000000000801', '00000000-0000-0000-0000-00000000000a', 'long.pdf',
   '00000000-0000-0000-0000-00000000000a/f/long.pdf', 'application/pdf', 5000000, 'uploaded');
-- A queued job with the hold enqueue gives it.
insert into public.user_file_jobs (id, file_id, user_id, status, step, credits_hold_paise)
  overriding system value values (801, 'aaaaaaaa-0000-0000-0000-000000000801', '00000000-0000-0000-0000-00000000000a', 'queued', 'ocr', 3360);
insert into public.credit_holds (user_id, turn_key, credits, inr_per_credit, expires_at, shadow_blocked)
  values ('00000000-0000-0000-0000-00000000000a', 'file_job:801', 3360, 0.01, now() + interval '24 hours', false);

set local role service_role;
select pg_temp.ok((select array_agg(id) = array[801::bigint] from public.user_file_claim('w1', 1)), '0 the first slice claims job 801');
reset role;
select pg_temp.ok((pg_temp.job()).attempt_count = 1, '0b that is attempt 1');

-- 1. A checkpoint releases the lease at once and marks the job paused; the job stays running and its hold is renewed.
set local role service_role;
select public.user_file_checkpoint(801, 'w1', 'ocr', 20);
reset role;
select pg_temp.ok((select status = 'running' and checkpointed and lease_expires_at <= now() from pg_temp.job()),
  '1a a checkpoint releases the lease and marks the job paused, still running');
select pg_temp.ok((select expires_at > now() + interval '14 minutes' from public.credit_holds where turn_key = 'file_job:801'),
  '1b the credit hold is renewed');
select pg_temp.ok((select page_count = 20 and index_status = 'indexing_extracting' from public.user_files
                   where id = 'aaaaaaaa-0000-0000-0000-000000000801'), '1c the file shows its progress');

-- 2. Four more slices: each is claimed straight away and none counts as an attempt (before, the third slice was the last).
do $$
declare
  i int;
  got bigint;
begin
  for i in 1..4 loop
    execute 'set local role service_role';
    select id into got from public.user_file_claim('w1', 1);
    if got is distinct from 801 then raise exception 'FAIL 2 slice % was not claimed', i + 1; end if;
    perform public.user_file_checkpoint(801, 'w1', 'ocr', 20 + 20 * i);
    execute 'reset role';
  end loop;
end $$;
select pg_temp.ok((pg_temp.job()).attempt_count = 1, '2 five slices later the job is still on attempt 1');

-- 3. A paused job is claimed even when its attempts are used up; the claim clears the mark.
update public.user_file_jobs set attempt_count = 3 where id = 801;
set local role service_role;
select pg_temp.ok((select array_agg(id) = array[801::bigint] from public.user_file_claim('w2', 1)),
  '3a a paused job with its attempts used up is still resumed');
reset role;
select pg_temp.ok((select attempt_count = 3 and not checkpointed and claimed_by = 'w2' from pg_temp.job()),
  '3b resuming adds no attempt and clears the mark');

-- 4. A crash (the lease lapses with no checkpoint) still counts as an attempt.
update public.user_file_jobs set attempt_count = 1, lease_expires_at = now() - interval '1 second' where id = 801;
set local role service_role;
select pg_temp.ok((select array_agg(id) = array[801::bigint] from public.user_file_claim('w3', 1)), '4a a crashed job is taken back');
reset role;
select pg_temp.ok((pg_temp.job()).attempt_count = 2, '4b and that counts as attempt 2');

-- 5. Only the worker holding the job can pause it; and only the worker may call it.
set local role service_role;
do $$ begin
  perform public.user_file_checkpoint(801, 'w1', 'ocr', 1);
  raise exception 'FAIL 5a another worker checkpointed job 801';
exception when sqlstate '55P03' then raise notice 'PASS 5a another worker is fenced out';
end $$;
reset role;
select pg_temp.ok(not has_function_privilege('authenticated', 'public.user_file_checkpoint(bigint, text, text, integer)', 'execute')
  and has_function_privilege('service_role', 'public.user_file_checkpoint(bigint, text, text, integer)', 'execute'),
  '5b user_file_checkpoint is service_role only');

-- 6. A job that crashed with its attempts used up is not taken back (unchanged).
update public.user_file_jobs set attempt_count = 3, checkpointed = false, lease_expires_at = now() - interval '1 second' where id = 801;
set local role service_role;
select pg_temp.ok((select count(*) = 0 from public.user_file_claim('w4', 1)), '6 a crashed job with no attempts left is not claimed');
reset role;
rollback;
