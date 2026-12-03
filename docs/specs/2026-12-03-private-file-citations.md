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

## Implementation (2026-12-03)

Built on `task/f552-private-citations`; merged in PR #314 (`3e0de214`) and released on NTER on 2026-12-03 (migration `20261204100000`, `ingest-worker` v26, `research-chat` v124, `document-file` v13, all from `3e0de214`; record in `docs/plans/open-work.md`, F552). Not yet run end to end with a real upload.

| Step | Change | Evidence |
|---|---|---|
| 1 | `20261204100000_user_file_pages.sql`: the two tables (owner reads, service_role writes, RLS forced), five nullable chunk columns, `match_user_files` recreated with them; self-check | `supabase/tests/run.sh user_file_pages`: 16 checks pass; vacuity ok |
| 2 | `toOcrCheckpoint` keeps blocks, tables and image ids (no bytes), so tables are inlined as in the library; `planUserFilePdf` composes, runs `chunkPages`, builds page and block rows with ids chosen by the worker; pages and blocks are replaced before the chunks; the embedding input is `chunkPages`' (section included) | 7 new Deno tests, each failing on the old worker |
| 3 | `citedPageRefs` lists private blocks apart; research-chat reads them from `user_file_page_blocks` with the reader's client (RLS), `file_id` as `document_id` | 4 new Deno tests |
| 4 | `document-file` private reply adds `part_index 0`, `page_offset 0` | handler test updated |
| 5 | `WorkSurface` sends a private `pdf_page` citation with a page to PageViewer; `viewerData` reads `user_files` / `user_file_pages` / `user_file_page_blocks` for a private source; `documentFile` signs private files (user-files path under a user folder only); search hidden for private files | 12 new Vitest tests (10 fail on the old code); the local viewer harness (`scripts/viewer-regression`, copied with a private client that throws on any library table) at 360, 390, 412 and 1280 px: page 12 of 18, the passage highlighted on the text layer and in view, only the private tables read, no errors |

Compatibility. Rows indexed before F552 keep `source_kind` null and are still cited as `document` (the private reader).
Until the migration is applied, research-chat and document-file behave as before. The new ingest-worker fails PDF
indexing without the tables, so it is deployed after the migration. Deploy order: migration, ingest-worker,
research-chat, document-file, then the website.

Step 6 is not built. A re-index reuses the stored OCR pages but bills them again (F553). Two options:
(a) fix F553 first, then have readers or the operator re-index; (b) leave existing files as they are, so they keep
the private reader until re-indexed. Pages read before F552 have no blocks, so a scanned page highlights only after a
fresh OCR. A text-layer PDF highlights either way.
