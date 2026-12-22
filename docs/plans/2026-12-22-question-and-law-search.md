# F563 — Search Parliamentary Questions and Law documents

> **Status: Living.**

Block 5 next adds Parliamentary Questions, then the indexed NCLT/NCLAT collection in Law, to the existing document search. Keep National Bills as the default and preserve its shipped RPC and result behavior. Both new scopes search titles, available question or case numbers, phrases inside indexed documents, and related passages. Results show the selected collection's coverage and open the original source or a highlighted passage.

## Scope and verification

1. **Parliamentary Questions.** Own the new scoped lexical RPC, its disposable fixture and runner entry under `supabase/`. Reuse the passage index on the partition that currently serves Parliament. Test title and question number matches, a phrase found only in a passage, exclusion of unindexed and unrelated documents, and GIN usage. Extend the existing `bill-search` request with an allowlisted collection key and reuse National-scoped RAG. Add the collection selector and tests in `src/shell/`.
2. **Law.** Extend the same contracts to `NCLT / NCLAT (Insolvency)`. Test case reference and passage evidence, exclusion of unpublished orders, and the existing Law hybrid switch with its vector fallback. Run both scoped SQL fixtures, UI and Edge tests, lint, build, and the full Vitest and Edge suites. Use local Chrome with fixture responses for collection switching and passage navigation.

Unknown collection keys must fail closed. The browser checks the response collection for Parliamentary Questions and Law so an older Edge Function cannot return Bill results in either view. The keyword helper must honor the existing Law publication policy before returning candidates, then the public function must re-read results as the caller. Keep authorizations, indexed content, vector data, other Law modules, corpus admission, ingestion, and deployment outside this change.

## Local evidence

- The Parliamentary Questions fixture verifies title, question reference, body-phrase and vector matches. The Law fixture verifies case references, body phrases, published and unpublished orders, and both existing vector and hybrid queries. Both collections used their existing GIN indexes. A publication-policy change denied the candidate lookup. The fixture failed without its migration and the original National Bills fixture still passed.
- Chrome at 1,200 px and 500 px verified selection of all three collections, question and order excerpts opening in the source reader, cancellation on collection changes, and rejection of an older endpoint's unscoped response. All browser endpoints were local fixtures.
- Lint, production build, router import, Deno lint and type checking, 12,781 Vitest tests, and 2,216 Edge Function tests passed. Hosted verification is pending.
