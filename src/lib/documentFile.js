/**
 * Client for the `document-file` Edge Function
 * (docs/specs/2026-10-01-rag-v2-citations-pdf.md, "document-file").
 *
 * `partFor(documentId, page)` returns a short-lived signed URL for the stored PDF part that holds
 * the page, with the part's place in the document. Signatures are cached per
 * (document, part) until 30 seconds before they expire, and a cached part answers any page
 * inside it without a request. `invalidate` drops one part's signature, for the range reader
 * to call when Storage refuses it.
 *
 * A caller that knows the part layout (the `document_files` rows the viewer reads) passes it as
 * `partFor(documentId, page, {parts})`. The part index is then computed locally and concurrent
 * calls for any pages of one part share a single request, so rapid paging asks once per part
 * (F45). Without a layout, concurrent calls are shared per page, as before. A layout is only a
 * hint: the reply must still hold the requested page, or that page is asked for on its own.
 *
 * Contract: POST `{document_id, page}` →
 * `{ok:true, signed_path, part_index, page_offset, page_count, byte_size, expires_in}` or
 * `{ok:false, code, error}`. `signed_path` is relative to `/storage/v1`; the client prefixes
 * its own Supabase URL, so the server never chooses the origin the browser fetches.
 *
 * Errors carry a fixed message and a `code`. Neither the server's text nor the URL is ever
 * attached: the signed URL is a bearer credential.
 *
 * F552: a client made with `privateFiles: true` asks for the reader's own file instead
 * (`{file_id, source_origin: 'private', page}`); document-file answers it as the file's one part, signed in the
 * `user-files` bucket under the reader's own folder, and only such a path is accepted.
 */
import { accessToken, functionsUrl } from './supabaseClient.js';

export const DOCUMENT_FILE_FAILED = 'document_file_failed';

/** Refusal codes from the fixed interface; anything else becomes `bad_response`. */
const REFUSAL_CODES = new Set(['bad_request', 'unauthorized', 'not_found', 'bad_page', 'unavailable']);
/** A signature is reused until this long before it expires. */
const EXPIRY_MARGIN_MS = 30_000;

function failure(code) {
  const error = new Error(DOCUMENT_FILE_FAILED);
  error.code = code;
  return error;
}

const isInt = (value, min) => Number.isSafeInteger(value) && value >= min;
const covers = (part, page) => part.pageOffset < page && page <= part.pageOffset + part.pageCount;

/** The layout's part index for `page` (rows shaped as `document_files`), or null when none is known. */
function layoutPartIndex(parts, page) {
  if (!Array.isArray(parts)) return null;
  const row = parts.find(p => p && isInt(p.part_index, 0) && isInt(p.page_offset, 0) && isInt(p.page_count, 1)
    && p.page_offset < page && page <= p.page_offset + p.page_count);
  return row ? row.part_index : null;
}

/**
 * The only signed_path document-file produces: a corpus signature for a content-addressed part with
 * a token. Anything else (dot segments, other buckets, backslashes) is refused, so a tampered reply
 * cannot point the range fetch or the stored-copy tab elsewhere on the project origin.
 */
const SIGNED_PATH = /^object\/sign\/corpus\/files\/[0-9a-f]{64}\.pdf\?(?:[^#\\]*&)?token=[^&#\\]+(?:&[^#\\]*)?$/;
/**
 * F552: a private file's signature: the user-files bucket, under a user's folder (document-file signs only the
 * caller's own), with a token. Dot segments are caught after the URL is resolved (below), percent-encoded ones too.
 */
const SIGNED_PRIVATE_PATH = /^object\/sign\/user-files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/[^?#\\]+\?(?:[^#\\]*&)?token=[^&#\\]+(?:&[^#\\]*)?$/i;

/** The validated part for `page`, or null when the success body is malformed. */
function readPart(body, page, baseUrl, privateFiles = false) {
  if (!body || body.ok !== true || typeof body.signed_path !== 'string') return null;
  const path = body.signed_path.replace(/^\/+/, '');
  const matched = (privateFiles ? SIGNED_PRIVATE_PATH : SIGNED_PATH).exec(path);
  if (!matched) return null;
  if (!path || !isInt(body.part_index, 0) || !isInt(body.page_offset, 0) || !isInt(body.page_count, 1)
    || !isInt(body.byte_size, 1) || typeof body.expires_in !== 'number' || !Number.isFinite(body.expires_in)) return null;
  const root = `${baseUrl.replace(/\/+$/, '')}/`;
  const url = new URL(`storage/v1/${path}`, root);
  const prefix = privateFiles
    ? `${new URL(root).pathname}storage/v1/object/sign/user-files/${matched[1]}/`
    : `${new URL(root).pathname}storage/v1/object/sign/corpus/files/`;
  if (url.origin !== new URL(root).origin || !url.pathname.startsWith(prefix)) return null;
  const part = {
    url: url.href,
    partIndex: body.part_index,
    pageOffset: body.page_offset,
    pageCount: body.page_count,
    byteSize: body.byte_size,
  };
  return covers(part, page) ? part : null;
}

/**
 * @param {object} deps
 * @param {(body: {document_id: string, page: number}) => Promise<object>} deps.request
 *   POSTs to `document-file` and resolves its parsed JSON body (success or refusal)
 * @param {string} deps.baseUrl   the Supabase project URL
 * @param {() => number} [deps.now]
 * @param {boolean} [deps.privateFiles]  F552: ids are the reader's own file ids (user_files)
 */
export function createDocumentFileClient({ request, baseUrl, now = Date.now, privateFiles = false }) {
  /** `${documentId}\u0000${partIndex}` → {part, documentId, expiresAt} */
  const cache = new Map();
  /**
   * In-flight requests: `${documentId}\u0000page:${page}` without a layout, or
   * `${documentId}\u0000part:${partIndex}` when the layout places the page.
   */
  const inflight = new Map();
  const key = (documentId, n) => `${documentId}\u0000${n}`;

  function shared(k, documentId, page) {
    if (!inflight.has(k)) {
      inflight.set(k, sign(documentId, page).finally(() => inflight.delete(k)));
    }
    return inflight.get(k);
  }

  function cached(documentId, page) {
    const t = now();
    for (const [k, entry] of cache) {
      if (entry.expiresAt <= t) cache.delete(k);
      else if (entry.documentId === documentId && covers(entry.part, page)) return entry.part;
    }
    return null;
  }

  async function sign(documentId, page) {
    const requestedAt = now();
    let body;
    try {
      body = await request(privateFiles ? { file_id: documentId, source_origin: 'private', page } : { document_id: documentId, page });
    } catch {
      throw failure('unavailable');
    }
    if (body && body.ok === false) {
      throw failure(REFUSAL_CODES.has(body.code) ? body.code : 'bad_response');
    }
    const part = readPart(body, page, baseUrl, privateFiles);
    if (!part) throw failure('bad_response');
    const expiresAt = requestedAt + body.expires_in * 1000 - EXPIRY_MARGIN_MS;
    if (expiresAt > now()) cache.set(key(documentId, part.partIndex), { part, documentId, expiresAt });
    return part;
  }

  return {
    /**
     * @param {string} documentId
     * @param {number} page  1-based
     * @param {{parts?: Array<{part_index: number, page_offset: number, page_count: number}>}} [options]
     */
    async partFor(documentId, page, { parts } = {}) {
      if (typeof documentId !== 'string' || !documentId.trim() || !isInt(page, 1)) throw failure('bad_request');
      const hit = cached(documentId, page);
      if (hit) return hit;
      const partIndex = layoutPartIndex(parts, page);
      if (partIndex === null) return shared(key(documentId, `page:${page}`), documentId, page);
      const part = await shared(key(documentId, `part:${partIndex}`), documentId, page);
      // A stale layout: the shared reply was for another page and does not hold this one.
      return covers(part, page) ? part : shared(key(documentId, `page:${page}`), documentId, page);
    },
    invalidate(documentId, partIndex) {
      cache.delete(key(documentId, partIndex));
    },
  };
}

/**
 * The app's client: calls `document-file` with the signed-in user's token and builds URLs on
 * the same Supabase URL as the browser client (`VITE_SUPABASE_URL`, with supabaseClient's
 * fallback). Kept thin; the behaviour is tested through `createDocumentFileClient`.
 */
export function defaultDocumentFileClient({ fetch: fetchImpl = (...args) => globalThis.fetch(...args), privateFiles = false } = {}) {
  const url = functionsUrl('document-file');
  return createDocumentFileClient({
    privateFiles,
    baseUrl: url.replace(/\/functions\/v1\/document-file$/, ''),
    async request(body) {
      const token = await accessToken();
      if (!token) return { ok: false, code: 'unauthorized' };
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return res.json();
    },
  });
}
