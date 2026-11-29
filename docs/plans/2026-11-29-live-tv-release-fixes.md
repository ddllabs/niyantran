# Plan: Live TV — release fixes (F437)

> **Status: Historical (2026-11-29).** Released: merged in PR #281 (`fdc744bd`), live on production from 21:01 UTC. A record of the work as built; it is not updated further.

Spec: [F437](../specs/2026-11-29-live-tv-release-fixes.md). Work branch `task/livetv-release-fixes`. Already built
there: the server probe and no-error 500 (`server/liveTvApi.mjs`), capped playlist reads, the 400 for an unknown
channel, one video-id pattern, and the fact-check cancel and dead-code fixes. Task agents leave work uncommitted; the
supervisor commits verified work. Nothing is pushed, merged or deployed without the owner's go.

## Order

| Wave | Task | Write scope | Depends on |
|---|---|---|---|
| 1 | Server (done, re-verify) | `server/liveTvApi.mjs`, `src/lib/liveTvHls.test.js` | — |
| 1 | Fact-check (done, re-verify) | `src/shell/factcheck/useFactCheck.js`, `src/shell/factcheck/factCheckController.js`, `src/shell/factcheck/factCheck.css`, `src/lib/factcheck/client.js` and their tests | — |
| 1 | Sign-in flash | `src/App.jsx` and its tests | — |
| 2 | Player | `src/shell/liveTv/useHlsPlayer.js` (+ test), new `src/shell/liveTv/HlsControls.jsx` (+ test), the player region of `src/shell/LiveTvPage.jsx`, player rules in `src/shell/liveTv.css` | — (first in the shared files) |
| 3 | Load path | `src/shell/LiveTvPage.jsx` (loading state, channel bar, layout), `src/shell/factcheck/factCheckFlag.js` (+ test), `src/shell/TerminalShell.jsx` (lazy import), `src/shell/liveTv.css` | Player merged |
| 4 | Review, full checks, owner's signed-in check | — | all |

Wave 1 tasks have disjoint write scopes and may run together. Wave 2 and wave 3 both touch `LiveTvPage.jsx` and
`liveTv.css`, so they run in sequence: the player first.

## Interfaces fixed before implementation

- `useHlsPlayer` keeps its current return shape. It adds `failed` (a reason string or null) and `retrying` (boolean).
  A stream that answers code 0, 403, 404 or 410 sets `failed` at once. A 20-second start-up watchdog sets `failed`
  when no frame plays. While `failed` is set, a retry runs every 30 seconds and clears `failed` when the stream plays.
- `HlsControls` takes `{ playing, muted, fullscreenSupported, onTogglePlay, onToggleMute, onToggleFullscreen }` and
  renders as an overlay over the video. Fullscreen is offered only when `fullscreenSupported` is true.

## Tasks

### Server (re-verify)
Already built. Run the focused test and the router import; no new code unless a check fails.
Verify: `npx vitest run src/lib/liveTvHls.test.js`, `node -e "import('./api/router.js').then(() => console.log('router import ok'))"`.

### Fact-check (re-verify)
Already built: no start after cancel, close or channel switch during the Re-analyze wait; dead CSS and the unused
default client removed. Verify: `npx vitest run src/shell/factcheck src/lib/factcheck`, `npm run lint`.

### Sign-in flash (Sonnet)
In `src/App.jsx`: while a saved session is being confirmed in a new tab, show the loading screen, capped in time.
Signed-out paths unchanged. Write the test first and show it fails on the homepage flash, then make it pass.
Verify: `npx vitest run src/App`, `npm run lint`.

### Player (Sonnet, wave 2)
- `useHlsPlayer.js`: fast fail on 0, 403, 404, 410; the 20-second watchdog; the 30-second retry while down. Tests
  first (red), then green. Replace the fixed wait in the existing player test with a wait for the player instance
  (see F435).
- `HlsControls.jsx`: overlay play and pause, mute, fullscreen with the guard (no exception where unsupported,
  iPhone Safari included). Pause keeps the `<video>` element.
- `LiveTvPage.jsx` player region: mount `HlsControls` on the video; remove the controls from below the video.
- `liveTv.css`: player and overlay rules only; dark-theme badge contrast.
Verify: `npx vitest run src/shell/liveTv`, `npm run lint`.

### Load path (Sonnet, wave 3)
- Neutral placeholder in place of the false "Stream Offline or Protected" card while state is unknown.
- Fixed-height channel-bar placeholder, so the card-to-bar swap does not move the page.
- `factCheckFlag.js` decides the layout before first paint; the regrid on arrival goes.
- `TerminalShell.jsx`: lazy-import the Live TV code earlier (prefetch on hover or on idle).
- Wait up to about 2.5 seconds for the live lookup before playing a recording.
Tests first for each. Verify: `npx vitest run src/shell/liveTv src/shell/factcheck src/shell`, `npm run lint`.

### Review and full checks (supervisor)
- Shuffled full suite at two seeds: `npm test` (run twice with different seeds).
- `npm run lint` and `npm run build`.
- Router import (`api/` and `server/` changed).
- `deno test -A --config supabase/functions/deno.json supabase/functions` only if an Edge Function was touched (none is planned).
- Browser check of the page on the dev server (Sansad TV controls, Rajya Sabha fast fail and retry, cold-load
  sequence in a new tab).
- Owner's signed-in check on the deployed preview, before release.

Record every command, its outcome, and anything not verified in the completion report.

## Deferred after release

Recorded as open items F438 to F443 in [open-work.md](open-work.md): the split of `LiveTvPage.jsx`, the split of
`FactCheckPanel.jsx`, the one-render lag of `sessionHeld`, the stop sent on tab close, shared-transcript audio, and the
`/schedule` and `/archive` requests on each channel switch.
