# F569 — Documents browsing implementation

> **Status: Historical (2026-12-22).**

[Specification](../specs/2026-12-22-documents-collection-browse.md)

1. Add the caller-scoped browse RPC under `supabase/migrations/`. The RPC accepts one existing collection and an optional title and document ID cursor. It returns up to eleven metadata rows ordered by case-insensitive title and ID. Register the SQL fixture in `supabase/tests/run.sh` and check publication, grants, pagination, and all collection scopes on disposable Postgres.
2. Add the grouped browse view in `src/shell/DocumentBrowse.jsx`, wire it into `src/shell/BillDocumentSearch.jsx`, and use the existing source reader and search dialog styles. Verify source actions and request arguments with focused Vitest checks.
3. Check desktop and phone layouts in Chrome with fixture data, including moving between pages, opening stored text and returning to the same page, and submitting a regular search. Run lint, build, Vitest, and the Edge Function suite.

## Local verification

- The browse UI assertion failed before the section list was wired. The final focused Vitest run passed 47 checks across Documents search, the phone panel, and the question handoff and research scope suites.
- The browse and search accuracy SQL fixtures passed on disposable Postgres. Each failed without its corresponding migration. The browse fixture verified all nine collections, publication and sign-in permissions, stable ordering, and cursor boundaries.
- Chrome at 1440 × 900 and 390 × 844 verified all nine sections, per-section pagination, publisher link labels, stored text and focus restoration, retry after a failed request, and ordinary search. The browser used isolated fixture responses.
- Lint, the production build, and 2,223 Edge Function tests passed. All 12,801 Vitest tests across 726 files passed in six single-threaded shards after the forked test run hit a disk-space error.
