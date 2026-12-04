# F553: a re-index or a retry charges only for OCR pages not yet paid for

> **Status: Historical (dated 2026-12-04).** The record of the F553 fix. Its open-work entry is F553 in
> `docs/plans/open-work.md`.

## Current state

A private PDF is read by Mistral OCR one page at a time. Each page read is kept in `public.user_file_ocr_pages` (F451), and
the rows stay after indexing, so a re-index of the same file, or a retry after a failed attempt, reuses them and makes no
OCR call. `ingest-worker` (`user-file-step.ts`) then prices every stored page into the cost it settles
(`ocrCostUsd(storedPages.length)`), and `user_file_settle_credits` charges that cost.

## Problem

The reader pays again for pages that were read once and already charged for:

- a re-index of a fully read file is charged for every page's OCR again, although no page is read;
- a retry is charged again for the pages an earlier attempt read and was charged for (each attempt settles, F413);
- the same holds when the embedding call or the commit fails on such a job.

Shown by execution: the worker tests in `ingest-worker/user-file-step_test.ts` named `F553 …` fail on the old worker
(a re-index of a stored 3-page file settled `p_ocr_pages` 3 and its OCR cost).

## Outcome

A page's OCR is charged once. A re-index or a retry is charged only for the pages it reads and for its embeddings.

## Design

- `user_file_ocr_pages.billed_at` (migration `20261204120000_file_ocr_pages_billed`): when a settlement charged for the
  page; null until then.
- `user_file_settle_credits` sets `billed_at` on the file's unbilled pages in the same transaction as the charge, so the
  mark cannot be lost between a charge and a later job, and a repeated settlement (`already_settled`) marks nothing. The
  function's body is otherwise the one from `20261127100000` (hash-identical on NTER on 2026-12-04); its signature,
  `SECURITY DEFINER`, `search_path` and grants are unchanged.
- Backfill: pages stored before the migration are marked billed when no job for their file is queued or running. Every
  ended job settled for the pages it read. On NTER on 2026-12-04: two files (3 and 120 pages), read by jobs 4 and 6,
  both completed and charged (114 and 4,569 credits); no job active.
- `ingest-worker`: `getOcrPages` reads `billed_at` and marks such a page `billed`; the step prices only the pages
  not billed (`p_ocr_pages` and `p_actual_cost_usd`) at every settlement; `saveOcrPages` never stores `billed` in the
  page record.

Pages read by earlier slices of the same job are not yet billed, so they are still charged when the job settles.

## Acceptance evidence

- Worker: six `F553` tests (five fail on the old worker; the sixth, earlier slices still charged, passes on both by
  design) and the full Deno suite.
- SQL: fixture `file_ocr_pages_billed` (backfill; a charge marks the file's pages and no other file's; a repeated
  settlement marks nothing; grants and security unchanged), with its vacuity check.
- NTER after apply: the column exists, the function body carries the mark, the two files' 123 pages are billed.

## Scope and exclusions

In scope: the migration, `ingest-worker`'s pricing of stored pages, tests. Not in scope: re-indexing existing files
(F552 step 6, a separate decision), embedding charges (a re-index embeds again and is charged for that, as it should
be), and the library's corpus pipeline.

## Rollout

Apply the migration, then deploy `ingest-worker` (it reads `billed_at`, so it must not run before the column exists).
Until the worker is deployed, the old worker prices every stored page as before.
