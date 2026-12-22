# F564 — Central search for Regulatory Body Watch

> **Status: Living.**

The Documents tab searches Bills, Parliamentary Questions and NCLT/NCLAT. A read-only query as the production signed-in role on 2026-12-22 counted 3,671 indexed Regulatory documents. Of those, 592 (525 SEBI and 67 RBI) have a numeric source record ID in `citation.id`, 629 have a file URL, and the other 3,042 have stored text. The Regulatory partition already has full-text GIN and vector HNSW indexes.

Add Regulatory Body Watch for users who can access National. Titles and exact source record IDs should find indexed notices. An ordered phrase that only occurs in a notice body should open and highlight that passage. Related passages should use existing RAG retrieval within the same feature and remain separate from exact results. A title match with stored text and no file URL should open the document from the top in the source reader.

Use the existing authenticated RPC and Edge Function contracts and limits. Prove the new collection stays confined to indexed Regulatory documents, uses the existing indexes, and respects caller access. Keep other collections and Law publication behavior. All-collection search, question cards, the file inventory, corpus and index writes, ingestion, and hosted rollout are outside this slice.

[Implementation plan](../plans/2026-12-22-regulatory-document-search.md)
