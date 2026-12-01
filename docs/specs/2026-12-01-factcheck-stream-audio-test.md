# Spec: Live TV fact-check from the stream's own audio, phone test (F491)

> **Status: Historical (dated).** Superseded on 2026-12-01 by the F493 release, which made this route public on
> phones without the switch: see [Fact-check on phones](2026-12-01-factcheck-on-phones.md) and the 2026-12-01
> amendment of [ADR 0015](../decisions/0015-live-tv-fact-check-audio-capture.md). `?fcmedia=1` now only turns on the
> diagnostic line.

## Current state (read from the code, 2026-12-01)

- Fact-check takes its audio by tab sharing (`getDisplayMedia`, [ADR 0015](../decisions/0015-live-tv-fact-check-audio-capture.md)
  route 1). `isSupported()` in `src/lib/factcheck/capture.js` accepts Chromium on a computer only, so every phone
  sees "Fact-check is available on Chrome on a computer".
- Two channels are direct streams: `sansad-tv` and `sansad-tv-2` (`source: 'hls'` in `server/liveTvApi.mjs`), the
  official NIC webcast streams ([F425 spec](2026-11-28-live-tv-sansad-official-stream.md)). They play in a `<video>`
  in our own page (`src/shell/LiveTvPage.jsx`, hls.js through `src/shell/liveTv/useHlsPlayer.js`), muted at start.
  The NIC playlists and segments send `Access-Control-Allow-Origin: *`. Every other channel is a YouTube embed,
  whose audio a page cannot read.
- Because the Sansad `<video>` is ours, its audio can be read without any sharing prompt, on any device.

## What this test adds

A hidden switch. With it on, and only on a direct-stream channel whose `<video>` is up, fact-check is offered on
every device and reads the audio from that `<video>`:

1. `element.captureStream()` audio, in a 16 kHz context made for the session (Chrome, Android Chrome).
2. Where that is missing or has no audio track (iPhone Safari), `AudioContext.createMediaElementSource(element)`.
   An element accepts one such source in its life and then plays only through that context, so the context and
   the source are created once, stay connected to the speakers, and are never closed; a session only adds and
   removes its own branch (a 7 kHz low-pass, the tap, a silent sink). The tap's worklet module is registered once
   per context and each tap is told to stop when its session ends. The shared context is resumed whenever the video
   plays, the page comes back into view or the user unmutes, and where the browser has `navigator.audioSession`
   (iPhone) its type is set to `playback`. `mozCaptureStream` is not used: Firefox takes the element's sound off
   the speakers while capturing.
3. Muted playback: the player starts muted, a muted element gives silence to a MediaElementSource, and browsers
   differ on whether `captureStream` hears a muted element. The Start press is the user's gesture, so the video is
   unmuted then (the Start button already does this through the page for tab sharing, and the capture does it
   again, synchronously) and the context is resumed in the same click. Stopping never pauses, mutes or detaches the
   viewer's video.
4. While a session runs, the panel shows one line: `Audio test: <captureStream|mediaElementSource> · <rate> Hz ·
   <n> pieces captured · last peak <0.00-1.00>`, and the browser console logs the same once per piece
   (`F491 fact-check audio`). If the last three pieces all peak below 0.001 the line starts with "No audio is
   reaching the checker (silent)"; the session is not stopped.
5. With the switch on, the stream's `<video>` carries `crossorigin="anonymous"`, so a natively played stream is
   readable by Web Audio (hls.js plays from a same-origin blob and needs nothing). The page takes this from the
   fact-check controller's own reading of the switch, so the two cannot disagree. An element whose source is
   cross-origin, not a `blob:` and loaded without `crossOrigin` is refused before any session starts or credit is
   held ("This page cannot read the stream's audio as it is playing now"), because Web Audio would get silence
   and a MediaElementSource would silence the viewer too.
6. "Reload stream" or a stream failure replaces or removes the `<video>` without changing the channel. A session
   reading it is then ended through the ordinary stop (settled exactly as a user stop, end reason sent as `other`)
   and the panel says "The stream was reloaded, so fact-check stopped. Start again to continue." A piece arriving
   from an element that has left the page ends it too, as a backstop.
7. On this route the start screen says "Audio is read from the stream on this page. Keep the screen on until the
   session ends." instead of the tab-sharing steps, and capture failures are worded for the stream, without
   tab-sharing advice.

Everything else is unchanged: the server, credits, limits, the session start/touch/settle calls and the length
picker. With the switch off, every decision is today's (pinned by tests that fail if the gate is removed).

## The switch

`?fcmedia=1` in the address turns it on for the browser tab; it is kept in sessionStorage, so in-app navigation
keeps it. `?fcmedia=0` turns it off. Nothing in the interface mentions it. Read by `readMediaTestSwitch()` in
`src/lib/factcheck/mediaTestSwitch.js`.

## How to run it on a phone

1. Open `https://www.nter.pro/?fcmedia=1#/livetv` (signed in, with fact-check available to the account).
2. Pick **Sansad TV 2 · Rajya Sabha** and let it play.
3. Press Fact-check, choose 1 minute, press Start (it unmutes the video).
4. Keep the screen on and the page in front for the minute. Read the "Audio test" line under the panel as the
   pieces arrive (about one every 10-12 seconds), and note whether transcript lines and claims appear.

## Go or no-go

| Result | Android Chrome | iPhone Safari |
| --- | --- | --- |
| Expected path | `captureStream`, 16000 Hz | `mediaElementSource`, 44100 or 48000 Hz |
| **Go** | pieces count up, last peak mostly above 0.05 while people speak, transcript lines appear, the video keeps playing with sound | the same; also confirm the video's sound is still heard |
| **No-go** | "No audio is reaching the checker (silent)", peaks 0.00; or capture fails at start ("cannot share") | the same; or the video goes silent for the viewer when the session starts |

A no-go on one platform does not decide the other. Also record: the phone model and OS version, whether the
screen locking or the tab going to the background stopped the pieces, and the console lines if a computer is
attached (Android: `chrome://inspect`; iPhone: Safari Web Inspector).

Known doubts the test settles: whether iPhone plays the stream through hls.js (ManagedMediaSource, iOS 17.1 and
later) or natively; whether a MediaElementSource on iPhone hears an HLS stream at all; and, on iPhone, the
video's sound now going through Web Audio, which the ring/silent switch can mute for the viewer (capture is not
affected).

## Open owner decisions

- **Route 3 of ADR 0015.** Reading the NIC stream's audio in the page is ADR 0015's route 3 (broadcasters' own
  streams), which the ADR left unresearched and undecided. Building this for real needs the owner's decision and
  an amendment of that ADR.
- **Phone screen must stay on.** Phones suspend a page that is locked or in the background; a real feature would
  have to tell the user to keep the screen on, or end the session when the page is hidden.
- **Sansad only.** This route exists only for direct streams we play ourselves (today Sansad TV 1 and 2). YouTube
  channels stay desktop-only by tab sharing.

## Rollback

Remove the switch code: `src/lib/factcheck/mediaTestSwitch.js`, the element branch in
`src/lib/factcheck/capture.js`, the F491 parts of `src/shell/factcheck/factCheckController.js`,
`src/shell/factcheck/useFactCheck.js`, `src/shell/factcheck/FactCheckPanel.jsx` and the F491 lines in
`src/shell/LiveTvPage.jsx` (the `mediaRef` argument and `crossOrigin`), with their tests. Nothing server-side, no data, no migration. Until removed, the switch
is off for anyone who does not add `?fcmedia=1`.

## Verification of the build

Unit tests with fakes (node): the element source via captureStream; the fallback to MediaElementSource when
captureStream is missing, throws or has no audio; one MediaElementSource per element across sessions; stop releases
only what the session made and never pauses or mutes the video; the muted element is unmuted and the context
resumed synchronously; the tap stops and its module loads once per context; the shared context is resumed on play,
on returning to view and on unmute; a cross-origin element without CORS is refused before anything starts; a
replaced or removed `<video>` ends the session; switch off gives today's decisions for desktop, phone, HLS and
YouTube channels; switch on with an HLS element is supported on a phone; the diagnostic line, the silent message
and the stream wording. Not proven: any real
phone. Only the phone run above can show whether audio flows.
