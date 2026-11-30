# Plan: fact-check session that runs until the user stops it (F480)

> **Status: Historical (2026-12-01).** Executed; the release record is in the Done archive under F480. Spec: [2026-12-01-fact-check-open-ended-session](../specs/2026-12-01-fact-check-open-ended-session.md).
> Branch `task/f480-factcheck-open-ended`, PR #294.

## Tasks

The interface in the spec is fixed, so tasks 1 and 2 run at the same time in separate worktrees with disjoint scopes.

1. **Server.** Write scope: one new migration `supabase/migrations/20261201090000_factcheck_open_ended.sql`, one new
   fixture `supabase/tests/factcheck_open_ended.sql` with its entry in `supabase/tests/run.sh`, and
   `supabase/functions/factcheck/` (start, touch, transcribe, their tests and the test kit).
   Verify: the fixture on the disposable database, with the vacuity run; `deno test -A --config
   supabase/functions/deno.json supabase/functions`.
2. **Panel.** Write scope: `src/lib/factcheck/` and `src/shell/factcheck/` with their tests.
   Verify: focused Vitest files, `npm run lint`, `npm test`, `npm run build`.
3. **Integration and review** (supervisor). Merge both into the branch; an independent review of the SQL and the
   money path; all checks again on the combined branch.
4. **Release** (each step on the developer's go): apply the migration to NTER by `psql` with its history row; deploy
   `factcheck` from the merge commit; merge the pull request. Then a real session by a signed-in person on Chrome on a
   computer: start Until I stop, let it pass one extension, stop, and read the charge.

## Rollback

- Frontend: revert the merge. Function: redeploy `factcheck` from the commit before the merge.
- Database: the migration's header carries the statements that restore the previous `factcheck_start` and
  `factcheck_touch`. The new column stays; nothing reads it once the functions are restored.
