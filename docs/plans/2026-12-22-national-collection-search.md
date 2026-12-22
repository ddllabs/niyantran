# F566 — Indexed National collections implementation

> **Status: Living.**

[Specification](../specs/2026-12-22-national-collection-search.md)

| Key | Search label | Stored feature | Source ID |
| --- | --- | --- | --- |
| `mp-profiles` | MP Profiles & Performance | MP Profiles & Performance (MPLAD attendance debates) | `citation.mpsno` |
| `cabinet` | Cabinet Decisions | Cabinet Decisions | `citation.prid` |
| `budget` | Budget & Schemes | Budget Utilisation & Schemes | |
| `industry` | Industry Updates | Industry Updates (Ministry Data) | |
| `transfers` | Bureaucratic Transfers | Bureaucratic Transfers — AGMUT Cadre | |

1. **MP Profiles and Cabinet Decisions.** Supervisor owns the `20261222150000` search migration, the matching disposable fixture and runner entry, and the Edge allowlist and tests. Extend the existing collection mapping and source ID extraction. Verify title, reference, body phrase, keyword index use, and vector scope.
2. **Budget, Industry, and Transfers.** After step 1 passes, extend the scope mapping and Edge allowlist, and verify the same paths except source IDs. Own the `20261222160000` search migration and its fixture/runner entry. Run the earlier collection regression fixtures against the final migration chain.
3. **Documents UI.** The UI implementer owns `src/shell/BillDocumentSearch.jsx`, its test, and `src/shell/deskCatalogueSearch.css`. Use the fixed keys and National access mapping above in the same two groups. Keep the existing results and source reader contracts. Improve excerpt highlighting in both themes, verify the picker, grouped results and reader with local Chrome at desktop and mobile widths. Run focused Vitest.
4. **Integration.** Run lint, build, full Vitest and Edge Function suites, Deno entrypoint and the disposable SQL fixtures. Record command results and the live coverage observations. The test for All indexed collections must enforce one embedding and the fixed scopes for all nine collections.

Database and UI use the established keys above. Their write scopes are disjoint. The supervisor owns integration and the open-work tracker.

## Local verification

- A read-only production query under the signed-in database role confirmed 4,911 indexed documents across these collections. All 3,515 MP titles contained the stored member name. The MP and Cabinet collections carried stored source IDs. Budget and Industry together had 28 indexed documents without a file URL.
- The two new SQL fixtures failed before their respective search migrations, then passed on disposable pgvector 0.8.7/PostgreSQL 17 with the migration present. Both omission checks passed. The fixtures verify scoped titles, source IDs where available, ordered body phrases, existing default-partition GIN usage and vector scope. The MP/Cabinet, Regulatory, Questions/Law, and Bills fixtures passed against the final migration chain, including Law publication exclusions. The SQL shard lists cover both new fixtures.
- Deno lint, the Edge entrypoint check, and 11 focused Edge tests passed. The grouped request test rejects an unavailable collection before embedding on the previous handler and passes with all nine scopes using one admission and embedding. The full Edge suite passed 2,220 tests.
- Local Chrome with fixture endpoints at 1,440 px and 390 px verified all five individual choices, nine ordered groups, one semantic request, access filtering, stored text navigation and the stronger excerpt highlight in both themes. The 57 focused frontend tests, `npm run lint`, `npm run build`, and all 12,793 Vitest tests passed.
- Hosted verification requires applying the two search-only migrations in order and redeploying the updated `bill-search` handler. Measure a nine-collection query on the live site after rollout.
