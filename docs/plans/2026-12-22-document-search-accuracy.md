# F567 — Documents search accuracy implementation

> **Status: Living.**

[Specification](../specs/2026-12-22-document-search-accuracy.md)

1. Reproduce Cabinet and reference misses with `supabase/tests/document_search_accuracy.sql`. Own that fixture, its chain and schema-namespace allowlist in `supabase/tests/run.sh`, and the forward function replacement in `supabase/migrations/20261222184618_document_search_accuracy.sql`. Run the fixture on disposable PostgreSQL with and without the migration, then the five earlier document-search fixtures.
2. After the lexical changes pass, reproduce the three ranking problems in `supabase/functions/bill-search/handler_test.ts`. Own that test, `handler.ts`, and `index.ts`. Keep the existing request/response contracts, admission, scoped RPCs, and one query embedding. Run the focused tests, Deno lint, and entrypoint check.
3. Run the full Vitest and Edge suites, lint, build, and diff checks. Rerun the 36 baseline queries and six diagnostic searches in signed-in Chrome against the released candidate when production rollout is authorized. Record a replay against the live index separately if production still serves the prior build.

## Branch verification — 2026-12-22

- The new lexical fixture failed on the earlier migration chain and passed with F567. The five existing Documents fixtures passed against the final chain. The hybrid ACL and publication guard fixture passed its mutation checks. The three ranking regressions reproduced before the handler changes, then the full Edge suite passed 2,223 tests. Vitest passed 12,793 tests. Project lint, build, Edge lint, and the entrypoint type check passed.
- All 42 signed-in Chrome queries completed against the current production release. For the branch comparison, the new lexical query ran as read-only SQL over the production index. The new Edge handler replayed the returned production semantic candidates. The MP replay used a separate read-only lookup that found one sitting Lok Sabha profile and verified scoped retrieval from that document with an indexed seed vector.
- In the replay every baseline identifier and body phrase still put its expected document first. The expected semantic document was in the top five in all nine baseline cases. Hosted execution of the new function and its latency still require rollout.

| Query | Current production rank | Branch replay rank |
| --- | --- | --- |
| `NDCP` | Absent | 1 |
| `Lok Sabha question 1402` | Absent | 1 |
| `IA No. 3687/2022` | Absent | 1 |
| `TRAI 46/2025` | Absent | 1 |
| Plain-English privacy rights query | 4 | 2 |
| Thiruvananthapuram representative and former international civil servant | Absent | 1 |
| Thiruvananthapuram Lok Sabha MP | 3 | 1 |
| April 2026 IAS transfer query | 2 | 1 |
