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
- No sound at all: on the microphone and stream routes, if no audio piece has been captured 20 seconds after the session started
  running (a suspended AudioContext on an iPhone, for example), the session is ended through the ordinary stop (end
  reason `no_sound`, sent as `other`) and the panel says "Fact-check stopped because no sound could be read on this
  device." Its `factcheck_capture` outcome is `silent`.
- Nothing heard (F496): on the microphone and stream routes, on any device that uses them (phones, and computers
  without tab sharing), only pieces captured while the video plays with sound count: on the stream route the
  `<video>` itself is playing, not muted and above volume 0; on the microphone route the page's player reports itself
  playing and not muted and, for a recorded video, the player's own state is playing (an unknown player state counts
  as not playing). If 30 seconds after the first such piece every such piece has been silent (at least 2 of them, no
  audible piece at all), the session is ended through the ordinary stop (end reason `not_heard`, sent as `other` with
  `end_detail: 'no_sound'`); its `factcheck_capture` outcome is `silent`. The panel says "Fact-check stopped because
  this device could not hear the video. You were charged for one minute." with the minutes taken from the stop answer
  (no charge sentence if the answer gave none), and on the microphone route the guidance sentence below. A recorded
  video still paused when Start is pressed, a short pause or a muted player is therefore not stopped by this rule
  (the 90-second rules still apply). Any audible piece cancels it for the rest of the session, so a session that opens
  with a few silent seconds and then speech is never stopped by it. The 20-second and 90-second stops are unchanged;
  this rule never applies to tab sharing. Before it, an iPhone whose microphone heard only silence ran until a
  90-second rule ended it (86 seconds on the session clock in production on 2026-12-01) and was charged two minutes.
- Running notice on these routes (F496): until an audible piece has been captured, from 10 seconds of silence the
  running notice is "No sound heard yet. The session stops by itself after 30 seconds without sound, and one minute is
  charged." (with the guidance sentence on the microphone route), never the 90-second wording; once anything audible
  has been captured, the 90-second wording below applies. Tab sharing keeps the 90-second wording.
- Microphone route: fixed lengths only (the picker hides "Until I stop" and the controller refuses it); 90 seconds
  with pieces captured but no new words stops the session (`no_speech`); a track ended, muted or interrupted for more
  than 5 seconds stops it.
- Guidance (F496): on the microphone route the running warning "No speech heard for 30 seconds. ..." ends with "Turn
  the volume up, disconnect headphones or Bluetooth, and check the video is not muted inside the player. The channel
  can also be playing on another screen near this device." instead of "Is the video muted or paused?" (the stream
  route and desktop keep the question). On iPhone and iPad only, the microphone notice on the start screen has one
  more line: "On iPhone, unmute the video inside the player first."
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
- **Platform and end detail (F496).** Every start request, tab sharing included, also sends `platform: 'ios' |
  'android' | 'desktop'` (the page's detected platform). Every stop request also sends `end_detail`, next to the
  unchanged `end_reason`. The mapping (`wireEndDetail` in `src/lib/factcheck/session.js`): the Stop button, closing
  Live TV, a channel change and "End that session" -> `user`; the block running out -> `time_up`, or `credits` when
  the last extension answer of an open-ended session was a refusal for want of credits (the three-hour ceiling is
  `time_up` even with the low-credits notice on); the 90-second no-words stop -> `no_speech`;
  the 20-second no-piece stop and the 30-second nothing-heard stop -> `no_sound`; the session's loudness rule ->
  `silence`; the capture ending (tab sharing stopped, microphone track ended or interrupted, stream audio stopped) ->
  `interrupted`; a reloaded stream -> `stream_reloaded`; a 409 ending, the feature switched off, a start at another
  price and repeated failures -> `error`. `page_closed` is never sent: the page sends no stop when it is closed or
  unloaded. A server that does not know the fields ignores them.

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

### The missing page event (F496)

On 2026-12-01 an iPhone microphone session that heard only silence sent no `factcheck_capture` event, while a later
audible session on the same iPhone did. The browser code was driven end to end in a test (the real controller, the
real session and the real `trackProductEvent`, with fetch mocked) through a microphone session ending by the user, the
90-second no-speech stop, the 20-second no-piece stop, the session's silence rule, an interruption and a reloaded
stream: each posted exactly one event with the right outcome. **The cause was not reproduced** from the code; it is
not in the controller or the session. What remains is the transport: a send that throws (the phone's network, the
page put away or navigated as the session ends) used to go straight to the `localStorage` queue, which is sent only
when a later event succeeds or the site is loaded again, and the server stores the row when it arrives, not with the
event's own time (`at` is not stored). Since F496 this one event is sent with `keepalive: true`; if the first send
throws, the event is queued at once (so a page closed during the wait loses nothing), tried once more 2 seconds
later, and its own queue entry (by a queue id that is never sent) is removed when that try is answered. A flush of the
queue in the same page skips an entry being retried and never writes back one the retry delivered. Still possible: a
duplicate if another tab of the site flushes the shared queue during the wait, or if the page closes after the retry
reached the server but before the entry was removed (it is sent again on the next visit). Every other event is sent
exactly as before. When looking for a "missing" event, also look for a late row from the same browser session id
near that browser's next event.

## Rollback

Set the switch off (whole or in part) as above; or revert the F493 change, which restores the hidden-switch test
state. Nothing in the browser stores data of its own.

## Verification

Route table tests for {desktop Chromium, desktop Safari/Firefox, Android, iPhone} x {YouTube channel, HLS with
`<video>`, HLS without it, pasted video, own-window channel} x {default, all off, microphone off, element off, iPhone
off}; the desktop Chromium rows were pinned against the code before the change. The pinned panel markup of F491
stays byte-identical. Not proven: any iPhone; the event's numbers will be the first evidence.
