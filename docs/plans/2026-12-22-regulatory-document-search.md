# F564 — Regulatory Body Watch search plan

> **Status: Living.**

[Specification](../specs/2026-12-22-regulatory-document-search.md)

1. **Database.** Own `20261222140000_regulatory_document_search.sql`, `supabase/tests/regulatory_document_search.sql`, and its runner entry. Add `regulatory` to the existing utility scope and read the Regulatory source record ID from citation metadata. The result shape and callers' privileges stay the same. Run `./supabase/tests/run.sh regulatory_document_search indexed_document_collections national_bill_search` on disposable PostgreSQL, including omission checks.
2. **Edge Function.** Own `supabase/functions/bill-search/handler.ts` and `handler_test.ts`. Match only the Regulatory feature, return the existing scoped response, and verify that another feature cannot appear in it. Run the focused Deno tests, then the full Edge suite.
3. **Browser.** Own `src/shell/BillDocumentSearch.jsx`, its tests, `src/ai/SourceReader.jsx`, and its tests. Read the new scope through the existing National-access check. Let exact matches without a usable URL open their stored text. Verify title, reference, phrase and semantic display, source navigation, and semantic failure on desktop and mobile-sized Chrome. Run Vitest, lint and build.

Implement sequentially. The shared collection key is `regulatory` and its stored feature is `Regulatory Body Watch (RBI SEBI TRAI CCI)` under `national`.

## Local verification

- The Regulatory SQL fixture failed on the existing title query before the change. The fixture passed with the migration and failed again with it omitted. It checks scoped title and source-ID matches, body-only phrases and word order, the existing Regulatory GIN index, and scoped vector ranking with synthetic vectors. Bills and Questions/Law fixtures passed independently and again against the database with the Regulatory migration applied, including the unpublished-order controls. The existing `chunk_hybrid_search` fixture passed its exposure, ACL, rollback, and mutation checks.
- The new browser and reader tests failed before implementation. Isolated Chrome at 1,200 px and 390 px exercised the real Documents dialog with local endpoint fixtures. It verified title, source ID, body phrase and related results, opening stored text without a file link, highlighting both types of passage, keeping keyword results visible during a semantic outage, and hiding Regulatory when National is locked. Vite logged the existing embedded CSV manifest warning.
- `npm run lint`, `npm run build`, Deno lint and entrypoint checks passed. The full Deno suite passed 2,217 tests. `npm test` passed 12,781 tests and timed out in two fact-check tests during concurrent checks. Both passed when rerun with the affected frontend suites in a 105-test focused run.
- Hosted rollout and real-provider relevance are pending. Production coverage was read only.
