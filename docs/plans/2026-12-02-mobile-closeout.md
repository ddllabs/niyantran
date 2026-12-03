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
| F535 desks, tables, records | `src/desks/**`, `src/shell/DeskStateShell.jsx`, `src/shell/corpusCapability.css`, F535 anchors in `src/index.css` (the record sheet moved to F533 at dispatch) | Sonnet |
| F536 credits, billing, Files, Live TV | `src/shell/credits/**` (except `BalancePill.jsx`), `src/shell/PlanBilling.jsx`, `src/fileManager/**`, `src/shell/LiveTvPage.jsx`, `src/shell/liveTv.css`, `src/shell/liveTv/**`, `src/shell/factcheck/FactCheckPanel.jsx` (wording only), F536 anchors | Sonnet |

The record sheet (`src/shell/record/**`, behaviour and styles, with DSN-8 and LNK-18) went to F533 at dispatch, because
F525, F527 and DSN-8 all touch it. A task agent leaves its work uncommitted and returns an evidence report; it does not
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

## Results (2026-12-02)

Step 3 ran as four agents in worktrees from `8b1d65d8`; each left an uncommitted diff with failing-first evidence and a
browser check on a local build with a stubbed session. The supervisor re-ran each group's new tests, checked every diff
stayed in its write scope, committed each on its task branch and merged the four into `task/mobile-closeout` with no
conflict.

- **F533** all 11 items (30 new assertions failing first). Not reproduced at base: F525 (1) and (3), fixed anyway.
- **F534** all 16 items (39 failing first). DSN-1 hides the globe labels at 850 px and below, not 420. Contrast and the
  Google button reset apply at every width. Carousel dots have a 36 by 44 px hit area (eight 44 px dots do not fit 360).
- **F535** all 9 items (33 failing first). Tables become cards at 768 px, not 600. Register widgets keep their own light
  palette, also in the dark theme (open as F538).
- **F536** 8 of 9 items. LNK-11 is not a defect: on a phone the first Back closes the chat sheet and the second returns
  to Credits, as the Back stack contract says; on a computer one Back returns. Recorded as intended.

Supervisor fixes at integration, each with a guard shown failing first: the record timeline's raw ISO timestamp
(`RecordDetail.jsx`, `RecordDetail.test.jsx`); the phone `.terminal` counted its bottom padding outside its height (895 px
on an 839 px screen), so the last 56 px of every page sat under the bottom nav (`mobileNav.css`,
`terminalNavGap.test.js`; F533's separate collapsed-panel padding removed as redundant); the desk rail toggle (36 px) and
the first-run tour buttons (33 px) to 44 px (`integrationPhoneTargets.test.js`); the F537 ratchet on declared sizes under
11 px (`src/styles/smallTextRatchet.test.js`, baseline 367 in 24 files). `docs/design.md` and the Live TV spec state the
768 px threshold and the phone design system.

### Review and re-audit (2026-12-02)

Two independent Opus reviews (behaviour and JavaScript; CSS and layout) read `13c85ab2...f938d2eb`. Fixed, each with a
guard shown failing first (`71ddd9a0`, `a10b1da9` and the commit after): a signed-in session slower than the 6 s start-up
cap was sent to sign-in by the desk-link redirect (now only a real signed-out answer redirects); a Google return
overwrote the saved desk with the persona's start desk; the timeline mislabelled UTC times as IST and invented days
(now `istDateTime` for instants, raw for other values); the Home ticker as-of label changed on desktop; the `/login`
`/signup` `/pricing` rewrite dropped an existing hash; the phone module-tab row stayed 36 px under 44 px tabs (clipped);
Live TV on a phone held sideways pinned a stage taller than the page; enlarged touch areas on links inside sentences
covered a wrapped neighbour (removed, WCAG 2.5.8 inline exception); the credits page padded for the nav twice; desk
front pages kept `#012ea1`; two raw sizes; a test helper read `min-height` as `height`.

A before/after re-audit on local builds (`13c85ab2` against `f938d2eb`, 78 page states at 360, 390 and 412 px, stubbed
session): text under 11 px 1,669 to 3, targets under 44 px 1,168 to 54, contrast failures 462 to 186, content under the
bottom nav at scroll end 33 to 0, sideways scroll 0 to 0, distinct font sizes 48 to 35, button looks 81 to 69, one
primary blue; no regression on a phone, and no layout change at 1280 px. Its two small leftovers (the search footer at
10 px, "BY NTER.PRO" at 4.27:1) are fixed; the rest are in F538 (19) to (26). Not checkable locally without data: the
invoice, file and PDF previews, Credits recent answers, the news rail.
