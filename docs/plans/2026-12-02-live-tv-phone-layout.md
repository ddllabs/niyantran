# Plan: Live TV on phones, the watch-and-check layout (F500)

> **Status: Living (2026-12-02).** Nothing is built. Spec: [2026-12-02-live-tv-phone-layout.md](../specs/2026-12-02-live-tv-phone-layout.md).
> Tracked as F500 in [open-work.md](open-work.md); F500 to F509 assigned by the developer on 2026-12-02.

Integration branch: `task/livetv-phone-layout`, from `main` at `f726d073`, in its own checkout (not the main folder).

**How it runs (decided 2026-12-02: in parallel).** T1 to T4 run at the same time, each in a worktree the supervisor
creates from the integration branch, on `task/livetv-phone-t1` to `-t4`. Two stylesheets are shared, so the supervisor
first commits **anchored blocks** at the end of `liveTv.css` (T1, T2) and `factCheck.css` (T3, T4); each task adds its
rules only between its own two anchor comments and changes an existing rule only when its own rules replace it. The
tasks' other files are disjoint (see each scope). The supervisor merges the four branches into the integration branch,
resolves any overlap, runs the full checks, and then two independent Opus reviews read the diff. Task agents leave their
work uncommitted; the supervisor commits and merges. No task agent may delegate. Nothing is pushed and no pull request
is opened without the developer's exact go.

Models (coordination.md): Opus builds T1 (the page-height and pinning model, fullscreen, iOS) and T3 (dialog, focus and
the fragile panel tree); Sonnet builds T2 and T4; Haiku writes the documentation (`docs/design.md`); Opus reviews the
integrated diff, one review for T1 and T2 and one for T3 and T4, each given the code and the rules, not the builders'
conclusions.

## Fixed interfaces

- Only widths up to 600 px change. From 601 px the page is exactly as it is today, including the desktop grid from
  1081 px. Every existing desktop layout test passes without edits.
- Class names stay: `.ltv-page`, `.ltv-main`, `.ltv-player-stage`, `.ltv-video-container`, `.ltv-fcpill`,
  `.ltv-claimstrip-live`, `.ltv-nowplaying`, `.ltv-player-controls`, `.fc-panel`, `.fc-body`, `.fc-foot`, `.fc-option`.
- T1 defines two variables on `.ltv-page` under 601 px, and the other tasks only read them, each with a fallback so
  they work alone: `--ltv-top` (the phone top bar's height, fallback 56px) and `--ltv-bottom` (the bottom bar's height
  plus the safe area, fallback 56px).
- `--ltv-stage-h` is the height in px of the pinned stage itself (video plus, for a YouTube embed, its slim row). T2 writes it on `.ltv-page` from a `ResizeObserver` on `.ltv-player-stage` in
  `LiveTvPage.jsx`; T3 reads it to start the picker sheet below the video, with the fallback `calc(100vw * 9 / 16)`.
- T2 renders the YouTube slim row **inside** `.ltv-player-stage`, after `.ltv-video-container`, as `.ltv-ytbar`, so T1's
  pin covers it. T1 pins `.ltv-player-stage` as a whole and does not know about the row.
- T3 builds the sheet's focus handling with the existing `src/shell/liveTv/focusTrap.js` (read only; a needed change
  is reported, not made) and needs no change to `LiveTvPage.jsx`.
- T4 is style-only on the running panel; a markup change it needs is reported to the supervisor, not made.
- Test files: each task updates only the tests of its own scope; a test outside it that breaks is reported.
- The player kinds are told apart by the conditions the page already has (the HLS mode, the YouTube iframe, a card).
  No new playback state is added.
- The fact-check panel's element tree stays identical across its states (focus depends on the order). Move styles
  first; move an element only when a task names it.
- No change under `supabase/`, `server/` or `api/`.

## T1 — Bound the phone page so the video can be pinned

Outcome: under 601 px the page fills the space between the top bar and the bottom bar and has one scroller (the area
below the video), so the video stays under the top bar. The cause is in the spec's current state.

- Write scope: `src/shell/liveTv.css` (the T1 anchored block, plus removing the old sticky rules it replaces),
  `src/shell/mobileNav.css` (only to expose the two bar heights as variables), `src/shell/liveTvLayout.mobile.test.js`,
  `src/shell/liveTvLayout.test.js`, `src/shell/factcheck/LiveTvPage.layout.test.jsx`, and a new test beside them.
  Model: Opus.
- First write the failing guard (spec A2) and show it fails on today's CSS; then fix.
- Keep fullscreen working (the stage keeps its own container), the iOS toolbar resize (dynamic viewport units) and the
  keyboard (the paste field).
- Done when A2 and A3 hold at the four sizes, the test fails with the height limit removed, and the old sticky tests
  are updated with the reason.

## T2 — Selector row, now playing and the player-specific controls

Outcome: spec "Phone layout" items 2 to 5, for all three player kinds.

- Write scope: `src/shell/LiveTvPage.jsx`, `src/shell/liveTv/NowPlaying.jsx`, `src/shell/liveTv/ChannelBar.jsx`,
  `src/shell/liveTv/LinkForm.jsx`, `src/shell/liveTv/LowerTabs.jsx`, `src/shell/liveTv/HlsControls.jsx`,
  `src/shell/liveTv.css` (the T2 anchored block only), `src/shell/liveTv/channelBar.css`,
  `src/shell/liveTv/pasteLink.css`, and the tests of these files (`liveTv/channelBar.layout.test.js`,
  `liveTv/ChannelBar.test.jsx`, `liveTv/HlsControls.test.jsx`, `LiveTvPage.*.test.jsx`, `liveTvTabs.test.jsx`).
  Model: Sonnet. Also writes `--ltv-stage-h` (see Fixed interfaces) and the first-lower-tab default (D5).
- Icon buttons Channels and Paste a link beside the segments; the paste field closed by default; Follow as a star;
  the name on one line with the badge and one detail line; the contextual chip row; Reload feed on the stream bar.
- YouTube embed: the slim row under the video (Unmute, Reload feed, Fullscreen, status chip); nothing of ours in the
  player's bottom 48 px or top corners; no Pause of ours. Link-out and offline cards keep no player controls.
- Done when A4 and A5 hold, every button that exists today is still reachable (list them in the result), and the
  bridge and fullscreen tests pass unchanged.

## T3 — The idle card and the picker as a bottom sheet

Outcome: spec items 6 and 7.

- Write scope: `src/shell/factcheck/FactCheckPanel.jsx` (the entry and the choosing view; T3 is the only task that
  edits this file), `src/shell/factcheck/factCheck.css` (the T3 anchored block), `src/shell/factcheck/factCheckText.js`
  (only if a label changes), the fixture `panel-choosing.html`, and the panel tests that cover the entry and the
  choosing view (`FactCheckPanel.test.jsx`, `FactCheckPanel.f491Pin.test.jsx` and the fixtures it reads).
  Model: Opus.
- The sheet is a dialog: focus in, Escape closes, focus returns to the start button, the page behind is inert; Start and
  Cancel pinned; it starts below the pinned video (`--ltv-stage-h`).
- Done when A1 and A6 hold, the panel pin tests (39 captured renders, F491) pass or are updated with the reason, and
  Opus has reviewed the focus handling.

## T4 — The running panel

Outcome: spec item 8, sized and spaced to the scale.

- Write scope: `src/shell/factcheck/factCheck.css` (the T4 anchored block), the fixtures `panel-running.html` and
  `panel-ended.html`, and the panel tests for the running, ended and error views (`FactCheckPanel.live.test.jsx`,
  `FactCheckPanel.tabs.test.jsx` and their kin). Style only: it does not edit `FactCheckPanel.jsx`. Model: Sonnet.
- The status row with Stop and the paste-link button; the microphone notice; tabs; tally tiles in one scrolling row;
  the "Now hearing" line; claim cards; verdicts keep glyph and label.
- Done when A2 and A4 hold while checking, ended and in error, and the claim strip still clears YouTube's bar.

## T5 — Polish, proof and documents

- Write scope: the same files for fixes only, `docs/design.md` (its mobile section is out of date for Live TV), this
  plan's result section, the spec's status, and `open-work.md`.
- Sizes (44 px tap areas, the 11 px floor), dark theme, reduced motion, the lower-tab default if D5 is agreed.
- Record A1 to A8 with numbers. A9 (two real devices) is handed to the developer with the exact steps.
- Done when every item in the spec's acceptance list has an executed result or an honest "not run".

## Not in this plan

Landscape phones (D2) and any change from 601 px up. If D2 is agreed it gets its own task and spec section.

## Verification commands

Run per task, then all of them before the branch is offered for review:

```bash
npm run lint
npm test -- src/shell
npm run build
npm run check:bundle
```

`npm test` in full before the final report. The Deno suites and the SQL fixtures are not needed, because nothing under
`supabase/` changes; CI still runs them. Browser measurements (A1 to A6) use a harness page that renders the real
markup with the built CSS at the four sizes (the F402 method), because the signed-in page needs the developer's own
sign-in. The final look is checked on the Vercel preview of the pushed branch.

## Release

Frontend only: no migration and no function deploy. After the developer's go: an up-to-date pull request, both CI
jobs green, the preview checked by the developer and the client, then merge. Rollback is reverting the merge.
Sequence the release away from any change to `liveTv.css` or `factCheck.css` by another task.

## Result (2026-12-02)

Built on `task/livetv-phone-layout` (T1 to T4 in parallel, the documentation task, two independent Opus reviews and one
fix round). Local only: not pushed, no pull request.

**Executed on the final branch:** `npm run lint` exit 0; `npm run build` exit 0; `npm test` 631 files and 11,515 tests
passed. `npm run check:bundle` fails (185,418 bytes gzip against 182,508), and fails the same on `main` `f726d073`
(185,421); it is not part of CI and is recorded as F502. Each new guard was shown to fail with its defect restored.

**Measured in headless Chrome** (throwaway harnesses outside the repository, real CSS, hand-built markup from the page's
class names, widths 320, 360, 390 and 430; the page height was checked in a mirror of the real shell tree):
- A2: after scrolling 1,000 px the stage's top is 0 px from the top bar's bottom edge in every variant, with and
  without `marketing.css`. A3: no sideways scroll beyond the scrollbar's width.
- Page-level residue: with `marketing.css` loaded the document still scrolls 40 px (F501); `overscroll-behavior-y:
  contain` limits it.
- Keyboard focus lands 12 px below the pinned stage (it was 30 to 40 px under it before the fix).
- A4 (running panel, light and dark): no control under 44 by 44 px, no text under 11 px.
- A6: Start and Cancel are visible without scrolling the sheet at 390 by 844 and 360 by 640; on a short page the sheet's
  top meets the video's bottom edge exactly.
- A1: the idle card's start button is 44 px tall and full width; its bottom edge is 182 px below the panel's top, which
  puts it about 117 px above the bottom bar on an assumed layout at 390 by 844. Not measured on the real integrated page.

**Review findings fixed:** focus hidden under the YouTube row (scroll padding now uses the real stage height); the
fact-check status lost in fullscreen on a phone; the T4 gap overriding the idle card's gap (cascade); the sheet covering
the video on a page too short to pin; the Follow button's keyboard order; a dead Fullscreen button on iPhone Safari;
`--ltv-stage-h` written on desktop; a vacuous HlsControls test; focus return after "Re-analyze this block"; a 10 px
font; the missing `addListener` fallback.

**Not measured or not done:** the real signed-in page, fullscreen, iOS (toolbar, keyboard, VoiceOver), a real YouTube
iframe and its bar height, and A9 (the two real-device sessions: one iPhone, one Android, one minute each). Known
limits: `inert` marks only what exists when the sheet opens; the page behind the sheet can still scroll; the channel bar's
skeleton still draws the old row. Landscape phones (D2) are not built. Next: the developer's go to push the branch for a
preview and a pull request.
