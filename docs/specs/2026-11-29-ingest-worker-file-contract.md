# Private-file indexing works end to end: the worker fits main's schema (F451), holds cover a PDF's pages (F452), and only readable files are uploaded (F453)

> **Status: Living (2026-11-29).** Found by the staged indexing test on NTER on 2026-11-29, which the developer
> asked for with "turn indexing on". F452 and F453 added the same day at the developer's request ("Fix the open issues
> first"; "If something can't be indexed, OCR'd, and embedded, there is no point in allowing the upload"). Not yet
> merged or applied.

## Current state (found by execution on NTER, 2026-11-29)

The file-indexing path of `ingest-worker` came with the contributor's branch (F419). It was written against the
branch's own schema, which main did not adopt (main kept F410 to F415). It had never run: indexing was off.

**The test.** Three files were uploaded through the website's own calls as the test account, and indexing was turned
on: a 3-page PDF, a `.docx` and a 120-page PDF.

**The result.** All three jobs failed within a minute with `Unsupported file format for indexing: undefined`. Nothing
was charged: each hold was released and no ledger row was written. The flag was turned off again.

Reading the adapter (`supabase/functions/ingest-worker/index.ts`, `supabaseUserFileDb`) against NTER found five
mismatches:

1. **No file details on a claimed job.** `user_file_claim` returns `SETOF user_file_jobs`. The step reads
   `file_name`, `storage_path` and `file_sha256` from the job, so the format check failed, and the download would have
   failed after it.
2. **Unknown chunk columns.** `commitChunks` writes `page_number`, `char_from`, `char_to`, `extract_hash` and
   `metadata`, which `user_file_chunks` does not have, so PostgREST refuses the insert.
3. **A missing settle argument.** `user_file_settle_credits` requires `p_actual_cost_paise` (it has no default). Five of
   the step's eleven settle calls leave it out, among them the final settle of a completed job, so they are refused.
4. **OCR pages kept only in memory.** The step's OCR pages lived only in the worker's memory (`inMemoryOcrPages`), and
   each slice is a separate run. A resumed PDF started again at page 1, so a file longer than one slice (about 100
   seconds) never finished. Since F434 a pause adds no attempt, so it would have been read, and paid for, over and over.
5. **`page_count` means two things.** While a job runs, `user_files.page_count` is "pages read so far": each pause
   records it. The step stops reading at `job.page_count`, so passing it through would end a resumed job at its first
   pause.

## Outcome

### `ingest-worker`'s adapter (`index.ts`)

- **`claim`** reads each claimed job's file from `user_files` and adds:
  - `file_name`, `storage_path`, `mime_type`, `file_sha256` and `file_size_bytes`;
  - `page_count: null`, so OCR reads to the document's end.
- **`commitChunks`** sends only the columns `user_file_chunks` has. `page_start` is at least 1, and `page_end` is at
  least `page_start`.
- **`settleCredits`** always sends `p_actual_cost_paise`, 0 unless given. The USD cost takes precedence in the function
  whenever it is given.
- **`getOcrPages` / `saveOcrPages`** keep pages in `user_file_ocr_pages`. A save sends only pages not yet written in
  this run: the step passes the whole list after every page.

### Migration `20261129210000_file_manager_ocr_pages.sql`

- **`public.user_file_ocr_pages`** has the columns `file_id`, `page_number` (at least 1), `raw` and `created_at`.
  - Its primary key is `(file_id, page_number)`.
  - A file's pages are deleted with the file (`on delete cascade`).
- **Access.** RLS is on with no policy, and only `service_role` has grants.
- **Retention.** Pages are kept after indexing, so a re-index does not pay for OCR again.

### F452: the hold covers a PDF's real pages (migration `20261129230000_file_manager_page_holds.sql`)

- **Before:** for a PDF whose page count is unknown, enqueue holds `ceil(size / 60000)` pages at 40 credits a page. The
  120-page test PDF (98 KB) was held at 80 credits against about 4,600 of OCR; settle charges in full.
- **`user_file_jobs.total_pages`** (new) and **`user_file_reserve_pages(job, worker, pages)`** (new, `service_role` only).
  For the worker holding the job it records the pages and, when 40 credits a page is more than the hold, raises the hold
  to that if the balance (less the user's other open holds, as `user_file_claim` counts it) covers it. If it does not,
  the job fails with `credits_exhausted` before any OCR, the hold is released and nothing is charged (a later settle of
  that attempt reports `already_settled`). A hold already large enough is left alone.
- **The worker** counts the PDF's pages (`pdfPages.ts`, `npm:pdf-lib@1.17.1`: the file is downloaded once, on the first
  slice) and calls it before the first OCR call. The claimed job's `page_count` is `total_pages`, so OCR stops at the
  last page. A count that cannot be made, or a database without the function (`PGRST202`), leaves the job as before.

### F453: only files the worker can read are uploaded (migration `20261129220000_file_manager_indexable_uploads.sql`)

- **Before:** no limit anywhere: the bucket's `allowed_mime_types` is empty, `user_file_prepare_upload` took any name
  and stored the type the browser declared, and the website accepted any file. NTER holds one `.html` file.
- **`user_file_prepare_upload`** refuses any extension other than pdf, docx, xlsx, xls, xlsm, csv, txt and md (the
  worker's formats; the website's `INDEXABLE_EXTENSIONS`) with SQLSTATE 22023 `unsupported_file_type: ...`, and stores
  the canonical MIME type for the extension. It stays `SECURITY DEFINER` (F414). Files already stored are unchanged.
- **No bucket MIME list:** since F414 an object can be stored only under a pending row this function made, so this is
  the gate; a bucket list would only check the Content-Type the client sends.
- **The website half** (the picker's accept list and a clear message for refused files) is in PR #276.

### F454: AI Research reads an attached private file (`research-chat/agent.ts`)

- **Before:** under "Attached only" (or "Selection + pins") a turn whose document scope is empty was marked
  `documentUnavailable`, without counting attached private files. With only a private file attached, the opening search
  was skipped and every `search_documents` call answered `NO_INDEXED_SOURCE`, so `match_user_files` was never called.
  Found in the staged test: the answer said "Nothing was retrieved this turn" for an indexed file.
- **After:** a confined turn with an attached private file is searchable; the search is confined to the private files
  (`scope: 'private'` in `index.ts`, unchanged). A confined turn with neither still searches nothing.

## Acceptance evidence

- **`supabase/tests/file_manager_ocr_pages.sql`** checks that:
  - the worker saves pages and reads them back, and a page saved again is replaced;
  - the owner cannot read or write them, and neither can anon;
  - page 0 is refused;
  - deleting the file deletes its pages.

  Vacuity: without the migration, check 1 fails. The eight `user_files_*` fixtures pass on the full chain through
  `20261129210000`.
- **`userFileDb_test.ts`** has five new tests:
  - claim adds the file's details and no page count;
  - a claim with no job reads no file;
  - chunks carry only the table's columns;
  - settle always sends `p_actual_cost_paise`;
  - OCR pages are read back in order, and only new pages are saved.

  Against main's adapter, the four that check behaviour fail. The fifth checks what must not happen.
- **The whole suite.** All 2,064 Deno tests pass, and `deno check` is clean for `ingest-worker/index.ts`.
- **The staged test after the apply and the deploy:**
  - the three files index;
  - the 120-page PDF pauses and resumes without starting again;
  - each job is charged once, at the reported cost;
  - a question about a file is answered with a citation.

- **F452 / F453 fixtures:** `file_manager_page_holds.sql` (120 pages raise the hold to 4,800 credits; a smaller count
  leaves it; a balance of 500 fails the job before OCR with the hold released and the balance untouched, and a later
  settle charges nothing; fencing and grants) and `file_manager_indexable_uploads.sql` (the eight types are accepted
  with canonical types; png, html, no extension, zip, pptx and doc are refused and nothing is stored; still
  `SECURITY DEFINER`). Each fails without its migration. All file-manager and `user_files_*` fixtures pass through
  `20261129230000`.
- **F452 Deno tests:** the step counts and reserves before the first OCR call and reads exactly the counted pages; a
  refused reservation reads and settles nothing; a known or resumed count is not counted again; the adapter's
  `reservePages` and `total_pages`; `pdfPages_test.ts` (7 pages with and without object streams, null for non-PDF and for
  a failed fetch). The four behaviour tests fail against the F451 code. All 2,072 Deno tests pass.

## Exclusions

- **The estimate shown before indexing.** The website's pop-up and enqueue's first hold still guess from the size; the
  worker corrects the hold before any cost (F452). Showing the real page count in the pop-up is a later improvement.
- **Applying and deploying.** Applying to NTER and deploying `ingest-worker` need the developer's go-ahead. The deploy
  is done from the developer's machine.
