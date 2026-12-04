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

1. **Stream-data capture.** Executed in the same simulator: the audio fragments hls.js appends (`BUFFER_APPENDING`, type `audio`; the first is the init segment), joined to the init segment and given to `decodeAudioData`, decode to real audio (three 10 s segments, 48 kHz stereo, peaks 0.24 to 0.26). On iPhone and iPad, when hls.js is playing the channel, the element route takes its audio from those fragments instead of from Web Audio, unless a muxed `audiovideo` fragment has been seen (fragments need not have arrived yet: the path this replaces is the one measured silent).
   - The pieces sent to the server are unchanged in form (16 kHz mono WAV pieces from the existing piece cutter).
   - The audio follows what the viewer has watched: samples are released up to the video's `currentTime`, never ahead of it. While the video is paused, buffering, or the audio for the current position has not arrived, silence is fed, so the piece timeline stays on the wall clock like every other route. A stream reload drops what was queued. A seek forward drops what lies before the new position; a seek back replays the fragments still kept from the new position, so the audio continues.
   - The decoded queue is bounded (drop the oldest beyond about 60 s). Encoded fragments are kept for up to 64 fragments or 600 s (about 6 MB at the measured size), because hls.js buffers minutes ahead of a viewer who is behind live; only fragments within 30 s of the video are decoded.
   - A fragment that fails to decode, or whose decode has not answered in 5 s, is skipped; if no fragment has decoded when the first piece is due, the existing silent-session safeguards apply unchanged.
   - Where hls.js is not playing (iOS before 17.1) or gives only muxed `audiovideo` fragments, nothing changes.
   - The session's stored route stays `element`; the capture handle's `path` is `segments`.
   - Other platforms are untouched: Android and desktop keep `captureStream` / `createMediaElementSource`.
2. **Diagnostics.** The `factcheck_capture` event of every phone-route session (element or microphone) gains a `diag` object of fixed keys, numbers, booleans and short enumerated strings only (no free text, no identifiers, no addresses): capture `path`; context `rate`; `pieces` and `silentPieces`; `peak` (highest piece peak, 3 decimals); for the microphone the applied `ec`, `ns`, `agc` and `micRate`; `audioSession` type at the end; the element's or page player's `muted`, `volume`, `paused` at the end where known; `playback` (`hls`, `native`, `youtube`, `other`); `os` (major.minor as a number parsed from the user agent, else null); `speed` (the video's playback rate at the end); `browser` (`safari`, `chrome`, `firefox`, `edge`, `samsung`, `other`). The server accepts the event as today (check `server/analyticsApi.mjs` limits; add validation for this event's props: known keys only, bounded values). All 17 keys are always present, null where unknown. The diagnostics can never cost the session its event: the page sends the three base props alone if building `diag` fails, and the server stores a valid event without an invalid `diag` instead of refusing it.

## Acceptance evidence

- Unit tests for the fragment source, the pacing (release up to `currentTime`, silence when paused or starved, drop on seek, bounded queue), route choice (iOS with separate audio fragments uses `segments`; Android, desktop, iOS without hls.js do not), and the `diag` shape and its server validation. Each new guard shown failing against the defect first.
- `npm run lint`, `npm test`, `npm run build`, the router import check, the Deno suite.
- In the iOS simulator, a harness page that imports the real `capture.js` and plays the live stream through hls.js produces non-silent pieces through the `segments` path (supervisor runs this).
- Not provable here: a real iPhone session. Recorded as owed.

## Evidence (2026-12-04 and 2026-12-05)

- iOS 18.0 simulator, Safari, live `lstv.m3u8`, a harness page bundling this branch's `capture.js` and `segmentAudio.js` with hls.js 1.5.17, video muted. Run 1: path `segments`, five pieces with peaks 0.21 to 0.22, a silent piece after the video was paused, `stop()` resolved and `onEnded('stopped')` fired. Run 2 (after the review fixes): four pieces with peaks 0.24 to 0.25 across a 15 s seek back, then silent pieces after the pause.
- Known limits, recorded in F554: no real iPhone session yet; a playback speed other than 1 loses audio (the speed is in `diag`); a backward jump under 0.5 s is treated as jitter; a channel with much shorter fragments would keep less than ten minutes encoded.

## Scope

`src/lib/factcheck/capture.js` and a new `src/lib/factcheck/segmentAudio.js`; `src/shell/liveTv/useHlsPlayer.js` (expose the fragment tap); `src/shell/LiveTvPage.jsx`, `src/shell/factcheck/factCheckController.js`, `useFactCheck.js` (wiring and `diag` only); `server/analyticsApi.mjs` (validation for `factcheck_capture`); their tests.

## Exclusions

No change to charging, the Edge Functions, the database, the microphone route's behaviour, YouTube channels, the mic-check tool, or the Insights pages. No fix for iOS before 17.1. No new kill switch: `phone_capture.element` and `phone_capture.ios` already turn this route off.

## Plan

1. **T1, stream-data capture** (`segmentAudio.js`, `capture.js`, `useHlsPlayer.js`, wiring, tests).
2. **T2, diagnostics** (`factCheckController.js`, `server/analyticsApi.mjs`, tests). After T1; same agent, sequential (shared files).
3. Independent review; supervisor runs the full checks and the simulator proof, commits, opens the pull request.
