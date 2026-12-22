# F565 — All indexed collections implementation

> **Status: Living.**

[Specification](../specs/2026-12-22-all-indexed-collections.md)

1. **Semantic retrieval.** Own `supabase/functions/bill-search/handler.ts` and `handler_test.ts`. The new request is `{query, collection: "all", collections: [...]}`, where the list contains distinct allowed collection keys. The response is `{collection: "all", groups: {...}}` keyed by the requested collections. A failed group's value is null and a successful group returns an array. An entirely failed request returns the existing unavailable response. Run the focused Deno tests for admission and embedding counts, collection and caller isolation, failure, and compatibility.
2. **Documents search.** Own `src/shell/BillDocumentSearch.jsx`, its tests, and the small group style in `src/shell/deskCatalogueSearch.css`. Use the access-filtered collections already passed by the terminal. Query lexical results in parallel and one grouped semantic request on submit, then render independent group states with the existing reader. Run focused Vitest and exercise the real dialog in Chrome at desktop and mobile widths with fixture endpoints.
3. **Integration.** Run lint, production build, full Vitest, full Edge tests and a Deno entrypoint check. Record evidence in this plan. The hosted rollout will need the updated Edge Function before the grouped semantic request is available.

The semantic contract in step 1 precedes step 2. Work proceeds sequentially.

## Local verification

- Grouped Edge requests and the new UI assertions failed before implementation. Focused Deno tests passed after implementation. They verify one admission and embedding, scoped retrieval under the caller's token, preserved Law hybrid selection, per-collection failure, and validation before an embedding. Deno lint and the Edge entrypoint check passed. The full Edge suite passed 2,220 tests.
- The focused Documents, reader and catalogue drag suites passed 52 Vitest tests. Local Chrome with fixture responses verified the four groups at 1,200 px and 390 px, lexical results during a pending semantic request, partial failure, duplicate suppression, opening highlighted and stored text, and cancellation on a collection switch. It also verified that a locked Law desk is omitted from both result groups and requests. The first mobile check caught a dialog two pixels wider than the viewport. Applying border-box sizing passed the same check. Vite logged the existing embedded CSV manifest warning.
- `npm run lint` and `npm run build` passed. The final build included the mobile box-sizing fix. `npm test -- --retry 1` passed 12,784 of 12,786 tests. Two existing fact-check tests timed out at the default 5 seconds while local checks were running together. A focused rerun of `src/lib/factcheck/capture.segments.test.js` and `src/shell/factcheck/claimPdf.test.js` passed all 67 tests at the normal timeout.

## Result presentation review

Use the existing document search text matcher for literal marks in excerpts and keep excerpts as text. Give the passage, document, source-file and return actions a shared control style. The result dialog keeps its existing collection and reader behavior. The new highlight assertion failed before the change and passed afterward. After the polish, lint, a fresh production build, 53 focused frontend tests, 11 focused Edge tests, Deno lint and the Edge entrypoint check passed. Chrome at 1,200 px and 390 px verified four collection groups, marked excerpts, source-reader focus, and 36 px and 44 px action targets respectively.
