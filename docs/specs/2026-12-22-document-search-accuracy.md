# F567 — Documents search accuracy

> **Status: Living.**

The 36-query production benchmark and six diagnostic searches on `0bd3cbd0` found five misses. Cabinet's `NDCP`, `Lok Sabha question 1402`, `IA No. 3687/2022`, and `TRAI 46/2025` missed their expected documents. An MP query about the representative for Thiruvananthapuram omitted the sitting profile. Three versions of a 2005 credit information bill outranked the data protection bill, and a 2025 transfer order outranked the requested April 2026 order.

- Search Cabinet policy initials from stored titles. Preserve a supplied year and prefer an exact title to an alias.
- Recognize a qualified parliamentary question number, a short IA number, and an issuer-qualified TRAI press release number and year. Preserve the complete reference path and existing document, chunk, and publication policies.
- For a present-tense representative lookup, use the sitting Lok Sabha member's stored constituency to guide related passages. For Bills, avoid using several semantic slots on the same normalized title. For Transfers, prefer an order whose title encodes the requested year. Keep vector ranking for ties and other collections.
- Exact identifier and body-phrase hits in the baseline must survive. Recheck all 42 hosted queries after release and record ranks, unresolved misses, and latency separately from local evidence.

Scope is the indexed document search RPC, `bill-search`, focused fixtures, and the task record. Corpus content, index structures, ingestion, other RAG callers, access rules, and public release scope are excluded. The existing authenticated corpus and the existing embedding model provide the search data.
