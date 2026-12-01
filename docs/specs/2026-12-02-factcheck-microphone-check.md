# Spec: Fact-check microphone check (F495)

> **Status: Living.** A hidden, free tool for finding which audio setup lets a phone's microphone hear the phone's own
> speaker. It changes nothing for users without the hidden switch. Related: [fact-check on phones](2026-12-01-factcheck-on-phones.md)
> (F493), [ADR 0015](../decisions/0015-live-tv-fact-check-audio-capture.md).

## Why

Fact-check on phones listens through the microphone while the video plays on the phone's speaker. It works on
Android. The first real iPhone session (DD News, YouTube embed, video unmuted and playing, microphone indicator on)
captured only silent pieces and stopped itself with nothing transcribed. Two likely causes need opposite fixes:

1. iOS voice processing removes the device's own speaker sound from the microphone (echo cancellation not really off).
2. iOS moved playback to the quiet earpiece, or lowered it, when the microphone turned on (the audio session).

WebKit's tracker records both kinds of behaviour around microphone capture on iOS: playback volume dropping and output
moving when capture starts ([bug 218012](https://bugs.webkit.org/show_bug.cgi?id=218012), including a report that
the earpiece receiver becomes the only output; [bug 271305](https://bugs.webkit.org/show_bug.cgi?id=271305), the
volume dropping to the call level even with `play-and-record` set first, marked fixed in April 2024). Which of them
hits our setup on today's iPhones is not known. Nobody on the team can debug an iPhone directly, so the check tries the
candidate setups on the device and reports numbers a tester can copy into a message.

## What it is

With the hidden switch `?fcmedia=1` on, on a device without tab sharing whose start screen offers the microphone route,
the start screen shows a button **"Test this device’s microphone (free)"**. Without the switch the panel's markup is
byte for byte what it was (the F491 pin test).

The check starts no fact-check session, makes no server call, holds no credits and sends no audio anywhere. Each trial
opens the microphone through the real capture code (`startCapture` in `src/lib/factcheck/capture.js`, with a `probe`
option used only by the check), measures on the same 16 kHz mono path (low-pass, resampler) a session uses, and tears
everything down. Pressing the button unmutes the page's player inside the tap, as Start does. The run is in
`src/lib/factcheck/micCheck.js`; the controller (`factCheckController.js`) owns when it may run; the screen is
`src/shell/factcheck/MicCheck.jsx`.

### Trials

**One AudioContext for the whole run.** An iPhone may keep an AudioContext made outside a user's tap suspended, so
the check makes one context inside the tap, resumes it there, and gives it to every trial (and to "Test with sound
from another device"); it is closed only when the run ends, is cancelled or is cleaned up. Trial A is still equivalent
to production, which also makes its context inside the tap. `resume()` is called again before each trial, and after
each trial's setup (an audio session change can interrupt the context) the check waits up to 1.5 s, inside the settle
time, for the context to run. A trial whose context is not `running` when it would be measured is **not measured
(audio context <state>)**: it is never the best trial and never counts toward "no setup hears".

Each trial: resume the context, open the microphone (a new `getUserMedia` stream per trial), settle 1 s (and up to
1.5 s for the context), measure peak and RMS for 4 s, tear down (tracks stopped, `navigator.audioSession.type`
restored), wait 0.5 s. The whole run stays under a minute; a trial not started within
50 s of the first is skipped with a reason.

| Trial | Audio session | Constraints | Why |
| --- | --- | --- | --- |
| A | `play-and-record` (where it exists) | echo, noise, gain off, `channelCount: 1` | exactly today's production capture |
| B | not touched | as A | whether setting `play-and-record` is what reroutes or lowers playback (bug 218012, 271305) |
| C | `playback`, before the microphone | as A | whether a playback session keeps the loud speaker; the [Audio Session spec](https://w3c.github.io/audio-session/) says a microphone track ends unless the type is `play-and-record` or `auto`, so this may end the track (the table then says so) |
| D | `play-and-record` | echo, noise, gain on | the browser's call mode, as a control: if only this hears the speaker, "off" is not what it seems |
| E | `play-and-record` | echo, noise, gain and `voiceIsolation` off, no `channelCount` | whether `channelCount` or voice isolation changes the path |
| F1… | `play-and-record` | as A, plus `deviceId: { exact }` | each listed microphone other than the default, once (at most three), labelled by its label |

B and C are skipped where `navigator.audioSession` does not exist (B would repeat A). F is skipped when only one
microphone is listed (common on iPhone, which usually lists one input). No other candidate was found in the
documentation; `auto`, the default type, is what B measures on a page that has not set a type.

Recorded per trial: peak (0–1) and RMS, the track's applied settings (echo, noise, gain, sample rate, channel count,
whether a device id is given, label), the audio session type and state before and during and the type after, the
shared AudioContext's sample rate and state at measure time, how long the microphone took to open in ms (Safari's
prompt cannot be seen directly; a long time on a later trial means it asked again), the page player's playing and muted state and, for the stream's `<video>`, its
`muted`, `volume` and `paused`, and any error's name. Recorded once: user agent, platform (as the controller detects
it), route, input and output device labels, and which audio constraints `getSupportedConstraints()` reports. Nothing
identifies the user.

A second button on the result screen, **"Test with sound from another device"**, runs trial A alone for 5 s with this
page's video muted, for when the channel plays on a TV or computer next to the phone.

### Safeguards

- Every path (done, error, refusal, Cancel, leaving the start screen, a channel change, closing Live TV, the page
  being hidden) releases the microphone, closes the trial's context, restores the audio session type and puts the
  player's mute back as it was.
- The check cannot run while a session is active, and Start does nothing while the check runs (its button is disabled).
- A refused microphone shows one sentence: "The microphone was not allowed, so the test could not run."
- If the player cannot be unmuted from the page, the screen says so.

## How to run it on an iPhone

1. Open `https://www.nter.pro/?fcmedia=1#/livetv` in Safari and sign in.
2. Choose **DD News** and let it play. Turn the volume up. No headphones or Bluetooth speaker.
3. Press **Fact-check · … a minute** to open the start screen (opening it charges nothing), then **Test this device’s
   microphone (free)** near the top of it. Allow the microphone if asked. Do not press Start.
4. Keep the screen on and the page open for about a minute while "Trial 1 of 6…" counts up.
5. Press **Copy results** and send the text (or a screenshot of the table) to the team.
6. If the result says no setup hears the speaker, play DD News on a TV or computer next to the phone, press **Test with
   sound from another device**, then **Copy results** again and send that too.

## How to read the result

The copied text starts with the verdict and stays under 40 lines. The table shows each trial's peak and RMS; the best
trial is marked "(best)". A peak of 0.03 or more counts as hearing
the speaker (room noise with processing off is usually well below it; a phone speaker at volume well above). The
verdict line is either "Trial B hears the speaker (peak 0.31)" or "No setup hears this device’s own speaker (best peak
0.004). Try with the sound playing on another device." If no trial could be measured it says so instead, for
example "The test could not measure on this device: audio context suspended." Check the notes column too: "audio context suspended", "video
muted", "video not playing", "the microphone track ended during the trial", or "echo asked off, applied on" each
explain a low figure without being about routing; "microphone opened in 2500 ms" on a later trial means the
permission prompt came back.

## What each outcome leads to

- **A hears it**: the production setup works on that iPhone; the failed session's cause is elsewhere (look first at
  the AudioContext state, then at timing).
- **B hears it, A does not**: on iPhone, stop setting `play-and-record`; B's setup becomes the iPhone default.
- **C hears it (its track did not end)**: set `playback` on iPhone before the microphone; C becomes the iPhone default.
- **E hears it, A does not**: drop `channelCount` (and ask for `voiceIsolation: false`) on iPhone.
- **Only D hears it**: "processing off" is not honoured as asked; investigate before changing defaults.
- **An F trial hears it**: ask for that microphone on iPhone.
- **Nothing hears this device's speaker, but another device's sound is heard**: the iPhone removes or reroutes its own
  output; the follow-up is a "listen to another screen" mode (video muted on the phone, sound from a TV or computer).
- **Nothing could be measured** (every trial "not measured"): the AudioContext does not run on that iPhone in this
  setup; that, not routing, is what blocks sessions there.
- **Nothing is heard at all**: microphone capture does not work on that iPhone; set the `ios` off switch
  (see the F493 spec) until it is understood.

## Verification

Unit tests with fakes, in a Node environment: `src/lib/factcheck/micCheck.test.js` (the trial sequence and the exact
constraints and audio session of each trial; restore after every trial, after an error and on cancel; tracks stopped;
skipped trials and their reasons; one context for the run, made and resumed in the tap, resumed before each trial,
closed on finish and cancel; a suspended context is "not measured", excluded from the best and the verdict, and an
all-not-measured verdict; the time to open the microphone; the copied block's first line and length; peak and RMS of a known signal; the best trial and both verdicts; the copied text;
no network), `src/shell/factcheck/factCheckMicCheck.controller.test.js` (offered only with the switch on the
microphone route; no fetch, server call, session start or event during a full run; never together with a session;
cleanup on Cancel, channel change, close and the page being hidden, with the context closed and the microphone
stopped; the player's mute put back),
`src/shell/factcheck/FactCheckPanel.micCheck.test.jsx` and `src/shell/factcheck/useFactCheck.micCheck.test.js`.
The "no network", "session restored after an error" and "absent without the switch" tests were each seen to fail with
the defect put in on purpose.

Not proven: anything on a real iPhone. That is what the check is for.
