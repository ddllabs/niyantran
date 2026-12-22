# F569 — Browse indexed documents by section

> **Status: Living.**

Documents search currently requires a query. The shared catalogue has nine collections with publisher files, publisher pages, and indexed text without a file link. Readers should be able to browse the collections and open these sources directly.

- An empty Documents query shows the available collections as expandable sections. Each section has its own alphabetical pages of ten documents. Repeated titles stay in a stable order.
- Show **Open file** for a link with a file extension, **Open source page** for other safe publisher URLs, and **Read text** for stored text without a safe URL. Reading uses the existing source reader and returns to the same section and page. A source with neither a safe link nor text has no open action.
- Keep the query field, search collection selector, ranked results, and Parliamentary Question handoff. The browse RPC is read-only, bounded, and runs with the caller's existing document permissions. It only returns indexed documents in the nine existing collections and respects Law publication rules.

Scope covers Documents search, one read-only RPC migration, and its local verification. File browser, corpus records, ingestion, and production rollout are outside this slice.
