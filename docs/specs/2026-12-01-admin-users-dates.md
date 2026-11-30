# Spec: admin Users tab — sign-up and last-active dates, newest first, period presets (F482)

> **Status: Normative.** Asked for by the developer on 2026-12-01.

## Current state (read 2026-12-01)

- The admin Users tab (`UsersPage` in `src/admin/AdminPages.jsx`, store `src/lib/userStore.js`) lists users 100 a page from
  `GET /api/users?page=&q=` (`server/usersApi.mjs`, `listUsers`). The server reads `public.user_profiles` with the secret
  key, oldest sign-up first, and searches name and email (`directoryFilter`). Each row already carries `createdAt`, which
  the table does not show. There is no last-active value anywhere.
- When a user last signed in is `auth.users.last_sign_in_at`, which PostgREST does not expose. Signed-in activity is also
  recorded with a user id in `public.analytics_events` (for example `home_open` at each visit) and
  `public.model_call_logs` (each AI call).

## Outcome

The Users table shows **Signed up** and **Last active** for every user, lists the newest first, and has three presets,
**Last 7 days**, **Last 15 days** and **Last 30 days**, beside **All**.

## Design

- **Last active** is the latest of: the last sign-in, the user's latest analytics event, and the user's latest AI call.
  A user who has never done any of these shows "Never".
- **Order.** Newest first. A control chooses which date orders the list and which date the presets apply to:
  **Signed up** (the default) or **Last active**. Ties break on the user id, so paging is stable.
- **Presets.** **Today** is the current calendar day in India time (added the same day at the developer's request; `days=1`, `p_days = 1`, in a second migration because the first was already applied); the other three are rolling days from now. With a preset chosen, only users whose chosen date falls within that many days are listed, and the total
  is the filtered total. Search still applies.

## Interface (fixed before the build)

- **SQL:** `public.admin_user_directory(p_search text, p_by text, p_days integer, p_limit integer, p_offset integer)
  returns jsonb`, `SECURITY DEFINER`, `search_path = ''`, EXECUTE for `service_role` only (revoked from PUBLIC, anon and
  authenticated). `p_by` is `'signup'` or `'active'`; `p_days` is NULL, 7, 15 or 30; anything else raises 22023. It
  answers `{ "total": n, "users": [ { …the profile columns the API reads today…, "last_sign_in_at", "last_active_at" } ] }`,
  ordered by the chosen date, newest first, NULLs last, then `user_id`. `p_search` matches name and email as
  `directoryFilter` does, with `%`, `_` and `\` in the text taken literally.
- **API:** `GET /api/users?page=&q=&by=signup|active&days=7|15|30`. `by` defaults to `signup`; `days` absent means all.
  A bad `by` or `days` answers 400. Each user gains `lastSignInAt` and `lastActiveAt` (ISO strings or null). The answer
  keeps `page`, `pageSize` and `total`, and adds `by` and `days`. Nothing else in the row changes.
- **Store:** `loadUsersPage({ page, q, by, days })`; `usersPaging()` also carries `by` and `days`.

## Acceptance

- SQL fixture on the disposable database: order by each date, NULLs last, each preset on each date, search with literal
  `%` and `_`, the total under a filter, bad arguments refused, and anon and authenticated unable to execute. It fails
  without the migration.
- Server tests for the parameters and the two new fields; panel tests for the two columns, the order control, the
  presets, "Never", and paging under a preset.
- `npm run lint`, `npm test`, `npm run build`, the router import and the SQL fixtures pass.

## Scope and exclusions

- **Write scope:** one migration and one fixture (with its `run.sh` entry), `server/usersApi.mjs` and its tests,
  `src/lib/userStore.js`, the Users page in `src/admin/AdminPages.jsx`, `src/admin/admin.css`, their tests, this spec and
  the tracker.
- **Not in scope:** Google Analytics or any other measurement tag, new analytics events, exports, and any change to
  plans, credits or roles.

## Release

Migration applied to NTER first (one transaction, history row by hand), then the merge. The API on `main` before the
merge does not call the new function, so the order is safe.
