# Private-file citations open the file at the cited page (F457, F458)

> **Status: Historical (2026-11-29).** The task record for F457 and F458; the code is the reference after merge.

## Current state

Since F455 (`fdc744bd`), an answer about one of the reader's own files carries a citation with the file name as its
title, `source_origin: 'private'`, `file_id` and the chunk's page. The marker shows. Opening it went to
`SourceReader.jsx`, whose private branch:

- asked `user_file_chunks` for `char_from, char_to`, which the table does not have (F451 sends only `content`,
  `page_start`, `page_end` and the other real columns), so PostgREST answered 400 and the passage was empty;
- built a span (`span_from`, `span_to`) in a shape the reader does not draw;
- offered "Preview workbook ↗", which dispatches an event only the file manager listens for, so outside it nothing
  happened.

Private PDFs are mostly scans; their text comes from the worker's OCR (`user_file_ocr_pages`, service-only), so there
is no text layer to highlight in the PDF itself.

## Expected outcome

- A private citation opens in the right-side viewer on the cited page of the **original PDF**, drawn by pdf.js (the
  build the page viewer already loads lazily), with previous and next page controls, "Page n of N", a "Cited page"
  badge and "Back to cited page" when the reader has moved.
- The cited passage (the OCR'd chunk text, with its page or page range) is shown under the page.
- A non-PDF private file (docx, xlsx, csv, txt, md) shows the cited passage.
- A trashed or deleted file says so; a failed read or render says so in a fixed sentence. No error text and no signed
  URL is rendered or logged.
- "Ask about this document" on a private citation attaches the file (a `private_file` chip, as the File Manager picker
  does), not a document chip for a public document that does not exist.
- F458: the chat's File Manager picker shows "Searchable" or "Not searchable" for every indexable type, not only PDFs.

## Design

- `src/ai/privateFileReader.js` (pure, injected client): `isPrivateCitation`, `privateFileId`, `citedPage`,
  `pageRangeLabel`, `isPdfFile`, `loadPrivateSource` (file row and chunk as the owner, real columns only) and
  `downloadPrivateFile` (one signed URL from the `user-files` bucket, 60 s, then the whole file; uploads are capped
  at 50 MB, so a page turn needs no second signature).
- `src/ai/PrivateFileReader.jsx`: the viewer, loaded lazily by `WorkSurface` like `PageViewer`, so neither it nor
  pdf.js reaches the main bundle.
- `WorkSurface.resolveViewer`: a private text citation gets `reader: 'private'` before the `pdf_page` check.
- `SourceReader.jsx` loses its private branch; it reads public documents only.
- `AiPanel.documentChip` returns a `private_file` chip for a private citation.

## Acceptance evidence

- Unit tests: `src/ai/privateFileReader.test.js` (columns asked of `user_file_chunks`, gone and unavailable states,
  signed download), `WorkSurface.test.jsx` (routing; fails on the old code), `AiPanel.test.jsx` (private chip),
  `FileManagerPickerModal.badge.test.jsx` (fails on the old picker).
- In a browser against NTER with the test account: an answer about `staged-test-long-120p.pdf` cites page 97; the
  citation opens "Page 97 of 120" with the original page drawn and the passage under it.

## Scope and exclusions

Website only; no Edge Function, migration or data change. Not included: a highlight drawn on the PDF page (no
reliable text layer in scans), full-text search inside a private file, and the full page viewer's zoom and thumbnail
rail for private files.
