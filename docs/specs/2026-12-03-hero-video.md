# Hero video in place of the globe on sign-in and sign-up (F540)

> **Status: Living (2026-12-03).** Tracked as F540 in [open-work-done.md](../plans/open-work-done.md).

## Current state and request

The home, sign-in, sign-up and pricing pages showed the interactive data globe (`DataGlobe.jsx`). The client asked for
it to be replaced on the sign-in and sign-up pages, on phones and desktops, by their vertical Live TV fact-check promo video (2160 by 3840, 51.3 s, H.264 with a
stereo soundtrack, 71 MB), supplied through a draft GitHub release.

## Decisions (developer, 2026-12-03)

- Pages: sign-up and sign-in. The home and pricing pages keep the globe (the client first asked for home too, then
  withdrew it the same day).
- The video autoplays muted and loops, with an Unmute button.
- Reuse the Live TV player's control bar rather than a new player.

## Outcome

- `src/marketing/HeroVideo.jsx`: a 9:16 frame with the video and the Live TV control bar (`HlsControls`, with `live`
  off and the bar pinned while muted so Unmute can be found; play, pause, mute and volume, fullscreen). The `<video>`
  is muted, looping, inline on iPhone, `preload="none"`, with a still frame (the "Check it. Live. At nter.pro" card).
- The file is attached only when the video scrolls into view, and it pauses out of view; a copy that CSS hides never
  downloads. Reduced motion or the browser's data saver: the still frame and Play, no autoplay.
- Encoded for the web: 720 by 1280, H.264 High, CRF 28 (max 2 Mbit/s), AAC 96 kbit/s, fast start: 3.6 MB; still frame
  WebP 35 KB. Both are Vite assets (hashed names, cached for a year).
- Placement: sign-in, beside the card on wide screens (centred in the free space, height-limited) and under it from
  999 px down; sign-up, above the headline on wide screens and after the form from 850 px down (the first control stays
  on the first screen).
- `HlsControls` gains two props, both off by default (Live TV unchanged); its base styles move to
  `src/shell/liveTv/hlsControls.css`, written with `:where()` so Live TV's overrides in `liveTv.css` always win.

## Acceptance

Guards shown failing first (`HlsControls.test.jsx` reuse cases, `HeroVideo.test.jsx`); lint, the full suite and the
build pass; a browser check at 1440, 1280, 390 and 360 px: placed without covering the form, autoplays muted, loops,
Unmute works by tap, no sideways scroll, the hidden copy loads nothing, reduced motion shows the still frame. Not
checked on a real phone or in Safari.

## Exclusions

The home and pricing pages' globe; captions (none were supplied); the unused older `public/niyantran-hero.mp4` (left in place).

## Block 4 — Sign-in video frame (F561)

The existing sign-in video already has viewport-triggered muted autoplay,
a poster, and Live TV controls. Give the sign-in video a dark phone bezel
based on iPhone 17. Use its 71.5 × 149.6 mm body proportions. Fill the
rounded display with the portrait clip and preserve its proportions with
a centered crop. Overlay the Dynamic Island from the frame artwork. Shift
the device slightly left on desktop. On narrow screens, center it below
the sign-in form. [Apple technical specifications](https://support.apple.com/en-us/125089).

The frame is the PNG rendition of [Rafael Fernandez's iPhone 17 artwork
on Wikimedia Commons](https://commons.wikimedia.org/wiki/File:IPhone_17_Vector.svg),
under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
The rendition is retained in `src/marketing/media/iphone-17-frame.png`
under that license. CSS scales the body and overlays the existing video.

Baseline Chrome reproduced a playback race after sign-in mounted the player.
Attach the source before requesting playback in the shared `HeroVideo.jsx`
and cover the ordering in `HeroVideo.test.jsx`. Add the frame in
`src/marketing/LoginPage.jsx` and `src/marketing/heroVideo.css`. Verify the real sign-in route at desktop and phone widths, including the
lazy poster, inline looping, Unmute, and the reduced-motion Play fallback.
Run the focused marketing and controls tests, lint, and the flag-off build.
Keep the source video, sign-up framing, and authentication out of this change.

Verification on the local sign-in route in Chrome at 1,440, 1,024, 390 and
360 px showed media time advancing while muted, inline and looping, with
the frame clear of the form and the full source aspect ratio retained.
Unmute worked at 1,440 and 390 px. At 360 px playback paused after scrolling
away. With reduced motion, Play worked from the still frame. Holding the
lazy player module showed that switching from the poster did not change
the frame dimensions. The sign-up video still appears below its phone form.

The autoplay regression failed before the fix. The 50 focused tests and
12,772 full Vitest tests passed, along with lint and the flag-off build.
Chrome used emulated phone viewports. Physical iPhone verification
remains open.

### Measured frame and autoplay recheck

The revised frame moves left by about 39 CSS px at 1,440 px and is centered
under the form on phone layouts. The source video and poster fill the
iPhone 17 display with room for the Dynamic Island overlay.
A fresh headful Chrome profile at 1,440, 1,024, 390 and 360 px showed muted
inline playback advancing with `navigator.userActivation.hasBeenActive`
false. The mobile checks scrolled the video into view without clicking.
WebKit repeated the no-input check at 1,440 and 390 px. The reduced-motion
check started playback only after Play. These checks used the local branch.

The published sign-in page stayed at 0:00 during two read-only Chrome
samples. The browser reported a selected source and no decoded media
data. The measured frame and autoplay changes are local to the task branch.
The edge-to-edge frame passed 40 focused tests, lint, and the flag-off build.
Chrome verified the handset layout and muted autoplay at desktop and phone
widths, and WebKit repeated the autoplay check. The center crop can trim
text baked into the promo at the source edges, and the island covers the
small area it occupies. Chrome's fullscreen control showed the uncropped
video outside the frame and returned to the edge-to-edge display.
