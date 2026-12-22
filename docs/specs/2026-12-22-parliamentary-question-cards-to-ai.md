# F568 — Send Parliamentary Question cards to AI

> **Status: Living.**

Documents search can open an indexed Parliamentary Question or its passage. The desk's Question card can already open research with a row, but the action does not explicitly attach the indexed sources. Give both entry points an Ask AI action that prepares an editable question with the available evidence.

- The Parliamentary Questions results offer **Ask AI** in single and grouped Documents search. The action closes search and opens AI Research with the exact result document attached by its ID. Other document collections keep their existing actions.
- The desk card attaches its authoritative question row and available readable document IDs through the existing record resolver. If the resolver finds no readable document or is unavailable, keep the question row and provenance. Do not infer an answer or substitute another question.
- Keep existing pins and typed drafts. Set **Attached only** when the handoff succeeds. The request then uses the explicit attachments without adding an unrelated page selection. Let users edit and send the draft themselves.

Reuse the client attachment store, record coverage resolver, and existing research request format. The server continues to authorize document IDs and verify record identities. Scope excludes the file browser, corpus, ingestion, search ranking, backend contracts, and rollout.
