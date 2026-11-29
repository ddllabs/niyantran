# Live TV fact-check: tell the checker what the programme is about (F445)

> **Status: Living (2026-11-30).** Proposed by the supervisor after the developer asked for a complete fix
> ("complete authority to go with the fix and to plan it and spec it out … then tell me before you proceed").
> **Released 2026-11-30:** merged in PR #280 (`13cc0938`), migration `20261130090000` applied to NTER, `factcheck`
> v13 deployed from `main`. Still owed: a signed-in browser check of the two exports and one session by a person on
> the client's video (F375). Both gates on the built code have run (see "Gates on the built code") and the developer accepted
> both as measured on 2026-11-30, failed lines included. Reviewed
> once by an independent reviewer before the build; its findings are folded in. Tracker: F445 in
> [open-work](../plans/open-work.md). Plan: [F445 plan](../plans/2026-11-29-f445-fact-check-topic-context.md).
> Evidence: [two runs on one video](../research/2026-11-29-fact-check-two-runs-one-video.md). Binding neighbours: the
> [fact-check spec](2026-11-15-live-tv-fact-check.md) (L6, L10, L15, L16, D3, D4, D7, L22),
> [ADR 0006](../decisions/0006-live-tv-carousel-and-api-verification-contracts.md) (nothing invented) and
> [ADR 0015](../decisions/0015-live-tv-fact-check-audio-capture.md).

Evidence marks: **executed** = run or queried on 2026-11-29; **read** = read at `main` `3e8e2b30`; **judgement** =
a reading, not a measurement. The gate's raw replies are outside the repository, in
`~/niyantran-eval-cache/f445-two-runs-2026-11-29/`, with the rule that was fixed before the runs.

## Summary

- A client checked one 4-minute video twice and got two reports that disagree. The review found the main fault:
  the checker receives one claim sentence and almost no context, so a claim that does not name its event is checked
  against the wrong event.
- This change makes extraction write one line saying what the programme is about (the **topic**), stores it with
  each claim, and gives it to the checker. It also stops unresolved references reaching the checker, shows extraction
  the claims it has already made, and prints the stretch of video a report covers.
- Measured before the build, on the client's own 26 claims: checks that landed on the wrong event fell from 28 of
  78 to 2 of 75, and claims whose verdict changed between runs fell from 11 of 26 to 4 of 25. Cost per check is
  unchanged; a check takes about one second longer. This is one video; a second gate on other sessions comes before
  release.
- It does not settle how a speaker's own account should be labelled. A prompt rule for that was tried and did not
  work. That decision goes to the owner as F446.
- **D7**, that a claim may name an event the speaker never names, was confirmed by the developer on 2026-11-29,
  with the build ("Approved for all, but don't start building yet").

## Current state

- **What the checker receives (read: `checkUser` in `supabase/functions/factcheck/prompts.ts`, `verdictFor` in
  `check.ts`).** Today's date, the claim sentence, and one line: "Recorded video from Youtube Link; claimed by
  Narendra Modi." (the channel id's words, live or recorded, the claimant and, when there is one, who reported it).
  It gets no title, no topic and no transcript. The claim is read from the database by id; nothing else is taken
  from the request.
- **What extraction receives (read: `extract.ts`, `prompts.ts`).** On a text turn: the turn, the last three turns,
  a ledger the browser carries, and a seed with the channel name and the video title. On a range turn (a shared
  session): the stored pieces of the turn, up to 12 stored pieces before it, the channel id, an empty ledger and no
  title. The prompt says a claim must be checkable "with no other context" and also "never add a place, date or name
  the speech does not give". On this video the word "Balakot" is in neither the speech nor the title, and the model
  added it to some claims and not to others.
- **Duplicates (read).** A claim is dropped only when its normalised text equals a saved claim's. The model is shown
  the claims it is holding for context, but not the claims it has already extracted.
- **Reports (read: `claimPdf.js`, `claimExport.js`).** The PDF prints "Minutes checked: 4" and the text export
  "Minutes used: 4" (the minutes charged). Neither says which stretch of the video was heard. Both functions already
  receive the transcript lines, the kind and the time zone from both of their callers.
- **Production (executed).** `factcheck` v12. Of 265 checked claims in 46 sessions, 13 have sources that mention
  Operation Sindoor while the claim does not.

## Problem

1. **Wrong-event evidence.** Of the 26 checked claims in the two runs, 12 did not name the event and 9 of those were
   checked against something else, mostly Operation Sindoor (2025). Replayed three times each with today's code, 28 of
   78 checks were off the event (executed).
2. **Verdicts that change.** 11 of the 26 claims did not get one verdict over three runs (executed). The claims that
   drifted are the ones that changed.
3. **Unresolved references are checked.** "Trouble originated from that location" went to the checker.
4. **The same fact is extracted twice** when a sentence is cut across two turns.
5. **Extraction is not repeatable even on equal input (executed).** Two runs of today's prompt on the same turns of
   run 1 named Balakot in 11 of 14 claims and in 2 of 14.
6. **A report does not say what it covers.** The two reports covered 0:17 to 3:53 and 0:15 to 2:52, and both say
   "Minutes checked: 4".

## Expected outcome

1. A claim sent to the checker carries a topic line whenever extraction could tell what the programme is about, and
   the checker's sources are then about that topic. Claims saved before this change, and claims of a turn with no
   clear subject, are checked as today.
2. A claim that leans on "that location", "the operation" and the like is named or held, not checked.
3. A fact among the session's 12 newest claims is not extracted again in other words.
4. The PDF and the text export say which stretch was heard, as an approximation.
5. Two runs over the same stretch of the same video give claims about the same event with sources about that event.
   They will still not be word-for-word equal (see "What this does not fix").

## Design

### D1. Extraction writes a topic

- The extraction reply gains one required field, `topic`: one English line of at most 25 words naming what this part
  of the programme is about (the event, scheme, case or subject, its year when the speech, the title or the ledger
  establishes it, and who is speaking). An empty string when the subject is not clear. The model may name a
  well-known event that the speech and the title plainly identify; it must not guess.
- The server clips the topic to 200 characters and stores it on every claim saved from that turn. An empty topic is
  stored as NULL. A reply that lacks the field still saves its claims, with NULL.
- **Carrying it forward on a text turn.** When the topic is not empty the server itself writes it into the ledger it
  returns, as the entry "current topic", so the next turn sees it whether or not the model recorded it.
- **Carrying it forward on a range turn (a shared session).** A range turn ignores the browser's ledger and seed by
  design. The server seeds the ledger for the call from its own rows: the saved shared claim with a topic that sits
  nearest before this turn in the video, by the position the server holds. A turn that saves no claim leaves no
  topic behind on this path. The seed does not follow `spoken_at`, which the browser sends: a far-future value
  would otherwise make one turn's topic the seed for the rest of the session (security review, 2026-11-30).
- A held claim that a later turn resolves takes that turn's topic, or keeps its own when the turn has none.

### D2. Self-contained check

The extraction prompt gains a last step: re-read each checkable claim as if the transcript were unseen; a reference
only the transcript explains is replaced by a name, or the claim is marked `needs_context` (which already holds it
and offers it again).

### D3. Extraction sees what it has already extracted

The user message gains `<already_extracted>`: the 12 newest saved claims of the session from earlier turns, each
clipped to 240 characters. It lists original claims only (not re-check rows), of any status except `needs_context`
(held claims are listed separately, as today), shared claims for a range turn and private ones for a text turn.
Claims saved from this same turn are left out: when the browser retries a turn whose answer was lost, the function
must get those claims back from the model to return them (code review, 2026-11-30). The prompt says not
to return the same fact again in other words. It is data inside a tag, like the rest of the message.

### D4. The checker receives the topic

`checkUser` adds one line inside `<context>` when the claim has a topic: "Topic of the programme: …". The system
prompt is unchanged (it says "one line of context"; the gate measured it with two, and it is left as measured).
Re-check uses the same code, so it sends the topic too.

### D5. Storage

- `public.factcheck_claims` gains `topic text`, NULL allowed, 1 to 200 characters when present. Existing rows are
  all NULL and satisfy the rule.
- `factcheck_recheck_begin` copies `topic` into the new row, as it copies the claim text. It is the only SQL that
  inserts a claim, and `20261116110000` is its only definition (read; confirmed by the reviewer on every branch).
- No grant changes: the table's grants cover the column. A claim's owner can read its topic, as they can read the
  claim. `factcheck_video_view` and `factcheck_reports_admin` list their columns and do not return it; every Edge
  response builds its fields one by one and does not return it; the browser's selects list their columns.

### D6. The stretch heard

A pure helper builds an approximate stretch from the transcript lines.

- **Recorded video:** from the lines that have a video time. A new range starts when the next line begins more than
  5 seconds earlier than the one before, or more than 60 seconds after it (two or three silent pieces leave a gap of
  up to 36 seconds, which is not a skip). Overlapping ranges are merged. A range ends at the start of its last line
  plus 10 seconds (a piece is 8 to 12 seconds). Lines with no video time are ignored; with none, nothing is printed.
- **Live session:** one range of clock times with the zone.
- Both exports print one line, "Stretch heard (approximate): 0:17 to 3:51", under the minutes line, or under the
  date when there is no minutes line.
- The line does not claim that nothing outside it was heard: a line's video time is an estimate when the player's
  position could not be sampled, and a video watched in its own YouTube window has no position at all.

### D7. A claim may name the event the topic identifies (confirmed by the developer, 2026-11-29)

- Today's prompt forbids adding "a place, date or name the speech does not give", and in practice the model already
  breaks it: it wrote "Balakot" into 14 of the client's 26 claims.
- **Decided:** allow exactly one exception. The name of the event or subject under discussion may come from the
  topic, so that every claim can be read and searched alone. Figures, dates, places and people other than that
  subject still come only from the speech. The sentence in the prompt is reworded to say so, so the prompt does not
  contradict itself.
- **Why:** a claim that says "the operation" cannot be checked or understood alone; the gate's result was measured
  with claims written this way; and it makes the model do consistently what it now does half the time.
- **Risk:** if the model names the wrong event, the claim shown to the user misstates what the speaker was talking
  about, and on a shared session other users see it. Guards: "never guess, else empty"; the second gate reads every
  topic; the speaker's own words are shown beside the claim.
- **The alternative, not taken:** claims keep only names the speech, title or ledger give; a claim that still leans on
  a reference is held; the topic goes to the checker only. Arm T below shows the checker still finds the right event
  that way. More claims would be held and fewer checked.

### What was tried and dropped (executed)

- **Two extra rules in the checker's prompt** (evidence about another event is not evidence; the label must agree
  with the reason): no better than the topic line alone (6 off-event against 4, 3 unsteady against 2).
- **A rule that the speaker's own statement is not evidence**: 69 of 78 verdicts stayed Supported and 4 claims became
  unsteady. A prompt line does not implement that policy.

## Gate results (executed 2026-11-29, US$2.33 of a US$3 cap)

Rule fixed in writing before any run. Set: the 26 checked claims and the 37 saved transcript lines of the two
sessions. `perplexity/sonar` and `google/gemini-3.8-flash` with the live settings; three runs per claim.

**The checker, on the claims as saved**

| Arm | Off-event checks | Unsteady claims | Self-contradicting | Unusable | Median, slowest | Cost a check |
|---|---|---|---|---|---|---|
| A: today | 28 of 78 | 11 of 26 | 1 | 0 | 2.7 s, 5.7 s | US$0.0053 |
| T: topic line (written by hand) | 4 of 78 | 2 of 26 | 0 | 0 | 3.6 s, 4.2 s | US$0.0053 |
| TR: topic line and two rules | 6 of 78 | 3 of 26 | 1 | 0 | 3.7 s, 4.9 s | US$0.0054 |
| TS: topic line and own-account rule | 5 of 78 | 4 of 26 | 0 | 0 | 3.7 s, 4.5 s | US$0.0054 |

- The rule allowed 3 off-event checks. **Arm T scored 4 and so misses it by one.** Read by hand, two of the four are
  on the event (naval deployments after Pulwama; the titles lack the words the mechanical score looks for), one cites
  June 2020 pages on the Karachi blackout, and one has a correct reason with four unrelated links in its list. The
  rule was not loosened; the end-to-end run below is the one that decides.

**Extraction, on the saved lines (two runs per session)**

| Arm | Topic on every turn | Checkable claims | Naming Balakot | Flagged reference |
|---|---|---|---|---|
| X0: today | n/a | 14, 14, 13, 11 | 11, 2, 6, 8 | 1 |
| X1: topic and self-contained check | 38 of 38 | 16, 15, 10, 13 | 14, 15, 9, 10 | 2 (both resolve inside the sentence) |
| X2: X1 and already-extracted list | 38 of 38 | 14, 15, 11, 10 | 12, 12, 9, 9 | 0 |

- X2 passes all four of its conditions. X1 fails the mechanical reference test on two sentences that a reader would
  pass.
- The topic names the 2019 Balakot air strike from the first turn in every run.

**End to end: X2's claims, today's checker prompt, the topic X2 wrote**

- 75 checks on 25 claims: **2 off-event (2.7%, 4% allowed)**, 0 unusable, 0 self-contradicting, **4 unsteady**,
  median 3.6 s, slowest 4.6 s, US$0.0053 a check. It passes. (The rule allowed 12 unsteady, which the control would
  nearly have met; the plan's re-run allows 6.)
- The four topics that flipped between the client's two reports (1:30, the 3:20 report, the Pakistani media visit,
  the decoy aircraft) get one verdict in both sessions.
- 70 of the 75 verdicts are Supported and 5 are Partly true. See "What this does not fix".

Limits of the gate:

- one video, one speaker, one language mix, and the prompt wording was written while looking at these same claims,
  so this is a reproduction on the reported case, not a validation;
- turns were rebuilt two lines at a time, with the title, which only approximates a live text turn and does not
  exercise a range turn at all;
- the harness called the prompts directly, not the function's own extract and check code;
- "off-event" is a keyword screen, wrong on 2 of the 4 checks it flagged in arm T;
- the gate does not judge whether a verdict is right.

## Gates on the built code (executed 2026-11-30)

Both drive the function's own `extract` and `check` actions with the test kit's fake store and the real providers.
The rules were fixed in the plan before any run; the full record, with the amendment made between the two runs of
the first gate, is in the [plan](../plans/2026-11-29-f445-fact-check-topic-context.md). Raw output stays outside
the repository.

**First gate: the reported case again (US$1.57 of a US$2 cap). It misses its off-event line; the developer
accepted it as measured on 2026-11-30 and the rule was not changed.**

| Pass | Topic on turns | Checked, held | Off-event by the blind reader | Unsteady | Median, slowest |
|---|---|---|---|---|---|
| Text turns, both sessions | 38 of 38 | 28, 2 | 6 of 84 (7.1%; 4% allowed) | 4 of 28 (6 allowed) | 3.6 s, 4.9 s |
| Range turns (the shared-session path), session 1 | 10 of 11 | 11, 1 | about 6 of 33 | 3 of 11 (2 allowed) | 3.6 s, 5.3 s |
| Range turns, today's `main`, for comparison | none | 4, 10 | 12 of 12 | 2 of 4 | 1.8 s, 2.9 s |

- The six off-event text checks: two on the Karachi blackout claim (the web's only pages are from June 2020), four
  on two claims about a place the speaker never names ("a facility visited by Pakistani people").
- The blind reader's count is stricter than the keyword screen of the pre-build gate. On that screen today's code
  scored 28 of 78 on the same clip.
- A first run of this gate failed on range turns: with no title the topic came out vague and generic claims were
  checked. The developer chose to close that hole (a topic that names nothing is no topic; a claim that leans on a
  reference is held), and the table is the run after it.

**Second gate: five other sessions (US$1.19 of a US$5 cap). Extraction and checks meet their lines. The topics
line fails as written and is met on a second reading; the developer accepted it as measured on 2026-11-30.**

| Line | Rule | Measured |
|---|---|---|
| Unusable extraction replies | none | 0 of 90 turns |
| Checkable claims a run | within 30% of `main` | 5.2 against 4.4 |
| Unusable check replies | no higher with the topic | 0 of 52 with, 0 of 52 without |
| Source lists where the verdict differs between the arms | the topic's list wins more often than it loses | 5 claims: topic 4, without 0, tie 1 |
| Topics that are wrong | none | reader shown one turn: 2 of 90; shown the earlier speech too: 0 (the same 2 borderline) |
| Topics that are unsupported | at most 1 | reader shown one turn: 18 of 90; shown the earlier speech too: 0 |

- The topics rule showed the reader one turn at a time. A topic carries what was said earlier (D1), so all 18
  "unsupported" marks are names and dates said earlier in the same session. Read with the earlier speech, all 90
  are acceptable.
- One real weakness shows: **a topic can lag**. In one of two runs of the live bulletin the topic stayed on the
  women's reservation bill after the panelist moved to seat counts under delimitation. The claims of that run,
  checked with the lagging topic, were still Supported from pages about the delimitation bill (12 of 12 checks on
  the six seat-count claims).
- With the topic 1 of 26 claims did not get one verdict; without it 5 of 26. Without the topic, seat-count claims
  were checked against the 2026 Kerala Assembly election and the 2019 and 2024 general elections.
- Supported: 44 of 52 checks with the topic, 30 of 52 without. Of six claims that become Supported only with the
  topic, two rest only on the government's own statements (F446).
- **Window comparison (reported only):** nine turns of context against three: 10 claims held against 11, 51
  checkable against 52, none resolved to the wrong thing in either, about 5% more prompt tokens. No clear gain on
  sessions of 4 to 15 turns; nothing is changed and no item is opened. It says nothing about a half-hour programme.
- Limits: five sessions of one account, all Hindi political speech, 26 claims checked; nobody judged whether a
  verdict is right.

## What this does not fix

- **The speaker's own account.** Nearly every claim in this clip is the speaker's own account of a secret operation.
  With the topic, the checker finds reports of the interview and says Supported. The reasons say so ("Modi is quoted
  as saying…"), but the label reads as confirmation of the fact. Whether to label such claims differently is a
  product decision (L16 lists five labels). Recorded as F446 for the owner.
- **Two people still get two runs.** Results on a pasted link are private, so a second viewer starts a fresh run.
  Reuse per video needs a way to confirm a pasted video and a price decision. Recorded as F447 for the owner.
- **The search step still varies** (F352, closed as a known limit). 4 of 25 claims were unsteady after the fix.
- **Transcripts still differ** between runs, because audio is cut at different points.
- **Verdict correctness** was not measured.
- **Shared sessions** get the topic by the range-turn path. The first gate ran it on one session's speech; no
  shared session exists on NTER, so it has not run for a user. With no title, a subject the speech never names
  stays unnamed and its claims are held.
- **A topic can lag behind the subject** (second gate: one run of two on a live panel). It did not move the checks
  in that case; a longer programme that changes subject has not been measured.
- **The model sometimes supplies a name or year from its own knowledge** ("2016" for the surgical strike, "Amit
  Shah" for "the Home Minister"; one each in 52 and 51 claims). D7 allows only the event's name. Both were right;
  no rule catches it.
- **A place the speaker never names** is written as "a facility…" and checked (first gate): the reference rules
  catch "that facility" and "the facility", not "a facility".

## Acceptance evidence

1. Unit tests, each seen failing before the code, for every interface in the plan (topic parsing, storage and NULL;
   the held-claim rule; the ledger entry the server writes; the range-turn seed; the order and filter of the 12
   claims; the topic line in the check context and its escaping; re-check sending it).
2. SQL fixture `factcheck_claim_topic.sql`: the column and its length rule; a re-check row carries the original's
   topic (an equality assert, which fails if the function does not copy it); an existing claim without a topic can
   still be re-checked and is charged as before. The runner reports it non-vacuous.
3. Vitest for the stretch helper and the two export headers.
4. `npm run lint`, `npm test`, `npm run build`, the Deno suite, `npm run test:sql` and the router import all pass.
5. **First gate again, on the function's own code** (the plan's G1): the extract and check actions are driven with
   the test kit's fake store and the real providers.
6. **Second gate, on other sessions** (the plan's G2; its rule is fixed there before any run).
7. A signed-in browser check of the PDF and the text export, live and from My sessions.
8. After release: one session by a person on the same video, played inside the page; the report shows the stretch
   and its sources are about the 2019 event. This needs a person (tab sharing) and is added to F375.

## Scope

- `supabase/functions/factcheck/`: `prompts.ts`, `extract.ts`, `check.ts` (the topic argument and one comment),
  `store.ts`, `types.ts`, `testkit.ts`, and the tests `prompts_test.ts`, `extract_test.ts`, `check_test.ts`,
  `recheck_test.ts`, `store_test.ts`, `share_test.ts`, with `__fixtures__/`.
- `supabase/migrations/20261130090000_factcheck_claim_topic.sql`, `supabase/tests/factcheck_claim_topic.sql`,
  `supabase/tests/run.sh` (one entry).
- `src/shell/factcheck/timeline.js`, `claimPdf.js`, `claimExport.js` and their tests.
- This spec, the plan, the research record and the tracker.

## Exclusions

- No change to the browser's session code, the panel, `PastSessions`, `LiveTvPage.jsx` or the controller (pull
  request 277 is changing several of those).
- No new label, no change to verdict rules, no second model call, no change of model.
- The topic is not shown to users. It is returned only inside the extraction ledger, to the session's owner, which
  the browser stores and sends back and never displays; no other response carries it.
- No sharing for pasted links, no reuse of results.
- No flag: the previous function version is the rollback.

## Release and rollback

- Order: apply the migration to NTER (by `psql`, one transaction, with its history row; never `supabase db push`),
  then deploy `factcheck`. The new function needs the column; the old function ignores it.
- Rollback: redeploy the previous function version. The column stays and is harmless. The migration's notes record
  the earlier function's checksum.
- The browser change (D6) ships with the site and is independent of the function.
- The merge to `main`, the migration and the deploy each need a go. L22 names the owner; since November the
  developer has given it (the F414, F415 and F434 entries), and `main` is reserved. This document says "the
  developer's go" for that.

## Risks

- **A wrong topic.** The model names an event from its own knowledge. If it names the wrong one, every claim of that
  turn is checked against it, and under D7 worded with it. Guarded by "never guess, else empty", by the second
  gate's reading of every topic, and by the topic being in the claim row for review.
- **An injected topic lasts longer than an injected claim.** Speech can steer the topic, and the topic now carries
  forward to later claims, on a shared session through the stored seed. It cannot start a new line in the check
  prompt (control characters are removed) or close a tag (`<` and `>` are removed), and the seed follows the video
  position the server holds, so the browser cannot choose which turn's topic lasts. The security review (2026-11-30)
  found no critical or high issue; what remains is that one wrong or spoken topic shapes the wording of later claims
  until the subject changes, which D7 accepts.
- **The topic may steer the checker towards the programme's own coverage.** Seen here (70 of 75 Supported). The
  second gate reports how often a verdict that becomes Supported rests only on the programme itself; that number
  goes to the owner with F446 and is not a pass rule.
- **More text reaches Perplexity.** The check has no data-collection setting (it cannot be routed with one); until
  now it sent only the claim, which is public speech. The topic can carry words from the video title. The comment in
  `check.ts` is updated to say so.
- **Longer extraction input**: about 250 more prompt tokens and at most 2,900 characters of earlier claims, a few
  per cent on extraction, which is about a fifth of the cost per minute. The reply limit of 2,000 tokens is
  unchanged; a topic adds about 40.
- **A check takes about one second longer** (median 2.7 s to 3.6 s; the limit is 25 s).
- **`factcheck_recheck_begin` handles credits.** Its only change is one copied column; it is built and reviewed as a
  credit-path change, with the repository's checksum guard.
- **Other open branches.** Pull request 277 edits Live TV files this change stays out of. The file-manager branch
  for F438 also edits `supabase/tests/run.sh` and has taken migration numbers up to `20261129230000`.

## Open questions

- **D7.** Answered 2026-11-29: yes.
- **OQ1 (owner, F446).** How a claim supported only by the speaker's own statement should be labelled.
- **OQ2 (owner, F447).** Whether a pasted video should have one shared result, and at what price.
- **OQ3.** Whether to show the topic on the claim card or the report. Not planned.
