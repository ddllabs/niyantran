# Mobile close-out: links, dead ends and a phone design system (F528, F530 to F537)

> **Status: Living (2026-12-02).** Implementation plan: [2026-12-02-mobile-closeout.md](../plans/2026-12-02-mobile-closeout.md).
> Tracked in [open-work.md](../plans/open-work.md) as F530 to F537 (from the F510 to F539 range the developer set aside on
> 2026-12-02); F528 is in the Done archive. Builds on the [mobile interaction fixes](2026-12-02-mobile-interaction-fixes.md)
> (F510 to F517) and the [Live TV phone layout](2026-12-02-live-tv-phone-layout.md) (F500).

## Current state

`main` (`13c85ab`) carries the phone fixes of PR 306 to PR 309. On 2026-12-02 the developer reported that no button in
the phone Account sheet did anything, and asked for two independent audits of the phone view: one for broken links and
dead ends, one for design (type, buttons, spacing, tap targets) against the site's own design parameters.

## Evidence and its limits

Both audits ran read-only on www.nter.pro in headless Chromium with phone emulation (touch on, `isMobile`), signed out
and signed in with an admin test account, at 360, 390 and 412 px wide (320 px for overflow). Nothing was bought, sent,
uploaded, deleted or changed; opening records did request AI briefs. Every finding is labelled executed (seen in the
browser) or code-read. The full records, with screenshots and the signed-in measurements, are kept outside the
repository (the repository is public); the IDs used here (LNK-n, DSN-n) are those of the records. Desktop emulation is
not a phone: no finding is called proven on a phone until the developer's Android checklist is run.

Headline figures (executed): 52 findings (links 2 high, 8 medium, 12 low; design 4 high, 14 medium, 12 low). 87 distinct
`font-size` values in the stylesheets and 441 rendered text nodes under 11 px; signed-in body text is 13 px (2,758
nodes) against 14 px in 114; 94 distinct button looks with four primary blues; side gutters of 12, 14, 16, 20 and 24 px.
No page scrolls sideways at 320 to 412 px. Live TV nearly meets its written phone rules.

## Decisions (developer, 2026-12-02)

1. One primary blue: the app's `--accent` (`#123db5`). `--mkt-blue`, `--nd-blue`, `--ai-blue` and the desk-v6 blue point
   to it.
2. A phone type scale: 11 caption, 12 meta, 14 body, 16 lead, 20 title, 28 display; weights 400, 500, 600, 700 only;
   only `--font-ui` and `--font-mono` (mono stack starting with the loaded JetBrains Mono), `--font-serif` for marketing
   accents. Tables become row cards on phones with a 14 px main line and 12 px details. No text under 11 px.
3. Footer social icons are hidden until real profile addresses are supplied.
4. Planned modules stay on the desk pages, marked "Planned" and not tappable.
5. "Watch overview" is hidden until a walkthrough video is configured.
6. Live TV uses its phone layout up to 768 px, where the shell's phone bars start (F527 (1), BP-4).

## Required outcomes

### Urgent (Step 1, one small release)
- **F528** The Account sheet's buttons work: a press inside `.mob-account-sheet` is inside the profile popover's area.
- **F530 (LNK-1)** Choosing a module in catalogue search on a phone shows its details dialog (drawn outside the hidden top
  bar), and Back closes it without leaving the page. F528 makes search reachable, so they ship together.
- **F531 (LNK-2)** On `/reset-password` and `/forgot-password` every button and header link opens its target.
- **F532 (DSN-2)** The sign-in password input is labelled "Password"; Forgot password sits outside the label, in a colour
  that meets 4.5:1.

### Shared styles (Step 2, F537 foundation)
Tokens for the type scale, the button set (primary, secondary, text, icon, chip, destructive, all with a 44 px hit
area), a 16 px phone gutter, the single primary blue and the reordered mono stack. No visible change by itself.

### Fix groups (Step 3; each outcome gets a guard that fails before the fix)
- **F533 Shell and chat:** `#/files` survives load and reload (LNK-3); Back closes the plan picker without moving the page
  (LNK-5); the chat History popover closes with the chat (DSN-5); F529; F525 (both gaps, and no Expand on the full-screen
  sheet); F527 (2) and (3); the drawer has a visible Close and one row grid (DSN-13); chat chips, input and history
  delete meet the standard (DSN-11); persona chooser (DSN-25); search microphone 44 px and no "Esc" wording on touch
  (DSN-26).
- **F534 Marketing, sign-in and legal:** the sign-up globe never overlaps the heading (DSN-1); Google button styled
  (DSN-9); persona grid one or two columns (DSN-10); walkthrough title clear (DSN-18); contrast fixes (DSN-20); marketing
  chrome at 11 px minimum and 44 px targets (DSN-21, F516 carousel part); legal contents list (DSN-22); pricing on touch
  (DSN-23); policy links work signed in (LNK-4); social icons hidden (LNK-7); "Watch overview" hidden without a video
  (LNK-8); a signed-out desk link keeps its destination through sign-in (LNK-10); LNK-13, 14, 17, 21, 22.
- **F535 Desks, tables and records:** module tables become row cards on phones with 44 px controls and no placeholder
  chips (DSN-4); register widgets at 11 px minimum on app tokens (DSN-3); a tap on a row title opens the record (DSN-6);
  desk front pages (DSN-7); record sheet (DSN-8); signed-in Home (DSN-24, F516 Home part); planned modules marked and not
  tappable (LNK-9); LNK-15, 16, 18; touch wording (DSN-30).
- **F536 Credits, billing, Files and Live TV:** Credits tab row (DSN-14, LNK-20); credit controls (DSN-15); Back closes the
  invoice, file and PDF previews and the Index Queue (LNK-6); LNK-11, LNK-12; Files sizes (DSN-12, F527 (4)); Live TV
  tabs, pills and search at 44 px (DSN-16); Live TV phone layout up to 768 px (F527 (1)); a line on the fact-check start
  screen explaining Chrome's "Sharing this tab" bar, and that its Stop sharing ends the session.
- **F537 Close-out:** after the groups, a test that fails on any rendered or declared text under 11 px outside a short
  documented exception list, shown failing on today's CSS first.

## Acceptance

- A1 a failing-first guard per outcome (restore the defect, see it fail, reapply).
- A2 the audit scenarios re-run at 360, 390 and 412 px on a local build or the Vercel preview, before and after.
- A3 `npm run lint`, `npm test`, `npm run build` pass; `npm run check:bundle` is reported (F502 is open).
- A4 no regression from 769 px up: the desktop layout tests pass without edits.
- A5 an Android checklist for the developer.

## Scope and exclusions

Excluded: `supabase/`, `server/`, `api/` (F522 is backend), billing amounts and logic, the fact-check logic and capture
routes, `/admin` on phones (LNK-19 is recorded, not fixed here), landscape phones (F516 remainder), the F517 breakpoint
migration, F523, F524's real-phone checks, iPhone fact-check (F494, F495), dark-theme audit (the app does not follow the
system setting; the token work keeps both themes).
