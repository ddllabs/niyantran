/**
 * F457: what the citation viewer needs to show a passage from one of the reader's own files
 * (a private file, `source_origin: 'private'`). The file row and the cited chunk are read as the
 * signed-in owner (row-level security on `user_files` and `user_file_chunks` lets only the owner
 * read them); the file itself is fetched once through a short-lived signed URL, so a page turn
 * never needs a second signature. Every dependency is injected, so this runs against fakes.
 */

export const PRIVATE_FILES_BUCKET = 'user-files';
/** Seconds the signed URL lives: long enough to start the one download, no longer. */
export const SIGNED_URL_SECONDS = 60;

export const PRIVATE_NOTICES = Object.freeze({
  gone: 'This file is no longer in your File Manager. Return to the answer to choose another source.',
  unavailable: 'This file could not be opened. Try opening the source again.',
  pdf: 'The PDF could not be displayed. The cited passage is shown below.',
  noPassage: 'The cited passage could not be loaded.',
});

/** The file id a private citation points at: `file_id`, else the chunk's `document_id`. */
export function privateFileId(citation) {
  if (typeof citation?.file_id === 'string' && citation.file_id.trim()) return citation.file_id;
  return typeof citation?.document_id === 'string' && citation.document_id.trim() ? citation.document_id : null;
}

/** True for a citation of one of the reader's own files. */
export function isPrivateCitation(citation) {
  if (!citation || citation.kind !== 'text') return false;
  return citation.source_origin === 'private' || (typeof citation.file_id === 'string' && citation.file_id.trim() !== '');
}

const PDF_EXTENSION = /\.pdf$/i;

/** True when the stored file is a PDF, by its MIME type or, failing that, its name. */
export function isPdfFile(file) {
  if (!file) return false;
  if (typeof file.mime_type === 'string' && file.mime_type.toLowerCase() === 'application/pdf') return true;
  return typeof file.name === 'string' && PDF_EXTENSION.test(file.name);
}

const positive = value => Number.isSafeInteger(value) && value >= 1;

/**
 * The page the viewer opens on: the citation's page, else the chunk's first page, else 1, and
 * never past the document's last page when that is known.
 */
export function citedPage(citation, chunk, total) {
  const page = positive(citation?.page_number) ? citation.page_number : positive(chunk?.page_start) ? chunk.page_start : 1;
  return positive(total) ? Math.min(page, total) : page;
}

/** "p. 3" or "pp. 3–4" for the chunk's page range; empty when unknown. */
export function pageRangeLabel(chunk, citation) {
  const from = positive(chunk?.page_start) ? chunk.page_start : positive(citation?.page_number) ? citation.page_number : null;
  if (!from) return '';
  const to = positive(chunk?.page_end) && chunk.page_end > from ? chunk.page_end : from;
  return to > from ? `pp. ${from}–${to}` : `p. ${from}`;
}

/**
 * Reads the file row and the cited chunk as the owner.
 * @returns {Promise<{state: 'ok', file: object, chunk: object|null} | {state: 'gone'|'unavailable'}>}
 */
export async function loadPrivateSource(citation, client) {
  const fileId = privateFileId(citation);
  if (!fileId) return { state: 'unavailable' };
  try {
    const { data: file, error } = await client.from('user_files')
      .select('id, name, mime_type, size_bytes, deleted_at').eq('id', fileId).maybeSingle();
    if (error) return { state: 'unavailable' };
    if (!file || file.deleted_at) return { state: 'gone' };
    let chunk = null;
    if (typeof citation.chunk_id === 'string' && citation.chunk_id) {
      // Only columns user_file_chunks has (F451): asking for one it lacks fails the whole read.
      const { data, error: chunkError } = await client.from('user_file_chunks')
        .select('content, page_start, page_end').eq('id', citation.chunk_id).maybeSingle();
      if (!chunkError && data) chunk = data;
    }
    return { state: 'ok', file, chunk };
  } catch {
    return { state: 'unavailable' };
  }
}

/**
 * Downloads the whole stored file once, through a signed URL, and returns its bytes.
 * The file manager caps uploads at 50 MB, so one download is bounded.
 */
export async function downloadPrivateFile(client, fileId, fetchImpl = (...args) => globalThis.fetch(...args)) {
  const { data: row, error } = await client.from('user_files').select('storage_path, deleted_at').eq('id', fileId).maybeSingle();
  if (error || !row?.storage_path || row.deleted_at) throw new Error('private_file_unavailable');
  const { data, error: signError } = await client.storage.from(PRIVATE_FILES_BUCKET).createSignedUrl(row.storage_path, SIGNED_URL_SECONDS);
  if (signError || !data?.signedUrl) throw new Error('private_file_unavailable');
  const response = await fetchImpl(data.signedUrl);
  if (!response.ok) throw new Error('private_file_unavailable');
  return new Uint8Array(await response.arrayBuffer());
}
