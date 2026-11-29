-- F451: a private file's OCR pages are kept between worker slices.
--
-- Before: ingest-worker reads a PDF one page at a time and pauses after about 100 seconds (F434 resumes it at once).
-- The pages it had read were kept only in the worker's memory, and each slice is a separate run, so a resumed job
-- started the file again from page 1: a PDF longer than one slice never finished, and with F434 (a pause adds no
-- attempt) it would have been read and paid for again and again.
--
-- After: public.user_file_ocr_pages holds each page the worker has read (the worker's own checkpoint record, as the
-- corpus keeps document_ocr_pages). Only service_role reaches it; RLS is on with no policy, so signed-in users and
-- anon see nothing. A file's pages go with the file (on delete cascade), and they are kept after indexing so a
-- re-index does not pay for OCR again.
--
-- DOWN (only to undo a fault this change caused): drop table public.user_file_ocr_pages; then the worker's page reads
-- fail and its jobs fail with nothing charged, so turn the file_indexing_billing flag off first.
--
-- APPLY on NTER: by the route used for F410 to F434 (the connector's SQL as postgres, one transaction), with the history
-- row inserted by hand under 20261129210000 (never `supabase db push`, F283).

create table if not exists public.user_file_ocr_pages (
  file_id     uuid not null references public.user_files (id) on delete cascade,
  page_number integer not null check (page_number >= 1),
  raw         jsonb not null,
  created_at  timestamptz not null default now(),
  primary key (file_id, page_number)
);

alter table public.user_file_ocr_pages enable row level security;
revoke all on table public.user_file_ocr_pages from public, anon, authenticated;
grant select, insert, update, delete on table public.user_file_ocr_pages to service_role;

-- Self-check: the migration raises, and so undoes everything, unless the end state is as stated.
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.user_file_ocr_pages'::regclass) then
    raise exception 'F451 self-check: row level security must be on for user_file_ocr_pages';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'user_file_ocr_pages') then
    raise exception 'F451 self-check: user_file_ocr_pages must have no policy';
  end if;
  if has_table_privilege('authenticated', 'public.user_file_ocr_pages', 'select')
     or has_table_privilege('anon', 'public.user_file_ocr_pages', 'select')
     or not has_table_privilege('service_role', 'public.user_file_ocr_pages', 'insert') then
    raise exception 'F451 self-check: user_file_ocr_pages must be service_role only';
  end if;
end $$;
