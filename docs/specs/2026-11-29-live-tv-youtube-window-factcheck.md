# Spec: Live TV — fact-check a channel that plays only on YouTube (F426)

> **Status: Living.** Corrected in place while F426 is built; becomes Historical (dated) when it is released.

## Current state

Since F425, eleven channels flagged `playsOnYouTubeOnly` (and any channel refused at run time) show "<Channel>
plays only on YouTube · Watch on YouTube" instead of a player. Nothing plays in the page, so they cannot be
fact-checked: the fact-check captures the sound of the Live TV tab (`src/lib/factcheck/capture.js`,
`DISPLAY_MEDIA_OPTIONS` with `preferCurrentTab: true`).

## Expected outcome

1. The YouTube-only card gets a primary button **"Watch on YouTube and fact-check"** (the plain link stays).
   It opens the channel's live video (the watch URL the page knows, else the channel's live page) in a separate
   browser window (`window.open` in the click handler, a popup sized about 960 × 600 at the left, `opener` set to
   null), and sets the fact-check target for that channel: video id = the live video id when known (else none:
   the button is then a plain link), kind live, mode **external**.
2. While the target is external, the player area keeps the card and says what to do: "Sansad… / <Channel> is
   playing in its own window. Start the fact-check and, in the browser's prompt, choose that YouTube tab with
   'Also share tab audio' on." The panel works as for any live channel (start, claims, transcript, Stop).
3. In external mode the capture asks the browser for another tab: `preferCurrentTab` false, `selfBrowserSurface`
   'exclude', `surfaceSwitching` 'include', audio required. The normal mode is unchanged.
4. If the user closes the YouTube window, the capture ends and the session ends as it does when sharing stops
   today. Nothing claims a video position (no seek, no re-analysis) in external mode.
5. Choosing another channel or a pasted link leaves external mode.

## Acceptance

- Unit/page tests: the button exists only on YouTube-only cards with a known live id; clicking calls
  `window.open` with the watch URL and the popup features and sets the external target (kind live, the id);
  the capture options differ only in external mode; switching channel clears it; no seek offered.
- Owner's signed-in check (F375): a real session on Aaj Tak through the YouTube window with tab audio, then
  closing the window ends the session.

## Scope

`src/shell/LiveTvPage.jsx`, `src/shell/liveTv.css`, `src/lib/factcheck/capture.js`,
`src/shell/factcheck/factCheckController.js`, `src/shell/factcheck/useFactCheck.js`,
`src/shell/factcheck/factCheckText.js`, and their tests. The page also passes the two seek props of F427's fixed
interface to the panel (`canSeek`, `onSeekTo`).

## Exclusions

The panel's own files (F427 owns them); the server; prices.

## Risks

- Popup blockers: the window must open inside the click. If it is blocked, show "Your browser blocked the window"
  with the plain link.
- On macOS, Chrome shares the sound of a tab, not of a whole window; the YouTube popup is listed as a tab in the
  prompt (to be confirmed in the owner's check).
