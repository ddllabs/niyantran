# ADR 0015: Live TV fact-check captures audio by browser tab sharing

> **Status: Normative.** The owner's decision of 2026-11-15, recorded the same day. It governs the
> [Live TV fact-check spec](../specs/2026-11-15-live-tv-fact-check.md) (F344). In this record "the owner" is the
> client and "the developer" is DDL Labs.
>
> Amended 2026-11-15 (version 1 audio path).
>
> Amended 2026-11-15 (stored transcripts for recorded videos, L24 in the spec).
>
> Amended 2026-12-01 (phones: stream and microphone routes). See the block at the end.

## Context

Live TV plays YouTube videos in an embedded player. The fact-check feature needs the audio of what is playing so it
can be transcribed. A web page cannot read the audio of an embedded player from another site. Three routes exist:

1. The user shares the browser tab with audio, and the browser sends that audio to a transcription provider.
2. A server pulls the stream's audio. YouTube's developer policies name separating a video's audio as a restricted
   practice, and neither Vercel nor Supabase Edge Functions can host the long-running process it needs.
3. Broadcasters' own official streams, where they exist. Not researched.

YouTube offers no transcript we can use: caption download is for the video's owner, and there is no API for live
captions.

Route 1 sends YouTube audio from the user's browser to a third party. YouTube's terms do not clearly allow or forbid
this.

## Decision

1. Version 1 uses route 1, browser tab sharing. It works on Chromium desktop browsers only; other browsers and
   phones are told so.
2. The owner accepts the policy risk of route 1 for version 1.
3. Conditions of that acceptance:
   - capture starts only on the user's own action and the browser's own sharing prompt;
   - in version 1 audio goes from the browser to our Edge Function and through OpenRouter to the transcription model
     (ElevenLabs Scribe v2); it is held only for the length of each request and is not stored by us;
   - audio is never stored; for recorded videos the server stores the transcript, pinned to the video, from slice 2
     onward (owner decision of 2026-11-15, accepting the copyright question of storing broadcasters' speech); for live
     streams the transcript is held only while the session runs; claims, verdicts, sources and short quotes are saved
     in both cases;
   - route 2 is not built.

## Consequences

- ~~The feature is unavailable on phones, Safari and Firefox until another route is decided.~~ *Superseded on
  2026-12-01: see "Amended 2026-12-01 (phones: stream and microphone routes)" below.*
- Gate G1 in the spec (tab sharing captures audio from our embed) passed on Chrome by automation on 2026-11-15; a
  manual run in ordinary Chrome is still owed.
- If YouTube or a broadcaster objects, or legal advice says otherwise, the feature is switched off by its flag and
  this record is revisited.
- Version 1 adds no new provider account; a direct streaming provider may be added later under the ADR 0002 exception.
- Stored transcripts of recorded videos are removed, with their shared results, if a broadcaster or YouTube objects;
  the feature flag switches the feature off at once.

## Amended 2026-12-01 (phones: stream and microphone routes)

**Decided.** Where the browser cannot share a tab's sound (phones, Safari, Firefox), fact-check uses two further
routes; desktop Chromium keeps tab sharing (route 1) on every channel, unchanged.

- **Route 3, broadcasters' own streams.** For a direct-stream channel whose `<video>` plays in our page (today Sansad
  TV 1 and 2, the official NIC webcast), the audio is read from that `<video>`, with no sharing prompt.
- **Route 4, the device microphone.** For any other channel or pasted video playing on the page, fact-check listens
  through the device microphone, which hears the device's own speaker. It records the room as well as the broadcast.
  A channel that plays only in its own YouTube window is not offered on these devices.

One function in the browser chooses the route at each start (`captureRoute()` in
`src/shell/factcheck/factCheckController.js`). Specification: [Fact-check on phones](../specs/2026-12-01-factcheck-on-phones.md).

**By whom.** Approved by the developer on 2026-12-01 after a session on a real Android phone gave a correct
transcript; iPhone not yet run on a device.

**Conditions.**

- Capture starts only on the user's own Start; on the microphone route a notice on the start screen, shown before the
  browser's own prompt, says the microphone also picks up other sound near the device, including people talking, that
  the sound is sent for transcription and is not stored.
- Fixed lengths only on the microphone route ("Until I stop" is not offered and is refused by the controller); a
  microphone session that hears no words for 90 seconds is stopped.
- Audio is not stored, as under the original conditions.
- A session heard through the microphone is labelled wherever it is shown ("Heard through the microphone. The
  transcript may contain errors or pick up other voices.": while running, when ended, and in "My sessions"), and is
  never shared publicly: the start screen says so in place of the sharing line, and the server never marks it
  shareable. The start call names the route (`capture`), and stored sessions carry it (`capture_route`).
- A phone-route session that captures no sound at all for 20 seconds after it starts running is stopped, so a
  capture that fails silently (for example a suspended AudioContext) is never charged a whole block.
- The capture takes the route whose notice the start screen showed; a route that has changed by then is refused
  before any prompt or start call.
- Remote off switches without a deploy, in the `phone_capture` key of the `livetv_factcheck` flag row: all phone
  routes, the microphone route, the stream route, iPhone and iPad, and Android, each separately. Absent or `true`
  means on; any value not understood means off.
- A sentence on these routes was added to the privacy policy (Voice input). The policy wording still has to go to the
  lawyer with F107.

**Consequence.** Phones are no longer excluded. The "Consequences" bullet above saying the feature is unavailable on
phones, Safari and Firefox is superseded and kept, struck through, for the record. Field evidence comes from one
`factcheck_capture` product event per phone-route session (route, platform, outcome); iPhone behaviour is to be
confirmed from it and from a session on a real device.
