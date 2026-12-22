# F565 — Search all indexed collections

> **Status: Living.**

Terminal Documents search currently runs against one selected collection. Add an **All indexed collections** option when the user has access to multiple collections. A submitted query searches the available National Bills, Parliamentary Questions, NCLT/NCLAT and Regulatory Body Watch collections. Preserve the current default and individual collection searches.

Group results by collection in selector order. Show title, alias, reference and phrase results before related passages in each group, with each document shown once per group. Each collection reports its own empty or unavailable results. Highlight literal query matches in excerpts. Use consistent, keyboard-visible actions for opening passages, stored text, and source files. The source reader works as it does in individual searches. Editing the query or changing collections clears the old results and cancels pending requests.

Reuse each existing indexed keyword query and the scoped RAG retrieval. One submitted search uses one admission and one embedding for all semantic lookups. Validate the requested collection keys before admission and preserve caller-level document access and the Law publication guard. A failed collection should leave other groups usable. Use the existing per-collection result caps and request deadline.

Scope is the Documents UI, the `bill-search` Edge Function and their tests. Corpus, indexes, ingestion, Modules, Records, other desks and production rollout are outside this change.

[Implementation plan](../plans/2026-12-22-all-indexed-collections.md)
