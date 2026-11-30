# Spec: Live TV fact-check — a session that runs until the user stops it (F480)

> **Status: Normative.** Approved by the developer on 2026-12-01 ("go build"), with a three-hour ceiling and the
> recommendations of the same day. The plan is [2026-12-01-fact-check-open-ended-session](../plans/2026-12-01-fact-check-open-ended-session.md).

## Current state (read 2026-12-01)

- A fact-check session has a fixed length chosen at the start: 1, 2, 5, 10, 15, 20 or 30 minutes. `factcheck_start`
  (latest definition in `20261120090000_factcheck_session_lengths_20_30.sql`) refuses any other value, and the Edge
  Function's `start.ts` checks the same list.
- At the start the server holds the whole block's price (`minutes × credits per minute`) in `credit_holds`, so a session
  can never spend more than the user had. Stop settles the session; the charge is whole minutes used
  (`private.factcheck_charge_minutes`), and the rest of the hold is released.
- Every audio piece passes `factcheck_touch(…, 'transcribe')`, which locks the session row, refuses a piece after the
  block's end plus 15 seconds, and answers `seconds_left`. The browser resets its clock from `seconds_left` on every
  reply (`src/lib/factcheck/session.js`).
- Billing stops 15 seconds after the last piece, so a closed tab or a dead stream stops the charge by itself.

## Problem

The client wants to start a check and stop it with a button, with no length chosen in advance, alongside the fixed
lengths.

## Outcome

A user can choose **Until I stop** beside the fixed lengths. The session then runs until Stop, until the credits run
out, or until three hours, whichever comes first. The fixed lengths behave exactly as before.

## Design

1. **A rolling hold.** An open-ended session starts with a block of 5 minutes held, as a fixed 5-minute session does.
   When a piece arrives with 60 seconds or less of the held time left, the server extends the session by 5 more minutes
   (fewer at the ceiling) and raises the hold by their price, inside the same row lock the piece already takes.
2. **Ceiling.** `minutes_bought` never exceeds 180. At 180 the session ends as a fixed block does.
3. **Out of credits.** An extension is made only when the user's available credits (balance less every open hold)
   cover it. When they do not, nothing changes: the session ends at the end of the time already held.
4. **Charge and refund.** Unchanged: whole minutes used, the rest of the hold released, by the existing settle path.
5. **Abandonment.** Unchanged: the existing 15-second and 3-minute rules apply.

## Interface (fixed before the build; both sides build to it)

- **Start request** (`action: 'start'`): either `minutes` (one of the seven lengths) or `open_ended: true` with
  `minutes` absent. Both, neither, or `open_ended` with a non-boolean → 400 `bad_minutes`.
- **`factcheck_start`** gains a last parameter `p_open_ended boolean DEFAULT false`. With it true, `p_minutes` must be
  NULL and the first block is 5 minutes. `insufficient` reports `needed` as the price of that block.
- **Start answer** adds `open_ended` (boolean), `minutes_bought` (integer), `block_minutes` (5) and `max_minutes` (180).
  `ends_at` and `credits_held` describe the time and credits held so far.
- **`factcheck_sessions`** gains `open_ended boolean NOT NULL DEFAULT false`.
- **`factcheck_touch(…, 'transcribe')`** answer adds, for an open-ended session: `open_ended: true`, `minutes_bought`,
  `credits_held`, and `extend`: `'extended'` when this call extended, `'insufficient'` or `'ceiling'` when it was due and
  refused, absent otherwise. `seconds_left` reflects the block after any extension.
- **Transcribe reply to the browser** passes `minutes_bought`, `credits_held` and `extend` through when present.

## The panel

- **Picker:** one more choice, "Until I stop", with a line under it: "Up to 3 hours · at most N credits" (180 × the
  price) and "5 minutes held at a time". It is offered when the balance covers one block.
- **While running:** a meter in place of the countdown: minutes elapsed and credits used so far. No prompt at an
  extension.
- **Notices, each shown once:** when `extend` is `insufficient` ("Credits are running low. This check ends in m:ss.");
  when 170 minutes have passed ("This check ends at 3 hours."); at the end, the existing summary of minutes used and
  credits charged.

## Acceptance

- SQL fixture on the disposable database: start holds one block; a piece inside the last minute extends by 5 and the
  hold equals the new total; no extension earlier; refused when credits are short, with the session and hold
  unchanged; never above 180; stop charges whole minutes and releases the rest; a fixed session never extends; the
  seven fixed lengths still pass their existing fixtures. The fixture fails without the migration.
- Deno tests for the start validation and the passed-through fields; Vitest for the picker, the meter and the notices.
- `npm run lint`, `npm test`, the Deno suite, `npm run build`, and the SQL fixtures pass.

## Added the same day: the extract allowance (F481)

Found from a live session on 2026-12-01 and shipped with this change because both replace `factcheck_touch`. The
function's extract allowance was 3 a minute charged plus 2, while the browser may extract every 10 seconds; a normal
session on dense speech outran it and the browser treated the refusal as final. The allowance is now 6 a minute plus 4,
for fixed and open-ended sessions alike, and the browser pauses for 30 seconds and retries the same turns on a refusal.
The check allowance and the per-minute rate limits are unchanged.

## Scope and exclusions

- **Write scope:** one new migration and one new fixture (with its `run.sh` entry), `supabase/functions/factcheck/`,
  `src/lib/factcheck/`, `src/shell/factcheck/`, this spec, its plan and the tracker.
- **Not in scope:** fact-check on phones (ADR 0015), stored transcripts for live streams, verdict steadiness (F352),
  re-analysis of saved stretches, sharing, and any change to prices.

## Risks

- **Money.** The change is on the paid path. The extension reuses the session's own hold row and the existing settle
  function; nothing else writes credits.
- **Long sessions.** The checker's claim memory holds the 30 most recent claims, so a claim repeated much later may be
  checked again and appear twice in the report.
- **Release order.** Migration first, then the Edge Function, then the frontend. An older function refuses
  `open_ended` with 400, so the picker choice cannot start a session before the server is ready.
