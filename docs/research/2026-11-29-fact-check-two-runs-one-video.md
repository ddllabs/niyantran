# Live TV fact-check: two runs on one video gave different reports

> **Status: Living (2026-11-29).** A read-only review asked for by the developer. Nothing was built, changed or
> deployed. Sections 1 to 8 were written before any model was called; section 9 adds a measurement made later the
> same day. Tracker: F445 (the fix), F446 and F447 (owner decisions) in [open-work](../plans/open-work.md). Fix:
> [F445 spec](../specs/2026-11-29-fact-check-topic-context.md). Related closed items: F352 (verdict instability)
> and F365 (rounding) in [open-work-done](../plans/open-work-done.md).

Evidence marks: **executed** = queried on NTER on 2026-11-29, read-only (tables `factcheck_sessions`,
`factcheck_lines`, `factcheck_claims`, `model_call_logs`, and the function's logs); **read** = read in this checkout
at `main` `6e3884d5`; **judgement** = my reading of a source list or a reason, not a measurement.

## 1. The report

A client checked the YouTube video `8rYQ5H6E_wU` (a 2019 News Nation interview clip, about 4 minutes, in which
Narendra Modi describes the planning of an air strike) and downloaded two PDF reports. One has 14 claims, the other
17. Several claims that appear in both carry opposite verdicts, and several verdicts cite sources about a different
event. The client understood the two reports to come from two laptops running at the same time.

## 2. What the two runs were (executed)

| | Run 1 (the 17-claim PDF, 12 pages) | Run 2 (the 14-claim PDF, 10 pages) |
|---|---|---|
| Session | `484f0565` | `cbe8a7ce` |
| Ran (IST) | 17:29:02 to 17:32:39 | 17:36:09 to 17:39:08 |
| Block bought, minutes charged | 10, charged 4 | 5, charged 4 |
| Video stretch heard | 0:17 to about 3:53 | 0:15 to about 2:52 |
| Audio sent to transcription | 21 pieces, 234.9 s | 16 pieces, 172.4 s (2 more were silent) |
| Extraction calls / check calls | 10 / 14 | 9 / 12 |
| How it ended | The browser stopped sending; no stop request arrived | Stop request with reason `channel_change` |
| PDF made (IST) | 18:02:30 | 18:02:13 |

- **Not at the same time.** The runs are 7 minutes apart, on one account. One account cannot run two sessions at once
  (the server refuses a second start). The two PDFs were downloaded 17 seconds apart, half an hour after the runs;
  that is the time in the PDF, not the time of the check.
- **Two network addresses.** Run 1's requests came from one address and run 2's from another, which fits two
  laptops. The logs cannot tell two laptops from one laptop on two networks.
- **Every provider call succeeded** in both runs: no failure, no retry, no unreadable reply, one model call per check.
- Both runs used the same code and models (`factcheck` v12; `elevenlabs/scribe-v2`, `google/gemini-3.8-flash`,
  `perplexity/sonar`).

## 3. Where the two reports part ways

The differences enter at four points, in this order. Each later stage works only on what the stage before it
produced.

### 3.1 The runs did not hear the same stretch (executed)

- Run 2 stopped about 55 seconds before the end of the video, because another video was loaded. Run 1 heard to the
  end.
- Six of run 1's 17 claims come from that last stretch: the naval movement, the Karachi blackout (two claims), the
  Indian media, "the army did it, not me", and "the operation succeeded". Run 2 could not have them.
- Run 2 also has about 20 seconds of silence just after it started (two silent pieces while the video position
  barely moved: the video was paused or buffering). It lost no speech, but the first sentence is broken in two.
- On the stretch both heard (0:17 to 2:52), run 1 has 11 claims and run 2 has 14.

### 3.2 The transcripts are close but not equal (executed)

The audio is cut into pieces of about 10 seconds at a pause or quiet moment. The cut points depend on the instant
capture starts, so the two runs cut the same speech in different places.

- Run 1 wrote "12:00 बजे", "अफसरों", "लूजनेस", "दो पचपन", "3:20 बजे", "वन सेट ऑफ जहाज".
- Run 2 wrote "बारह बजे", "आप सरों", "looseness … Business", "2:55", "तीन बज बीस", "one set of जहाज … आज वहां गए".
- The three times that matter (1:30, 2:55, 3:20) are the same in both. No fact differs between the transcripts
  (judgement). Transcription is not the main cause.

### 3.3 Extraction wrote different claims from the same speech (executed)

Extraction sees one turn (one or two pieces) at a time, with the previous turns and a running ledger. Different cuts
give different turns, so the model's input differed between the runs even where the speech was the same.

- **Different splits.** Run 2 has two claims on the 3:20 report and two on the decoy aircraft (a sentence cut across
  two turns was extracted twice; the spec's G2b measured 7 to 10% of claims as such duplicates). Run 1 has a claim on
  "the scheduled time was 2:55" that run 2 lacks. Run 2 has "an alternative location was circulated in the media for
  three to four days", which run 1 lacks.
- **Different wording.** Run 1: "Movement for the Balakot air strike began at 1:30 AM." Run 2: "… began at 1:30."
- **The event is named in some claims and not in others.** Neither the speech nor the video title ("Narendra Modi on
  air strike | cloud helps to escape from radar | modi full interview on news nation") contains the word "Balakot".
  The extraction model supplied it from its own knowledge, in 14 of the 26 claims that were checked, and left it out
  of 12. The prompt tells it never to add a name the speech does not give (read: `prompts.ts`).
- **Unresolved references were sent to be checked.** Run 2 has "A set of Indian aircraft went towards that
  diversionary location" and "Trouble originated from that location". The prompt asks for such claims to be held as
  "needs context"; both were marked checkable.

### 3.4 The checker searches afresh each time and is told almost nothing (executed and read)

- **What the checker receives (read: `checkUser` in `prompts.ts`, `verdictFor` in `check.ts`).** Today's date, the
  claim sentence, and one context line. For a pasted link that line is "Recorded video from Youtube Link; claimed by
  Narendra Modi." It does not get the video title, the video's date, the transcript, the quote or the other claims.
- **Source drift follows the missing event name (judgement on executed data).**

| Claims checked, both runs | Sources about the 2019 event | Sources about something else |
|---|---|---|
| Event named in the claim (14) | 14 | 0 |
| Event not named (12) | 3 | 9 |

  - The three unnamed claims that still found the right sources are the famous cloud and radar remarks.
  - The nine that drifted: "received a report at 3:20 … the operation" (both runs: Operation Sindoor, 2025), the
    decoy aircraft (run 1: Operation Sindoor dummy jets; run 2: a highway landing strip and an air show), the naval
    movement (press releases on ships being commissioned), "terrorist activities originated from the site" (general
    India and Pakistan material), "trouble originated from that location" (unrelated fact-checks), the three-to-four
    days claim (Pakistani media restrictions), and run 2's Pakistani media visit (half the sources are about Modi's
    2015 Lahore visit).
  - With today's date given as 2026 and a claim that says only "the operation", the search returns the most recent
    operation.
  - Two of the 14 named claims found the right event but the wrong point: the Karachi blackout (sources are rumours
    from June 2020) and run 2's satellite claim (sources are about satellite pictures of the damage).
- **The same sentence got opposite verdicts.** "Movement for the Balakot air strike began at 1:30 AM" was
  Contradicted in run 1 and Supported in run 2 (without "AM"). The two source lists share one page. Run 2's search
  found reports of the interview itself; run 1's found general timelines, and the reason mixed up the time the
  aircraft moved with the time the bombs fell (about 3:30). This is the instability measured in F352: 13 of 40
  claims changed verdict over three runs, and the cause was the search step returning different evidence.
- **Label and reason can disagree, and nothing checks it (read and executed).** The label line is saved as the
  verdict. Three verdicts read against their own reason: Karachi blackout, Supported, "they do not show it lasted
  several days"; run 2's 3:20 claim, Supported, "they do not independently verify the exact 3:20 timestamp"; run
  1's 3:20 claim, Contradicted, where the reason says only that the reports do not support it, which is "No evidence
  found".
- **Claims are checked one at a time (read).** Run 1 marks "the scheduled time was 2:55 AM" Contradicted and "the
  timing of 2:55 was chosen around satellite movement" Supported. Nothing compares them.

## 4. The claims both runs checked

Nine topics were checked in both runs. Five agree (experts and the date, cloud and radar, satellite movement,
different stations, decoy aircraft). Four differ:

| Topic | Run 1 | Run 2 | Where the difference came from |
|---|---|---|---|
| Movement began at 1:30 | Contradicted | Supported | The checker alone: same sentence, different search results |
| 3:20 report that all were safe | Contradicted | Supported | Neither claim names the event; both searches found Operation Sindoor; the labels are arbitrary |
| Pakistani media visited the site | Supported | Contradicted | Extraction: run 1's claim names Balakot, run 2's says "the location planted in the media" |
| "Trouble comes from there" | Supported | No evidence found | Extraction: run 1 wrote a general claim, run 2 left "that location" unresolved |

So one of the four flips is the checker's own instability, and three start in how the claim was written.

## 5. A point of principle the reports expose

Almost every claim in this clip is the speaker's own account of a secret operation. The only evidence for "movement
began at 1:30" is that he said so, in this interview. The check prompt asks whether the claim is true, "not whether
anyone said it". The Supported verdicts on 1:30 and 3:20 cite reports of the interview: they confirm that he said
it. The Contradicted verdict on 1:30 came from a search that did not find the interview. Neither is a check of the
fact. None of the five labels says "only the speaker's own account exists".

## 6. Corrections to the first comparison of the two PDFs

- **The "Transcript:" fields are not blank.** They hold the Hindi words, drawn as pictures because the PDF library
  cannot place Devanagari marks (F387). A program that reads the PDF's text sees nothing there. Checked by pulling
  the pictures out of page 3 of the 14-claim PDF: they show the lines at 1:24 and 1:45.
- **The reports are not two answers to the same input.** They are two inputs: different stretches, different
  transcripts, different claim sentences. Only the 1:30 claim is close to the same input twice.

## 7. Possible remedies (proposals; none decided, none costed)

1. **Give the checker the context it lacks.** Send the video title and a one-line topic from the ledger with every
   check, and have extraction either name the event in every claim or hold the claim as "needs context". This
   addresses the largest fault seen here (9 of 26 checks on the wrong event).
2. **Check that the evidence is about the claim.** Have the checker state which event its sources describe, and
   save "No evidence found" when that is not the claim's event.
3. **Check the label against the reason.** A Supported or Contradicted label whose reason says the sources do not
   show it is saved as "No evidence found".
4. **Say what was covered.** Print the stretch heard ("Checked 0:17 to 3:53") on the panel and the PDF, so two
   reports of different stretches are not read as two answers to one question.
5. **One result per video for pasted links.** Results on a pasted link are never shared (the server cannot confirm
   the video against the channel list), so every viewer produces a fresh run. Sharing or reuse would give two people
   the same report.
6. **Decide how to label a speaker's own account** (section 5). This is a product decision for the owner.
7. **The F352 limit stays.** Remedies 1 to 3 remove the drift and the self-contradicting verdicts; they do not make
   the web search return the same pages twice.

## 8. Not established

- Whether the same audio, cut at the same points, would give the same claims twice. The two runs never had equal
  input to extraction, so its own run-to-run variation cannot be separated from the input difference here.
- What the search returned beyond the eight sources saved per claim, and the text of the checker's replies (only
  the parsed label and reason are kept).
- Why run 1's browser stopped sending at the end of the video without a stop request (a closed tab, a reload and a
  network change all fit).
- How often claims go to the checker without their event named, across ordinary sessions. Twelve of 26 here is one
  video.
- Whether remedy 1 works. It has not been tried.

## 9. Measured later the same day (executed; US$2.33 of model calls)

The same 26 claims and 37 transcript lines were replayed outside the repository, with a pass rule written before
the runs. Full tables are in the [F445 spec](../specs/2026-11-29-fact-check-topic-context.md), "Gate results".

- **Today's checker reproduces the fault.** Three runs per claim: 28 of 78 checks were off the event and 11 of 26
  claims did not get one verdict. The claims flagged by the mechanical score are the ones section 3.4 picked out by
  reading.
- **One topic line in the checker's context removes most of it**: 4 of 78 off the event and 2 of 26 unsteady with a
  hand-written topic; 2 of 75 and 4 of 25 when extraction writes the topic and the claims itself.
- **Extraction is not repeatable on equal input.** Two runs of today's prompt on the same turns of run 1 named
  Balakot in 11 of 14 claims and in 2 of 14. This settles the first point of section 8: the difference between the
  client's two reports would exist even with identical audio.
- **Remedies 2 and 3 of section 7 did not help** as prompt rules (6 of 78 off the event, against 4 without them).
- **Section 5 is real and a prompt line does not fix it.** With the topic, 70 of 75 verdicts are Supported, most
  citing reports of the interview. A rule that the speaker's own statement is not evidence left 69 of 78 Supported.
  This is F446.
