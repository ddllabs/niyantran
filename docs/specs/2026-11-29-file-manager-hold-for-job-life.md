# File manager: a job's credit hold lasts the life of the job, and charges use the reported cost (F415 part 1)

> **Status: Living (2026-11-29).** Approved by the developer on 2026-11-29 (decisions 1 and 2 in
> `docs/plans/2026-11-29-file-manager-indexing-chat-and-ai-panel.md`). Merged in PR #267 (`ae6bad1c`) on 2026-11-29;
> the migration is in NTER's migration history and `ingest-worker` v22 was deployed from that commit the same day.
> The heartbeat and the reported-cost charge have not run on NTER yet: no file job has run there.

## Current state (read in the repository on 2026-11-29)

- **Enqueue and retry hold too briefly.** `user_file_enqueue_indexing` and `user_file_job_retry` reserve a job's
  estimated credits for a flat 30 minutes, and nothing extends the hold.
- **A job can outlive its hold.** A job can wait longer in the queue (2 run at once, 1 per user), or run longer over
  several worker slices. Once the hold expires, its credits can be spent elsewhere. `user_file_settle_credits` still
  charges the job in full, so the user can go into debt.
- **`user_file_claim` checks neither the billing flag nor a hold.**
- **Embedding charges use a fixed price.** The worker prices embeddings at tokens × US$0.00000002, fixed in
  `_shared/embed.ts`, and ignores any cost OpenRouter reports. OCR is priced per page at Mistral's rate.

## Outcome

### `supabase/migrations/20261129180000_file_manager_hold_for_job_life.sql`

- **Queued holds:** a queued job's hold lasts 24 hours, in enqueue and in retry. Their bodies are otherwise unchanged.
  The 24 hours bounds what an abandoned queue can lock.
- **`user_file_claim`:**
  - It returns nothing while `file_indexing_billing` is off.
  - For each job it takes, the hold must be live.
  - A lapsed or missing hold is reserved again when the user's balance covers it. Otherwise the job fails with
    `credits_exhausted`, its hold is released, the file shows the indexing failed, and nothing is charged.
  - A claimed job's hold then expires 10 minutes after its 300-second lease.
- **`user_file_advance`:** renews the hold with the lease. It is unchanged otherwise.
- **`user_file_heartbeat(job, worker)`** (new, `service_role` only):
  - It renews the lease and the hold.
  - A worker that no longer holds the job is refused with `fenced_out` (55P03).
- **Self-check:** the migration raises unless the end state is as stated.

### `ingest-worker`

- **Heartbeat:** a claimed file job calls `user_file_heartbeat` every 60 seconds while its step runs, and stops when
  the step ends. A refusal is logged as `worker.user_file_heartbeat_failed`.
- **Embedder:** file jobs embed with their own embedder, `reportedCost: true`. Each request is priced at
  OpenRouter's `usage.cost` in US dollars. A reply without a usable cost is priced at the fixed rate and logged as
  `worker.user_file_embed_cost_fallback`.
- **Other callers unchanged:** corpus ingestion and research-chat keep the fixed price.

## Acceptance evidence

### `supabase/tests/file_manager_hold_for_job_life.sql`

It runs on `file_manager_upload_integrity`'s chain plus this migration. Checks:
1. An enqueued job's hold lasts 24 hours.
2. With the flag off, claim returns nothing and the job stays queued.
3. A claimed job's hold expires 10 minutes after its lease.
4. Advance renews the hold.
5. The heartbeat renews the lease and the hold, another worker is fenced out, and the heartbeat is `service_role`
   only.
6. A lapsed hold is reserved again when the balance covers it.
7. A lapsed hold the balance does not cover fails the job with `credits_exhausted`, releases the hold, charges
   nothing, and marks the file's indexing failed.

**Vacuity:** without the migration, check 1 fails.

### The full chain

`user_files_full_chain_check` now builds through this migration, and all eight `user_files_*` fixtures pass on it. Two
of them claimed a job that had neither the billing flag nor a hold, as no real job can since F429:
- `user_files_reliability`;
- `user_files_ingestion_rag`.

Each now inserts the flag and the hold that `user_file_enqueue_indexing` would create. No assertion changed.

### Deno tests

- `_shared/embed_test.ts`:
  - with `reportedCost`, each request is priced at `usage.cost`, falling back to the fixed price when it is absent;
  - without it, the fixed price applies.
- `ingest-worker/handler_test.ts`:
  - a running file job sends heartbeats until its step ends;
  - it uses the file embedder;
  - a fallback is logged.
- Both tests fail against main's code.

## Scope

The migration, its fixture and `run.sh` entry, and the two fixture updates. In `supabase/functions`: `_shared/embed.ts`,
`_shared/userFiles.types.ts`, `ingest-worker/handler.ts` and `ingest-worker/index.ts`, with their tests. This spec and the
tracker.

## Exclusions and follow-ups

- **Applying.** On NTER, by the route used for F410 to F414, with the history row under `20261129180000`, only with
  the developer's go-ahead.
  - The flag stays off.
  - `ingest-worker` is then redeployed by the developer's machine, which the cloud session cannot do.
  - Order: apply, then deploy. The worker tolerates `user_file_heartbeat` being absent, and only logs it.
- **F434 (found while reading the worker, not fixed here).** Each worker slice of a long PDF ends with the job still
  `running`, so:
  - the next slice waits for the 5-minute lease;
  - each slice is claimed as a new attempt;
  - after its third slice the job stays `running` and is never claimed again.
