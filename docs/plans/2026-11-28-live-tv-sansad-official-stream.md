# Plan: Live TV — Sansad TV from the official NIC stream (F425)

> **Status: Living.** Spec: [2026-11-28-live-tv-sansad-official-stream.md](../specs/2026-11-28-live-tv-sansad-official-stream.md).

Integration branch `task/livetv-sansad-hls`, from `task/livetv-live-transcript` (pull request 256) at `4b14a88c`,
because both change the page. Two tasks run at the same time in supervisor-created worktrees; write scopes are
disjoint; the channel fields below are fixed first.

## Fixed interface (channel fields from the server, in `/api/livetv/channels` and the catalogue)

- HLS channels: `source: 'hls'`, `hlsUrl` (the master playlist), `streamId` (`nic-lstv` / `nic-rstv`, the
  fact-check video id), `sourceCredit` ("Sansad TV via NIC webcast"), `sourceUrl` ("https://webcast.gov.in/"),
  `channelUrl` (Sansad TV's YouTube channel, the fallback), `status` `'live'` or `'offline'` from the playlist
  check. No `defaultVideoId`/`embedUrl` for them, and `/api/livetv/videos?channel=<hls channel>` answers
  `{ ok: true, status, liveVideo: null, recentVideos: [], upcomingVideos: [], dataOrigin: 'hls' }` without any
  YouTube call (the page does not need to call it).
- YouTube-only channels: `playsOnYouTubeOnly: true` on the eleven channels of the spec.
- Channel ids: `sansad-tv` (Sansad TV 1 · Lok Sabha), `sansad-tv-2` (Sansad TV 2 · Rajya Sabha).

## Task S — server and data (Sonnet, worktree `task/livetv-sansad-s`)

Spec items 1, 5 (server side), 6 (the flag). Write scope: `server/liveTvApi.mjs`, `server/liveTvChannels.mjs`,
`src/lib/liveTvChannelNames.js`, and tests under `src/lib/` for Live TV (`liveTv*.test.js`, `routerLiveTvCache*`).

## Task H — player and page (Sonnet, worktree `task/livetv-sansad-h`)

Spec items 2, 3, 4, 5 (page side), 6 (page side). Write scope: `package.json` and `package-lock.json` (add
`hls.js` at an exact version, via `npm install --save-exact`), new `src/shell/liveTv/useHlsPlayer.js` (same
returned shape as `useYoutubePlayer`: a ref for the media element, `requestMute`, `seekS` returning false,
`getPositionS`, `getPosition`, with `onMutedChange`, `onError`), `src/shell/LiveTvPage.jsx`, `src/shell/liveTv.css`,
`src/shell/liveTv/channelView.js`, `src/shell/liveTv/ChannelBar.jsx`, `src/shell/liveTv/ChannelCard.jsx`, and tests
under `src/shell/` (`LiveTvPage*.test.jsx`, `src/shell/liveTv/*.test.*`, `src/shell/factcheck/LiveTvPage*.test.jsx`).

## Verification (each task)

`npx vitest run src/lib/liveTv src/shell/LiveTvPage src/shell/liveTv src/shell/factcheck src/shell/liveTvLayout`,
`npm run lint`, `npm run build`, router import. New guards proved to fail without the change. Fake timers and
global stubs restored in `afterEach`.

## Supervisor

Review both diffs, merge, play both channels in a browser page built from the real components and measure the
acceptance list, independent review, full suite in a shuffled order, then show the owner before any merge to
`main` (after pull request 256).
