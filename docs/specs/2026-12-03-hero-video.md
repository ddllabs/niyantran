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
