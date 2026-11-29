# File manager: stored objects only for a pending upload (F414, remaining part)

> **Status: Living (2026-11-29).** Approved by the developer on 2026-11-29 (item 5 of the open-work list).
> Merged in PR #272 (`5660e137`) and applied to NTER on 2026-11-29 (history row `20261129190000`).

## Current state (read in the repository on 2026-11-29)

- **The bucket policies check only the folder.** The `user-files` insert and update policies on `storage.objects`
  require only that the object sits in the user's own folder (`<uid>/...`).
- **So a signed-in user can:**
  - store objects with no file row, which take bucket space the quota never counts (the quota counts
    `user_files.size_bytes`, F414);
  - replace an uploaded file's object after `user_file_complete_upload` recorded its size.

## Outcome

### `supabase/migrations/20261129190000_file_manager_storage_pending_row.sql`

- **Insert** also requires a `user_files` row of the user's:
  - whose `storage_path` is the object's name;
  - whose `upload_status` is `pending_upload`;
  - that is not in the trash.
- **Update**, an upsert onto an existing object, applies the same check to the new row. An uploaded file's object can
  no longer be replaced.
- **Select and delete are unchanged.**
- **The website's flow is unchanged.** `user_file_prepare_upload` creates the pending row before the client asks for
  a signed upload URL, which Storage grants only when the insert policy passes.

## Acceptance evidence

### `supabase/tests/file_manager_storage_pending_row.sql`

It runs on `file_manager_hold_for_job_life`'s chain plus this migration. Checks:
1. An object with no file row is refused (42501).
2. The object for a pending row is accepted.
3. A pending upload's object can be replaced.
4. Once completed, the object cannot be replaced (42501).
5. User A cannot store at B's pending path.
6. A trashed pending row admits no object.
7. A still reads and deletes its object.

**Vacuity:** without the migration, check 1 fails.

### The full chain

`user_files_full_chain_check` now builds through this migration, and the eight `user_files_*` fixtures pass on it.
`user_files_isolation` stored B's already-uploaded object as B. It is seeding, so it is now written as `service_role`,
as F414 did for that fixture's other seeding. No assertion changed.

## Exclusions and follow-ups

- **Applying.** On NTER, by the route used for F410 to F415, history row `20261129190000`, only with the developer's
  go-ahead.
  - Before applying, run a read-only list of `user-files` objects with no file row, for a decision.
  - This change removes none.
- **Abandoned uploads.** An abandoned pending upload still leaves its object in the bucket. Prepare's quota stops
  counting a pending row after two hours. A sweep that removes such objects is a separate item.
