# Plan: mobile close-out (F528, F530 to F537)

> **Status: Living (2026-12-02).** Spec: [2026-12-02-mobile-closeout.md](../specs/2026-12-02-mobile-closeout.md). Tracked
> in [open-work.md](open-work.md). Nothing is pushed, deployed or opened as a pull request without the developer's go.

## Order

| Step | What | Who | Depends on |
|---|---|---|---|
| 0 | Spec, plan, tracker entries | Supervisor | — |
| 1 | Urgent release: F528, F530, F531, F532 | Supervisor | 0 |
| 2 | Shared styles: tokens for type, buttons, gutter, blue, mono stack (F537 foundation) | Supervisor (Opus) | 1 merged or rebased onto |
| 3 | Four fix groups in parallel (F533 to F536) | Task agents | 2 committed on the integration branch |
| 4 | Integration, full checks, re-audit, two independent reviews, the 11 px guard (F537) | Supervisor, audit agent, two Opus reviewers | 3 |
| 5 | Pull request, CI, production check (read-only), Android checklist, tracker to Done | Supervisor and developer | 4 and the developer's go |

## Step 1 (done locally, 2026-12-02)

Write scope: `src/shell/credits/BalancePill.jsx`, `src/shell/DeskCatalogueSearch.jsx`, `src/marketing/MarketingSite.jsx`,
`src/marketing/ResetPasswordPage.jsx`, `src/marketing/LoginPage.jsx`, their tests, and the tracker. Each fix has a guard
shown failing first: `BalancePill.test.jsx` (press inside the sheet), `DeskCatalogueSearch.drag.test.jsx` (the details
dialog is portalled into the terminal root), `marketingNav.test.js` (auth paths are left by a pushed hash route; failed
against the extracted old logic), `LoginPage.mobile.test.jsx` (the password label holds no control). Executed on a local
build in a Pixel 7 emulation with a stubbed session: the nine sheet actions each do their job; search > "cricket" >
Cricket Wire shows the details dialog (384 by 582, inside `.terminal`, not `.topbar`), Back closes it on the same
address, Open in Terminal goes to `#/sports/Cricket%20Wire` and the page takes taps; both path forms of the auth pages
reach `#/forgot-password` and `#/login`; the password input's label is "Password" and a tap on it focuses the input.

## Step 2 (built locally, 2026-12-02, branch `task/mobile-closeout-tokens`)

On `:root` in `src/index.css`: `--fs-caption` 11, `--fs-meta` 12, `--fs-body` 14, `--fs-lead` 16, `--fs-title` 20,
`--fs-display` 28 with line heights; `--fw-regular` to `--fw-bold` (400 to 700); `--gutter-phone` 16 px; `--brand-blue`
(`#123db5` in both themes); `--on-accent` (white, `--bg` in dark); `--btn-height` (the 44 px touch target),
`--btn-radius`, `--btn-pad-x`, `--chip-height` 36. The mono stack now starts with the loaded JetBrains Mono. The shared
button classes `.ui-btn` with `--primary`, `--secondary`, `--text`, `--icon`, `--chip` (36 px visible, 44 px hit) and
`--danger` are defined and unused until the groups adopt them. `--mkt-blue`, `--nd-blue` and the desk-v6 `--blue` point
at `--brand-blue` (visible: `#012ea1` and `#293fa5` become `#123db5`). The AI panel's `--ai-blue` (`#2563eb`, and
`#1d4ed8` for work mode) is left to F533 and F536: in the dark theme a constant `#123db5` would be too dark on the dark
panel, so those groups move each use to `--accent`. Anchored blocks: F533, F535 and F536 at the end of `index.css`,
F534 at the end of `marketing.css`, F533 at the end of `mobileNav.css`. Guard: `src/styles/phoneDesignTokens.test.js`
(13 tests, all failing before the change).

How groups use them: font sizes from `var(--fs-*)` only, never a raw px size under 11; buttons as `.ui-btn` variants or
rules that set the same tokens; phone side padding `var(--gutter-phone)`; colours from the app tokens, not new palettes.

## Step 3 write scopes (exclusive)

Shared stylesheets (`src/index.css`, `src/marketing/marketing.css`, `src/shell/mobileNav.css`) get one anchored block per
group at the end of the file, committed by the supervisor before dispatch; a group adds rules only between its anchors
and changes an existing rule only where its own rule replaces it.

| Group | Files | Model |
|---|---|---|
| F533 shell and chat | `src/shell/TerminalShell.jsx`, `SidePanel.jsx`, `MobileHeader.jsx`, `MobileBottomNav.jsx`, `MobileAccountSheet.jsx`, `DeskRail.jsx`, `deskRail.css`, `PlanChangeDialog.jsx`, `DeskCatalogueSearch.jsx`, `deskCatalogueSearch.css`, `src/shell/record/*.jsx`, `src/shell/onboarding.css`, `src/ai/**`, F533 anchors | Opus |
| F534 marketing, sign-in, legal | `src/marketing/**` (except the shared anchors of other groups), `src/App.jsx` (signed-out deep link only), F534 anchors | Sonnet |
| F535 desks, tables, records | `src/desks/**`, `src/shell/record/RecordPanel.jsx` styles via F535 anchors only, `src/shell/corpusCapability.css`, F535 anchors in `src/index.css` | Sonnet |
| F536 credits, billing, Files, Live TV | `src/shell/credits/**` (except `BalancePill.jsx`), `src/shell/PlanBilling.jsx`, `src/fileManager/**`, `src/shell/LiveTvPage.jsx`, `src/shell/liveTv.css`, `src/shell/liveTv/**`, `src/shell/factcheck/FactCheckPanel.jsx` (wording only), F536 anchors | Sonnet |

The record sheet is shared between F533 (behaviour, F525) and F535 (content styles): F533 owns `src/shell/record/*.jsx`,
F535 owns its anchored CSS block. A task agent leaves its work uncommitted and returns an evidence report; it does not
delegate. Out-of-scope defects are reported, not fixed.

## Verification commands

```bash
npm run lint
npm test
npm run build
npm run check:bundle   # reported; F502 is open
```

Browser checks: the audit scripts re-run at 360, 390 and 412 px against a local build (stubbed session) and, after the
developer's go to push, the Vercel preview with the test account (read-only).
