# F556 — Five-minute guest Live TV and fact-check

> **Status: Living.** Block 1 was approved for staged work on 2026-12-22.
> This replaces the 90-second guest trial proposed on 2026-12-04.
> [F556 in open work](../plans/open-work.md) tracks the remaining work.
> [Guest duration and channel selection](#guest-duration-and-channel-selection)
> updates the original single-channel pilot below.
> [Full catalogue and downloads](#full-catalogue-and-downloads) expands that
> selection before the release.
> [Muted feed on opening](#muted-feed-on-opening) replaces the rule that
> playback starts with, and is limited by, the five-minute preview.

## Objective and current state

Let a visitor open Live TV from the public NTER homepage and try live
fact-checking for up to five minutes before creating an account. Today,
`/live-tv` resolves to the terminal route, and the fact-check handler requires
a verified active account. Its five-minute option holds credits against that
user's balance. F554 added stream-fragment capture for supported iPhones, with
simulator evidence and physical iPhone verification still outstanding.

## Original pilot flow

1. **Try Live TV** on the public homepage opens `/live-tv`. A signed-in visitor
   gets the existing terminal page. A guest sees a short description, one
   approved channel, and **Start 5-minute preview**.
2. The visitor starts the preview explicitly. Start the clock once playback is
   ready and the server admits the session. The same 300-second window covers
   video playback and live fact-checking. Display the remaining time and any
   verified claims beside the player.
3. At expiry, stop preview playback and reject new fact-check work. Keep the
   claims already shown visible with **Sign up** and **Sign in**. Return the
   authenticated visitor to the same channel. The visitor explicitly starts
   any new fact-check session under ordinary account rules.
4. If playback, audio capture, or admission fails before the session starts,
   explain the failure without consuming the trial. If a started session
   loses its source, tell the visitor that checking stopped and settle it.

## Original pilot scope and limits

- Start with **Sansad TV 1 · Lok Sabha** as the pilot candidate. It uses the
  existing NIC HLS player and has F554 simulator evidence. Verify that the
  broadcaster is carrying checkable speech and confirm permission to use the
  source for this preview before enabling it. Promotion from candidate to
  pilot requires real-device evidence.
- Use a guest-specific server session scoped to the pilot channel and its
  own results. Keep the existing active-account requirement for ordinary
  fact-checking. Reuse the current transcription, extraction, and verification
  pipeline with a separate company-funded trial allowance.
- Allow one trial per browser for the pilot. The server owns admission and
  expiry. Reloading, retrying a start, or opening a second tab must leave the
  original deadline intact. Require a server-verified bot check and a
  per-network start limit. The funded rollout uses no daily spend cap or
  per-preview reservation. Record actual provider costs for the guest session.
  Use a feature flag to stop new trials independently of signed-in sessions.
- Defer channel switching, pasted links, microphone-only capture, and guest
  history transfer to later work. The other Excel blocks, corpus ingestion,
  and changes to account credits are outside F556.

## Ordered slices

| Slice | Scope and dependency | Acceptance evidence |
| --- | --- | --- |
| 1. Confirm the pilot | This spec and the F556 tracker entry. Test the existing signed-in channel on a physical desktop, Android phone, and iPhone. | Record browser and device class, the selected channel, advancing playback, clear speech, capture route, a transcript, a claim supported by the broadcast and evidence, and a clean stop. Distinguish playback-only results, simulations, and unavailable devices. |
| 2. Public entry | After pilot verification, update marketing navigation and the app route, and add the guest player page behind the F556 flag. | The homepage CTA and direct link resolve to the right page for both guest and signed-in states. A page visit does not consume a trial. |
| 3. Time-limited guest checking | After the entry flow, add guest session admission and expiry in the server and database, plus the preview's fact-check controls. | A guest sees claims from their own session. Reloads and concurrent starts preserve the deadline. Expired, stopped, or disabled sessions cannot start new provider work. Existing paid sessions still pass. |
| 4. Sign-in handoff | After guest expiry works, connect the preview's end state to the marketing auth and terminal Live TV routes. | Email and Google auth return to the same channel. The handoff neither starts a new fact-check nor places a credit hold by itself. |
| 5. Pilot rollout | Verify conversion and provider spend on an isolated target with Sansad TV 1. Enable production after physical-device acceptance. | Disposable SQL, focused Vitest and Deno tests, lint, build, and router import pass. Desktop and phone checks cover playback, transcript, a source-backed verdict, and expiry. The kill switch is proven before the homepage CTA is enabled. |

The first checkpoint is a verified channel on real devices. Record cost per
minute from a representative session and report calls without cost data.
The [December 4 discussion](https://github.com/ddllabs/niyantran/blob/cfefde3f6524ea6f1dd9ee9b2b840fa276133b3f/docs/specs/2026-12-04-free-live-tv.md#L49-L59)
recorded about ₹2.15 in provider cost per billed minute, with some unreported
calls. Use fresh pilot measurements to report actual provider spend.

## Original implementation plan for Slices 3 and 4

| Part | Write scope and dependency | Acceptance check |
| --- | --- | --- |
| 3a. Admission and expiry | Guest-specific migration and SQL fixture. Keep identity, reservations and the clock in PostgreSQL. Wire the preview status and start endpoints after the database contract passes. | Reading status creates no trial. One admission per browser, one reservation on concurrent retries, a fixed five-minute deadline, disabled and over-budget refusals, and database access restricted to the service role. |
| 3b. Guest checking and playback | Guest-only server action dispatch and store, the guest marketing page, and shared capture and fact-check helpers where needed. Gate each provider attempt again using the same trial and deadline before dispatch. | A test provider returns a transcript and claims to the owning browser. Expiry, a disabled policy and exhausted reservations prevent new provider work. Player stops at the deadline. Paid session tests and signed-in routes pass. |
| 4. Same-channel handoff | Guest end screen, marketing auth navigation and existing terminal Live TV deep link. Start after verifying guest expiry. | Email and OAuth return to Sansad TV 1 after verified sign-in. The handoff starts no session and places no credit hold. |

The browser uses an HttpOnly same-site identifier. The database serializes
admission against the preview policy. The deployment policy defaults to
disabled. Guest work uses a separate store. Test with disposable PostgreSQL,
a local browser, and fixture provider responses. Production configuration,
source clearance, and rollout are Slice 5.

## Funded rollout change

The owner selected Sansad TV 1 with no daily spend cap or per-preview
reservation. An enabled policy with a network start limit and both monetary
limits unset admits a funded trial. Each provider operation still checks the
owning browser, session, deadline, and kill switch. Model-call logs record
provider cost. An already configured capped policy retains its existing
semantics.

1. Update only the guest database policy and its two RPCs in a forward
   migration. Preserve RPC grants and paid fact-check behavior.
2. Prove funded admission, provider authorization, rate limiting, fixed
   expiry, and the kill switch with a disposable SQL fixture. Run the capped
   admission and work assertions on the upgraded schema as regression checks.
3. Rehearse privately. Run a live five-minute session on physical desktop,
   iPhone, and Android, record a source-backed verdict and provider spend,
   and confirm that expiry stops further provider work. Keep production
   disabled during private acceptance.

The three guest SQL fixtures passed in disposable PostgreSQL 17 containers,
including concurrent admission in the original capped policy. The funded
fixture failed when its migration was omitted. In a loopback Mac browser
rehearsal, a funded trial had no reservation, preserved the same five-minute
deadline and saved fixture verdict after reload, and removed playback at
expiry. The audio, challenge, and provider responses were fixtures. There is
no isolated hosted environment, and physical phones are unavailable for
live acceptance.

## Slice 3 and 4 local evidence

- Disposable PostgreSQL fixtures verify service-only access, one reservation
  across concurrent retries, a deadline exactly five minutes after admission,
  an atomic daily cap, and refusal at expiry. Each provider attempt reserves
  against the guest allowance before dispatch, including retries. Unused
  reservation is released at stop or expiry. Costs already reserved for
  provider calls remain counted.
- A local Chrome fixture used HLS media and player audio to exercise prebuffer,
  challenge, admission, WAV capture, a checked claim, reload with the original
  deadline, and playback removal with claims retained. The provider and
  challenge responses were fixtures.
- Chrome at 1440 px and 390 px verified the existing signed-in Live TV route
  and the preview handoff. Password sign-in, OAuth, and email verification in
  a new tab returned to Sansad TV 1 in local fixtures without starting a paid
  fact-check.
- The initial JavaScript bundle check remains over budget. The base build
  measured 189,800 bytes gzip against a limit of 182,508 bytes. The Slice 3 and 4
  build measured 190,080 bytes with the interactive player lazy-loaded.

A signed HttpOnly cookie carries the guest browser identity for 30 days.
The preview's server policy starts disabled. Before rollout, configure the
production challenge and guest provider key, confirm source clearance, and
run the full flow on physical devices.

## Pilot evidence

| Device | Playback | Live fact-check | Result |
| --- | --- | --- | --- |
| Mac desktop, in-app browser, 2026-12-22 | Sansad TV 1 showed **LIVE FEED**. The 1920 px video played with its timeline advancing from 16.58 to 25.44 seconds. | The signed-in one-minute run captured shared tab audio. The ended transcript showed six timestamped entries from 02:45:16 to 02:46:07 IST and links to all three extracted claims. Each card showed **Not checkable** and **Opinion**. | Playback, transcription, claim extraction, and automatic expiry verified. The receipt said **Time is up**, showed one minute used and 500 credits charged, and matched the saved **My sessions** row. A source-backed verdict and provider cost measurement are still pending. |
| Physical Android, 2026-12-22 | Pending | Pending | No reachable Android device was available. |
| Physical iPhone, 2026-12-22 | Pending | Pending | The local device inventory exposed simulators only. |

Historical comparisons live in the [F554 capture record](2026-12-04-iphone-stream-audio.md).

## Shared Live TV presentation

The funded Sansad TV 1 preview is enabled in production. This slice brings
its viewing area and fact-check panel into the terminal's layout. Guests keep
the existing five-minute admission and capture flow. Their current results,
citations, transcript and summary use the same presentation as signed-in
sessions. My sessions, credit controls and paid actions belong to the terminal.
Guest channel selection and duration choices are a later slice.

1. Reuse the Live TV layout in the terminal page and guest route. Keep the
   existing terminal DOM order, responsive breakpoints, scroll container and
   focus behavior. Scope the guest viewport below the marketing header.
2. Reuse the fact-check results panel and download controls with guest start
   and sign-in actions. Adapt existing guest transcript data and restore it
   with the claims on reload. Keep admission, deadline and worker calls as
   they are.
3. Verify both entry paths, existing signed-in sessions and the guest
   transcript, citations, expiry results and absence of account history.
   Run focused regressions, the build and lint, then compare desktop and
   phone in an isolated browser using local fixture data.

Local Chromium checks at 1440 × 900 and 390 × 844 covered guest playback,
stop, restored expiry, claims with citations, transcript, summary and the
download menu. The signed-in history and duration picker remained available.
The browser used synthetic HLS and simulated services. Physical devices still
need a production check.

## Guest duration and channel selection

The guest route offers 2 or 5 minutes, with 5 minutes selected initially. It
uses the terminal's channel selector with the existing official HLS feeds for
Sansad TV 1 and 2. The current audio capture path requires an HLS player.
Guests can change either choice before admission. On admission the server
binds the channel and expiry to the existing one-trial browser identity.
Reload and concurrent starts return the original choice and deadline. The
sign-in handoff retains the admitted channel. The signed-in channel catalogue,
duration picker and My sessions stay as they are.

1. Extend guest admission and its SQL fixture. Test both deadlines, rejection
   of unsupported choices, compatibility with existing five-minute trials,
   and provider work refusal at the persisted expiry.
2. Use the shared channel bar and duration styling on the guest route. Test
   selection, cancellation, reload and concurrent admission on a different
   channel, then verify the guest and signed-in flows in desktop and phone Chrome.
3. Apply the additive migration before a future application release so both
   the earlier guest request and the new request can start a trial.

Disposable PostgreSQL verified both lengths, provider refusal at the shorter
deadline, migration of an existing trial and concurrent starts with different
choices. Local Chrome at 1440 × 900 and 390 × 844 verified selection, playback,
reload, expiry and the channel 2 sign-in handoff with synthetic media and
simulated services. Both sizes retained signed-in timing and session history.

## Full catalogue and downloads

Guests browse the same enabled channels and collections as signed-in readers.
Official streams use the current HLS player. For an embedded YouTube channel,
preparation resolves the available video and admission pins its ID to the
chosen channel and deadline. The same video is used after reload.
YouTube-only channels remain selectable and link to the broadcaster. Guests
can share tab audio on supported desktop browsers or explicitly enable the
microphone for an embedded video. Both capture modes stop at guest expiry.

The session Download menu offers full-transcript PDF, claims PDF and text
when those results exist. A transcript-only result still exports PDF and text.
Signed-in history, duration choices and downloads keep their existing rules.

1. Verify HTTP and SQL admission with both durations, rejected video changes,
   a pinned video ID after reload, and a prior five-minute trial.
2. Smoke test catalogue parity, playback routes and actual downloads in
   desktop and phone Chrome. Confirm the signed-in controls remain available.
3. Wait for both required GitHub jobs. Apply only
   `20261226183000_guest_live_tv_choices` to NTER before the application release,
   merge through protected main, and verify the production deployment.

Desktop and phone Chromium fixture runs verified 97 channels in 10 groups,
HLS and embedded YouTube playback, outbound-only channels, resume and expiry,
guest PDFs and text, and the signed-in timing picker and history. Disposable
PostgreSQL also preserved a trial created by the previous production RPC.

## Guest preview close and account prompt

Keep the shared channel selector visible before setup, during playback, and
after expiry or reload. A choice before admission changes the preview channel
and resets unfinished setup. Once admitted, the browser stays bound to its
original trial. Selecting another channel offers account access and retains the
chosen channel for sign-in. Opening or dismissing the prompt neither stops an
active trial nor changes its deadline.

At the end of a guest run, blur the Live TV page and show the existing sign-up
form inside a frosted dialog. A Sign in tab swaps forms in place, and the
sign-up email verification instructions stay in the dialog. Keep the
authentication and selected-channel handoff. Close and Review results return
to the transcript, claims, and download controls. Keep the HLS player's last
available frame on screen when it can be painted, without leaving media or
capture active. Show the channel identity and ended state when a frame is not
available. The page title is Live TV.

1. Keep the catalogue available across guest states and allow channel changes
   before admission. Verify recovery of the full catalogue on an admitted or
   expired reload without changing the browser's trial.
2. Implement the end prompt, embedded forms, and visual playback hold. Confirm
   sign-up verification, sign-in to the selected channel, review, and export.
   Check dismissal, keyboard focus, reduced motion, desktop, and phone in an
   isolated browser.
3. Keep the existing admission, provider, signed-in, and export contracts.

Local acceptance on 2026-12-26 used an isolated Chrome fixture with a test
stream and shortened remaining time. Both allowed durations reached the
account prompt at expiry. The desktop check confirmed the held frame,
uninterrupted playback after dismissing an in-session channel prompt, a PDF
download after expiry, email verification instructions in the sign-up form, and
navigation to the selected channel after a mocked password sign-in. Phone
viewport checks covered the channel sheet, Back dismissal, returning to the
results, and an invalid-password message inside the sign-in form. This update
awaits live acceptance on physical phones.

## Muted feed on opening

The owner reported on 2026-12-28 that a signed-out visitor saw no video until
they started a preview. The page held playback back on purpose: it mounted the
player only after the preview choices were confirmed. The guest page now
behaves like the signed-in one.

1. Opening Live TV plays the selected channel at once, muted. Changing channel
   before a check plays the new channel, muted. Channels that YouTube does not
   allow to be embedded still link to the broadcaster.
2. **Unmute and check for N minutes** turns the sound on and starts the
   preview. A refused start leaves the feed playing, muted, with the reason.
3. When the check stops or its time ends, the feed pauses. Fact-checking stops,
   the audio capture is released and the player is removed behind the held last
   frame and the account dialog. Pausing was chosen over muting because the
   ended state already presents the preview as over. A reload after that shows
   the same ended state without a feed.

The five-minute window now covers the fact-check and its sound, not muted
watching. Watching reads the catalogue and, for a YouTube channel, resolves its
current video. It does not admit a trial, start the clock or call a paid
provider. The bot check, one trial per browser, network start limit, any
configured daily budget and the kill switch still guard the start of a check
and are unchanged.
There is no server, database or signed-in page change. The bot check now loads
when the page opens, except on YouTube-only channels, so that one press is
enough: a tab-share or microphone prompt must follow the press directly.

Local acceptance on 2026-12-28 used the real page and admission handler with
real broadcast feeds. The trial store, bot check and provider replies were
fixtures.

| Check | Desktop 1440 × 900 | Phone width 375 × 812 |
| --- | --- | --- |
| Sansad TV 1 (HLS) plays muted, no trial started | Passed | Passed |
| DD News (YouTube) plays muted, no trial started | Passed | Passed |
| One press unmutes and checks, Sansad TV 1 | Passed | Passed |
| One press unmutes and checks, DD News | Not run: needs a real tab-share prompt | Passed with a synthetic microphone |
| Stop ends the work calls, removes the player and opens the dialog | Passed | Passed |
| Refused start, reload during a trial, expiry | Passed | Covered by tests only |

Still open: a live guest session with the real bot check, the real tab-share
and microphone prompts, and physical iPhone and Android devices.
