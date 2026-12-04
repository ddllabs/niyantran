# F554: Fact-check on iPhone: Sansad TV from the stream's own audio, and facts from every silent phone session

> **Status: Normative.** Spec and plan in one file; the tracker entry is F554 in `docs/plans/open-work.md`. Related: F495 (iPhone microphone), F491 to F496.

## Current state

- On a phone, an HLS channel (Sansad TV 1 and 2) is fact-checked by reading the page's `<video>` (the "element" route): `captureStream()` where it exists, else `createMediaElementSource` (`src/lib/factcheck/capture.js`).
- iPhone Safari has no `captureStream`. From iOS 17.1 it has `ManagedMediaSource`, so `hls.js` plays the stream (`src/shell/liveTv/useHlsPlayer.js`); before that Safari plays it itself.
- A session's one `factcheck_capture` analytics event carries `{ route, platform, outcome }` only.

## Problem

1. **Sansad TV on iPhone captures silence.** Read on NTER: both iPhone element sessions (2026-12-02) ended `no_sound`, 1 minute charged each. Executed 2026-12-04 in the iOS 18.0 simulator (Safari, live `lstv.m3u8`, a test page outside the repository): `createMediaElementSource` read a peak of 0 with the video playing and unmuted, for hls.js playback and for Safari's own; the same code on a plain audio file read 0.37, so the measurement works.
2. **A silent phone session says nothing about why.** The microphone route on iPhone (F495) is silent too and its cause cannot be found without a device; the event has no sound level, no version and no audio settings.

## Expected outcome

1. **Stream-data capture.** Executed in the same simulator: the audio fragments hls.js appends (`BUFFER_APPENDING`, type `audio`; the first is the init segment), joined to the init segment and given to `decodeAudioData`, decode to real audio (three 10 s segments, 48 kHz stereo, peaks 0.24 to 0.26). On iPhone and iPad, when hls.js is playing the channel and gives separate audio fragments, the element route takes its audio from those fragments instead of from Web Audio.
   - The pieces sent to the server are unchanged in form (16 kHz mono WAV pieces from the existing piece cutter).
   - The audio follows what the viewer has watched: samples are released up to the video's `currentTime`, never ahead of it. While the video is paused, buffering, or the audio for the current position has not arrived, silence is fed, so the piece timeline stays on the wall clock like every other route. A seek or a stream reload drops what was queued.
   - The decoded queue is bounded (drop the oldest beyond about 60 s).
   - A fragment that fails to decode is skipped; if no fragment has decoded when the first piece is due, the existing silent-session safeguards apply unchanged.
   - Where hls.js is not playing (iOS before 17.1) or gives only muxed `audiovideo` fragments, nothing changes.
   - The session's stored route stays `element`; the capture handle's `path` is `segments`.
   - Other platforms are untouched: Android and desktop keep `captureStream` / `createMediaElementSource`.
2. **Diagnostics.** The `factcheck_capture` event of every phone-route session (element or microphone) gains a `diag` object of fixed keys, numbers, booleans and short enumerated strings only (no free text, no identifiers, no addresses): capture `path`; context `rate`; `pieces` and `silentPieces`; `peak` (highest piece peak, 3 decimals); for the microphone the applied `ec`, `ns`, `agc` and `micRate`; `audioSession` type at the end; the element's or page player's `muted`, `volume`, `paused` at the end where known; `playback` (`hls`, `native`, `youtube`, `other`); `os` (major.minor parsed from the user agent, else null); `browser` (`safari`, `chrome`, `firefox`, `edge`, `samsung`, `other`). The server accepts the event as today (check `server/analyticsApi.mjs` limits; add validation for this event's props: known keys only, bounded values).

## Acceptance evidence

- Unit tests for the fragment source, the pacing (release up to `currentTime`, silence when paused or starved, drop on seek, bounded queue), route choice (iOS with separate audio fragments uses `segments`; Android, desktop, iOS without hls.js do not), and the `diag` shape and its server validation. Each new guard shown failing against the defect first.
- `npm run lint`, `npm test`, `npm run build`, the router import check, the Deno suite.
- In the iOS simulator, a harness page that imports the real `capture.js` and plays the live stream through hls.js produces non-silent pieces through the `segments` path (supervisor runs this).
- Not provable here: a real iPhone session. Recorded as owed.

## Scope

`src/lib/factcheck/capture.js` and a new `src/lib/factcheck/segmentAudio.js`; `src/shell/liveTv/useHlsPlayer.js` (expose the fragment tap); `src/shell/LiveTvPage.jsx`, `src/shell/factcheck/factCheckController.js`, `useFactCheck.js` (wiring and `diag` only); `server/analyticsApi.mjs` (validation for `factcheck_capture`); their tests.

## Exclusions

No change to charging, the Edge Functions, the database, the microphone route's behaviour, YouTube channels, the mic-check tool, or the Insights pages. No fix for iOS before 17.1. No new kill switch: `phone_capture.element` and `phone_capture.ios` already turn this route off.

## Plan

1. **T1, stream-data capture** (`segmentAudio.js`, `capture.js`, `useHlsPlayer.js`, wiring, tests).
2. **T2, diagnostics** (`factCheckController.js`, `server/analyticsApi.mjs`, tests). After T1; same agent, sequential (shared files).
3. Independent review; supervisor runs the full checks and the simulator proof, commits, opens the pull request.
