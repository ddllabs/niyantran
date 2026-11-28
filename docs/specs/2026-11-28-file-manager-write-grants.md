# File manager: signed-in users read, but do not write, jobs and chunks (F426)

> **Status: Living (2026-11-28).** Found and specified on 2026-11-28; not yet merged or applied to NTER. The record is
> F426 in `docs/plans/open-work.md`.

## Current state (read on NTER on 2026-11-28, read-only)

- `authenticated` holds SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER on all four file-manager tables:
  - `user_files`;
  - `user_folders`;
  - `user_file_jobs`;
  - `user_file_chunks`.

  These come from F411's capture of NTER, and F412 narrowed only `anon`.
- Each table's one policy for `authenticated` covers every command on the user's own rows.
- `authenticated` holds SELECT, UPDATE and USAGE on `user_file_jobs_id_seq`.
- `user_file_claim` takes any `queued` job, or a running one whose lease has lapsed. It doesn't look at the
  `file_indexing_billing` flag or at a hold.
- Since 2026-11-28, `ingest-worker` v21 runs the user-file step and calls `user_file_claim` on each idle run.
- NTER has 0 rows in `user_file_jobs` and 0 in `user_file_chunks`.

## Problem

Through the API (PostgREST), a signed-in user can insert a `queued` row into `user_file_jobs` for one of their own
files. The worker would then claim it and pay for OCR and embeddings, with no hold and no charge. This bypasses both
`user_file_enqueue_indexing`'s billing-flag gate and its hold.

The same user can also:
- rewrite a job's status, attempts or charge fields;
- write chunks and embeddings for their own files.

TRUNCATE isn't reachable through the API, but it ignores row-level security, so no client role should hold it.

## Why the change is safe

- **Every function that writes jobs or chunks is SECURITY DEFINER:**
  - `user_file_enqueue_indexing`;
  - `user_file_job_cancel`;
  - `user_file_job_retry`;
  - `user_file_claim`;
  - `user_file_advance`;
  - `user_file_settle_credits`.
- **`ingest-worker` writes chunks as `service_role`.**
- **The website only reads the two tables:** `fileManagerService.js` reads `user_file_jobs` for the jobs drawer, and
  `SourceReader.jsx` reads `user_file_chunks`.
- **Deleting a file still removes its rows:** jobs and chunks go through the foreign keys' ON DELETE CASCADE, which runs
  as the table owner.

## Outcome

`supabase/migrations/20261128180000_file_manager_write_grants.sql` does three things.

**`user_file_jobs` and `user_file_chunks`:** `authenticated` keeps SELECT only.

**The job sequence:** `authenticated` loses all its privileges on it.

**`user_files` and `user_folders`:** `authenticated` loses TRUNCATE, REFERENCES and TRIGGER.
- SELECT, INSERT, UPDATE and DELETE stay, because the website writes these rows directly today.
- That a client can write a file's size and upload status itself remains part of F414.

`service_role`, `postgres` and `anon` are unchanged. Its self-check raises, and so undoes everything, if the end state
is not as stated.

## Acceptance evidence

`supabase/tests/file_manager_write_grants.sql`, on `file_manager_credit_fixes`' chain plus the migration.

As a signed-in user A, these are refused with 42501:
- inserting a queued job for A's own file;
- updating or deleting a job;
- using the job sequence;
- inserting or deleting a chunk;
- TRUNCATE on all four tables.

These still work:
- A reads its own job, and not B's;
- A reads the chunk table;
- A renames a file and creates a folder;
- deleting A's file removes its job through the cascade;
- `service_role` still writes jobs and chunks.

**Vacuity:** without the migration the fixture fails at check 1a. A inserts the queued job.

**Full chain:** `user_files_full_chain_check` now builds through this migration, and all eight `user_files_*` fixtures
pass on it.
- Two fixtures wrote chunks or jobs as the signed-in user in their setup. Those writes now run as `service_role`,
  standing in for the worker and the definer functions:
  - `user_files_ingestion_rag`: one job;
  - `user_files_isolation`: nine chunk and job writes.
- One isolation check, "User A cannot UPDATE User B chunks", now also accepts a 42501 refusal as "untouched". Before the
  write grants it matched no rows; after them, the update is refused.
- No other assertion changed, and both fixtures print as many checks as before.

## Scope

- The migration, the fixture and its `run.sh` chain entry.
- The full-chain change in `run.sh`.
- The setup steps in `user_files_ingestion_rag.sql` and `user_files_isolation.sql`.
- This spec.
- F426, plus a note under F414, in `docs/plans/open-work.md`.

## Exclusions and follow-ups

- **`user_files` written directly by the client (F414).**
  - The website inserts `user_files` rows itself as a fallback, with a size it states.
  - It marks uploads complete with a direct update.
  - `user_file_complete_upload` doesn't check that the storage object exists or what size it is.
  - So the storage quota counts what the client says. Closing that means moving those writes behind functions and
    narrowing UPDATE to the columns the website edits: name, folder and trash.
- **`user_file_claim` doesn't check the billing flag.** With this change only the definer functions create jobs, and
  `user_file_enqueue_indexing` checks the flag. A check in `user_file_claim` as well would be a second guard.
- **Applying.** On NTER, with the developer's yes, by the route used for F410, F412 and F413, with the history row under
  `20261128180000`.
  - Before: a read-only check that `user_file_jobs` and `user_file_chunks` are still empty, or a list of what is there.
