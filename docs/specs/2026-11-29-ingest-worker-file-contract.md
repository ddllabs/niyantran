# ingest-worker: the private-file path fits main's schema (F438)

> **Status: Living (2026-11-29).** Found by the staged indexing test on NTER on 2026-11-29, which the developer
> asked for with "turn indexing on". Not yet merged or applied.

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

## Exclusions

- **The hold estimate.** It is still based on size for a PDF whose page count is unknown (`ceil(size / 60000)` pages).
  A text PDF is small, so its hold is far below the real cost: the 120-page test PDF was held at 80 credits. Settle
  charges in full. This is recorded as a follow-up, F439.
- **Applying and deploying.** Applying to NTER and deploying `ingest-worker` need the developer's go-ahead. The deploy
  is done from the developer's machine.
