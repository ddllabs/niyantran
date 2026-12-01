# Spec: Live TV fact-check on phones (F493)

> **Status: Normative.** Governs fact-check on devices without tab sharing. Decision record:
> [ADR 0015](../decisions/0015-live-tv-fact-check-audio-capture.md), amended 2026-12-01. Supersedes the two test specs
> [F491](2026-12-01-factcheck-stream-audio-test.md) and [F492](2026-12-01-factcheck-microphone-test.md).

## Current state

Before this release, fact-check captured audio only by tab sharing (`getDisplayMedia`), which works in Chromium on a
computer; every other device was told "Fact-check is available on Chrome on a computer". Two routes for those
devices existed behind the hidden switch `?fcmedia=1`: the page's own `<video>` of the two HLS channels (F491) and
the device microphone (F492). The developer ran the microphone route on a real Android phone on 2026-12-01 and the
transcript was right, and approved both routes for the public on Android and iPhone. iPhone has not been run on a
device.

## The route rule

One function, `captureRoute()` in `src/shell/factcheck/factCheckController.js`, decides at every start:

1. Where tab sharing is supported (`isSupported()` in `src/lib/factcheck/capture.js`: desktop Chromium): tab
   sharing, on every channel, HLS included, exactly as before. Nothing below applies.
2. Otherwise, an HLS channel whose `<video>` is mounted and readable: the **stream** route (`element`).
3. Otherwise, where the microphone API exists (`getUserMedia`, Web Audio, a secure page): the **microphone** route,
   for any channel or pasted video playing on this page.
4. Otherwise: not offered. A channel that plays only in its own YouTube window is never offered on these devices:
   its card and the panel say fact-check for that channel needs a computer. A device with neither a microphone API
   nor a readable `<video>` keeps "Fact-check is available on Chrome on a computer". A device that could listen but
   whose route is switched off says "Fact-check is not available on this device at the moment".

A refused or silent stream capture never falls back to the microphone. Each remote switch below removes its route
from this rule.

## Safeguards (all without any switch)

- Capture starts only on the user's Start. On the microphone route the start screen says, before the browser's own
  prompt: "Fact-check will listen through this device's microphone. It also picks up other sound near the device,
  including people talking. The sound is sent for transcription and is not stored. Turn the volume up, do not use
  headphones and keep the screen on." and "Listening through the microphone is offered for a fixed length only." On
  the stream route: "Audio is read from the stream on this page. Keep the screen on until the session ends."
- The capture happens before the server start call, so a refused prompt (or a route switched off, which refuses
  with `unsupported`) makes no start call and holds nothing.
- The capture takes the route the start screen showed when Start was pressed (its notice and its lengths). If the
  route has changed since (the stream's `<video>` dropped as Start was pressed, say), the capture is refused with
  `unsupported` before any prompt or start call; so no microphone prompt opens without its notice having been on
  screen, and no "Until I stop" session runs on the microphone.
- No sound at all: on either phone route, if no audio piece has been captured 20 seconds after the session started
  running (a suspended AudioContext on an iPhone, for example), the session is ended through the ordinary stop (end
  reason `no_sound`, sent as `other`) and the panel says "Fact-check stopped because no sound could be read on this
  device." Its `factcheck_capture` outcome is `silent`.
- Microphone route: fixed lengths only (the picker hides "Until I stop" and the controller refuses it); 90 seconds
  with pieces captured but no new words stops the session (`no_speech`); a track ended, muted or interrupted for more
  than 5 seconds stops it.
- Stream route: a cross-origin element without CORS is refused before any start; a replaced or removed `<video>`
  ("Reload stream") stops the session (`stream_reloaded`). Where tab sharing is not supported the HLS `<video>`
  carries `crossorigin="anonymous"` (the NIC stream sends `Access-Control-Allow-Origin: *`); on desktop Chromium the
  markup is unchanged.
- Every path releases the microphone track, the iPhone audio session type, the AudioContext and the screen wake lock.
- No tab-sharing instruction is reachable on these devices.
- **Microphone label.** A session heard through the microphone shows "Heard through the microphone. The transcript
  may contain errors or pick up other voices." while running, when ended, and in "My sessions" (its row and its
  detail). Live, the route is the capture in use; afterwards it is the session's `capture_route`. Stream, tab and
  older sessions (`capture_route` null) show nothing new.
- **No public sharing of microphone sessions.** On the microphone route the start screen's sharing line is replaced
  by "Sessions heard through the microphone cannot be shared publicly." The server never marks a microphone session
  shareable; sharing happens only inside the start call, so no request answers 409 and the browser has nothing more
  to map. Sharing of other sessions is unchanged.
- **The route could not be recorded.** If the start call fails with error code `capture_unrecorded` (HTTP 503), the
  server has already settled the session it started (`settled: true` with `minutes_used`, `credits_charged` and
  `balance`), or tried to (`settled: false`, no figures). The browser releases the capture and shows, never the
  server's text, "Fact-check could not start on this device. N credits were charged for the minute it ran." when
  settled with an amount (with the panel's Used / Charged / New balance lines from the answer), otherwise "One minute
  may have been charged; check your credits." It refreshes the balance once, does not treat the answer's
  `session_id` as a session to stop, and offers no immediate Try again; the user can start again after Close.
- The start call sends `capture: 'tab' | 'element' | 'microphone'`, the route actually taken. "My sessions" asks for
  `capture_route` and, if that read fails (the column not yet there during a release), reads once more without it.
  The admin reports list shows the route as a small word (microphone, stream, tab; blank when unknown).

## The off switches

The `livetv_factcheck` row of `public.app_flags` takes an optional key `phone_capture`. It fails safe:

- absent or `true`: everything on (the default);
- an object: read key by key; a key that is absent or exactly `true` is on, exactly `false` is off, and **any other
  value of a key (`"false"`, `0`, `null`, a string) is off**;
- any other value of `phone_capture` itself (`false`, `"false"`, `0`, `null`, an array, a string): everything off.

A mistyped value therefore switches phones off rather than leaving them on. The keys:

| Key | Turns off |
| --- | --- |
| `enabled` | both phone routes, on every device without tab sharing |
| `microphone` | the microphone route |
| `element` | the stream route (HLS channels then use the microphone where allowed) |
| `ios` | both routes on iPhone and iPad (every browser there is WebKit) |
| `android` | both routes on Android |

The server ignores the key, so setting it needs no migration and no deploy, written as the other keys of this row are
(service role), for example:

```sql
update public.app_flags
set value = jsonb_set(value, '{phone_capture}', '{"ios": false}'::jsonb, true)
where key = 'livetv_factcheck';
```

Browsers keep a flag answer for at most a minute and read it afresh when the start screen opens; a switch turned off
while the start screen is open closes it, and any start after that is refused before capture. Sessions already
running are not stopped by the switch. Desktop Chromium never reads the key.

## What to watch after release

One product event per phone-route session, `factcheck_capture`, props exactly `{ route: 'element' | 'microphone',
platform: 'ios' | 'android' | 'desktop', outcome: 'ok' | 'silent' | 'refused' | 'interrupted' | 'no_speech' |
'reloaded' | 'error' }`. `silent` is a session that ended without ever producing an audible piece. Tab sessions send
nothing. Read `public.analytics_events` (name `factcheck_capture`) grouped by platform and outcome; an iPhone share of
`silent`, `interrupted` or `refused` well above Android's is the signal to set `ios` off and investigate. Also watch
microphone sessions' complaints and reports.

## Rollback

Set the switch off (whole or in part) as above; or revert the F493 change, which restores the hidden-switch test
state. Nothing in the browser stores data of its own.

## Verification

Route table tests for {desktop Chromium, desktop Safari/Firefox, Android, iPhone} x {YouTube channel, HLS with
`<video>`, HLS without it, pasted video, own-window channel} x {default, all off, microphone off, element off, iPhone
off}; the desktop Chromium rows were pinned against the code before the change. The pinned panel markup of F491
stays byte-identical. Not proven: any iPhone; the event's numbers will be the first evidence.
