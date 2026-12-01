# Plan: admin Insights (F485)

> **Status: Living.** Spec: [2026-12-01-admin-insights](../specs/2026-12-01-admin-insights.md). Branch
> `task/f485-admin-insights`; one worktree per build task, created by the supervisor.

## Tasks

The spec's Interface section (5) and the shapes in sections 2 and 3 are fixed, so tasks A, B and C run at the same time
with disjoint write scopes. None edits another's files; a needed change to the interface stops the task and goes to the
supervisor.

**A. Database** (Opus). Write scope: `supabase/migrations/20261201150000_admin_insights.sql` (new),
`supabase/tests/admin_insights.sql` (new), and its entry in `supabase/tests/run.sh`.
- The four `admin_insights_*` functions and the partial index of spec section 2, with grants, the period and source rules,
  and a header carrying Before/After, the cost note, the release order and the down statements.
- The chain: `billing_purchases`' chain (user profiles, `model_call_logs`, `private.billing_orders`), then
  `20260928100100_analytics_events.sql`, then the new migration as a non-superuser; the vacuity check drops the last.
- The fixture covers every SQL line of spec section 6, with rows seeded at fixed offsets from `now()`.
- Verify (both Docker containers started first): `./supabase/tests/run.sh admin_insights` passes and reports its
  vacuity run failing as required; then the whole `npm run test:sql`; `npm test` and the Deno suite, as AGENTS.md asks
  for any change under `supabase/`.

**B. Server and capture** (Sonnet). Write scope: `server/analyticsApi.mjs`, `src/lib/analyticsApi.test.js`,
`src/lib/pageKey.js` and `src/lib/pageKey.test.js` (new), `src/lib/productAnalytics.js` and its test,
`src/lib/siteHead.js` and `src/lib/siteHead.analytics.test.js`, `src/lib/legalPolicies.js` and its test.
- `pageKey`, `isPageKey`, `landingProps` (spec 1 and 5); `trackPageView` with the landing flag and first touch;
  `sendPageView` sending ours always (not on `/admin`) and Google's when on, from one call; the page_view prop check in
  `recordEvent`; the two admin routes with the RPC stubbed in tests; the policy sentence.
- Verify: `npx vitest run src/lib/pageKey.test.js src/lib/productAnalytics.test.js src/lib/siteHead.analytics.test.js
  src/lib/analyticsApi.test.js src/lib/legalPolicies.test.js`; `npm run lint`; `npm test`; `npm run build`;
  `node -e "import('./api/router.js').then(() => console.log('router import ok'))"`.

**C. Admin page** (Sonnet). Write scope: `src/admin/InsightsPage.jsx` and `src/admin/insights.js` (new), the `NAV` entry
and render line in `src/admin/AdminApp.jsx`, `src/admin/admin.css`, and new tests `src/admin/insights.test.js` and
`src/admin/insightsPage.test.jsx`.
- The store of spec section 5 (fetch mocked in tests) and the page of section 4, built against the JSON shapes of
  sections 2 and 3. No chart library; bars reuse `.adm-bar`.
- Verify: `npx vitest run src/admin/insights.test.js src/admin/insightsPage.test.jsx`; `npm run lint`; `npm test`;
  `npm run build`.

**D. Supervisor.**
1. Combine A, B and C on the branch; check each changed path against its task's scope.
2. Independent review of the SQL (attribution, period edges, grants, cost) and of the capture (nothing personal leaves
   the browser; counts agree with Google's trigger).
3. On the combined branch: `npm ci`, `npm run lint`, `npm test`, `deno test -A --config supabase/functions/deno.json
   supabase/functions`, `npm run test:sql`, `npm run build`, the router import. Then the page in the dev server with the
   API stubbed or a local database: the three sub-tabs, the period switch, the refresh stopping in a hidden tab.
4. Release, each step on the developer's go: apply the migration to NTER in one transaction through the Supabase
   connector's SQL with its history row; one PR with the change and the tracker record; merge after CI. Then the check in
   the spec's "Release and rollback".

## Rollback

Revert the merge. Then, on NTER, the down statements in the migration's header (four `drop function`, one `drop index`).
Stored page views stay and age out with the 180-day purge.
