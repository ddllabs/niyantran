# F554: Free Live TV, a 90-second fact-check for signed-out visitors

> **Status: Living.** A discussion draft from 2026-12-04, not an approved spec. Nothing here is built and no decision
> in it is final until the developer agrees to it. Its open-work entry is F554 in `docs/plans/open-work.md`.
> The figures were read from NTER on 2026-12-04 with read-only queries, on the developer's go-ahead. Statements about
> the code come from reading it on the session branch at `b63c0c71`, not from running it.

## The client's idea

Any visitor, with no account, gets the live TV fact-check free for 90 seconds, at the company's cost. Then they are
asked to sign in. After sign-in the fact-check is charged to the user's own credits, as it is today.

The developer settled what the trial covers (2026-12-04): **the trial is the fact-check, not just watching.** The
fact-check is the whole value of the product, so the trial must offer it, and it is always charged after sign-in.

## Current state

- **Live TV needs a login today, as does the whole terminal.** The shared `/live-tv` address becomes `#/livetv`
  (`src/App.jsx`). A signed-out visitor gets the marketing and login pages, and the link is saved for after sign-in.
- **Watching costs us almost nothing per viewer.** Channels play in YouTube's player (`youtube-nocookie.com`) or from the
  broadcaster's own HLS stream (Sansad TV streams from `playhls.media.nic.in`), not through our servers. Our per-viewer
  costs are the channel list, which is cached at the edge, and the YouTube data lookups. Those are cached for 10 minutes
  per channel, not per viewer, inside a daily YouTube quota of 10,000 units (`server/liveTvApi.mjs`).
- **The fact-check is what costs money.** It runs speech-to-text, claim extraction and claim checks
  (`supabase/functions/factcheck/`), and charges `credits_per_minute` against a hold on the user's balance. Sessions,
  holds and the ledger all need a user id. The app flag `livetv_factcheck` is now `enabled: true, audience: "all",
  credits_per_minute: 500, recheck_credits: 100, unlock_credits_per_minute: 100, share_recorded: false`.
- **Analytics already accepts signed-out visitors.** `POST /api/analytics/event` (`server/analyticsApi.mjs`) records
  anonymous events with a browser session id (`src/lib/productAnalytics.js`, kept in `sessionStorage`). It adds
  `user_id` only from a verified bearer token. The admin Insights page reads `public.analytics_events`.
- **New accounts get sign-up credits.** `credit_settings` on NTER: `signup_credits` 10,000 (₹100 at ₹0.01 a credit,
  about 20 fact-check minutes), valid 30 days, `usd_to_inr` 95.

## Figures from NTER, 2026-12-04

Traffic (`public.analytics_events`, which starts on 2026-09-28):

| Figure | Value |
|---|---|
| Signed-out browser sessions, last 7 days | 186 (about 27 a day) |
| Signed-out browser sessions since 2026-09-28 | 232, so most of the traffic is recent |
| Signed-out sessions that opened `#/livetv`, last 30 days | 5 |
| Where signed-out visitors landed, last 30 days (sessions) | `/` 151, `/login` 71, `/pricing` 21, `/signup` 20 |
| Sign-ups, last 30 days | 22 (38 accounts in total) |
| Accounts that have ever used the fact-check | 4: 164 sessions, 1,316 billed minutes, almost all in the last 14 days |

If those 4 accounts are the team testing, no real customer has used the fact-check yet. To confirm.

Cost of the fact-check (`public.model_call_logs`, caller `factcheck`; `public.factcheck_sessions`):

| Figure | Value |
|---|---|
| Provider cost, all fact-check calls | $29.81 (claim check $15.10, claim extraction $9.89, transcription $4.77, re-check $0.05) |
| Provider cost per billed minute | about $0.0227, about **₹2.15** at ₹95 a dollar |
| Price charged per minute | 500 credits, **₹5** |
| One 90-second trial | about **₹3 to ₹4** of company money |
| Sign-up credits if fully used | ₹100 of price, about ₹43 of provider cost |

The cost per minute is a floor: 70 calls reported no cost, and billed minutes are rounded up.

## Can people get around the 90 seconds?

We cannot tell three browsers apart from three different people. Nobody can do that reliably without invasive
fingerprinting. What we can do is make each reset deliberate and slow, and cap the total spend.

| Case | What happens |
|---|---|
| Reloading the page, including in an incognito window | **Does not reset**, if built as below. An incognito window keeps its storage and cookies across reloads; it wipes them only when every incognito window is closed. The trial's start time is held by the server under a signed guest cookie, not by a timer that restarts on load. |
| Closing every incognito window and opening a new one | A new trial. Needs a deliberate step each time. |
| Three different browsers | Three trials. They look like three visitors. |
| A script that keeps opening fresh sessions | Stopped by a bot check before the trial starts. |
| A whole office or mobile network behind one IP address | Mobile networks in India (Jio, Airtel and others) put many users behind one shared IP address, so a per-IP limit can only be soft. |

Device fingerprinting (screen, fonts and similar traits) is unreliable, browsers increasingly block it, and under the
DPDP Act it is tracking that needs a purpose and notice. Not recommended.

### Proposed protections

1. **The trial starts on a tap, not on page load.** The server issues a signed guest cookie and holds the 90 seconds of
   audio on its side. After 90 seconds it refuses further fact-check turns for that guest, whatever the browser does.
2. **A human check before the trial starts.** An invisible challenge (Cloudflare Turnstile or Vercel's bot protection)
   blocks scripts, leaving only people resetting by hand at about ₹3 a reset.
3. **A soft per-IP limit**, for example 5 trials per IP address per day.
4. **A hard daily rupee cap for the whole company.** This is what bounds the cost, whatever anyone does. For example,
   ₹300 a day is about 90 trials, more than three times today's signed-out traffic, and at most ₹9,000 a month. When the
   cap is reached, guests go straight to the sign-up wall. An app flag doubles as the kill switch.

## How guests get an identity

**Not recommended: Supabase anonymous users.** Supabase's documentation says anonymous users take the same
`authenticated` role as permanent users, so every policy written for signed-in users applies to them too. On NTER,
**67 policies on 42 tables** in `public` grant `authenticated` (2026-12-04). Turning anonymous sign-in on would open
all of them to guests, unless each policy is audited and changed to check the `is_anonymous` claim. That is a large
security surface for a 90-second trial. `auth.users` has no anonymous users today.

**Recommended: one company "trial" account, server-side.**

- Guest sessions run on the server under one dedicated account with its own credit balance.
- The `factcheck` function gets a narrow guest mode: start, then turns up to 90 seconds of audio, nothing else. Nothing
  in the database opens to guests.
- That account's ledger is the trial spend, to the rupee, and `model_call_logs` gives the provider cost per session.
  This answers "at the company's cost" in the accounts.
- After sign-up, the guest's claims move to the new account, and checking continues as a normal paid session from the
  same moment in the video. The existing deep-link handling (`stashDeskDeepLink`) covers returning to Live TV.

**Later, if traffic grows: one shared fact-check per channel.** The company runs one session per popular channel, and
every guest on that channel sees its claims. The cost depends on the channels running, not on the number of guests, so
resetting the timer costs nothing. Live sessions are private today, so this needs a new "house session" concept. It is
not worth building at 27 visitors a day.

## Flow

1. A signed-out visitor opens a shared `/live-tv` link, or taps "Fact-check live TV free" on the home page.
2. Live TV opens on a curated channel. The video plays; nothing is charged.
3. The visitor taps to start the fact-check. The bot check runs, the server checks the per-IP limit and the daily cap,
   and issues the guest cookie.
4. Claims appear for 90 seconds of audio.
5. At 90 seconds the fact-check stops, and the video and claims stay on screen behind the wall: "Sign up free to keep
   checking, with 20 minutes included" (the existing sign-up credits).
6. After sign-up or sign-in, the visitor returns to the same channel, the trial's claims are in their account, and
   checking continues as a paid session.
7. If the daily cap is reached, or the guest has already had a trial, step 3 goes straight to the wall.

## Measuring it

Events, each with an anonymous guest id kept in `localStorage` so that it survives a Google login round trip:

`livetv_guest_view → factcheck_guest_start → 30 s / 60 s → wall_shown → wall_login_clicked → signup_completed →
first paid fact-check minute → first purchase`

What they show:

- **Conversion:** sign-ups from the wall against today's login page.
- **Value:** how many of those users go on to spend credits.
- **Cost per paying user:** trial spend (the trial account's ledger) divided by users who pay.
- **Bypass:** the rate of new guest ids per IP address.

The analytics cannot be exact, and the reports must say so. People who get around the timer count as several guests,
so the guest count runs high and the conversion rate low. Report the raw counts and an estimate with repeats removed
(the same IP address and browser type within 30 minutes counted as one person), as a range. Sign-ups and purchases are
exact, because they belong to real accounts; judge the trial on those.

## Recommendations (2026-12-04)

| # | Question | Recommendation |
|---|---|---|
| 1 | What the trial covers | 90 seconds of the live fact-check on curated channels. Pasted links and microphone capture still need sign-in. *Developer: the trial is the fact-check (settled).* |
| 2 | Charging after sign-in | Watching stays free; the fact-check is charged, as today. *Developer: always charged (settled).* YouTube's API terms restrict charging for access to embedded content (from memory, to be confirmed by the client's legal team), so a paywall on watching should not be planned. The broadcaster streams have their own terms. |
| 3 | What the 90 seconds is per | One trial per guest cookie, with the protections above. Bypass is accepted and its cost is capped. |
| 4 | Company budget | A daily cap of about ₹300 to start, plus a kill switch. |
| 5 | What the wall offers | "Sign up free to keep checking, with 20 minutes included." |
| 6 | Success measure | Sign-ups from the wall and the first paid fact-check minute within 7 days, with the trial cost per paying user. |
| 7 | Where guests come in | Shared `/live-tv` links and a "Fact-check live TV free" button on the home page, where most visitors land. |
| 8 | Rollout | No A/B split for now: at 27 visitors a day, half the traffic would take months to show a clear difference. Launch to everyone behind the flag and compare with the weeks before. Add a split once traffic allows. |

## Open decisions

1. The daily cap figure (suggested: ₹300).
2. Whether a bot check is acceptable. It may need a Cloudflare Turnstile key, or Vercel's bot protection switched on.
3. Whether this work also closes the hole in the sign-up credits: anyone with throwaway email addresses gets ₹100 of
   credit per account, which is a bigger exposure than the trial.
4. Whether the 4 accounts that used the fact-check are internal.
5. The client's legal view on YouTube's terms and the broadcaster streams.

## Scope when built

Sensitive scopes, each needing focused verification: authentication (the guest token), billing (the trial account and
the cap), analytics, and the `factcheck` Edge Function. A migration and a function deploy need the developer's approval
for production.

Not in scope: Supabase anonymous sign-in, device fingerprinting, charging for watching, the shared per-channel session.
