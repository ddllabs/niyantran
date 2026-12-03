# Live TV on phones: the watch-and-check layout (F500)

> **Status: Living (2026-12-02).** Written for the branch `task/livetv-phone-layout`, cut from `main` `f726d073`.
> Builds on the phone rules of the [layout spec](2026-11-19-live-tv-layout.md) (F366), the
> [fact-check on phones spec](2026-12-01-factcheck-on-phones.md) (F493) and the
> [phone chat layout](2026-11-29-phone-chat-layout.md) (F433). Tracked as F500 in
> [open-work.md](../plans/open-work.md) (F500 to F509 assigned by the developer on 2026-12-02). The
> implementation plan is [2026-12-02-live-tv-phone-layout.md](../plans/2026-12-02-live-tv-phone-layout.md).
>
> **Amended 2026-12-02 (F527 (1), [close-out spec](2026-12-02-mobile-closeout.md)):** the phone layout now applies up to
> 768 px, the shell's phone width, instead of 600 px; read "600 px" below as 768 px and "601 px" as 769 px. CSS and script
> share `PHONE_QUERY` from `src/shell/backStack.js`.

The client asked for a different phone layout for Live TV and supplied an inspiration screenshot: the video stays in
the top half of the screen and the fact-check panel scrolls in the bottom half, as on YouTube. The screenshot and the
design canvas the developer used to choose the look are kept outside the repository; this spec states the target in
plain requirements. Behaviour does not change: the fact-check, billing, capture routes, verdict names, stored data and
channel list stay as they are. Only the arrangement, the sizes and where the controls sit change.

## Current state (read 2026-12-02)

Measured by rendering the signed-in production page in a 390 px wide frame in desktop Chrome (no touch, desktop user
agent), and confirmed by reading the code. Nothing was started or paid for.

- **Order at 390 px**: top bar, channel card (three segments, the channel strip, a "Channels" button), the video
  (351 by 207 px), the now-playing row, five action buttons in three rows (Follow, Pause, Unmute, Fullscreen, Reload
  Feed), a "Paste a link" button, the fact-check card, then the tabs. The page is about 1,400 px tall and the
  fact-check start button sits at about 885 px, below the first screen.
- **The video does not stay pinned.** Under 601 px `liveTv.css` makes the stage sticky (`.ltv-player-stage`,
  `position: sticky; top: 0`). Its nearest scroll container is `.ltv-main` (`overflow-y: auto`), and on phones that box
  has no height limit: it grows to its content and never scrolls (measured: scroll height equals client height, offset
  stays 0 after a 700 px scroll). The document scrolls instead, so the sticky box has nothing to stick against and the
  video scrolls away.
- **Sizes**: 13 controls are 40 px high; 22 text elements are 11 px. There is no horizontal page scroll at 390, 360 or
  320 px; the channel chips scroll sideways in their own strip, the arrows are hidden on phones and the third chip is
  cut at the edge.
- **Repetition**: the channel name shows in the chip, in the title and in the fact-check headline.
- **The picker** ("Choose a length": balance, muted-video warning, eight lengths, seven bullets, Start, Cancel) is
  longer than a screen, so Start is reached by scrolling.
- **The first lower tab** ("Channel Videos (0)") is selected and empty; the content is under "My sessions".
- **Three kinds of player** (read from `LiveTvPage.jsx`, `NowPlaying.jsx`, `liveTv/HlsControls.jsx`):
  - an HLS stream (Sansad TV channels) with our own control bar on the video (play, mute, volume, jump to live,
    fullscreen); the page then hides its separate Pause, Mute and Fullscreen buttons;
  - a YouTube iframe (`youtube-nocookie`, player API on, YouTube's own controls on): YouTube draws a control bar along
    the bottom and title and menu icons along the top. Mute and unmute go through the player bridge without a reload;
    our Pause replaces the player with a "paused" card; our Fullscreen fullscreens our own container so the claim
    strip stays visible, and does nothing where the device has no fullscreen API (iPhone Safari);
  - cards with no video (channels that play only on YouTube, offline, connecting, refused, not live, link blocked).
- **Over the video today**: the "Fact-check on" pill top-right (no pointer events) and the claim strip, raised 64 px
  "to clear YouTube's own control bar" (`liveTv.css`).
- **"Phone" means two things**: a narrow window (Live TV CSS up to 600 px, the shell up to 768 px) and a device with no
  tab sharing (`view.capture` in the fact-check panel, which picks the microphone or stream route). A YouTube video or a
  pasted link on a phone is heard through the microphone; a Sansad stream is read from the page's video.

## Problem

- Little of the first screen shows the real content: about half of it is the channel card and a column of large
  buttons, and the fact-check start button is below the fold.
- The video scrolls away, so the user cannot watch and read claims at once.
- Five rarely used buttons take as much room as the video's own title.
- The picker hides Start below the fold.
- On a YouTube embed any control of ours drawn on the video would sit on top of YouTube's own controls.

## Expected outcome

Decisions the developer made on 2026-12-02 are marked **(decided)**. Everything else is proposed and listed under
"Open decisions".

### Look and structure

- The base look is **Clarity**, today's light look refined: the app's own colours, fonts and tokens, cards with a thin
    border, one blue accent, flat top and bottom bars. **(decided)** Dark mode uses the app's existing dark tokens; no
    new palette is added.
- The video is **pinned under the top bar** while only the panel below it scrolls. **(decided)** The pin is made to
  work by giving the phone page a bounded height with one scroller, not by relying on a sticky box inside a box that
  never scrolls.
- The channel selector (segments, chips) stays at the top while idle and scrolls away; no channel drop-down.
  **(decided)**

### Phone layout (up to 600 px wide), top to bottom

1. **Shell top bar**, unchanged: menu, Live TV pill, mark.
2. **Channel selector**: "My list n", "Hindi n", "English n" on the left; on the right two icon buttons, **Channels**
   (opens the existing full-screen channel list) and **Paste a link**. The paste field is closed by default and opens
   under this row with "Load video". Below it the channel strip.
3. **The video**, 16:9, the full width, pinned.
   - Stream player: our control bar on the video (play or pause, mute and volume, jump to live, fullscreen) plus a
     Reload feed button. The fact-check pill stays top-right; the claim strip sits above the bar.
   - YouTube embed: nothing of ours on the bottom 48 px or in the top corners. A slim row under the video (44 px
     controls) holds **Unmute** (solid while muted), **Reload feed**, **Fullscreen** and the fact-check status chip.
     There is no Pause of ours: YouTube's own play and pause is used. **(decided)** The claim strip stays 64 px above
     the bottom edge.
   - Cards with no video: no player controls; Reload feed only where it applies today.
4. **Now playing**: the tile, the name on one line, a badge and one detail line ("Rajya Sabha · Hindi · English"),
   and **Follow** as a star button at the right (filled, with `aria-pressed`, when following).
5. **Contextual chips**, a row shown only when relevant: "Open Desk: x", "Back to channels", "Watch on YouTube ↗",
   "Return to Live Feed". These exist today and must not be lost.
6. **Fact-check card** while idle: title and status, the headline, the price line, a full-width start button, the
   disclaimer. With the selector in view, the start button is fully on the first screen.
7. **The picker** opens as a bottom sheet under the pinned video, so the video stays visible and the muted warning's
   "Unmute video" acts on it. Same content and wording as today for the route (stream or microphone); "Until I stop"
   stays hidden on the microphone route. Start and Cancel are pinned at the bottom of the sheet.
8. **While checking**: the pinned video with the claim strip; a status row (clock, credits, Stop, paste-link button);
   the microphone notice when the route is the microphone; the tabs (Claims, Transcript, Summary); the tally tiles; the
   "Now hearing" line with "Full transcript"; the claim cards; the disclaimer.
9. **Lower tabs**: Channel Videos and My sessions.
10. **Bottom bar**, unchanged.

### All phone sizes

- No horizontal page scroll at 320, 360, 390 and 430 px wide, in every state (idle, picker open, checking, ended,
  error, a card instead of a video).
- Every control has a tap area of at least 44 by 44 px; the visible part may be smaller. (Today's rule is 40 px.)
- No text below 11 px; body text 14 px.
- Verdicts keep their glyph and label; colour is never the only signal.
- Keyboard order follows the visual order; every control has a visible focus state; the tab rows keep the roving
  tabindex.
- The sheet is a dialog: focus moves in, Escape closes it, focus returns to the start button, and the page behind is
  inert (as the channel list already does with `barModal`).
- `prefers-reduced-motion` is respected; light and dark themes both work.

### Unchanged

The fact-check start, billing, holds and refunds, capture routes, verdict names and glyphs, stored sessions, the channel
list and the desktop layout (from 1081 px) do not change. The fact-check panel's element tree stays identical across
states, because focus handling depends on its order. From 601 px wide the page keeps today's layout until
"Landscape phones" below is decided.

## Acceptance evidence

Each is measured in a browser rendering the real markup and the built CSS, as the F402 spec did, at 320 by 640,
360 by 800, 390 by 844 and 430 by 932, and recorded in the plan's result section.

- **A1 (first screen).** With the selector in view on a channel with no extra notes, the start button's bottom edge is
  above the bottom bar's top edge at 390 by 844.
- **A2 (pinned video).** After scrolling 1,000 px in every state, the video's top edge is within 1 px of the top bar's
  bottom edge, and the panel has scrolled.
- **A3 (no sideways scroll).** The document's scroll width is no larger than its inner width in every state above.
- **A4 (sizes).** A script lists every control with a tap area under 44 by 44 px and every text element under 11 px;
  both lists are empty.
- **A5 (YouTube).** For a YouTube iframe no element of ours overlaps the player's bottom 48 px or top 40 px, except the
  claim strip, whose bottom edge is 64 px above the player's bottom edge. Unmute still changes the player without a reload (the existing
  bridge test passes unchanged).
- **A6 (sheet).** Start and Cancel are visible without scrolling the sheet at 390 by 844 and 360 by 640; Escape closes
  it; focus returns to the start button.
- **A7 (guards).** Each new guard is shown to fail when its defect is restored: with the page's height limit removed,
  A2's test fails.
- **A8 (no regression).** `npm run lint`, `npm test`, `npm run build` and `npm run check:bundle` pass; the existing
  desktop layout tests pass without edits; the phone tests that pin CSS text are updated in the same change and say
  why.
- **A9 (real devices).** The developer runs one session on an iPhone (Safari) and one on an Android phone (Chrome), a
  one-minute session each (500 credits a minute), and records what showed. Not run without the developer's go.
- **Not claimed**: the iPhone microphone problem (F494, F495) is a separate item and is not fixed here.

## Scope

**Write scope (exclusive to this work):** `src/shell/liveTv.css`, `src/shell/liveTv/channelBar.css`,
`src/shell/liveTv/pasteLink.css`, `src/shell/factcheck/factCheck.css`, `src/shell/mobileNav.css` (only the phone
variables it shares), `src/shell/LiveTvPage.jsx`, `src/shell/liveTv/NowPlaying.jsx`, `src/shell/liveTv/ChannelBar.jsx`,
`src/shell/liveTv/LinkForm.jsx`, `src/shell/liveTv/HlsControls.jsx`, `src/shell/factcheck/FactCheckPanel.jsx`,
`src/shell/factcheck/factCheckText.js` (wording only if a label changes), and their tests and fixtures.

**Excluded:** `supabase/`, `server/`, `api/`, migrations, billing and credits, the fact-check logic and capture
routes, the desktop layout, the `nter-mobile` app (F421), the iPhone microphone work (F494, F495), and any change to
stored data.

## Decisions on the open points

The developer accepted every recommendation below on 2026-12-02 ("go ahead with your recommendations"). D1 and D3 to
D6 are decided as recommended; D2 stays a later task and is not part of the first release.

- **D1 Picker lengths.** Keep today's eight in a three-column grid (no product change), or shrink to 1, 5, 10 and 30
  minutes plus "Until I stop". Recommend keeping all eight.
- **D2 Landscape phones.** A landscape phone is wider than 600 px. Recommend two panes there (video left, panel right,
  each with its own scroll) in a later slice; until then today's layout applies and the video is not pinned.
- **D3 Icon-only buttons.** Channels, Follow, Paste a link and Reload feed are icons with tooltips and accessible
  names, to make the top row fit (the segments plus a labelled Channels button come to about 362 px in a 358 px
  row). Accepted; to be confirmed with the client at the preview, with "Channels" labelled again
  if they ask and the segments shortened instead.
- **D4 Contextual chip row.** Recommend one row under the now-playing name, shown only when one of its buttons applies.
- **D5 First lower tab.** Recommend opening on My sessions when Channel Videos is empty. This changes a default, so it
  needs the developer's go.
- **D6 Palette.** Recommend that the app's existing tokens win wherever the canvas colours differ.

## Risks

- About 25 tests pin phone CSS or markup (`liveTvLayout.mobile.test.js`, `liveTv/channelBar.layout.test.js`,
  `factcheck/LiveTvPage.layout.test.jsx` and the panel tests that read `factCheck.css`); they change with the layout.
- Bounding the phone page's height must keep fullscreen, the iOS toolbar resize and the keyboard (the paste field)
  working. Use dynamic viewport units and test on a real iPhone.
- The panel's `useId` order is fragile; move styles, not elements, wherever possible.
- YouTube's bar height varies; the 48 px and 64 px clearances are the existing code's values and need the real-device
  check (A9).
- Our Fullscreen does nothing on iPhone Safari for a YouTube embed; YouTube's own fullscreen button works there.

## Design reference

The client's screenshot and the design canvas (four looks, with the YouTube variant) are outside the repository. Where
a number in this spec came from the canvas, it is stated here.
