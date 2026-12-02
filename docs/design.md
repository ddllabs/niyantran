# System Architecture and Design

> **Status: Living.** Authoritative architecture and design specifications for Niyantran Terminal.

## 1. Architectural Source of Truth

The backend architecture is the authoritative source of truth. All subsystems, interfaces,
and client-side workflows adhere strictly to the backend contracts. The frontend adapts
to backend contracts and does not establish a competing backend architecture.

---

## 2. Core Subsystems

### Authentication

- **Authoritative System:** **Supabase Auth** is the sole authoritative authentication system.
- **Google OAuth:** Handled entirely through native Supabase Auth (`supabase.auth.signInWithOAuth({ provider: 'google' })`).
- **Elimination of Legacy Custom Auth:** Legacy custom Google authentication (`google-auth-library`, `server/googleAuth.mjs`, and `/api/auth/google`) has been permanently decommissioned and removed from the active execution path.
- **Session Lifecycle:** Client sessions rely on Supabase JWT tokens. Profile data and roles are hydrated from `public.user_profiles` (via the `get_my_profile` RPC; `user_profiles.user_id` references `auth.users`). There is no `public.profiles` table. Preferences (watchlist and tours) are stored in `public.user_preferences` through `/api/user-prefs` (migration `20260928100000`; corrected 2026-09-28, this line previously said the table did not exist and preferences lived in SQLite).

### Database & Persistence

- **Authoritative System of Record:** **Supabase PostgreSQL** is the durable system of record.
- **Data Integrity:** Primary enterprise entities, analyst profiles, audit logs, document corpora, and conversation histories reside in PostgreSQL.
- **Local Cache Boundaries (the rule):** SQLite, browser `localStorage`, and server `tmp/` directories may serve only as ephemeral local scratchpads or caching tiers. They must never become the durable production source of truth.
- **Current state (corrected again 2026-09-28, after plan tasks T1–T6):** every durable store served by `api/router.js` is now in Supabase. On Vercel, `writablePath()` resolves to `/tmp/niyantran` and is lost on cold starts and between instances, so only caches remain there.

  | Store | Route | Where it lives |
  | --- | --- | --- |
  | Preferences (watchlist, tours) | `/api/user-prefs` | `public.user_preferences`, read and written as the caller under RLS |
  | Accounts | `/api/users` | `public.user_profiles` (the local users store and seed accounts are retired) |
  | Analytics events | `/api/analytics/*` | `public.analytics_events`; the per-IP rate limit in `public.analytics_rate_windows` |
  | Intro video | `/api/marketing/intro-video` | metadata in `public.app_flags` (key `marketing_intro_video`); the file in the public Storage bucket `marketing` |
  | GST invoices | `/api/billing/*` | `public.invoices`, numbered through `public.invoice_counters` by `issue_invoice()` |
  | nter.news articles | `/api/news/ingest`, `/api/home/latest` | `public.nter_news_articles`, written through `upsert_nter_article()` |
  | Plan entitlements | `/api/billing/verify`, `PATCH /api/users/:id`, RPCs | the plan columns on `public.user_profiles` (`plan`, `plan_status`, `plan_period_end`, `plan_source`, `trial_started_at`) and the grant log `public.plan_grants` (migration `20260929100000`). Written only by the checkout's capture functions (`billing_cycle_capture_v3()` for current orders, chosen in `server/paymentService.mjs`; `grant_paid_plan()` was retired in `20261031130000`), `grant_manual_plan()` (from `PATCH /api/users/:id` with `{ plan, planEnd }`), the `start_trial()` RPC and the signup trial in `handle_new_user()`; read through `my_entitlement()` |

  Caches, safe to lose, under `writablePath()`: `desk-briefs/*.json`, `home-snapshots/`, and the Budget STAT-1 cache (`stat1.json`, `stat1.xlsx`, `server/budgetStat1.mjs`). Committed `public/data/` files are read-only seeds. The spec for the move is `docs/specs/2026-09-28-serverless-state-to-supabase.md`; open work is tracked only in `docs/plans/open-work.md` (corrected 2026-09-29: this pointed to `plans/2026-09-28-remaining-work.md`, now Historical).
- **Read-only and client-side stores:**
  - `public/data/*.json`: Static read-only snapshot bundles and seed feeds.
  - Client `localStorage`: client working copy for UI state and offline preferences; synced through `/api/user-prefs` after sign-in (`userPrefsSync.js`; watchlist and tours only), which stores them in `public.user_preferences`.
  - The plan (since 2026-09-29, F2 phase 1): `src/lib/entitlementStore.js` holds the result of `my_entitlement()` in memory only, keyed by the account, and never reads or writes browser storage, so editing `sessionStorage` changes no plan. `src/lib/planEntitlements.js` derives desk locks and row caps from it and treats the account as free until the server has answered. `src/lib/billing.js` no longer grants a plan in the browser: after checkout it re-reads the entitlement that `/api/billing/verify` granted, and without Razorpay keys checkout reports that online payments are not enabled. The locks, caps and export limits still run only in the browser, over data that is public; server-side gating is open-work F6.

### Universal AI Gateway (Supabase Edge Secret Boundary)

- **Chat and Embedding Gateway:** **OpenRouter (`https://openrouter.ai`)** serves chat and embeddings. ADR 0002 permits direct integrations only for capabilities it does not expose; the ingestion worker uses pinned Mistral OCR with a Supabase-held secret.
- **Supabase Secret Boundary:** The provider credential `OPENROUTER_API_KEY` is held **exclusively in Supabase Secrets**. It is never stored in `.env`, `.env.local`, Vercel environment variables, browser bundles, client requests, or local state.
- **Secure Edge Architecture:** All production AI operations are executed through authenticated Supabase Edge Functions (`research-chat`, `desk-brief`, `ingest-documents` for legacy embeddings, and `ingest-worker` for queued PDF OCR/indexing). There is no `embed` function; embedding is the shared module `supabase/functions/_shared/embed.ts`.
- **No Direct Provider Bypasses:** No direct calls to `generativelanguage.googleapis.com`, `GoogleGenerativeAI`, or `api.deepseek.com` exist in chat or embedding production paths. The approved direct Mistral OCR integration is the exception described above. Model names such as `google/gemini-...` and `openai/...` are canonical OpenRouter model identifiers routed via OpenRouter.
- **Credential Safety & Error Invariant:** If the Edge service is unreachable, interfaces report that the service is temporarily unavailable without exposing infrastructure keys or instructing users to configure local secrets.


### Retrieval-Augmented Generation (RAG)

- **Vector Architecture:** The existing backend RAG architecture remains authoritative.
- **Embedding Baseline:** `openai/text-embedding-3-small` served via OpenRouter embeddings endpoint (`https://openrouter.ai/api/v1/embeddings`), fixed at 1536 dimensions.
- **Storage & Search:** Document chunks reside in `public.document_chunks`, indexed with pgvector cosine distance (`<=>`).
- **Grounding & Evidence:** Strict grounding mandates evidence-first output, verifiable citation links, and prohibition of speculative claims.

### Frontend Integration

- **Contract Adherence:** The React/Vite frontend workbench consumes backend REST and Edge Function APIs directly without redefining entity schemas.
- **UI Preservation:** Rich analytical desk views, data visualizations, and interactive rails from the upstream UI are preserved while wired to the authoritative Supabase backend contracts.
- **Mock/Hydration Isolation:** Client-side mock fallbacks (`aiDrop`, `aiClient`) exist solely to support testing and isolated dev environments; production requests flow to verified backend routes.

### Live TV Intelligence Subsystem (CR-08 & ADR 0009 Production Integration)

- **Curated YouTube Sources:** Server-side configuration (`server/liveTvApi.mjs`) supports 13 curated channels across 6 standard categories:
  - `NEWS`: DD News, Sansad TV, WION, NDTV 24x7, India Today, Aaj Tak
  - `EDUCATION`: Think School, Khan GS Research Centre
  - `POLITICS`: Dhruv Rathee
  - `ECONOMICS`: CNBC-TV18, ET Now
  - `RESEARCH`: CSIS (Center for Strategic and International Studies)
  - `GENERAL`: Soch by Mohak Mangal
- **Server-Side API Security & Quota Optimization:** Connects to YouTube Data API v3 using server-side `YOUTUBE_API_KEY` (never exposed via `VITE_` variables). Queries upload playlists (`UU...`) for 1 quota unit instead of `search.list` (100 units). Enforces an in-memory 10-minute TTL cache and provides graceful fallback to curated channel data and fallback videos when the API key is missing or quota is exhausted.
- **Prohibition of Fabricated Telemetry:** Live viewer counts reflect authoritative server-side metrics; when metrics are unmetered or unconfigured, the system reports `null` or "Telemetry source: unmetered stream" rather than generating random or hardcoded figures.
- **Multi-Mode Player & Video Deck:** Supports live feed, channel videos grid, and archived broadcasts. Features category filtering pills (`ALL`, `NEWS`, `EDUCATION`, `POLITICS`, `ECONOMICS`, `RESEARCH`, `GENERAL`), status chips (`LIVE`, `RECENT`, `SOON`, `OFFLINE`), video switcher, player controls, and desk routing.
- **Transcript Provenance:** Transcripts load from verified official records. When viewing external YouTube videos or unavailable broadcasts, the UI renders an explicit non-fabricated message ("Transcript unavailable for this broadcast. Caption extraction is not configured for this external YouTube video.") and strictly prohibits generating simulated dialogue or fictitious speaker text. *(Corrected 2026-09-29: the code does not yet meet this. `server/liveTvApi.mjs` serves a hand-written transcript labelled as a verified record, an invented archive entry and placeholder programmes; this is open-work F7, parked until the new Live TV sources arrive.)*

### Front-Page Segment Carousel & Navigation Gate (CR-09)

- **Segment Parity:** Exactly one slide per analytical segment (8 canonical segments: Legislative, Electoral, Operations, Economy, Global, Judicial, Climate, Strategic).
- **Authoritative Segment Metrics:** Live counts reflect durable database records (e.g. 9,819 bills, 543 constituencies, 1,280+ notices, 42 macro series, 18 open fronts) served by `/api/home/segments`. *(Corrected 2026-09-29: this is the target, not the current state. `serveHomeSegments` in `server/homeApi.mjs` returns literal counts; computing them is open-work F18.)*
- **Destination Preservation:** Unauthenticated interactions with segment cards set `sessionStorage.getItem('niyantranLand')` and `niyantranFeature`. Post-login authentication preserves this destination, bypassing default landing tabs to honor user intent.

### API Grounding and Evidence Verification (CR-06)

- **Evidence Invariant:** All API responses and analytical outputs must be tied to verified document chunks, desk rows, or canonical snapshots.
- **Citation Guard (D5):** Non-verifiable URLs, javascript schemes, or placeholder citations (`PRID=placeholder`) are rejected by `citationGuard.js`.
- **Sector Mapping Consistency:** Sector taxonomies must align with `public/data/ontology.json` and canonical desk configurations in `impactRecord.js`.

### NTER.news Live Rail & Landing Experience (CR-12)

- **Authoritative News Path:** Ingests live news pushes via `POST /api/news/ingest` and serves current intelligence via `GET /api/home/latest` (`serveNterLatest()`).
- **Replacement of Frozen Market Metrics:** Frozen/delayed Market Metrics is decommissioned from primary position on the landing page and internal Home desk rail, replaced by the live Latest rail (`NterLatestRail.jsx`).
- **Data Invariant:** No synthetic headlines, fabricated dates, or generated live counts. When live ingests have not occurred, the interface explicitly signals "waiting for ingest" from fallback seeds.
- **Visual Design Standard:** Public landing page features polished dark-mode aesthetics, responsive card grids, strong typography contrast, and high-visibility CTAs into research desks.

### The thinking display (CR-13, replaced 2026-10-02)

- **One indicator from Send.** `ActivityTicker.jsx` opens as soon as the question is sent, on
  "Starting…" with an elapsed clock. It labels each stage once ("Reading the question", "Reading
  the results", "Writing the answer") and each search by what it did. A "Found so far" line names
  the documents and pages the searches returned. The NyAI card it replaced was removed (ADR 0007,
  amended 2026-10-02).
- **Finished state.** It collapses to "N searches · N sources · N s", plus "Answered by …" when
  another model answered. The details keep the steps, the finds and the timing buckets.
- **Accessibility.** The status line is `role="status"` with `aria-live="polite"`. The client
  strings have Hindi. There is no animation.
- **Spec:** `docs/specs/2026-10-02-thinking-display.md`.

### Desk Landing Pages Architecture

- **Data-Driven Dashboard Model:** Replaces instructional text walls in `guideMode` with `DeskLandingView.jsx`.
- **Live Institutional Counters:** Computes live metrics directly from backend records: verified records on file, distinct classifications, institutional publishers, and active module tools.
- **One Real Chart Invariant:** Every desk landing features one real categorical chart derived from actual record distributions (e.g. Bill stage, Geopolitical theatre, Economic sector). No decorative or randomized mock curves.
- **Capability Cards:** Interactive module cards derived from `catalog.js` buckets with direct routing to active analytical features.
- **Mockup Synchronization:** Component hierarchy is prepared to accept visual mockup styling without architectural alteration.

### Mobile & Responsive System Design (CR-05 / CR-08 / CR-09 / CR-12 / CR-13)

- **Mobile Viewport Targets:** 320×568 (iPhone SE 1st gen / narrow devices), 375×667 (iPhone SE 2nd/3rd gen), 390×844 (iPhone 12/13/14), 412×915 (Android flagship standard).
- **Phone design system (F537, developer 2026-12-02):** the rules below were written for Live TV and now apply app-wide on phones (768px and below): every control has a hit area of at least 44 by 44px (`--touch-target-min`), no text is under 11px, running text is 14px. Sizes come from the tokens on `:root` in `src/index.css`: `--fs-caption` 11, `--fs-meta` 12, `--fs-body` 14, `--fs-lead` 16, `--fs-title` 20, `--fs-display` 28; weights 400 to 700 (`--fw-*`); fonts `--font-ui` and `--font-mono` (JetBrains Mono first); one brand blue `--brand-blue` (`#123db5`), with `--accent` as the theme-aware interactive colour; buttons as the `.ui-btn` variants (primary, secondary, text, icon, chip, danger); phone side padding `--gutter-phone` 16px. Module tables are row cards on phones. `src/styles/smallTextRatchet.test.js` stops new declared sizes under 11px.
- **Responsive Invariants:**
  - Zero horizontal overflow (`overflow-x: hidden` / flex wrapping across all cards and grids).
  - Desk Landing: Grid collapse to single column at `<=480px`, counter grid collapses to 2 columns with reduced padding at `<=360px`, chart container scales responsively.
  - Front-Page Carousel: Slide reflows into single column at `<=768px`, navigation tabs wrap cleanly without horizontal scroll at `<=360px`.
  - Live TV on phones (up to 768px wide, the shell's phone width; 600px before the 2026-12-02 close-out, F527 (1)): Live TV is a page, not a modal. The phone layout is specified in `docs/specs/2026-12-02-live-tv-phone-layout.md` and shipped by task F500. The CSS and the script share `PHONE_QUERY` from `src/shell/backStack.js`.
    - Video pinned: the phone page has a bounded height with one scroller. The 16:9 video stays under the top bar, and only the panel below it scrolls.
    - Channel selector: "My list", "Hindi" and "English" with their counts on the left. On the right, two icon buttons: Channels (opens the full-screen channel list) and Paste a link. The paste field is closed by default. The channel strip sits below the selector and scrolls away while idle.
    - Now playing: a compact row with the tile, the name on one line, a badge, one detail line, and a Follow star button that shows `aria-pressed` when following.
    - Stream player (HLS): our own control bar on the video (play or pause, mute and volume, jump to live, fullscreen), plus Reload feed. The fact-check pill stays top-right and the claim strip sits above the bar.
    - YouTube embed: nothing of ours over the video's bottom 48px or top corners, so YouTube's own controls stay clear. A slim row under the video holds Unmute, Reload feed, Fullscreen and the fact-check status chip, with 44px tap areas. There is no Pause of ours.
    - Contextual chips (Open Desk, Back to channels, Watch on YouTube, Return to Live Feed) appear in one row only when they apply.
    - Fact-check card while idle: title and status, headline, price line, a full-width start button and the disclaimer.
    - Picker: a bottom sheet under the pinned video, so the video stays in view. Start and Cancel stay visible at its bottom. Escape closes it and focus returns to the start button.
    - While checking: the pinned video, a status row, the tabs (Claims, Transcript, Summary), the tally tiles, the claim cards and the disclaimer, all in the one scroller.
    - Sizes: every control has a tap area of at least 44 by 44px, and icon-only buttons have tooltips and accessible names. No text is under 11px, and body text is 14px. There is no horizontal page scroll at 320, 360, 390 or 430px wide.
    - Colour and theme: the layout uses the app's existing design tokens in light and dark themes. Verdicts keep their glyph and label, so colour is never the only signal. `prefers-reduced-motion` is respected.
    - Above 768px the current layout stays, including landscape phones, until a later decision (F516).
  - NTER.news Rail: Cards reflow to 1 column at `<=480px`, header wraps flex items cleanly, brand metadata remains accessible.
- **The Back stack on phones (F512):** Android Back closes the topmost sheet or overlay instead of leaving the page.
  - One helper, `src/shell/backStack.js`. A phone overlay calls `useBackClose(open && <its phone condition>, close)`. While `open` is true it holds one history entry at the same address (the hash never changes) with an `nterBack` marker in `history.state`; the state it sits on is kept, so `nterDeskBack` still works.
  - Back moves off that entry. The stack hears the `popstate` first and stops it, so the routers (App, TerminalShell, Live TV) and the page-view counter never see it. It then calls `close` for the topmost overlay only. Forward onto the entry reopens nothing. Listeners on `window` run in the order they were added (a capture listener added later does not run first), so `App.jsx` creates the stack when it is first evaluated, before any router adds its listener.
  - An overlay closed by its own UI (X, scrim, Escape, a pick) gives its entry back with `history.go(-n)`, but only while that entry is still the current one, and only over entries pushed directly on one another. If a navigation came between, the lower entry stays behind as a stale one. A lower overlay closed under an open one waits, and the adjacent run goes in one step.
  - Stale entries (closed, or a marker from an earlier page load after a reload) are stepped over whenever Back or Forward reaches them, several in a row if needed, so no press is spent on an entry that does nothing. Opens wait while a step is on its way.
  - An overlay that opens while that Back is still on its way waits for it, so it never takes the wrong entry. React strict mode's second effect takes the same entry back, so nothing moves in history.
  - Desktop widths pass `false` and push nothing. Native modal `<dialog>`s (the catalogue search) are wired too; newer Android Chrome may close them first through its own close watcher, and the entry is then given back.
  - Live TV on a phone, while a fact-check session is being started (sharing, starting) or runs: the page holds a guard entry. Back opens "Stop fact-check?" (an alertdialog; focus on Keep going; Escape is Keep going). The open question holds its own entry, so a second Back is Keep going. Stop calls the panel's own Stop and then leaves as Back would have; if that stop fails and the session keeps running, the guard arms again. Keep going holds the entry again. The entry is given back when the session ends.
  - Wired so far: the chat, the chat's model sheet, history and citation, the menu drawer, the account sheet, the persona chooser, the catalogue search, the Live TV channel sheet (and the list inside it) and the fact-check start sheet. A new phone overlay uses the same hook.

### Deployment Architecture

- **Target Hosting:** The production application is deployed on Vercel (`ddllabs/niyantran` / `niyantran-six.vercel.app`).
- **Consolidated Serverless Gateway:** `api/router.js` acts as the single entrypoint for all `/api/*` requests on Vercel (respecting Hobby function limits). It mounts `featureFeed`, `resourcesApi`, `homeApi`, `liveTvApi`, `nterNews`, `usersApi`, `marketingMediaApi`, `analyticsApi`, `userPrefsApi`, `billingApi`, `transitApi`, `diplomacyApi`, `assetsApi`, `deskBrief` and `sourceExtract`. `authApi` and `aiApi` are Vite dev-server plugins only: `/api/auth/*` and `/api/ai/chat` are not served in production (retired 2026-09-28, `93f31e6` and `14b2344`). The route table with each route's check is in `docs/flow.md` §11.
- **AI Gateway & OpenRouter Security:** `OPENROUTER_API_KEY` is maintained server-side in Supabase Secrets for the Edge Functions (`research-chat`, `desk-brief`, `ingest-documents`). The browser calls `research-chat` directly (`sendResearchTurn()` in `src/lib/aiClient.js`) with the session bearer and the publishable `apikey`; the Vercel router only forwards desk-brief requests with the caller's bearer. Zero AI secrets exist in the client bundle.
- **Operational Boundaries:** Deployment operations, Vercel configuration updates, Supabase dashboard changes, and production DNS adjustments are strictly governed by human authorization and are isolated from repository reconciliation tasks.

### Semantic Card and Status Colors

- **Direction & Accessibility:** Standardized high-contrast semantic tone mapping across desks and analytical feeds:
  - **Active / Passed / Verified:** Green (`.soft-pill.status-green`)
  - **Pending / Under Review / Medium:** Amber (`.soft-pill.status-amber`)
  - **High / Critical / Escalating:** Red (`.soft-pill.status-red`)
  - **Stable / Low / Frozen:** Neutral (`.soft-pill.status-neutral`)
- **Theme Support:** Dedicated light and dark mode variables with full WCAG AA contrast ratio compliance.
