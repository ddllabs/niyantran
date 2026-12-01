# Spec: admin Insights — visitors, pages, paths and the sign-up funnel by campaign (F485)

> **Status: Normative.** Asked for by the owner on 2026-12-01; built on the recommended answers to the open questions,
> which the developer may still change. The plan is [2026-12-01-admin-insights](../plans/2026-12-01-admin-insights.md).

## Current state (read 2026-12-01)

- **Our own events.** `trackProductEvent(name, props)` (`src/lib/productAnalytics.js`) posts to `POST /api/analytics/event`
  (`server/analyticsApi.mjs`), queuing in localStorage while the endpoint is unreachable. The session id is random and kept
  in `sessionStorage`, so it lasts one browser tab. The POST is open to anonymous visitors, limited to 60 events a minute per
  hashed IP (`analytics_rate_hit`), and records `user_id` only from a verified bearer. `public.analytics_events`
  (`20260928100100_analytics_events.sql`) has CHECKs on name, props (object, at most 4,096 bytes) and session id (64),
  indexes on `created_at`, `(name, created_at)` and a partial one on `user_id`; nothing on `session_id`. Retention is 180 days
  (`purge_analytics_events`, pg_cron job `analytics-events-retention`, same migration). Events today: `home_open`,
  `tour_done`, `persona_selected`, `persona_persisted`, `plan_selected`. About 1,300 rows.
- **Google page views** (F483, `src/lib/siteHead.js`): one `page_view` 300 ms after a hashchange, popstate or
  `setPageTitle`, skipped when the address is unchanged, never on `/admin`. It is scheduled only when a GA id is set.
- **Funnel facts.** Sign-up: `public.user_profiles.created_at`. A research question: a `public.model_call_logs` row with
  `caller = 'research-chat'` and `purpose = 'chat_answer'`. A payment: a `private.billing_orders` row with
  `mode = 'live'` and `state = 'fulfilled'` (it stays `fulfilled` after a refund; `fulfilled_at` is when it was paid).
- The admin panel has no traffic view. Its tabs are in `NAV` in `src/admin/AdminApp.jsx`; the Overview draws plain CSS bars
  (`.adm-bar` in `admin.css`). There is no chart library.

## Problem and outcome

The owner is running Instagram ads and cannot see what they bring. An **Insights** tab in the admin panel with three sub-tabs. **Platform** shows live visitors, page views, top pages, paths
and the funnel by campaign from our own events. **Google Analytics** and **Search** say they are not connected yet and link
out. No new dependency, no new table, no Meta data.

## 1. Capture

- **One place.** `sendPageView` in `siteHead.js` sends our `page_view` and Google's from the same call, after the same
  300 ms debounce and the same unchanged-address check, so the two counts agree. Ours is sent whether or not a GA id is set
  (scheduling no longer waits for `gaOn`); Google's still needs it. Nothing is sent on `/admin`.
- **The address sent to Google** (found on the live site on 2026-12-01). Google derives its "page path" from the path of
  `page_location` and ignores the hash, so every terminal page reported as `/`. `sendPageView` therefore sends Google a
  virtual address built from the page key: `origin + key` for a path key, `origin + '/' + <the key after '#/'>` for a
  hash key (each segment `encodeURIComponent`-encoded, so `#/national/Bills & Acts` is `/national/Bills%20%26%20Acts`),
  followed by the campaign tags of `GA_CAMPAIGN_PARAMS` as today. The unchanged-address check compares this virtual
  address, so two addresses with the same key send one view. The page title is still sent to Google (not to us).
- **Google's own page view.** The Google tag was sending a second `page_view` on every page load (it ignores the on-page
  `send_page_view: false` because the stream's tag is a container with "Ignore duplicate instances of on-page
  configuration"). Fixed on Google's side on 2026-12-01 by setting `send_page_view = false` in the container's tag
  (container version 2). The on-page `config` line stays as it is. Release check: one `page_view` hit per page load.
- **Page key** (`pageKey`, new `src/lib/pageKey.js`), a closed set; anything else becomes an "(other)" key:
  - Paths: `/`, `/privacy`, `/terms`, `/about`, `/contact`, `/refunds`, `/delivery`, `/forgot-password`, `/reset-password`;
    any other path `/(other)`.
  - Marketing hashes (`#pricing`, `#/login`, …, read as `pageFromRoute` reads them): `/pricing`, `/login`, `/signup`
    (also `register`), `/forgot-password`, `/reset-password`, and the legal keys as their paths.
  - A hash containing `=` (sign-in tokens, `type=recovery`, `error_code=`) is ignored: the key comes from the path alone.
    Any `?…` inside a hash is dropped first.
  - Terminal: `#/` and `#/home` → `#/home`; `#/livetv` (and the old `#livetv`) → `#/livetv`; `#/files` → `#/files`;
    `#/account/<section>` → `#/account/credits|usage|activity|billing` (unknown section → `credits`, as
    `parseAccountHash`); `#/<tab>` for the eight desk ids in `src/desks/tabs.js` (`local` → `state`);
    `#/<tab>/<module>` with the module URI-decoded, spaces kept, when it is 1–80 characters of letters, digits, space and
    `& ( ) / + , ' – — -` with fewer than five digits in all (any script, however spaced), else `#/<tab>/(other)`; any other hash `#/(other)`.
- **Props of `page_view`**, nothing else:
  - `page` — the key (at most 120 characters).
  - Only on the first page view of a tab session (flag `niyAnalyticsLanded` in sessionStorage): `landing: true`;
    `ref` — the referrer's host, lower case, when it is not our own host (never the path or query); `utm` — an object with
    any of `source`, `medium`, `campaign`, `content`, `term`, `id` from `utm_*` in `location.search`, each trimmed, 1–100
    characters; `click` — the name (never the value) of the first click id present, in this order: `fbclid`, `gclid`,
    `gbraid`, `wbraid`, `dclid`, `msclkid`, `ttclid`, `li_fat_id`; `first` — see first touch.
- **First touch.** localStorage `niyFirstTouch` = `{ s: <session id>, at: <ms> }`, written at a landing when absent or older
  than 30 days. A later landing whose session differs sends `first: s`. This lets an email-confirmation tab (a new session)
  be credited to the visit that brought the person.
- **Never recorded:** the page title, any query value other than the six `utm_*`, click-id values, the full referrer,
  anything typed, anything on `/admin`.
- **Server checks** (`recordEvent`): for `name = 'page_view'` only, props must have exactly the keys above with valid values
  (`isPageKey(page)`; `ref` `^[a-z0-9.-]{1,253}$`; `first` a string of at most 64); otherwise 400. Other events are unchanged.
- **Limits.** One view per navigation stays well inside 60 a minute for one person; a 429 is queued and retried as today.
  A landing view is under 1 KB (bound 4,096). A queued event gets its server time when it is flushed.
- **Sessions.** A session is one `session_id` (one tab). Its landing is its earliest `page_view` with `landing: true`. A
  transition counts only when the next view comes within 30 minutes.

## 2. Reads (one migration `20261201150000_admin_insights.sql`)

All four functions: `LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC'`, EXECUTE for
`service_role` only (revoked from PUBLIC, anon, authenticated). `p_period` is `'today'`, `'7d'` or `'30d'`; anything else
raises 22023. A period runs from India midnight (`Asia/Kolkata`) of today, of 6 days ago or of 29 days ago, to `now()`.
Counts are integers; times ISO strings; `day` is `YYYY-MM-DD` in India time.

- **`admin_insights_realtime()`** → `{ "at", "last5": { "sessions", "users" }, "last30": { "sessions", "users" },
  "pages": [ { "page", "sessions" } ] }`. Active = a session with any event in the window; `users` = distinct non-null
  `user_id` among those events. `pages`: for sessions active in the last 5 minutes, their latest `page_view` in the last
  30 minutes, grouped, top 20 by sessions then page.
- **`admin_insights_traffic(p_period text)`** → `{ "period", "from", "to", "views", "sessions", "users",
  "days": [ { "day", "views", "sessions" } ], "top_pages": [ { "page", "views", "sessions" } ],
  "top_landings": [ { "page", "sessions" } ] }`. `days` has one entry per day of the period, zero-filled, oldest first.
  Tops: 20 each, ordered by the count then page.
- **`admin_insights_flows(p_period text)`** → `{ "period", "from", "to", "transitions": [ { "from", "to", "n" } ],
  "exits": [ { "page", "n" } ] }`. Page views of the period in session order (`id`). A transition: the next view in the
  same session within 30 minutes, on a different page. An exit: a view with no such next view, older than 30 minutes.
  Top 25 transitions, top 20 exits.
- **`admin_insights_funnel(p_period text)`** → `{ "period", "from", "to", "rows": [ { "source", "campaign",
  "sessions", "signups", "asked", "factchecked", "paid" } ], "totals": { "sessions", "signups", "asked", "factchecked",
  "paid" }, "truncated" }`. (`factchecked` added by F489, migration `20261201160000_admin_insights_factcheck_step.sql`.)
  - **Source and campaign of a landing:** `source` = lower-cased `utm.source`; else from `click`: `fbclid` → `meta`,
    `gclid|gbraid|wbraid|dclid` → `google`, `msclkid` → `microsoft`, `ttclid` → `tiktok`, `li_fat_id` → `linkedin`; else
    `ref`; else `(direct)`. `campaign` = `utm.campaign`, else `(none)`.
  - `sessions`: sessions whose landing is in the period, by the landing's own source and campaign.
  - `signups`: profiles with `created_at` in the period, by **first touch**: the session of the account's earliest
    `analytics_events` row (by `id`); that session's landing; if the landing has `first` and that session has a landing,
    the earlier one. No event or no landing → source `(unknown)`, campaign `(none)`.
  - `asked`: of those sign-ups, accounts with a research question (definition above) at any time up to now.
  - `factchecked` (F489): of those sign-ups, accounts with at least one `public.factcheck_sessions` row (`user_id`) whose
    `started_at` is at or before now. `factcheck_start` inserts the row when a session starts, so both statuses
    (`active`, `settled`) count, whatever happened afterwards; an account counts once however many sessions it has. Not
    nested under `asked`. A session its owner deleted (settled live sessions may be deleted) or whose account was deleted no
    longer counts. The lookup uses `factcheck_sessions_user_time (user_id, started_at DESC)`.
  - `paid`: of those sign-ups, accounts with a live fulfilled order at any time up to now (not nested under `asked`).
  - Rows: every group with a non-zero count, ordered by sessions, sign-ups, source, campaign; at most 50, with
    `truncated` true when cut. `totals` cover all groups.
- **Index:** `analytics_events_page_view_session ON public.analytics_events (session_id, id) WHERE name = 'page_view'`,
  for the landing lookups of the funnel. Built inside the migration's transaction: on about 1,300 rows it takes
  milliseconds, and inserts wait only for that long.
- **Cost.** Every read is bounded by the period (at most 30 days) through `(name, created_at)`; per-account lookups use
  the partial `user_id` index, `model_call_logs_user_time` and `billing_orders_user`. Growth: at 1,000 visitors a day and
  five pages each, about 5,000 rows a day, 150,000 in 30 days, about 900,000 at the 180-day retention (a few hundred MB
  with indexes). Retention is unchanged (see Open questions).

## 3. API (`server/analyticsApi.mjs`)

Authorised exactly as the existing reads (`authorizeLocalUser(req, res, { admin: true, … })`) before anything else;
`Cache-Control: no-store` (the existing `json` helper). An RPC error answers 503 `Analytics storage unavailable`.

- `GET /api/analytics/realtime` → `{ "ok": true, ...admin_insights_realtime() }`.
- `GET /api/analytics/insights?period=today|7d|30d` → `{ "ok": true, "period", "traffic", "flows", "funnel" }`, the three
  RPCs called together; each value is that function's JSON unchanged. A missing or other `period` → 400
  `{ "ok": false, "error": "Invalid period" }`.

## 4. Admin page

- `NAV` gains `{ id: 'insights', label: 'Insights' }` after Overview; `#insights` opens it. Sub-tabs (component state):
  **Platform** (default), **Google Analytics**, **Search**.
- **Platform:** a realtime strip ("N visitors in the last 5 minutes, M signed in · N in the last 30 minutes", the pages
  they are on, the time read), refreshed every 15 seconds while the document is visible, stopped when it is hidden or the
  sub-tab is left, and read again at once on return. Then a period switch **Today / 7 days / 30 days** (default 7 days),
  views by day as `.adm-bar` rows, top pages, top landing pages, transitions ("from → to", n), exits, and the funnel
  table: source, campaign, sessions, sign-ups, asked, fact-checked (F489), paid, with sign-ups % of sessions, asked % of
  sign-ups, fact-checked % of sign-ups (F489) and paid % of sign-ups ("—" when the base is 0), a totals row, and a note when
  `truncated`. (F489) An answer without `factchecked` (the API before the migration) shows "—" in that column, in rows and
  totals.
- **States:** "Loading…"; "No page views in this period yet."; "The figures could not be loaded." with **Try again**.
  Server text is never shown. Page keys and campaign names are rendered as text.
- **Google Analytics / Search:** "Not connected yet.", then "Figures appear here once the developer adds a Google service
  account with read access to the Analytics property (Search Console for Search)." and a link opening
  `https://analytics.google.com/analytics/web/` or `https://search.google.com/search-console` in a new tab
  (`rel="noopener noreferrer"`). No numbers.

## 5. Interface (fixed before the build)

- `src/lib/pageKey.js`: `pageKey({ pathname, hash }) → string | null` (null on `/admin`); `isPageKey(text) → boolean`;
  `landingProps({ search, referrer, host }) → { utm?, click?, ref? }`. Imported by the server for `isPageKey`, so it imports
  nothing but `src/desks/tabs.js`.
- `src/lib/productAnalytics.js`: `trackPageView(page)` adds the landing and first-touch props and calls
  `trackProductEvent('page_view', props)`.
- SQL and API: the names and shapes in sections 2 and 3, snake_case as written.
- `src/admin/insights.js`: `INSIGHTS_PERIODS` (`[{ id: 'today', label: 'Today' }, { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' }]`), `REALTIME_REFRESH_MS = 15000`, `GOOGLE_ANALYTICS_URL`, `SEARCH_CONSOLE_URL`,
  `loadRealtime() → { ok: true, data } | { ok: false }`, `loadInsights(period) → { ok: true, data } | { ok: false }`
  (bearer from `verifiedLocalIdentity({ admin: true })`, as `userCredits.js`), `stepPercent(n, base) → string` ("—" when
  `base` is 0).

## 5a. Google tabs (F490)

F490 adds live figures behind the **Google Analytics** and **Search** sub-tabs; it lifts the exclusion of the Google APIs
below for these two read-only routes. Server code: `server/googleInsights.mjs`, routed from `server/analyticsApi.mjs`.

- **Sign-in (keyless, no key file).** Each Vercel Function invocation carries an OIDC token in the request header
  `x-vercel-oidc-token` (issuer `https://oidc.vercel.com/ddl-labs`, audience `https://vercel.com/ddl-labs`, subject
  `owner:ddl-labs:project:niyantran:environment:production`). The server sends it only to Google's Security Token Service,
  `POST https://sts.googleapis.com/v1/token` (JSON: `grantType` token-exchange, `audience` = `GOOGLE_WIF_AUDIENCE`,
  `scope` cloud-platform, `requestedTokenType` access_token, `subjectToken`, `subjectTokenType` jwt), then impersonates the
  service account with `POST https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/<GOOGLE_SERVICE_ACCOUNT_EMAIL>:generateAccessToken`
  for `analytics.readonly` and `webmasters.readonly`. The resulting access token is kept in memory until 60 s before its
  `expireTime`; concurrent requests share one in-flight sign-in (dropped when it fails). The Vercel token is never cached,
  logged or returned. A 401 from a GA or Search Console call drops the cached access token, and that request signs in
  again and retries that call once; a second failure answers 502. Nothing else is retried.
- **Env (all non-secret):** `GOOGLE_WIF_AUDIENCE` (`//iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/vercel/providers/vercel`),
  `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GA4_PROPERTY_ID` (digits), `GSC_SITE_URL` (e.g. `https://www.nter.pro/`). The header
  is read only when `VERCEL` is `1` (set by Vercel). If any of the four values is missing or malformed, or the server is
  not running on Vercel (local development), both routes answer 200
  `{ ok: true, connected: false, reason: 'not_configured' }` and make no outbound call. When all four are set and valid
  on Vercel but the request has no `x-vercel-oidc-token` (absent or empty), that is a failure, not "not connected": the
  server logs `google-insights: no OIDC token on the request` and answers 502 `{ ok: false, error: 'Google request failed' }`,
  with no outbound call.
- **Routes.** Both are authorised as the other Insights reads (admin check first, before the period, the configuration and
  the cache) and send `Cache-Control: no-store`.
  - `GET /api/analytics/google?period=today|7d|30d` → `{ ok: true, connected: true, period, from, to, totals: { users,
    new_users, sessions, views, key_events }, days: [ { day, users, sessions, views } ], channels: [ { channel, sessions,
    users, key_events } ], sources: [ { source, medium, campaign, sessions, users, key_events } ], pages: [ { path, title,
    views, users } ], devices: [ { device, sessions, users } ], countries: [ { country, users } ], events: [ { name, count } ],
    realtime: { users_30m } }`. GA4 Data API v1beta: eight reports in two `batchRunReports` calls (at most five per batch)
    and one `runRealtimeReport` (`activeUsers`, the default last 30 minutes), in parallel. Ranges `today..today`,
    `6daysAgo..today`, `29daysAgo..today`, resolved by GA in the property's time zone; `from`/`to` are computed in the
    time zone the report metadata names. `users` is `activeUsers`, `views` `screenPageViews`, `key_events` `keyEvents`;
    `sources` uses `sessionSource`, `sessionMedium`, `sessionCampaignName`; channels `sessionDefaultChannelGroup`.
    `days` covers every day of the period, oldest first, zero-filled; each list is the top 20 by its first count.
  - `GET /api/analytics/search?period=7d|28d|90d` → `{ ok: true, connected: true, period, from, to, totals: { clicks,
    impressions, ctr, position }, days: [ { day, clicks, impressions } ], queries: [ { query, clicks, impressions, ctr,
    position } ], pages: [ { page, clicks, impressions, ctr, position } ], countries: [ { country, clicks, impressions } ],
    devices: [ { device, clicks, impressions } ] }`. Search Console `searchAnalytics.query` on
    `https://www.googleapis.com/webmasters/v3/sites/<GSC_SITE_URL, encoded>/searchAnalytics/query`. **End of range:** a
    first call groups by `date` with `dataState: 'all'` over the period plus ten days up to today (Pacific Time, Search
    Console's day); `to` is the day before Google's `first_incomplete_date` (a value that is not a real `YYYY-MM-DD` date
    counts as no marker), else the latest dated row, else three days ago.
    Then `query`, `page`, `country` and `device` (top 20 each, finalised data) run in parallel over `from..to`; with no
    dated rows they are skipped. `totals` come from the daily property rows: sums, `ctr` = clicks / impressions (0..1),
    `position` the impression-weighted mean, one decimal. `pages` are full URLs and `countries` ISO 3166 alpha-3 codes as
    Google returns them.
  - Bad or missing `period` → 400 `{ ok: false, error: 'Invalid period' }`. Any Google failure (token exchange,
    impersonation, 4xx, 5xx, an 8 s timeout per call, an unreadable or malformed body) → 502
    `{ ok: false, error: 'Google request failed' }`; the server log names the step, the HTTP status and Google's error
    code word only (never a token or message text). GA's string numbers are coerced to finite numbers; a missing row set
    is an empty list.
  - A successful answer is cached in memory for 60 s per route and period; failures are not cached.
- **Release note:** the four env values are set in Vercel for Production only.

## 5b. Fact-check sessions (F496)

How fact-check sessions end, per device and route, so a failing platform (for example iPhone sessions that heard nothing)
is visible without a database query.

- **Database:** `admin_factcheck_sessions(p_period text)` returns `{ period, from, to, totals: { sessions, minutes, claims,
  users }, groups: [ { platform, route, end, sessions, minutes, claims, no_claims } ], recent: [ { started_at, ended_at,
  seconds, channel_id, video_kind, route, platform, end, status, minutes_used, claims } ] }`. `platform` is `ios`,
  `android`, `desktop` or `unknown`; `route` is `tab`, `element`, `microphone` or `unknown`; `end` is one of `user`,
  `time_up`, `no_speech`, `no_sound`, `silence`, `interrupted`, `stream_reloaded`, `credits`, `page_closed`, `error`,
  `sweep`, `unrecorded`, `unknown`, or an older free-form reason.
- **API:** `GET /api/analytics/factcheck-sessions?period=today|7d|30d` returns `{ ...data, ok: true }`. Admin check first;
  a missing or other period answers 400 `Invalid period`; a database error answers 503 `Analytics storage unavailable`
  (error text is never passed on); `no-store`. `api/router.js` already forwards every `/api/analytics*` path.
- **Page:** a fourth sub-tab **Fact-check** after Search, read only when first opened, with its own period switch (Today /
  7 days / 30 days, default 7 days). KPI row (sessions, minutes charged, claims, users); table **By device and route**;
  table **Recent sessions** (start in India time `DD Mon, HH:mm`). Failed ends (`no_speech`, `no_sound`, `silence`,
  `interrupted`, `error`, `unrecorded`) carry a "Failed" tag as well as their words. States: "Loading…", "No fact-check
  sessions in this period yet.", "The figures could not be loaded." with Try again. Every string from the data is rendered
  as text only.
- **Helpers (`src/admin/insights.js`):** `loadFactcheckSessions(period)`, `platformLabel`, `routeLabel`, `endLabel`,
  `isFailedEnd`, `formatIndiaTime`.

## 6. Acceptance

- **SQL fixture** `supabase/tests/admin_insights.sql` on the disposable database: realtime windows at 4 and 6 minutes and
  29 and 31; the India day edge (18:29 and 18:31 UTC); zero-filled days; tops and their order; a transition at 29 minutes
  and none at 31; no exit for a view under 30 minutes old; funnel source rules (utm, `fbclid` without utm, referrer,
  direct), first touch through `first`, `(unknown)`, `asked` ignoring `desk_brief` calls, `paid` ignoring test-mode and
  unfulfilled orders, `truncated`; bad periods 22023; anon and authenticated get 42501, service_role succeeds. It fails
  without the migration.
- **Server tests:** page_view prop validation (good, bad key, extra key, bad `ref`), other events unchanged; both routes 401
  without a bearer, 403 for a non-admin, 400 for a bad period, 503 on an RPC error, the shapes and `no-store`.
- **Capture tests:** `pageKey` for every rule above (a token hash, `#/account/billing?plan=pro`, a module with spaces, a
  long or digit-run module, unknown hashes, `/admin`); landing props only once per session; `first`; our page view sent
  with no GA id, one per debounce, none on `/admin`, and with a GA id both sent from the same call.
- **Page tests:** the tab, sub-tabs, period switch, the three states, percentages and "—", the refresh stopping when
  hidden (fake timers), and the Google tabs showing no numbers and a new-tab link.
- `npm run lint`, `npm test`, `npm run build`, the router import, the Deno suite and `npm run test:sql` pass.

## Scope and exclusions

- **Write scope:** the migration and fixture (with its `run.sh` entry); `server/analyticsApi.mjs`; `src/lib/pageKey.js`,
  `productAnalytics.js`, `siteHead.js`, `legalPolicies.js` and their tests; `src/admin/InsightsPage.jsx`, `insights.js`,
  `AdminApp.jsx`, `admin.css` and their tests; this spec, its plan and the tracker.
- **Not in scope:** the Google Analytics and Search Console APIs and the service account; Meta ad impressions, clicks or
  spend; heartbeats for long reads; changing other events, the rate limit or retention; exports.

## Privacy policy

New data is recorded, so the "Product usage" line in `src/lib/legalPolicies.js` becomes: "Events such as opening a page
or a desk or finishing a tour, with a random session identifier and, when you are signed in, your account identifier. For
each page we record which page it is, never what you type or search for. For the first page of a visit we also record the
name of the website that sent you and any campaign tags in the link (such as utm_campaign), and your browser keeps the
identifier of your first visit for 30 days so that a sign-up can be credited to the visit that brought you. We do not
store your IP address with these events. To prevent abuse we keep a one-way, keyed hash of the network address for one
hour." `PRIVACY_POLICY.lastUpdated` stays 1 December 2026.

## Risks

- **Shared addresses.** The 60-a-minute limit is per IP; many mobile users share carrier addresses, so busy ad traffic
  may be delayed by 429s (queued, then stored with a later time). Watch for 429s after launch.
- **Attribution.** First touch is per browser: a person who lands on a phone and signs up on a laptop counts as the
  laptop's source. Ad blockers and closed tabs before 300 ms lose views, as with Google.
- **Forged visits.** The event endpoint is public, so anyone can post landings with any campaign tag and inflate the
  sessions of a campaign. Sign-ups, questions and payments need real accounts and cannot be faked this way.
- **Every Google event carries the cleaned address** (review finding, fixed in this change): the address is given in the
  config line, set again before each page view and passed with `sign_up`, `login` and `purchase`, so a query string such
  as a sign-in code never reaches Google with them.
- **Module names** pass a character rule, not the catalogue (134 KB, kept out of the main bundle), so a hand-typed hash
  of plain words is stored as typed.

## Release and rollback

- **Order:** the migration on NTER first, in one transaction through the Supabase connector's SQL with its
  `supabase_migrations.schema_migrations` row added by hand; then the merge (one PR with the tracker). If the front end
  ships first, page views are stored (no schema change is needed) and the Insights routes answer 503, so the page shows
  its error state until the migration is applied.
- **Check after release:** open the site in a private window with `?utm_source=test&utm_campaign=f485-check`; it shows
  in realtime within 15 seconds and as a `test / f485-check` row in today's funnel.
- **Rollback:** revert the merge. Database: `drop function` the four functions and `drop index
  analytics_events_page_view_session` (in the migration's header). Stored page views stay and age out at 180 days.

## Open questions

1. Keep page views for 180 days like other events, or 90? Recommended: 180 for now; revisit when the table passes 500,000
   rows.
2. Is the 30-day first-visit reference in the browser acceptable, with the policy sentence above? Recommended: yes;
   without it, email sign-ups count as direct.
3. Raise the per-IP limit for page views? Recommended: not now; read the 429 count after a week of ads.
