# File manager: a long file indexes over many worker slices (F434)

> **Status: Living (2026-11-29).** Approved by the developer on 2026-11-29 ("go ahead with these fixes"). Merged in PR
> #273 (`6e3884d5`) and applied to NTER on 2026-11-29 (history row `20261129200000`);
> `ingest-worker` v23 was deployed from that commit the same day. The checkpoint path has not run on NTER yet.

## Current state (read in the repository on 2026-11-29)

- **Each run is time-boxed.** `ingest-worker` gives a file job about 100 seconds per run (`INGEST.budgetMs`).
- **A paused slice holds the lease.** A slice that runs out of time saves its OCR pages and calls
  `user_file_advance(..., 'running')`, which sets a fresh 300-second lease.
- **Resuming costs a wait and an attempt.** The next slice waits for that lease to lapse, and `user_file_claim` then
  takes the job as a new attempt (`attempt_count + 1`).
- **So long files stall.** A job allows 3 attempts. After its third slice the job stays `running` and is never claimed
  again: its file stays "indexing" and its credits are never settled. At Mistral OCR's pace this likely affects PDFs
  of roughly 60 to 120 pages or more.

## Outcome

### `supabase/migrations/20261129200000_file_manager_resume_slices.sql`

- **`user_file_jobs.checkpointed`** (new, default false) marks a job paused at a slice's end.
- **`user_file_checkpoint(job, worker, step, page_count)`** (new, `service_role` only). For the worker holding the job,
  it:
  - records the step as `user_file_advance` does, which also renews the credit hold (F415);
  - releases the lease at once;
  - marks the job checkpointed.

  Another worker is refused with `fenced_out`. The job stays `running`, so the user's Cancel still refuses it: a
  started job runs to the end and is billed (F413).
- **`user_file_claim`** takes a checkpointed job like any job whose lease lapsed:
  - it adds no attempt, even when the count has reached `max_attempts`;
  - it clears the mark;
  - a crash (a lease lapsing with no checkpoint) still adds an attempt.

  Otherwise it is F415's function unchanged.

### `ingest-worker`

- **Checkpoint first.** A slice pause calls `user_file_checkpoint`.
- **Fallback for an older database.** If the database does not have the function yet (PostgREST `PGRST202`), the
  worker pauses the old way, so the apply and the deploy can go in either order.

## Acceptance evidence

### `supabase/tests/file_manager_resume_slices.sql`

It runs on `file_manager_storage_pending_row`'s chain plus this migration. Checks:
1. A checkpoint:
   - releases the lease;
   - marks the job;
   - keeps it running;
   - renews the hold;
   - records the file's progress.
2. Five slices later the job is still on attempt 1. Before the fix, the third slice was its last.
3. A paused job with its attempts used up is still resumed, and resuming clears the mark.
4. A crash still counts as an attempt.
5. Another worker is fenced out, and the function is `service_role` only.
6. A crashed job with no attempts left is not claimed. This is unchanged.

**Vacuity:** without the migration, check 1 fails, because the function is missing.

### The full chain

`user_files_full_chain_check` builds through this migration, and the eight `user_files_*` fixtures pass on it.

### Deno tests

- `user-file-step_test.ts`: a slice pause uses `checkpoint`, not `advance`, when the database offers it.
- `userFileDb_test.ts`:
  - `checkpoint` calls `user_file_checkpoint`;
  - it falls back to `advance` (running) only on `PGRST202`;
  - any other error is reported.
- Both fail against main's worker.
- All 2,059 Deno tests pass.

## Exclusions

- **Applying to NTER** needs the developer's go-ahead.
- **Deploying `ingest-worker`** is the developer's, from main after this merges. F415's worker is already live as v22.
