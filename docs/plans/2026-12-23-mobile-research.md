# F570 — Block 6 implementation plan

> **Status: Living.**

[Specification](../specs/2026-12-23-mobile-research.md)

Use one task branch. Changes proceed through three checkpoints with disjoint write scopes.

1. Navigation controls. Own MobileBottomNav, MobileHeader, MobileAccountSheet and their focused tests. Add Search to the bottom bar and keep Files in Account. The supervisor owns TerminalShell integration and the tablet Files shortcut class.
2. Responsive layout. Own mobileNav.css, related existing layout styles and focused layout tests. Compact shell means widths up to 768 px, or up to 960 px with height up to 500 px. Keep the desktop/tablet layouts outside that query. The supervisor owns shell markup and tablet Files class integration. Target 44 px primary controls where practical and check the landscape split.
3. Contextual AI. Own bill-specific controls, the record and passage handoff, and research composer and search return implementation outside TerminalShell. Reuse existing events and authorized attachments. Coordinate any shell prop or callback changes with the supervisor. Explicitly exercise record-only fallback, existing draft, one-tap entry, return and manual Send.

The supervisor owns shell integration, scope review, lint, application tests, build, and integrated browser evidence. Use isolated fixtures for local checks. For release, wait for both required CI jobs before merging, verify Vercel serves the merged commit, and repeat the bill and passage handoffs at phone and tablet widths on production.

## Local acceptance

- Chromium checks covered 390 × 844 and 844 × 390 phone layouts, 820 × 1180 and 1024 × 768 tablet layouts, and desktop header behavior at 1280 × 800. Search, Files, filters, bill and passage actions, and return to the source were exercised with local fixtures.
- Opening research and pressing Enter left the request count unchanged. Tapping Send issued one request scoped to the attached document and its verified passage. The primary source must attach before Send is available. The full-tray check preserved the prior draft and pins and let the reader free space and retry.
- All 12,820 application tests and 2,223 Edge Function tests passed.
- Lint and the production build passed. The standalone bundle check remains above its 182,508-byte gzip budget on both the base commit (190,106 bytes) and the task build (190,257 bytes).

## Production follow-up

The signed-in check on `ca754b38` confirmed inline bill research on a 390 × 844 phone viewport and a cited answer from a highlighted passage on an 820 × 1180 tablet viewport. Each Enter test kept the draft and made no research request. Each Send submitted one request carrying its sources.

Production also exposed a return-path gap. A focus-triggered entitlement refresh remounted search while Ask AI was open, losing the passage. Keep search mounted through refreshes for the same account and persona. Reset it when the account, persona, or active status changes. Verify the original passage, position, and action focus after Back.
