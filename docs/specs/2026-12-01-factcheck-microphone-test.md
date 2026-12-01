# Spec: Live TV fact-check through the device microphone, phone test (F492)

> **Status: Historical (dated).** Superseded on 2026-12-01 by the F493 release, which made this route public on
> phones without the switch: see [Fact-check on phones](2026-12-01-factcheck-on-phones.md) and the 2026-12-01
> amendment of [ADR 0015](../decisions/0015-live-tv-fact-check-audio-capture.md). `?fcmedia=1` now only turns on the
> diagnostic line.

## Current state (read from the code, 2026-12-01)

- Fact-check takes its audio by tab sharing (`getDisplayMedia`, [ADR 0015](../decisions/0015-live-tv-fact-check-audio-capture.md)
  route 1), which `isSupported()` in `src/lib/factcheck/capture.js` accepts on Chromium on a computer only. Every
  phone, Safari and Firefox sees "Fact-check is available on Chrome on a computer".
- The F491 test ([spec](2026-12-01-factcheck-stream-audio-test.md)), behind the hidden switch `?fcmedia=1`, reads
  the page's own `<video>` for the two direct-stream (HLS) Sansad channels on any device. Every other channel is a
  YouTube embed, whose audio a page cannot read, so on a phone those channels and pasted videos have no route.
- The session asks the browser for audio (`capture`) before it calls the server's start, which holds credits
  (`begin()` in `src/lib/factcheck/session.js`). A capture that fails therefore charges nothing.
- The server is not told how the audio is captured. The start call sends `video_id`, `channel_id`, `video_kind`,
  `start_position_s`, the length and the expected price. The controller's `external` flag (F426) only chooses the
  tab-sharing prompt's options in the browser and never reaches the server. This test sends nothing new.

## What this test adds

Under the same hidden switch, a third audio source: the device microphone, which hears the video playing through
the device's own speaker.

1. **Route choice** (switch on only, decided once per start by one function, `testRoute()` in
   `factCheckController.js`, which holds the only switch check for the route):
   - an HLS channel with its `<video>` up: the F491 element route, unchanged;
   - otherwise, where tab sharing is supported (Chromium on a computer): tab sharing, unchanged;
   - otherwise, where the microphone API exists (`navigator.mediaDevices.getUserMedia`, Web Audio, a secure page):
     the microphone, for any channel or pasted video. Fact-check is then offered on that device.
   - An element capture refused (`cross_origin`) or reported silent never switches to the microphone, at the start
     or during a session.
   - An HLS (Sansad) channel whose `<video>` is not mounted at the moment of Start (still loading, or the stream
     failed) therefore uses the microphone on a phone.
   - The wording while the prompt is open, of errors and of the end follows the capture actually taken
     (`lastCapture`), so a stream element appearing during the prompt cannot change it.
2. **Capture** (`startCapture({ microphone: true })` in `capture.js`): `getUserMedia({ audio: { echoCancellation:
   false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } })`. Echo cancellation must be off:
   with it on, the browser removes exactly the sound the device's speaker plays, which is the sound wanted. The
   AudioContext is created and resumed synchronously inside the Start tap, before the permission prompt, at the
   device's own rate; the shared pipeline low-passes at 7 kHz, resamples to 16 kHz mono and cuts the usual WAV
   pieces. Stop stops the microphone track (the browser's recording indicator goes off), disconnects the nodes and
   closes the context. The same release happens on every early end: the server start failing after the grant,
   Cancel while the prompt is open followed by a late grant, and a pipeline failure after the grant.
3a. **Fixed lengths only.** On the microphone route the picker offers no "Until I stop", and the start screen says
   "Listening through the microphone is offered for a fixed length only." The controller also refuses an
   open-ended start on that route if one is asked for: no start call, nothing held. Reason: the session's silence
   stop measures loudness, and room noise is never silent, so an open-ended session from a pocketed phone could keep
   buying blocks up to the three-hour ceiling and keep sending bystanders' audio.
3b. **No speech for 90 seconds.** On the microphone route, if pieces have been captured but the transcript's text
   has not changed for 90 seconds, the session is ended through the ordinary stop (sent to the server as `other`)
   and the panel says "Fact-check stopped because no speech was heard for 90 seconds." The signal is the session's
   own published transcript (any change of its text counts as words).
3. **Failures** before the session: `NotAllowedError` (refused), `SecurityError` (page policy), `NotFoundError` /
   `OverconstrainedError` (no microphone), `NotReadableError` / `AbortError` (in use by another app or a call), and
   an insecure page or missing API each have their own wording, none of which mentions tab sharing. All happen
   before the start call, so nothing is held or charged. For the "failed twice in a row" counter, no microphone and
   a microphone in use count like a decline (they neither add nor reset); an unsupported page resets it, as it does
   on the tab route; a pipeline failure or a page policy refusal adds one.
4. **Interruptions.** The track ending, the track being muted by the system for more than 5 seconds, or the
   capture's AudioContext going to `interrupted` or `suspended` for more than 5 seconds (not by our own stop) end the
   session through the ordinary stop (sent to the server as `sharing_stopped`, the existing value for "the browser
   ended the capture"). A mute or interruption that recovers within 5 seconds does not. The panel says "The
   microphone stopped or was interrupted for more than 5 seconds (permission withdrawn, another app or a call took
   it, or the page was put away), so fact-check stopped." **To confirm on a real iPhone:** which of these events a
   phone call, Siri, another app or locking the screen actually produces there.
5. **Player sound.** The Start button already unmutes a muted player within the tap (`confirmStart`, label "Unmute
   and start"); the microphone route relies on that unchanged. The start screen says: "Fact-check will listen
   through this device's microphone. Turn the volume up, do not use headphones, keep the screen on, and keep the
   room quiet." While the browser's prompt is open: "Waiting for your browser's microphone prompt." For a channel
   that plays only in its own YouTube window (F426) the start screen says instead that fact-check by microphone needs
   the video playing on this page. The player card's own note for that window (`src/shell/liveTv/PlayerCards.jsx`,
   outside this change) still speaks of tab sharing.
6. **iPhone.** Where `navigator.audioSession` exists its type is set to `play-and-record`, before the AudioContext
   is created, for the session (so the
   video can keep playing through the speaker while recording) and the previous type is restored when the capture
   is released or refused.
7. **Screen wake lock**, on both test routes (microphone and F491 element): where `navigator.wakeLock` exists a
   `screen` lock is requested when the session's capture starts, requested again when the page comes back into view
   while the session runs, and released when it ends. A refusal is ignored. Never without the switch.
8. **Diagnostic line**: the F491 line, in the same slot, reads `Audio test: microphone · <rate> Hz · <n> pieces
   captured · last peak <0.00-1.00> · echo off · noise off · gain off · mic <rate> Hz`, the last part being what the
   browser actually applied to the track (`getSettings()`; `on` where it ignored the request, `?` where it did not
   say), logged to the console as `F492 fact-check audio` with the same settings. If the last three pieces all
   peak below 0.001 it starts with "No sound is reaching the microphone. Turn the volume up and check headphones are
   not connected."; the session is not stopped.

With the switch off, every decision and every rendered screen is today's (pinned by tests that fail when the gate
is removed). Nothing server-side changes.

## How to run it

Signed in, with fact-check available to the account.

**Android Chrome**

1. Open `https://www.nter.pro/?fcmedia=1#/livetv`.
2. Choose a YouTube channel such as **DD News** and let it play. Turn the media volume up; no headphones or
   Bluetooth audio.
3. Press Fact-check, choose 1 minute (only fixed lengths are offered), press Start ("Unmute and start" if muted). Allow the microphone when asked.
4. Keep the screen on and the page in front. Read the "Audio test" line as pieces arrive (one every 10-12 seconds)
   and judge whether the transcript lines match what is said.

**iPhone (Safari, and Chrome, which uses the same engine)**

The same steps. Also note whether the video keeps playing with sound after the microphone is allowed, whether its
volume drops or the sound moves to the earpiece, and whether playback is normal again after the session ends.

## Go or no-go

| Result | Android Chrome | iPhone Safari / Chrome |
| --- | --- | --- |
| Expected path | `microphone`, 44100 or 48000 Hz | `microphone`, 44100 or 48000 Hz |
| **Go** | pieces count up, last peak mostly above 0.02 while people speak, transcript lines are recognisably what was said, the video keeps playing with sound | the same, and the video's sound stays on the loudspeaker at a usable level |
| **No-go** | "No sound is reaching the microphone", peaks near 0.00; or the transcript is mostly wrong; or the video stops or goes silent when recording starts | the same; or the sound moves to the earpiece or drops so low the microphone cannot hear it |

Also record: the phone model and OS version, the room (quiet or not), the volume level, whether the screen locking
or the page going to the background stopped the pieces, and the console lines if a computer is attached (Android:
`chrome://inspect`; iPhone: Safari Web Inspector).

## Known limits

- **Room noise** is transcribed along with the video; other people's speech in the room is captured too.
- **Headphones** (wired or Bluetooth) take the sound off the speaker, so the microphone hears nothing.
- **iPhone** interruption events (track `mute`, context `interrupted`) are what the code listens for; whether a call,
  Siri or a lock produces them must be confirmed on a device.
- **iPhone** may lower playback volume or route the sound to the earpiece while recording; `play-and-record` is
  meant to keep the loudspeaker, but only a real device shows it. On iOS a YouTube iframe may also refuse an unmute
  sent from the page; if the video stays muted after Start, the tester unmutes it in the player.
- **Browsers may still process the audio.** Some ignore `echoCancellation: false` (or apply their own voice
  processing while the microphone is open); that is part of what the test shows.
- **A YouTube channel that plays in its own window** (F426) leaves the page, which a phone then suspends.
- The screen must stay on and the page in front; a phone suspends a hidden page and the wake lock does not survive
  the page being hidden (it is asked for again on return).

## Open owner decisions

- **A new audio route under ADR 0015.** The microphone is neither tab sharing (route 1) nor the broadcasters' own
  streams (route 3). It records the room as well as the broadcast, so the wording shown to the user, the consent
  step and the privacy policy need the owner's view and a lawyer's before this can be a public feature; ADR 0015
  would need an amendment.
- **Audio of bystanders** goes to the transcription provider for the length of each request, as under ADR 0015's
  conditions; whether that is acceptable is part of the same decision.

## Rollback

Revert the F492 change: the microphone branch in `src/lib/factcheck/capture.js`, the F492 parts of
`src/shell/factcheck/factCheckController.js`, `FactCheckPanel.jsx` and `factCheckText.js`, and their tests.
Nothing server-side, no data, no migration. Until reverted, the route exists only for someone who adds `?fcmedia=1`.

## Verification of the build

Unit tests with fakes (node): the exact microphone constraints (echo cancellation off asserted); the context created
and resumed before the permission prompt; each `getUserMedia` failure to its reason and wording, with no session
start call (the test fails when the refusal is let through after the capture resolves); stop releases the track
and closes the context; the track ending, a mute or context interruption over 5 seconds end the session through the
normal stop and a shorter one does not; the release paths (start failing after the grant, Cancel then a late grant,
a pipeline failure, the microphone stopping mid-session) each release track, audio session, context and wake lock;
open-ended refused on this route (picker and controller); no speech for 90 seconds ends it; the applied settings in
the diagnostic; `audioSession` set and
restored; the route table with the switch off (identical to today in every row; the test fails with the gate
removed) and on; no automatic fallback from the element route; the wake lock requested, requested again on return
to view, released, ignored when refused, and absent without the switch; the diagnostic and every message. Not
proven: any real phone. Only the phone runs above can show whether the microphone hears the video well enough.
