# File manager: the stored object's real size, and no client writes of size or status (F414)

> **Status: Living (2026-11-29).** Approved by the developer on 2026-11-28 (the F414 decision in
> `docs/plans/open-work.md`); not yet merged or applied to NTER.

## Current state (read in the repository on 2026-11-29)

- **`user_file_prepare_upload`** reserves quota with the size the client states, and inserts the row.
- **`user_file_complete_upload`** marks the upload `uploaded` without looking at the stored object. Both functions are
  SECURITY INVOKER.
- **`authenticated` holds INSERT and UPDATE on `user_files`** (F429 left both). A signed-in user can therefore insert a
  row with any size through the API, or set `size_bytes`, `upload_status` or the index fields of their own rows.
- **The website bypasses refusals by design:**
  - `prepareUpload` in `src/fileManager/fileManagerService.js` falls back to a direct insert with the stated size when
    prepare returns any error, `quota_exceeded` and `file_too_large` included.
  - `completeUpload` falls back to a direct "uploaded" update.
- **`cleanupPendingUpload`** deletes the pending row but leaves the uploaded object in the bucket.

## Problem

The storage quota (`user_storage_used_bytes`, F410) and the indexing hold (F413) count `size_bytes`, which the client
controls. A client can state 1 byte, upload 50 MB, and be counted for 1 byte. The website's own fallback also lets
through an upload that the server refused for quota.

## Outcome

### `supabase/migrations/20261129140000_file_manager_upload_integrity.sql`

**`user_file_complete_upload` becomes SECURITY DEFINER.** Under the user's advisory lock, the same one prepare takes,
it:
- requires the file to be the caller's (`file_not_found`) and pending (`upload_not_pending`);
- reads the stored object in the `user-files` bucket;
- refuses an object that is missing (`object_missing`), over 50 MB (`file_too_large`), or would pass the quota with its
  real size (`quota_exceeded`);
- records the real size.

A second call on an uploaded file returns it unchanged.

**`user_file_prepare_upload` and `user_file_verify_index_validity` become SECURITY DEFINER.** Their bodies are
unchanged; both act only on the caller's (`auth.uid()`) rows.

**`authenticated` loses INSERT on `user_files`, and UPDATE except on these columns:**
- `name`;
- `folder_id`;
- `deleted_at`;
- `deleted_by_folder_id`;
- `updated_at`;
- `artifact_meta`.

These are the columns the website and `user_file_restore` / `user_folder_soft_delete` edit. SELECT and DELETE stay, and
`user_folders` is unchanged.

**Self-check:** the migration raises, and so undoes everything, unless the end state is as stated.

### The website, in the same pull request

- `prepareUpload` and `completeUpload` throw the server's error, with its code, and no longer write `user_files`
  themselves.
- `normalizeFileManagerError` names `object_missing` and `upload_not_pending`.
- `cleanupPendingUpload(fileId, storagePath)` also removes the uploaded object, so a completion refused over quota
  leaves nothing in the bucket. `useFileManager` passes the path.

## Acceptance evidence

### `supabase/tests/file_manager_upload_integrity.sql`

It runs on `file_manager_write_grants`' chain plus this migration. As a signed-in user A:
- Prepare states 100 bytes.
- Completing with nothing stored is refused with `object_missing`.
- With a 5,000,000-byte object stored, completion records 5,000,000, and a second call returns it unchanged.
- An object over 50 MB is refused with `file_too_large`.
- An object that fits its stated size but passes the quota with its real size is refused with `quota_exceeded`.
- A cannot complete B's reservation.
- These are refused with 42501:
  - a direct insert;
  - setting `size_bytes`;
  - setting `upload_status`;
  - setting `index_status`.
- These still work:
  - renaming;
  - trashing;
  - `user_file_restore`;
  - `user_file_verify_index_validity`.
- The three functions are SECURITY DEFINER, and `user_file_complete_upload`'s grants are F412's.

**Vacuity:** without the migration the fixture fails at check 2, because an upload with nothing stored is marked
done.

### The full chain

`user_files_full_chain_check` now builds through this migration, and the eight `user_files_*` fixtures pass on it.
Their changes, with no other assertion changed:
- **Five fixtures complete uploads without a stored object.** Each now inserts the object the client uploads first,
  sized as stated:
  - `ingestion_rag`;
  - `isolation`;
  - `lifecycle`;
  - `quota_complete`;
  - `reliability`.
- **`priority3_storage_api`** set `upload_status` directly to fake a completion. It now calls
  `user_file_complete_upload`.
- **`ingestion_rag`** set `index_status` as the user. It now does so inside its existing `service_role` step, which
  stands in for `user_file_enqueue_indexing`.
- **`isolation`:**
  - Its seeding inserts and its two tamper updates (`page_count`, `index_status`) run as `service_role`.
  - Two of its checks are of the composite foreign key and the storage-path check constraint. They expect 23503 and
    23514, so they insert as `service_role`; a signed-in user now gets 42501 first.

### The website

Four tests in `src/fileManager/authSecurity.test.js` each fail against the old service and pass against the new:
- an unauthenticated prepare is refused by the server, with no direct write;
- a prepare refused over quota is passed on and never inserted directly;
- a refused completion is passed on and never marked uploaded directly;
- clean-up removes the stored object as well as the row.

The first of these replaces a test that expected the old fallback's "Authentication required" message.

## Scope

- The migration, the new fixture and its `run.sh` chain entry.
- The full-chain change.
- The fixture changes listed above.
- `fileManagerService.js`, `useFileManager.js` and `authSecurity.test.js`.
- This spec.
- F414 in `docs/plans/open-work.md`.

## Exclusions and follow-ups

- **Unregistered objects.** The storage insert policy lets a signed-in user upload into their own folder without a
  matching row. Such objects are not counted toward the quota, but they take bucket space. Tying uploads to a pending
  row is a storage-policy change, recorded under F414 as what remains.
- **Applying.** On NTER, by the route used for F410, F412, F413 and F429, with the history row under `20261129140000`.
  - Before applying: a read-only check that every uploaded file's `size_bytes` matches its stored object, with the
    mismatches listed for a decision.
  - Order: either works. The new website calls only the two functions, so it works against the old database too; the
    old website's fallbacks fail closed once the grants are narrowed. The usual order holds: merge, then apply.
