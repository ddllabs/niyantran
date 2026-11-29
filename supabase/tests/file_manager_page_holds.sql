-- F452: a PDF's indexing hold is raised to its real page count before any OCR is paid for.
-- Disposable fixture.
-- run.sh's chain: file_manager_indexable_uploads' chain, then 20261129230000_file_manager_page_holds, all migrations as
-- a non-superuser. Spec: docs/specs/2026-11-29-ingest-worker-file-contract.md.
-- Without the migration: user_file_reserve_pages does not exist (check 1 fails first).
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAIL %', label; end if; raise notice 'PASS %', label; end$$;
create function pg_temp.job(i bigint) returns public.user_file_jobs language sql as $$ select * from public.user_file_jobs where id = i $$;
create function pg_temp.hold(i bigint) returns public.credit_holds language sql as $$ select * from public.credit_holds where turn_key = 'file_job:' || i $$;

insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000c');
-- A can pay for 120 pages (4,800 credits); C has 500 credits.
insert into public.credit_wallets (user_id, balance) values ('00000000-0000-0000-0000-00000000000a', 10000),
  ('00000000-0000-0000-0000-00000000000c', 500);
insert into public.app_flags (key, value) values ('file_indexing_billing', 'true'::jsonb);
insert into public.user_files (id, user_id, name, storage_path, mime_type, size_bytes, upload_status, index_status) values
  ('aaaaaaaa-0000-0000-0000-000000000901', '00000000-0000-0000-0000-00000000000a', 'long.pdf',
   '00000000-0000-0000-0000-00000000000a/f/long.pdf', 'application/pdf', 98000, 'uploaded', 'indexing_queued'),
  ('cccccccc-0000-0000-0000-000000000903', '00000000-0000-0000-0000-00000000000c', 'long.pdf',
   '00000000-0000-0000-0000-00000000000c/f/long.pdf', 'application/pdf', 98000, 'uploaded', 'indexing_queued');
-- Two queued jobs held at enqueue's size guess (2 pages, 80 credits), running for worker w1.
insert into public.user_file_jobs (id, file_id, user_id, status, step, credits_hold_paise, claimed_by, attempt_count, lease_expires_at)
  overriding system value values
  (901, 'aaaaaaaa-0000-0000-0000-000000000901', '00000000-0000-0000-0000-00000000000a', 'running', 'ocr', 80, 'w1', 1, now() + interval '5 minutes'),
  (903, 'cccccccc-0000-0000-0000-000000000903', '00000000-0000-0000-0000-00000000000c', 'running', 'ocr', 80, 'w1', 1, now() + interval '5 minutes');
insert into public.credit_holds (user_id, turn_key, credits, inr_per_credit, expires_at, shadow_blocked) values
  ('00000000-0000-0000-0000-00000000000a', 'file_job:901', 80, 0.01, now() + interval '15 minutes', false),
  ('00000000-0000-0000-0000-00000000000c', 'file_job:903', 80, 0.01, now() + interval '15 minutes', false);

-- 1. 120 pages: the hold is raised to 4,800 credits and the job records its pages.
set local role service_role;
select pg_temp.ok((public.user_file_reserve_pages(901, 'w1', 120) ->> 'ok')::boolean, '1a the worker reserves 120 pages');
reset role;
select pg_temp.ok((pg_temp.hold(901)).credits = 4800 and (pg_temp.job(901)).credits_hold_paise = 4800
  and (pg_temp.job(901)).total_pages = 120 and (pg_temp.job(901)).status = 'running',
  '1b the hold is 40 credits a page and the job keeps running');

-- 2. A smaller count does not lower a hold already large enough.
set local role service_role;
select pg_temp.ok((public.user_file_reserve_pages(901, 'w1', 10) ->> 'credits_hold')::bigint = 4800, '2 a hold large enough is left as it is');
reset role;

-- 3. When the balance does not cover the pages, the job fails before any OCR, the hold is released, nothing is charged.
set local role service_role;
select pg_temp.ok(not (public.user_file_reserve_pages(903, 'w1', 120) ->> 'ok')::boolean, '3a C cannot cover 120 pages');
reset role;
select pg_temp.ok((pg_temp.job(903)).status = 'failed' and (pg_temp.job(903)).error_message like 'credits_exhausted%'
  and (pg_temp.hold(903)).settled_at is not null
  and (select index_status = 'indexing_failed' and index_error = 'credits_exhausted' from public.user_files where id = 'cccccccc-0000-0000-0000-000000000903')
  and (select balance = 500 from public.credit_wallets where user_id = '00000000-0000-0000-0000-00000000000c'),
  '3b the job fails with credits_exhausted, its hold is released and the balance is untouched');
-- A later settle of that attempt charges nothing.
set local role service_role;
select pg_temp.ok((public.user_file_settle_credits(903, 0, 'failed') ->> 'status') = 'already_settled', '3c a later settle charges nothing');
reset role;

-- 4. Only the worker holding the job, only service_role, and a page count of at least 1.
set local role service_role;
do $$ begin
  perform public.user_file_reserve_pages(901, 'w2', 5);
  raise exception 'FAIL 4a another worker reserved pages';
exception when sqlstate '55P03' then raise notice 'PASS 4a another worker is fenced out';
end $$;
do $$ begin
  perform public.user_file_reserve_pages(901, 'w1', 0);
  raise exception 'FAIL 4b zero pages accepted';
exception when sqlstate '22023' then raise notice 'PASS 4b zero pages are refused';
end $$;
reset role;
select pg_temp.ok(not has_function_privilege('authenticated', 'public.user_file_reserve_pages(bigint, text, integer)', 'execute'),
  '4c user_file_reserve_pages is service_role only');
rollback;
