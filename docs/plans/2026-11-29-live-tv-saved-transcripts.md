# Plan: Live TV — saved transcripts (F428)

> **Status: Living.** Corrected in place while the tasks run; Historical (dated) once released.

Spec: [F428](../specs/2026-11-29-live-tv-saved-transcripts.md). Integration branch
`task/livetv-saved-transcripts` (from `task/livetv-timeline`, rebased onto main once F427 is merged). One worktree
per task; task agents leave work uncommitted; the supervisor commits and integrates.

## Order

| Wave | Task | Branch | Depends on |
|---|---|---|---|
| 1 | D — migration + SQL fixture | `task/livetv-st-db` | — |
| 1 | E — Edge Function | `task/livetv-st-fn` | the fixed RPC signature below |
| 1 | C — client send + rebuild module | `task/livetv-st-lib` | — |
| 2 | P — "My sessions" UI | `task/livetv-st-ui` | C merged |
| 3 | Review (Opus), fixes, full checks (incl. `npm run test:sql`, Deno tests), PR | integration | all |

## Fixed interfaces

### Table (D)

`public.factcheck_lines`: `session_id uuid`, `user_id uuid`, `seq integer` (0-based piece number, 0..100000),
`start_ms integer` (0..86 400 000), `overlap_ms integer` (0..60 000), `video_s numeric` NULL (0..10 000 000),
`text text` (1..the Edge Function's MAX_TEXT), `created_at timestamptz default now()`. Primary key
`(session_id, seq)`. Foreign key `(session_id, user_id)` → `public.factcheck_sessions (id, user_id)` ON DELETE
CASCADE. RLS on; SELECT policy for the owner (same form as `factcheck_claims_select`); GRANT SELECT to
authenticated; no INSERT/UPDATE/DELETE for authenticated or anon.

### Store function (D writes, E calls)

`public.factcheck_line_store(p_user uuid, p_session uuid, p_seq integer, p_start_ms integer, p_overlap_ms integer,
p_video_s numeric, p_text text) RETURNS jsonb` — SECURITY DEFINER, `SET search_path = ''`, EXECUTE for
service_role only. Returns `{"ok": true}` when stored or already stored for that (session, seq) (idempotent, the
first text wins); `{"ok": false, "reason": ...}` when the session is not the user's, is not active, the text is
empty/too long, a value is out of range, or the session already has `12 * minutes_bought + 20` lines. Follow the
locking and style of `factcheck_piece_store` in the latest migration that defines it.

### Transcribe form (C sends, E reads)

Extra optional multipart fields on `action=transcribe`: `start_ms` (`^\d{1,8}$`), `overlap_ms` (`^\d{1,5}$`),
`video_s` (`^\d{1,8}(\.\d{1,3})?$`). E stores a line only when the text is non-empty and `start_ms` is valid;
a missing/malformed `overlap_ms` stores 0; a malformed `video_s` stores null; recorded-only is not E's concern
(the client sends `video_s` only for recorded). The answer gains `saved: boolean`. Nothing here may change the
existing answer fields or fail the call.

### Rebuild module (C writes, P uses)

`src/lib/factcheck/transcriptLines.js`:
- `applyPiece(lines, { seq, text, startMs, overlapMs }) -> lines` — the exact clean-up `applyReady` in
  `session.js` does today (sound tags, overlap joining with the previous consecutive piece); `session.js` is
  refactored to use it so the live panel and the saved view cannot drift.
- `rebuildTranscript(rows, { startedAt, videoKind }) -> [{ seq, text, startMs, atMs, videoS }]` — rows as read
  from `factcheck_lines` (`seq, start_ms, overlap_ms, video_s, text`), in seq order; `atMs = startedAt +
  startMs`; `videoS` only for recorded.
- `linkClaims(claims, lines) -> claims` with `lineSeqs`, `atMs`, `videoS` added: the line whose `atMs` is the
  latest at or before the claim's `spoken_at` (within 2 s after counts too); none → `lineSeqs: []`.

## Tasks

### D — migration (Sonnet)
New `supabase/migrations/<timestamp after 20261128100000>_factcheck_lines.sql` and
`supabase/tests/factcheck_lines.sql`, in the style of the existing factcheck migrations and fixtures. Verify with
`npm run test:sql` (needs Docker; containers may need `docker start` first; never touch the neo4j or tender
containers), including the vacuity check. Never apply to the live database.

### E — Edge Function (Sonnet)
`supabase/functions/factcheck/transcribe.ts` + `transcribe_test.ts` (and `testkit.ts` if a fake rpc needs it).
Verify: `deno test -A --config supabase/functions/deno.json supabase/functions/factcheck`.

### C — client (Sonnet)
`src/lib/factcheck/client.js`, `session.js`, new `transcriptLines.js` (+ tests). The session sends `start_ms`,
`overlap_ms` and (recorded) its `videoS` for each piece. Verify: `npx vitest run src/lib/factcheck`, lint.

### P — "My sessions" (Sonnet, wave 2)
`PastSessions.jsx`, `pastSessions.js`, `usePastSessions.js` (+ tests). Load lines with the session, rebuild,
link claims; show the transcript (reuse the panel's exported `Transcript`/`TranscriptBar` pieces if they fit,
otherwise report), downloads, PDF option, old-session message. Verify: vitest, lint, build.

## Release (owner's go required)

Apply the migration to NTER with psql in a transaction (never `db push`, never MCP apply), then deploy the
`factcheck` Edge Function, then merge the client. Order matters: the function tolerates a missing store function
(it reports `saved: false`), and the client fields are ignored by the old function.
