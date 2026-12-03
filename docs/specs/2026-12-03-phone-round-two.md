# Phone round two: Files, Home, storage, small targets (F542 to F547)

> **Status: Living (2026-12-03).** Tracked in [open-work.md](../plans/open-work.md) as F542 to F547.

## Current state and problem

The client's screenshots of 2026-12-03 show the Files page on a phone cluttered with oversized controls and the
signed-in Home reading as a desktop page; nter.news stories fail to load (F522); the storage badge says 50 GB for Max.
An audit the same day found the Live TV Fact-check button under the bottom nav at 360 by 740 (F542) and two small
target leftovers (F543). A visual review of production (F547) found that the phone app as a whole still reads as the
desktop layout stacked vertically.

## Decisions (developer, 2026-12-03)

- Storage: Free 500 MB, every paid plan 2 GB; keep enforcing it and show it compactly. Production is changed only
  with the developer's approval.
- Home on phones follows the desk front pages: greeting, the desks, ticker, one news section, watchlist.
- nter.news must come back: its host answers 403 at the source, so its owner restores it; Home degrades meanwhile.
- All work stays on `task/hero-video` with F540; one pull request, only on the developer's go.

## Scope and outcome

| Item | Write scope | Outcome |
|---|---|---|
| F542 | `liveTv.css`, `factcheck/factCheck.css` | Portrait phones hold the Fact-check button above the bottom nav; landscape and desktop unchanged. |
| F543 | `deskLandingV6.css`, `credits/BillingHistory.jsx`, `credits/billingWorkspace.css` | 44 px dialog Close and source chips; invoices as row cards, no sideways scroll. |
| F544 | `src/fileManager/` | Folder content first, one scroller, filters behind one chip, one upload action, the real plan on the badge. |
| F545 | `HomeDesk.jsx`, `lib/homeNews.js`, an `index.css` block | The phone Home above; desktop Home unchanged. |
| F546 | `20261203120000_storage_quota_standard.sql`, its fixture, `types/fileManager.ts` | Paid plans 2 GB in the database and the client constants. |

Every phone rule sits under `max-width: 768px` and uses the F537 tokens.

## Acceptance evidence

Each item's guard shown failing first; lint, `npm test`, the build; `npm run test:sql` for F546 (the fixture fails
without the migration); before and after screenshots at 360, 390 and 412 px on a local build, reviewed by the
developer before any pull request.

## Exclusions

F547's redesign (module pages, navigation, desk front pages, pattern library) waits for the developer's priorities.
The nter.news hosting itself. Applying F546 to NTER.
