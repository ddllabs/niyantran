# F562 — Central search for National bill documents

> **Status: Living.**

Block 5 asks for platform-wide discovery, matching by concept and within documents, question cards, and files grouped by section. This first slice proves title and passage discovery in the existing `Bill Passage Probability Index` corpus. The current Records tab searches snapshot text and its results may omit matching document passages.

## Acceptance

- The terminal search offers a Bills tab to users with National access. A submitted query searches current, readable National bill documents.
- Full titles and title-derived acronyms find the corresponding bills. Preserve year qualifiers and show the underlying source title and version, including when a query says “Act”.
- A phrase inside a differently titled bill returns the matching passage and opens it in the existing source reader. Keep one hit per indexed document.
- Deny anonymous search. Respect document and chunk policies, including if they change. Keep query length and result count bounded. Use the existing full-text index and no provider calls.
- Leave existing Modules, Records, chat, corpus contents, indexes and ingestion flows in place.

## Slices and checks

1. Retrieval. Own the search RPC migration, its disposable SQL fixture and runner entry. Prove acronym, year, body-only, visibility, role grants and pre-migration failure with `./supabase/tests/run.sh national_bill_search`.
2. Terminal search. Own the Bills tab, search form and regression tests in `src/shell/`. Consume the authenticated RPC and use the existing source reader for passage results. Check the signed-in search interaction with a local fixture, then run lint, build and the applicable test suites.

Other desks, broad vector search in the search box, question cards and the section file inventory follow separately. An indexed source can be added without re-ingestion. Connecting a live feed or snapshot is a coverage task. Only missing or unusable source text requires targeted ingestion.

## Local evidence

- The SQL fixture passed on disposable PostgreSQL 17 with pgvector 0.8.7 and failed with the migration omitted. It checks DPDP, WRM and RTI aliases, a year qualifier, a phrase found only in a differently titled bill, the existing GIN index, and fail-closed behavior on publication-policy drift.
- Lint, production build, all 12,775 Vitest tests, and all 2,209 Edge Function tests passed.
- Chrome at 1,200 px and 500 px used the terminal search entry point with a local RPC fixture. Typing issued no request. Explicit searches showed a versioned title result and opened a body match highlighted in the source reader. Vite logged the existing embedded CSV manifest warning.
- Production latency and the signed-in hosted path have yet to be measured. No provider calls or corpus writes were needed for this slice.

## Slice 2 — Related passages

Add a separate authenticated request after explicit search submission. Continue to show title, acronym and phrase results as soon as their query resolves. Show related passages for additional documents from the existing bill-scoped RAG vector retrieval, in retrieval order. Label these separately and carry the existing reader's citation fields through.

The Edge Function uses the shared query embedding model and retrieval code. Only the caller's own database session reads documents. Reuse the existing server-side rate counter before embedding. Keep the query bounded and leave lexical matches available on semantic failure or timeout. Search creates no research turn and does not charge chat credits. Corpus, ingestion, chat behavior and deployment stay outside this slice.

Implement the scoped Edge Function and its mocked-provider tests first. Then wire the two independent browser requests, verify result order and deduplication, and exercise the combined search with a local browser fixture.

### Semantic verification

- A submitted query runs the exact and semantic requests independently. The related list excludes documents already found by title, acronym or phrase. Admission uses the existing counter with separate buckets for 12 requests per user per minute and 120 requests sitewide per minute.
- Local Chrome at 1,200 px and 500 px verified a combined alias and semantic result, duplicate suppression, a surviving phrase match during a simulated outage, and a related-only passage opened and highlighted in the reader. Browser endpoints were fixtures.
- The disposable SQL fixture ran the real RAG vector RPC with synthetic vectors and verified ranking, bill scope and document visibility. The rate-counter fixture also passed. Both passed the check that omitting their respective migration causes failure.
- Lint, production build, 12,778 Vitest tests and 2,213 Edge Function tests passed. The new function also passed Deno lint and type checking. Hosted search relevance and latency remain to be measured with the deployed function.
