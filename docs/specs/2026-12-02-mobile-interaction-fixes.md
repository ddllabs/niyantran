# Mobile interaction fixes after the 2026-12-02 review (F510 to F517)

> **Status: Living (2026-12-02).** Written for the branch `task/mobile-review-fixes`, cut from `main` `4c56caae`.
> Implementation plan: [2026-12-02-mobile-interaction-fixes.md](../plans/2026-12-02-mobile-interaction-fixes.md). Tracked as
> F510 to F517 in [open-work.md](../plans/open-work.md); F510 to F539 were assigned by the developer on 2026-12-02. It builds
> on the [phone chat layout](2026-11-29-phone-chat-layout.md) (F433), the
> [fact-check on phones](2026-12-01-factcheck-on-phones.md) spec (F493) and, for Live TV, the F500 phone layout, which is
> on its own branch (`task/livetv-phone-layout`) and not yet on `main`. F501 and F502 are recorded on that branch.

On 2026-12-02 five read-only reviews looked for interaction bugs on phones: the shell and navigation, the AI chat, Live TV
and fact-check, everything else, and the breakpoints. They found 5 high, about 20 medium and about 20 low findings. This
spec states what each fix group must do. Behaviour that the review found sound does not change.

## Evidence and its limits

The findings were measured in desktop Chrome on the live site (signed in, read-only, inside frames of set widths), in
headless harnesses with the real CSS, or read from the code. Desktop Chrome has no touch input, no Android user agent, no
on-screen keyboard and no safe areas, and `(pointer: coarse)` is false there. So every fix is checked the same way and
ends with a list of checks that only the developer's Android phone can answer; no fix is called proven on a phone until
that list is run. `main` passes lint, the build and 626 test files, so none of these defects is caught by an existing
test. The full findings, with scenarios and file references, are in the review record (see "Where the findings are").

## Decisions (developer, 2026-12-02)

- **Phone tools.** Search, Language, Theme and Refresh go into the existing account sheet.
- **Android Back.** Back closes the open sheet or overlay; with none open, during a running fact-check, it asks "Stop
  fact-check?" before leaving.
- **Chat Enter key.** On touch devices Enter adds a new line and the Send button sends.
- **Numbers.** F510 to F539 for these fixes; F503 to F509 stay for follow-ups to F500.

## Fix groups and required outcomes

Widths: phones are up to 768 px (the shell's phone bar), unless a line says otherwise. Each outcome has a guard that
fails before the fix (see "Acceptance").

### F510 AI chat on phones
- **CHAT-1:** tapping a model in the phone model sheet selects it and closes the sheet. A press inside the sheet is never
  treated as "outside" by the panel's outside-press handler.
- **BP-1 and CHAT-7:** at exactly 768 px and at fractional widths the chat shows exactly one model control: the sheet when
  the phone layout applies, the dropdown otherwise. One condition decides both, shared by CSS and JS.
- **CHAT-2:** the model button shrinks (name ellipsised, cost glyphs and effort chip hidden below about 400 px) so the
  menu, model and New chat buttons never overlap, at 320 to 430 px with the longest model name.
- **CHAT-4:** reasoning effort can be changed from the phone model sheet, or the effort chip is not shown on phones; the
  developer's choice is the first (the control exists and is sent with every turn today).
- **CHAT-5:** on touch devices Enter inserts a new line and sends nothing; the Send button sends; Shift+Enter and desktop
  Enter are unchanged. The key hint (`enterkeyhint`) is set.
- **CHAT-6:** the history scrim and popover are portalled to `body` and no longer depend on the header's `backdrop-filter`.
- **CHAT-8:** composer buttons, the model button and the viewer's Close and Back have 44 by 44 px tap areas.

### F511 Shell and navigation on phones
- **SHELL-1:** the account sheet has Search (opens the existing catalogue search), Language, Theme and Refresh. Each is a
  named control, reachable on every phone width, using the same state as the desktop controls.
- **SHELL-2:** the menu drawer and its scrim are above the phone header and bottom bar (or start below the header), and the
  drawer's bottom padding clears the bottom bar plus the safe area. Every entry can be reached by tap and by focus.
- **SHELL-3:** the chat's height uses `100dvh` with a `100vh` fallback placed first; the second `!important` height no
  longer wins.
- **SHELL-4:** the account sheet moves focus into itself on open, returns it to the Account button on close, and makes
  the page behind it inert (as the panel overlay does).
- **SHELL-5:** a tap on the drawer or its scrim does not close the chat.
- **BP-2:** a workspace with the `hidden` attribute stays hidden while the chat is open; the chat never draws over Live TV
  or any other page, and "open" always means visible.
- **BP-3:** the shell top bar does not grow as the window widens from 901 px; its height from 769 to 1100 px is stable.
- **SHELL-7 (parts):** the hamburger closes the drawer it opened; the citation sheet gets bottom safe-area padding and
  a tap on its dim closes it.

### F512 Android Back button (wave 2, after F510 and F511)
- One shared helper pushes a history entry when a sheet or overlay opens and closes the topmost one on `popstate`:
  the Live TV picker sheet and channel list, the citation overlay, the menu drawer, the account sheet, the model sheet
  and the chat history.
- With none open, during a running fact-check, Back shows "Stop fact-check?" with Stop and Keep going, and leaves the
  page only after Stop. With no running session, Back behaves as today.
- If Live TV was the first history entry, the page does not unload during a running session without the prompt.

### F513 File manager on phones
- **OTHER-1:** the selection bar wraps or becomes a bottom sheet above the bottom bar; every action is reachable at 360 px
  and 412 px, and the bar is on screen without scrolling. Move is also in each item's menu.
- **OTHER-2:** on narrow or touch screens a tap opens a folder or previews a file, and selection uses the checkbox; the
  name is a real button; the menu button is 44 by 44 px.
- **OTHER-6:** the grid card footer shows size and date separately.
- **BP-5:** from 640 to 768 px the CSS and the JS agree on one layout, and Upload is present.
- **OTHER-12 (file manager part):** list or grid toggle, checkboxes and menu items have adequate tap areas, and the item
  menu is not covered by the bottom bar.

### F514 Sign-in, sign-up and billing on phones
- **OTHER-3:** the sign-up form's first field is on the first screen at 360 by 640; a persona error scrolls to and focuses
  the persona choices.
- **OTHER-4:** the sign-in error appears directly under the submit button and is scrolled into view; a rate limit gets its
  own message; the email field uses an email keyboard (`inputMode`, no capitalisation), and its label says Email.
- **OTHER-5:** closing the payment window shows "Payment not completed" (and keeps the quote); the pending case points to
  the purchases list.
- **OTHER-7:** the new-password fields use `autoComplete="new-password"`; Show and Hide have 44 px tap areas; the forgot
  password page offers Send again and Use a different email, with a visible cooldown.
- **OTHER-8:** the Google button works again after Back (a persisted `pageshow` resets it).
- **OTHER-11:** "Open invoice" in plan periods uses the in-page invoice dialog.
- **OTHER-14:** the verify-email page names the user's own mail provider or stays generic; it does not assume Gmail.

### F501 Page root below 1000 px (already recorded)
`src/marketing/marketing.css` frees `html, body, #root` below 1000 px for the whole app. Scope it to the marketing pages
(for example `html.mkt-doc`); the signed-in app and `/admin` keep their bounded height; marketing and sign-in pages are
checked at 320 to 1024 px.

### F516 Landscape phones and small targets (later, low)
Landscape phones (from 769 px, about 844 by 390) keep the desktop top bar, 28 to 38 percent of the height; module menus
have no maximum height; home controls and text are under 44 px and 11 px in many places; the carousel has no pause.
Needs its own decision on a height-based phone condition, so it is not part of the first wave.

### F517 Named breakpoint scale (last)
Five named widths (phone 600, tablet 768, stack 900, wide 1081, xl 1440), each written in one direction, exported to
JavaScript from one module with a shared hook, migrated shell first, then chat, then Live TV and fact-check, with a
warning on new raw widths. An ADR and a migration plan first; no big-bang change. It removes BP-1, BP-6, BP-7 and
BP-5 and turns BP-4 (Live TV's tablet layout under the shell's phone bar, F500) into a decision.

### F503 Live TV amendments (on the F500 branch)
- **LTV-2:** crossing 600 px does not remount the running controls or the tabs; the head always renders the same
  structure and the three slots keep stable keys, so focus on Stop or a tab survives rotation.
- **LTV-3:** while a session is running, Reload feed (stream bar and YouTube row) is disabled or asks for confirmation and
  says that it ends the fact-check.

## Acceptance

Per fix group, executed and recorded in the plan's result section:
- **A1** a failing-first guard for each outcome, shown failing against the defect (restore it, see it fail, reapply).
- **A2** the review's own scenario re-run in Chrome at the stated widths (frames on the live site are not possible for
  unmerged code, so use the real CSS and markup in a harness, or the Vercel preview after the developer's go).
- **A3** `npm run lint`, `npm test`, `npm run build` pass; existing tests pass or are updated with a reason.
- **A4** no regression from 769 px up unless the group says so (the desktop layout tests pass without edits).
- **A5** an Android checklist for the developer, with the exact steps (the review record has the first list).

## Scope and exclusions

Excluded: `supabase/`, `server/`, `api/`, billing amounts and logic (only the screen text and states in F514), the
fact-check logic and capture routes, the F500 design (F503 only amends it), and the iPhone fact-check work (F494, F495).

## Where the findings are

The consolidated review record, with every finding's scenario, evidence and file references, is outside the repository
(the repository is public and the record holds measurements from the developer's signed-in session). The IDs used here
(CHAT-n, SHELL-n, OTHER-n, BP-n, LTV-n) are those of that record.
