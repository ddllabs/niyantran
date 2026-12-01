# Plan: mobile interaction fixes after the 2026-12-02 review (F510 to F517)

> **Status: Living (2026-12-02).** Spec: [2026-12-02-mobile-interaction-fixes.md](../specs/2026-12-02-mobile-interaction-fixes.md).
> Tracked as F510 to F517 in [open-work.md](open-work.md); F510 to F539 assigned by the developer on 2026-12-02.

Integration branch: `task/mobile-review-fixes`, from `main` at `4c56caae`, in its own checkout (not the main folder). The F503
amendments are made on the F500 branch (`task/livetv-phone-layout`), not here.

**How it runs.** Wave 1 runs in parallel: each task gets a worktree the supervisor creates from the integration branch, on
its own `task/` branch, with an exclusive write scope. The supervisor merges the branches, runs the full checks, and two
independent Opus reviews read the diff. Wave 2 (F512, the Back button) starts after F510 and F511 are merged, because it
touches the files they change. Wave 3 (F517) starts with an ADR. Task agents leave work uncommitted; the supervisor commits
and merges. No task agent delegates. Nothing is pushed and no pull request is opened without the developer's exact go.
Models (coordination.md): Opus builds F511, F501 and F503 (focus and inert, the z-index stack, the page-root cascade,
remounts) and F512; Sonnet builds F510, F513 and F514; Opus reviews every wave.

## Wave 1 tasks and exclusive write scopes

| Task | Items | Write scope (exclusive) | Model |
|---|---|---|---|
| T-F510 chat | F510 | `src/ai/**` (AiPanel, ModelPicker, usePhoneLayout, mobileChatJourney.css and their tests) | Sonnet |
| T-F511 shell | F511 | `src/shell/mobileNav.css`, `src/shell/MobileAccountSheet.jsx`, `MobileHeader.jsx`, `MobileBottomNav.jsx`, `DeskRail.jsx`, `deskRail.css`, `SidePanel.jsx`, `TerminalShell.jsx`, `src/shell/panel-overlay.css`, `src/shell/deskDirectory.css`, and the shell parts of `src/index.css` (rules for the top bar, rail and phone bars only), with tests | Opus |
| T-F513 files | F513 | `src/fileManager/**` with tests | Sonnet |
| T-F514 auth | F514 | `src/marketing/LoginPage.jsx`, `SignupPage.jsx`, `ForgotPasswordPage.jsx`, `ResetPasswordPage.jsx`, `GoogleSignInButton.jsx`, the signup layout rules in `src/marketing/marketing.css` (the 850 and 999 px blocks only), `src/shell/PlanBilling.jsx` and `src/shell/credits/**` (the plan review, plan periods and invoice screens named in the spec), with tests | Sonnet |
| T-F501 root | F501 | `src/marketing/marketing.css` (the `html, body, #root` rule near lines 4934 to 4960 only) and the code that sets the `mkt-doc` class, with tests | Opus |

F514 and F501 both touch `marketing.css`, in separate rule groups; the supervisor merges the hunks. The F503 task runs in its
own checkout on the F500 branch: `src/shell/factcheck/FactCheckPanel.jsx`, `src/shell/liveTv/HlsControls.jsx`,
`src/shell/LiveTvPage.jsx`, `src/shell/liveTv.css` (the F500 T2 block) and their tests (Opus).

## Rules every task follows

- Failing-first guard for every outcome, shown failing against the defect, then reapplied (the repository rule).
- Phone-only behaviour is gated by the width or pointer query the fix names, so desktop renders are byte-identical; every
  existing desktop layout test passes without edits.
- Tap areas of at least 44 by 44 px (the visible part may be smaller), no text under 11 px in anything the task touches,
  existing design tokens, light and dark themes, `prefers-reduced-motion`.
- Check in Chrome at 320, 360, 412, 600, 601, 767, 768, 769 and 1024 px (the review's width list) using the real CSS and
  markup; label every result "executed" or "read" and list what only the Android phone can tell.

## Verification commands

```bash
npm run lint
npm test -- <the task's folders>
npm run build
```

`npm test` in full before the final report. The Deno suites and SQL fixtures are not needed (nothing under `supabase/`
changes); CI still runs them. `npm run check:bundle` already fails on `main` (F502); report its number, do not fix it here.

## Release

Frontend only: no migration, no function deploy. After the developer's go: pull requests per group (or one stacked pull
request), both CI jobs green, preview checked on the developer's Android phone, then merge. Rollback is reverting the
merge. The F500 branch lands first or alongside, because F503 is on it.

## Result

Not started.
