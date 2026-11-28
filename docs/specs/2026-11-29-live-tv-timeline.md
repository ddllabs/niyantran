# Spec: Live TV — a timed transcript linked to the claims (F427)

> **Status: Living.** Corrected in place while F427 is built; becomes Historical (dated) when it is released.

## Current state (read 2026-11-29)

- Each transcript line carries `startMs` (from the session's capture start) in `src/lib/factcheck/session.js`,
  but no time is shown and the transcript download is plain text without times.
- Claims carry `position_s` (video time) only for recorded videos; live claims have no time. The server returns
  claims per submitted turn, and the client knows each turn's piece numbers (`seqs`).
- For shareable recorded sessions the session samples the video position per piece (`posByPiece`).
- The PDF (`src/shell/factcheck/claimPdf.js`) lists claims (verdict, reason, sources, "Time" for recorded) and no
  transcript. Saved sessions keep claims, not the transcript (that is a later, separate step).

## Owner decisions (2026-11-29)

Recorded videos show the video time; live shows the time of day (IST). PDF: excerpts under each claim and the full
transcript as an appendix with a tick box (on by default). Clicking a line on a recorded video moves the video
there. Subtitles as .srt only. Saved transcripts are a separate later step. The item-5 polish goes here.

## Expected outcome

1. **Times on transcript lines**, subtitle style, in the Transcript tab: recorded → video time (`12:34` or
   `1:02:03`), from the per-piece sampled position when it is reliable, else the session time; live → time of day
   (`14:32:05`, the browser's local time zone, labelled IST when the zone is Asia/Kolkata). The newest line is
   marked while live.
2. **Claims linked to the transcript.** Each claim knows the lines it came from (its turn's pieces). The claim card
   shows its time; clicking it (a "See in transcript" control) opens the Transcript tab at that line with the
   claim's quote highlighted (whole line when the quote cannot be matched). Lines that produced a claim carry a
   small verdict marker; activating it shows that claim.
3. **Moving the video (recorded only).** When the panel gets `canSeek` true and `onSeekTo(seconds)`, clicking a
   line's time or a claim's time moves the video there. Live, HLS and external (F426) sessions: highlight only.
4. **Downloads.** "Download subtitles (.srt)" beside the transcript download: recorded → timecodes on the video's
   time; live → from the session start, with a first cue stating the real start time. The text download gains
   the times.
5. **PDF.** Under each claim, its time and the two or three transcript lines around it. A tick box "Include full
   transcript" (on by default) adds the whole timed transcript as an appendix. Measure the size of a 30-minute
   Hindi session; if it is large, reduce image resolution for appendix lines.
6. **Polish (item 5).** The price line ("N credits a minute · N held") leaves the scrolling body (into the Stop
   button's title and the Summary tab); the panel does not jump in height when a session ends.

## Acceptance

Tests for each item; rendered checks in the static preview (running and ended sessions, recorded and live); a
generated PDF and .srt opened and checked; the 440 px top row unchanged.

## Scope

`src/lib/factcheck/session.js` and its tests (data); the panel files (`FactCheckPanel.jsx`, `factCheck.css`,
`FactCheckTabs.jsx`, `TranscriptTools.jsx`, `panelStatus.js`) and tests (panel); `transcriptTools.js`,
`claimExport.js`, `claimPdf.js`, `ClaimExport.jsx` and tests (downloads).

## Exclusions

Saved transcripts for past sessions (needs a migration; later); `LiveTvPage.jsx` (F426 passes the seek props);
`factCheckText.js` (F426 owns it; new strings go in the files that use them).
