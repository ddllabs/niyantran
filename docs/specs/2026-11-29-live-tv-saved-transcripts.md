# Spec: Live TV — saved transcripts for past sessions (F428)

> **Status: Living.** Corrected in place while F428 is built; becomes Historical (dated) when it is released.

## Current state (read 2026-11-29)

- The server transcribes every piece (`supabase/functions/factcheck/transcribe.ts`) and returns the text; it keeps
  the text only for shareable recorded sessions (`private.factcheck_pieces`, through `factcheck_piece_store`).
- Saved sessions keep their claims (`public.factcheck_claims`, owner-readable) but not the transcript, so "My
  sessions" (`src/shell/factcheck/PastSessions.jsx`, `pastSessions.js`) cannot show it, and its PDF and text
  exports have no transcript (F427 added the timed transcript only for the session on screen).

## Expected outcome

1. From release on, every new session (live and recorded) keeps its transcript, line by line, private to its
   owner, written by the server as each piece is transcribed. No extra credits.
2. "My sessions" shows a saved session's transcript with the F427 times (recorded: video time; live: time of
   day), search, copy, the timed text download and the `.srt` download; its PDF gets the excerpts under each
   claim and the "Include full transcript in the PDF" box (on by default); the text export gets the excerpts.
3. Deleting a session (F360) deletes its transcript; deleting the account deletes everything (existing cascade).
   Only live-stream sessions can be deleted from "My sessions" today (F360; recorded sessions may hold shared
   parts), so a recorded session's transcript stays until the account is deleted. Unchanged by F428.
4. Sessions from before the release say "This session's transcript was not saved (sessions before this change
   did not keep one)." Nothing is backfilled.
5. A failure to save a line never fails or delays a transcription.

## Decisions taken by the supervisor (owner may correct)

- Saved for every session by default, no opt-out switch (the transcript is the owner's own data, as the claims
  are). Retention follows the session: kept until the user deletes the session or the account.
- The server stores the text exactly as transcribed (it is the trusted source); the same clean-up the live panel
  applies (sound tags, overlap joining) runs again when the transcript is read.
- Times: the client sends the piece's session-relative start, its overlap and (recorded) its video position with
  each piece; malformed values only drop that field or that line, never the transcription.
- Claims of past sessions are linked to lines by time (`spoken_at` against each line's time of day), since the
  claim rows carry no piece numbers.
- Shared parts and unlocks are unchanged.

## Acceptance

- SQL fixture: owner-only read, no client writes, the store function's checks (owner, active session, caps,
  idempotent per piece), cascade on session delete; non-vacuous under `npm run test:sql`.
- Edge Function tests: a line is saved after a transcription with good fields; bad fields, silence, a failed
  store or a missing function never fail the call.
- Client tests: the fields are sent; the read path rebuilds the same lines the live panel showed; "My sessions"
  shows times, downloads and the PDF option; the old-session message.
- Owner's signed-in check (F375): a real session, then its transcript in "My sessions", downloads and PDF.

## Scope

A new migration and SQL fixture; `supabase/functions/factcheck/transcribe.ts` (+ tests);
`src/lib/factcheck/client.js`, `session.js` and a new pure module for rebuilding lines (+ tests);
`src/shell/factcheck/PastSessions.jsx`, `pastSessions.js`, `usePastSessions.js` (+ tests).

## Exclusions

Backfill; sharing; admin views; any change to prices. Applying the migration to the live database and deploying
the Edge Function happen only after the owner's go.
