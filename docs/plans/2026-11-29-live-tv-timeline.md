# Plan: Live TV — YouTube-window fact-check (F426) and the timed transcript (F427)

> **Status: Living.** Corrected in place while the tasks run; Historical (dated) once both are released.

Specs: [F426](../specs/2026-11-29-live-tv-youtube-window-factcheck.md),
[F427](../specs/2026-11-29-live-tv-timeline.md). Integration branch `task/livetv-timeline`; one worktree per
task, branched from it; task agents leave work uncommitted; the supervisor commits, merges into the integration
branch and runs the full checks.

## Order

| Wave | Task | Branch | Depends on |
|---|---|---|---|
| 1 | A — F426 YouTube window | `task/livetv-tl-yt` | — |
| 1 | T1 — session data | `task/livetv-tl-data` | — |
| 1 | T3 — formatters and downloads | `task/livetv-tl-exports` | — |
| 2 | T2 — panel | `task/livetv-tl-panel` | T1, T3 merged into the integration branch |
| 3 | Review (Opus), fixes, full suite, rendered checks, PR | integration | all |

Write scopes are disjoint inside a wave. Nobody edits another task's files; a needed change is reported.

## Fixed interfaces

### Session snapshot (T1 produces, T2 and T3 consume)

`createFactCheckSession(...).getState()` gains, without changing any existing field:

- `startedAt: number | null` — epoch ms of the capture start the line times are measured from (null when idle).
- `videoKind: 'live' | 'recorded' | null`.
- Every transcript line: `{ seq, text, startMs, atMs, videoS }`
  - `atMs` = `startedAt + startMs` (epoch ms, the time of day it was heard).
  - `videoS` (recorded only, else `null`): the per-piece sampled position when there is one
    (`posByPiece.get(seq).posStartS + overlapMs / 1000`), else `startPositionS + startMs / 1000` when
    `startPositionS` is known, else `null`. Rounded to 3 decimals.
- Every claim gains `lineSeqs: number[]` (sorted piece numbers of the turn batch that first produced it; kept
  when the claim is later updated), `atMs` (`startedAt + turn.startMs`) and `videoS` (the `videoS` of its first
  line when known, else the recorded `position_s`, else `null`). `position_s` is unchanged.
- A `lineSeqs` entry may name a piece with no line (merged away); consumers must tolerate it.

### `src/shell/factcheck/timeline.js` (T3 writes, pure, T2 consumes)

```js
formatVideoTime(seconds)                 // 5 -> '0:05', 754 -> '12:34', 3723 -> '1:02:03'; non-finite -> ''
formatClockTime(epochMs, timeZone?)      // '14:32:05' (24 h) in timeZone (default: the browser's)
zoneLabel(timeZone?)                     // 'IST' for Asia/Kolkata or Asia/Calcutta, else Intl short name
lineTime(line, { kind, timeZone? })      // { label, seconds }  recorded: label from videoS (else startMs/1000),
                                         //   seconds = videoS (null when unknown); live: label = clock time, seconds null
claimTime(claim, { kind, timeZone? })    // same shape from claim.videoS / claim.atMs
claimLineIndex(claim, lines)             // index of the line the claim came from: among lines whose seq is in
                                         //   claim.lineSeqs, the one containing the quote, else the first; -1 if none
quoteRange(text, quote)                  // { start, end } of the quote in text (case/space-insensitive), or null
excerptFor(claim, lines, around = 1)     // the claim's line plus `around` lines each side, in order ([] if none)
buildSrt({ lines, kind, startedAt, timeZone? })  // SubRip text, see below
srtFileName({ title, date, timeZone? })  // like transcriptFileName, ending .srt
```

SRT: cues numbered from 1, `HH:MM:SS,mmm --> HH:MM:SS,mmm`, CRLF-free `\n` line ends, a blank line between
cues. Recorded: cue start = `videoS` (else `startMs / 1000`). Live: cue start = `startMs / 1000`, and a first cue
`00:00:00,000 --> 00:00:03,000` reading `Recorded live from 14:32:05 IST on 2026-11-29` precedes the lines. End =
next cue's start, capped at start + 7 s; the last cue lasts 4 s; an end never precedes its start.

### Panel props (F426 passes, T2 reads)

`<FactCheckPanel canSeek={boolean} onSeekTo={(seconds) => void} ... />` — `canSeek` true only for a recorded
YouTube video in the page (not live, not HLS, not the YouTube window). The panel never seeks without both.

### PDF (T3 extends, T2 passes)

`sessionPdfBytes({ ...existing, lines = [], kind = null, startedAt = null, includeTranscript = true })`. Each
claim item gets its time and `excerptFor` lines (with their `lineTime` labels) under it; when
`includeTranscript` and lines exist, an appendix "Transcript" lists every line with its time. Past sessions pass
no lines (unchanged output).

## Tasks

### A — F426 (Sonnet)

Scope: `src/shell/LiveTvPage.jsx`, `src/shell/liveTv.css`, `src/lib/factcheck/capture.js`,
`src/shell/factcheck/factCheckController.js`, `src/shell/factcheck/useFactCheck.js`,
`src/shell/factcheck/factCheckText.js`, their tests and new test files.

- `capture.js`: export `EXTERNAL_DISPLAY_MEDIA_OPTIONS` (video true, the same audio options,
  `preferCurrentTab: false`, `selfBrowserSurface: 'exclude'`, `surfaceSwitching: 'include'`,
  `systemAudio: 'include'`); `startCapture({ ..., external = false })` uses it when true.
- Controller/useFactCheck: an `external` flag on the target/video passes a capture that calls
  `startCapture({ ...opts, external: true })` to `createSession` (the session's injected `capture`), and gives
  no position and no seek.
- Page: the button on the YouTube-only card, the popup (`window.open(url, 'niyantran-yt', features)` inside the
  click; `noopener`), blocked-popup text, external mode cleared on channel change or pasted link, the
  instruction text, and `canSeek` / `onSeekTo` for the panel.
- Verify: focused tests, `npm run lint`, `npm run build`.

### T1 — session data (Sonnet)

Scope: `src/lib/factcheck/session.js` and its tests (new test file allowed). Implement the snapshot fields above.
Prove each with a test that fails without the change. Verify: focused tests, lint.

### T3 — formatters and downloads (Sonnet)

Scope: new `src/shell/factcheck/timeline.js` and its test; `transcriptTools.js`, `claimExport.js`,
`claimPdf.js`, `ClaimExport.jsx` and their tests. Implement `timeline.js` and the PDF extension above; measure a
generated PDF for a 30-minute Hindi transcript (about 180 lines of Devanagari) with the real rasteriser stubbed
by a fixed-size image, and report the size; keep the past-sessions PDF unchanged. Verify: focused tests, lint.

### T2 — panel (Sonnet, wave 2)

Scope: `FactCheckPanel.jsx`, `factCheck.css`, `FactCheckTabs.jsx`, `TranscriptTools.jsx`, `panelStatus.js` and
their tests. Times on lines (recorded video time, live clock + zone label once in the tab header), newest line
marked while live, claim time + "See in transcript", verdict markers on lines, seek on click when `canSeek`,
"Download subtitles (.srt)" and timed text download, the "Include full transcript" tick box (on by default)
beside the PDF button, the price line moved out of the scrolling body, no height jump when a session ends.
Verify: focused tests, lint, the static preview render (running/ended, recorded/live, 440 px).

## Review and acceptance

Opus reviews each wave's diff against the specs (correctness, accessibility, no regressions in the 440 px top
row). Supervisor: full `npm test` with two shuffle seeds, `npm run lint`, `npm run build`, the router import,
rendered screenshots, an opened .srt and PDF. The owner's signed-in checks go to F375.
