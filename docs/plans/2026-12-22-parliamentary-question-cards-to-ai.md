# F568 — Parliamentary Question cards implementation

> **Status: Historical (2026-12-22).**

[Specification](../specs/2026-12-22-parliamentary-question-cards-to-ai.md)

1. Implement the source handoff in `src/ai/questionCardResearch.js`, `src/ai/AiPanel.jsx`, and `src/shell/SidePanel.jsx`. Reuse the existing row and document chips. Verify the document ID, the record fallback, and the request scope with focused Vitest checks.
2. Wire the result action in `src/shell/BillDocumentSearch.jsx`, `src/shell/DeskCatalogueSearch.jsx`, and `src/shell/deskCatalogueSearch.css`, and the existing desk card action in `src/shell/RailContent.jsx`. The search dialog closes before the draft is used. Verify single and grouped results and the unchanged actions of other collections.
3. Exercise the handoff and outbound AI request on desktop and mobile Chrome with fixture endpoints. Run the focused and full test suites, lint, build, and `git diff --check`. No production actions are part of this slice.

## Local verification

- The search result regression failed before the action was wired. All 130 focused Vitest checks passed with the handoff, including source identity, record fallback, and Attached-only selection.
- Desktop Chrome at 1440 × 900 sent the exact document ID from grouped search, preserved a typed draft, and excluded the unrelated selected bill. Mobile Chrome at 390 × 844 attached the source from an individual related-passage result and filled an editable draft.
- The desk card attached its row and verified document on desktop and mobile. A desktop question without a readable linked document sent only its row, with its authoritative record key. In each browser case no research request was made until Send, and the fixture received the expected Attached-only payload.
- The research request validation and document-scope Edge suites passed all 87 tests. The browser checks used isolated fixture endpoints.
- All 12,798 Vitest tests across 726 files passed in six cache-disabled shards after the initial run hit a disk-space error. `npm run lint`, `npm run build`, and `git diff --check` passed.
