# F566 — Search more indexed National collections

> **Status: Living.**

In production, Documents search covers National Bills, Parliamentary Questions, Regulatory Body Watch, and NCLT/NCLAT. The existing National index also holds 3,515 MP profiles, 847 Cabinet decisions, 461 Budget & Schemes documents, 59 Industry updates, and 29 Bureaucratic Transfers documents. The MP titles contain their names. Existing MP number and Cabinet release ID metadata can provide exact reference matches. Budget, Industry, and Transfers have no equivalent populated reference field.

Add MP Profiles and Cabinet Decisions first, then Budget & Schemes, Industry Updates, and Bureaucratic Transfers. Each collection supports indexed title, body-phrase and related-passage results. Where present, source IDs match exactly under the existing normalization. Each collection appears alone and in All indexed collections for users with National access. A result without a source file can open the indexed text in the existing reader.

Make literal highlights more visible in both terminal themes. Keep the excerpt text legible and preserve the distinction between literal highlights and related passages.

Reuse the existing scoped SQL functions, default-partition full-text index, and vector retrieval. Keep the existing 2–160 character query limit, result caps, caller permissions, publication filters, timeout, and one embedding per grouped search. Cover the nine allowed collections in the semantic regression test. Corpus data, ingestion, indexes, production rollout, and other desk changes are outside this slice.

[Implementation plan](../plans/2026-12-22-national-collection-search.md)
