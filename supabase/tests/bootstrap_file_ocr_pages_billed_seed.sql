-- F553 seed, run before 20261204120000_file_ocr_pages_billed so its backfill meets existing rows (fixture
-- file_ocr_pages_billed). File a was read by a job that completed; file b is being read by a running job, whose two
-- pages are its earlier slices and are not paid for yet.
\set ON_ERROR_STOP on
insert into auth.users (id) values ('00000000-0000-0000-0000-000000000553');
insert into public.credit_wallets (user_id, balance) values ('00000000-0000-0000-0000-000000000553', 100000);
insert into public.user_files (id, user_id, name, storage_path, mime_type, size_bytes, upload_status) values
  ('aaaaaaaa-0000-0000-0000-000000000553', '00000000-0000-0000-0000-000000000553', 'a.pdf',
   '00000000-0000-0000-0000-000000000553/f/a.pdf', 'application/pdf', 120000, 'uploaded'),
  ('bbbbbbbb-0000-0000-0000-000000000553', '00000000-0000-0000-0000-000000000553', 'b.pdf',
   '00000000-0000-0000-0000-000000000553/f/b.pdf', 'application/pdf', 120000, 'uploaded');
insert into public.user_file_jobs (id, file_id, user_id, status, step, attempt_count, credits_hold_paise, claimed_by)
  overriding system value values
  (5531, 'aaaaaaaa-0000-0000-0000-000000000553', '00000000-0000-0000-0000-000000000553', 'completed', 'commit', 1, 80, 'w1'),
  (5532, 'bbbbbbbb-0000-0000-0000-000000000553', '00000000-0000-0000-0000-000000000553', 'running', 'ocr', 1, 80, 'w1');
insert into public.user_file_ocr_pages (file_id, page_number, raw) values
  ('aaaaaaaa-0000-0000-0000-000000000553', 1, '{"text":"a1"}'), ('aaaaaaaa-0000-0000-0000-000000000553', 2, '{"text":"a2"}'),
  ('bbbbbbbb-0000-0000-0000-000000000553', 1, '{"text":"b1"}'), ('bbbbbbbb-0000-0000-0000-000000000553', 2, '{"text":"b2"}');
