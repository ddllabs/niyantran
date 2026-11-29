# Spec: Live TV — release fixes before the production release (F437)

> **Status: Historical (2026-11-29).** Released: merged in PR #281 (`fdc744bd`), live on production from 21:01 UTC. A record of the work as built; it is not updated further.

## Current state (read 2026-11-29)

- Sansad TV's HLS player has no play or pause on the video. The controls sit under the video in the page, so they
  cannot be reached in fullscreen. Pause removed the `<video>` element, and Fullscreen threw on iPhone Safari, which
  has no `requestFullscreen` on elements (`src/shell/liveTv/useHlsPlayer.js`, `src/shell/LiveTvPage.jsx`).
- Rajya Sabha (Sansad TV 2) does not play; Lok Sabha does. NIC's master playlist
  `https://playhls.media.nic.in/hls/live/rstv/rstv.m3u8` answers 200 (a static file, Last-Modified February 2025), but
  both variants, `/live/rstv/index.m3u8` and `/live/rstv-360p/index.m3u8`, answer 404. In a browser hls.js sees that
  404 as response code 0, because NIC's 404 carries no CORS header. NIC's webcast pages still point at the same master
  and no other official stream was found. The server's status probe read only the master, so the channel was marked
  live (`server/liveTvApi.mjs`).
- Cold load of Live TV, as executed on 2026-11-29: the marketing homepage opens in a new tab only, because the app's
  signed-in marker is per tab in `sessionStorage` while the Supabase session is in `localStorage`; then a blank screen;
  then the shell with "Loading view…"; then the page in the wrong state with a false "Stream Offline or Protected"
  card; then the channel card swaps to the channel bar; then the layout regrids when the fact-check flag arrives; then
  the video reloads when the live lookup answers (DD News plays its curated recording first, then the live video).
- Five read-only audits ran the same day: page load, player and dead streams, page hygiene, fact-check client hygiene,
  and server and security.

## Problem

Three things stand between Live TV and a release the owner can stand behind: a channel that looks playable but is not
(Rajya Sabha), a player that a viewer cannot pause or full-screen, and a page that shifts and stutters while it loads.
The audits also found dead code and loose ends on the same surfaces.

## Already built (on `task/livetv-release-fixes`, from task branches)

- **Server:** the status probe requires the first-listed variant to answer with `#EXTINF` (tests written red first,
  then green; live check: Lok Sabha live, Rajya Sabha offline). A 500 carries no error text. Playlist reads are
  capped. An unknown-channel schedule request answers 400. One video-id pattern is used throughout.
- **Fact-check client:** no start after the user cancels, closes the panel or switches channel during the
  Re-analyze wait (tests written red first, then green). Dead CSS and the unused default client are removed.
- **Player:** the overlay control bar (`src/shell/liveTv/HlsControls.jsx`); pause pauses the video instead of removing
  it; fast failure on code 0, 403, 404 and 410; the 20-second start-up watchdog; a retry every 30 seconds while the
  stream is down; fullscreen through the standard call, then the webkit calls, and hidden where none exists.
- **Load path:** the loading placeholders reuse the real channel bar and now-playing structure, so they take the same
  size as what replaces them (measured in a browser on rendered previews at 1366, 1024, 768 and 375 pixels wide:
  channel bar and now-playing row identical to DD News loaded at every width); the false offline card is gone; the
  fact-check layout follows the last answer remembered for the user in this tab; the page code and the channel list
  are fetched together when the address is Live TV or the LIVE TV button is pointed at; the 2.5-second wait for live;
  the dark-theme badge colours (contrast 7.8 to 9.0 to 1); the stale YouTube-window state; small fixes.
- **New-tab homepage flash:** `src/App.jsx` shows the loading screen while a saved session is confirmed (6-second cap),
  and `/live-tv` opens Live TV.
- **Test hygiene found on the way:** `src/marketing/hamburgerInteraction.test.jsx` left a stand-in `window`, `document`
  and `location` behind and `src/lib/segmentCarousel.test.js` a stand-in `sessionStorage`; with the new files the
  shuffled order exposed both. Each now cleans up after itself.

## Expected outcome

1. **Player controls.** A custom overlay control bar on the video, as in normal video players: play and pause, mute,
   and fullscreen that works in the page's own fullscreen and on iPhone Safari (where it is guarded, not thrown).
   The controls are reachable in fullscreen.
2. **Failing streams.** A stream that answers code 0, 403, 404 or 410 fails fast and says so. A 20-second start-up
   watchdog ends a stream that never starts. While a stream is down, the page retries automatically every 30 seconds.
3. **Load path.** A neutral placeholder replaces the false offline card while the state is unknown. The channel-bar
   placeholder takes the same size as the bar it stands for, so nothing moves when the channels arrive. The
   fact-check layout is decided before first paint. The Live TV code is fetched earlier. The page waits briefly
   (about 2.5 seconds) for the live lookup before it plays a curated recording, as the owner decided on 2026-11-29.
4. **New-tab homepage flash.** A new tab that holds a confirmed saved session shows the loading screen while the
   session is confirmed, with a cap, so the marketing homepage does not flash. Signed-out paths are unchanged. Covered
   by tests.
5. **Dark theme.** Badges meet contrast in the dark theme.
6. **Fullscreen guard.** Fullscreen is offered only where the element supports it, and a call that is not supported is
   a no-op, never an exception.
7. **Stale YouTube-window state.** The stale state left behind by the YouTube window is cleared.

## Acceptance evidence

Each item is evidence only when it has been run, and the run is recorded with its outcome.

- Unit tests for each fix, written red first and shown to fail for the defect they guard, then green.
- `npm run lint` passes with no error or warning.
- `npm run build` passes.
- `npm test` passes in full, shuffled, at two seeds.
- `node -e "import('./api/router.js').then(() => console.log('router import ok'))"` prints `router import ok`
  (needed because `server/` changes).
- `deno test -A --config supabase/functions/deno.json supabase/functions` passes if any Edge Function is touched.

Run 2026-11-29 on the release branch (executed): `npm run lint` 0; `npm run build` 0; router import ok; `npx vitest
run` in the default order, and shuffled at seeds 61 and 73: 589 files and 10,033 tests pass each time. No Edge
Function or migration changed, so the Deno and SQL suites were not run. Rajya Sabha's outage was confirmed in a
browser the same day: both variants answer 404 and the hls.js demo player stops with a fatal level-load error, while
Lok Sabha plays at 1920 by 1080. Not verified: a signed-in load on the real site, iPhone fullscreen, and the time to
the offline card in a real browser.
- A browser check of the Live TV page on the dev server: the controls on Sansad TV, a fast fail and retry on Rajya
  Sabha, and the cold-load sequence with no layout shift and no homepage flash in a new tab.
- The owner's signed-in check on the deployed preview before release (the browser refuses tab sharing to automation,
  so this check needs a person at a computer).

## Scope

The files named in the [plan](../plans/2026-11-29-live-tv-release-fixes.md): `server/liveTvApi.mjs` and its test;
the fact-check hook, controller, CSS and client; `src/shell/liveTv/useHlsPlayer.js`; a new
`src/shell/liveTv/HlsControls.jsx`; the player region of `src/shell/LiveTvPage.jsx`; `src/shell/liveTv.css`;
`src/App.jsx` and its tests for the homepage flash; `src/shell/TerminalShell.jsx` for the lazy import; and
`src/shell/factcheck/factCheckFlag.js` for the layout decision.

## Exclusions

- No change to the Sansad stream addresses. Rajya Sabha stays offline until NIC publishes a working variant.
- No split of `src/shell/LiveTvPage.jsx`. That is deferred (F438).
- No change to sharing. Shared transcripts stay as they are (F442 records the one open question).
- No change to billing or to what the server charges.
- Deferred items are recorded in [open-work.md](../plans/open-work.md) (F438 to F443), not fixed here.
