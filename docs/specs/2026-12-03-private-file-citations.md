# Private-file citations in the library's page viewer

> **Status: Living (2026-12-03).** Spec for F552. Corrected in place until the work lands.

## Current state (read in the code, 2026-12-03)

A citation of a library document opens in `src/ai/page-viewer/PageViewer.jsx`: the cited page in a scrolling
document, the passage highlighted, zoom, PDF | Text, search, thumbnails and a full view. A citation of the reader's
own file opens in `src/ai/PrivateFileReader.jsx`: one page at a time, no zoom, no highlight, and the whole chunk printed
under the page as raw OCR markdown.

Both pipelines already call Mistral OCR with the same model and flags (`OCR_MODEL`, `OCR_FLAGS` in
`supabase/functions/ingest-worker/types.ts`: markdown tables, headers and footers, blocks, images). The difference is
what the private path keeps and how it cites:

| | Library (`documents`) | Private (`user_files`) |
|---|---|---|
| OCR call | 25 pages a call | one page a call (same model and flags) |
| Kept per page | `document_pages` (text, char span, size), `document_page_blocks` (boxes), images | `user_file_ocr_pages.raw`: markdown, header, footer, size; blocks dropped; service role only |
| Chunking | `chunkPages`: a chunk never crosses a page, keeps `block_ids` | `chunkDocument` over the whole text; chunks cross pages |
| Chunk row | `source_kind 'pdf_page'`, `page_number`, global `char_from/char_to` | `page_start` only (`page_end` = start); spans computed then dropped |
| Citation | `pdf_page`, page, span, `extract_hash`, boxes | `source_kind 'document'`, span 0..0, no hash, no boxes |
| File for the viewer | `document-file` signs `corpus/files/<sha>.pdf` parts | `document-file` already signs `user-files` for the owner, but the client accepts corpus paths only |

## Problem

The reader's own files are cited less precisely and shown in a weaker viewer than library documents, although the OCR
already produced what the library viewer needs.

## Expected outcome

A citation of the reader's own PDF opens in the same PageViewer as a library document, with the same settings: the
cited page, the cited sentences highlighted (text layer first, Mistral boxes for scans), zoom, PDF | Text, the page
rail. `PrivateFileReader` remains only for non-PDF files (DOCX, TXT), showing the formatted passage.

## Plan (ordered; each step tested before the next)

1. **Migration** (disposable local database first, `npm run test:sql` with a vacuity check): `user_file_pages`
   (file_id, extract_hash, page_number, text, char_from, char_to, width_px, height_px) and `user_file_page_blocks`, both
   readable by the file's owner only (RLS through `user_files`); `user_file_chunks` gains `char_from`, `char_to`,
   `extract_hash`, `block_ids` and a real `page_end`; `match_user_files` returns them (drop and recreate).
2. **ingest-worker**: keep `blocks` in the OCR checkpoint; index with `chunkPages` (as the library does); write pages,
   blocks and spans.
3. **research-chat / `_shared`**: a private PDF chunk becomes a `pdf_page` citation with its real span, `extract_hash`
   and boxes, still marked `source_origin: 'private'` and `file_id`.
4. **document-file**: a private file answers as one part (`part_index 0`, `page_offset 0`, `page_count`, `byte_size`).
5. **Frontend**: route a private `pdf_page` citation to PageViewer; a private data source in `viewerData.js`
   (`user_files`, one synthetic part, `user_file_pages`, `user_file_page_blocks`); `documentFile.js` accepts the
   `user-files` path. Search, "Open stored copy" and the document-state checks adapted or hidden for private files.
6. **Existing files**: re-index from the stored OCR pages (no new OCR charge). Their blocks were not kept, so a
   scanned page highlights only after a fresh OCR; a text-layer PDF highlights either way. *Decision for the owner.*

## Acceptance evidence

- SQL fixtures: an owner reads their pages and blocks; another user reads nothing; each fixture fails without its
  migration.
- Edge Function tests (`deno test`): pages, blocks and spans written; a private citation carries `pdf_page`, span,
  hash and boxes; `document-file` returns a single part for the owner and refuses anyone else.
- Frontend tests and a Playwright run at 360, 390, 412 and 1280 px: a private PDF citation opens on its page with the
  passage highlighted, as a library citation does.

## Scope and exclusions

In: the six steps above. Out: answer wording for private files (the "Not in record" and legal register), skipping OCR
for PDFs with a text layer (cost), and non-PDF files' viewer. Each is a separate item.

Production: the migration and the three Edge Function deploys are applied only with the owner's explicit approval, as
for 20261203120000.
