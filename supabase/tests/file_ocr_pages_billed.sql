-- F553: a file's stored OCR pages are marked billed by the settlement that charged for them, so a re-index or a retry
-- is not charged for them again. Disposable fixture.
-- run.sh's chain: user_file_pages' chain (the whole file-manager chain and F552), the seed
-- bootstrap_file_ocr_pages_billed_seed.sql (rows for the backfill to meet), then 20261204120000_file_ocr_pages_billed,
-- all migrations as a non-superuser. Without the migration: user_file_ocr_pages has no billed_at (check 1a fails first).
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAIL %', label; end if; raise notice 'PASS %', label; end$$;

-- 1. Backfill: pages of a file with no active job are billed; a running job's pages are not.
select pg_temp.ok((select bool_and(billed_at is not null) from public.user_file_ocr_pages
                    where file_id = 'aaaaaaaa-0000-0000-0000-000000000553'),
  '1a the pages of a file whose job ended are marked billed');
select pg_temp.ok((select bool_and(billed_at is null) from public.user_file_ocr_pages
                    where file_id = 'bbbbbbbb-0000-0000-0000-000000000553'),
  '1b the pages a running job has read are not marked billed');

-- 2. The settlement that charges for b's pages marks them billed, and touches no other file's pages.
insert into public.credit_holds (user_id, turn_key, credits, inr_per_credit, expires_at, shadow_blocked)
  values ('00000000-0000-0000-0000-000000000553', 'file_job:5532', 80, 0.01, now() + interval '30 minutes', false);
insert into public.user_file_ocr_pages (file_id, page_number, raw) values ('bbbbbbbb-0000-0000-0000-000000000553', 3, '{"text":"b3"}');
update public.user_file_ocr_pages set billed_at = '2026-01-01T00:00:00Z' where file_id = 'aaaaaaaa-0000-0000-0000-000000000553';
set local role service_role;
select pg_temp.ok((public.user_file_settle_credits(5532, 0, 'completed', 3, 10, 0.003) ->> 'credits_settled')::numeric > 0,
  '2a the settlement charges for the job');
reset role;
select pg_temp.ok((select count(*) = 3 and bool_and(billed_at is not null) from public.user_file_ocr_pages
                    where file_id = 'bbbbbbbb-0000-0000-0000-000000000553'),
  '2b all three of b''s pages are marked billed by it');
select pg_temp.ok((select bool_and(billed_at = '2026-01-01T00:00:00Z') from public.user_file_ocr_pages
                    where file_id = 'aaaaaaaa-0000-0000-0000-000000000553'),
  '2c another file''s pages keep their mark');

-- 3. A repeated settlement for the same attempt charges nothing and moves no mark; a page read after a charge stays
-- unbilled until the next one.
update public.user_file_ocr_pages set billed_at = '2026-02-02T00:00:00Z' where file_id = 'bbbbbbbb-0000-0000-0000-000000000553';
insert into public.user_file_ocr_pages (file_id, page_number, raw) values ('bbbbbbbb-0000-0000-0000-000000000553', 4, '{"text":"b4"}');
set local role service_role;
select pg_temp.ok((public.user_file_settle_credits(5532, 0, 'completed', 3, 10, 0.003) ->> 'status') = 'already_settled',
  '3a a repeated settlement returns already_settled');
reset role;
select pg_temp.ok((select billed_at is null from public.user_file_ocr_pages
                    where file_id = 'bbbbbbbb-0000-0000-0000-000000000553' and page_number = 4)
                  and (select bool_and(billed_at = '2026-02-02T00:00:00Z') from public.user_file_ocr_pages
                        where file_id = 'bbbbbbbb-0000-0000-0000-000000000553' and page_number <= 3),
  '3b it marks nothing');

-- 4. Grants and security as before.
select pg_temp.ok(
  has_function_privilege('service_role', 'public.user_file_settle_credits(bigint,bigint,text,integer,integer,numeric)', 'execute')
  and not has_function_privilege('authenticated', 'public.user_file_settle_credits(bigint,bigint,text,integer,integer,numeric)', 'execute')
  and not has_function_privilege('anon', 'public.user_file_settle_credits(bigint,bigint,text,integer,integer,numeric)', 'execute')
  and (select prosecdef from pg_proc where oid = 'public.user_file_settle_credits(bigint,bigint,text,integer,integer,numeric)'::regprocedure)
  and not has_table_privilege('authenticated', 'public.user_file_ocr_pages', 'select'),
  '4 settle stays service_role only and SECURITY DEFINER; the pages stay hidden from readers');
rollback;
