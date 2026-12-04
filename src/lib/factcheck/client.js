// F344 T5: browser client for the `factcheck` Edge Function. One function per
// action (start, transcribe, extract, check, stop, recheck); requests and responses are
// the plan's wire shapes (snake_case). Nothing here logs tokens, audio or text.
import { accessToken, functionsUrl } from '../supabaseClient.js';

/** Failure of a factcheck call. status 0 means the network failed. */
export class FactCheckError extends Error {
  constructor(status, reason, extra = {}) {
    super(`factcheck ${status} ${reason}`);
    this.name = 'FactCheckError';
    this.status = status;
    this.reason = reason;
    if (extra.needed !== undefined) this.needed = extra.needed;
    if (extra.available !== undefined) this.available = extra.available;
    if (extra.creditsPerMinute !== undefined) this.creditsPerMinute = extra.creditsPerMinute;
    if (extra.price !== undefined) this.price = extra.price;
    if (extra.sessionId !== undefined) this.sessionId = extra.sessionId;
    if (extra.recheckCredits !== undefined) this.recheckCredits = extra.recheckCredits;
    if (extra.claim !== undefined) this.claim = extra.claim;
    if (extra.retryAfterMs !== undefined) this.retryAfterMs = extra.retryAfterMs;
    // F493: capture_unrecorded says whether the server settled the session it had started, and with what figures.
    if (extra.settled !== undefined) this.settled = extra.settled;
    if (extra.minutesUsed !== undefined) this.minutesUsed = extra.minutesUsed;
    if (extra.creditsCharged !== undefined) this.creditsCharged = extra.creditsCharged;
    if (extra.balance !== undefined) this.balance = extra.balance;
  }
  /** A 429, a 5xx or a network failure may succeed if tried again. */
  get retryable() { return this.status === 0 || this.status === 429 || this.status >= 500; }
}

const FALLBACK_REASON = { 400: 'bad_request', 401: 'unauthorized' };

async function toError(response) {
  let body = {};
  try { body = await response.json(); } catch { body = {}; }
  const status = response.status;
  const sent = body && typeof body.reason === 'string' ? body.reason : null;
  const reason = sent || FALLBACK_REASON[status] || (status >= 500 ? 'server_error' : 'error');
  const extra = {};
  if (typeof body?.needed === 'number') extra.needed = body.needed;
  if (typeof body?.available === 'number') extra.available = body.available;
  if (typeof body?.credits_per_minute === 'number') extra.creditsPerMinute = body.credits_per_minute;
  if (typeof body?.price === 'number') extra.price = body.price;
  if (typeof body?.session_id === 'string') extra.sessionId = body.session_id;
  if (typeof body?.recheck_credits === 'number') extra.recheckCredits = body.recheck_credits;
  if (body?.claim && typeof body.claim === 'object') extra.claim = body.claim; // a newer result already paid for
  if (typeof body?.settled === 'boolean') extra.settled = body.settled;
  if (Number.isFinite(body?.minutes_used)) extra.minutesUsed = body.minutes_used;
  if (Number.isFinite(body?.credits_charged)) extra.creditsCharged = body.credits_charged;
  if (Number.isFinite(body?.balance)) extra.balance = body.balance;
  const retryAfter = Number(response.headers.get('retry-after'));
  if (status === 429 && Number.isFinite(retryAfter) && retryAfter > 0) extra.retryAfterMs = retryAfter * 1000;
  return new FactCheckError(status, reason, extra);
}

const MAX_START_MS = 99999999;  // the server's ^\d{1,8}$
const MAX_OVERLAP_MS = 99999;   // ^\d{1,5}$
const wholeMs = (v, max) => {
  const n = typeof v === 'number' ? Math.round(v) : Number.NaN;
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
};
// ^\d{1,8}(\.\d{1,3})?$ : rounded to 3 decimals; String() of such a value never uses an exponent.
const videoSeconds = v => {
  const n = typeof v === 'number' ? Math.round(v * 1000) / 1000 : Number.NaN;
  return Number.isFinite(n) && n >= 0 && n < 1e8 ? String(n) : null;
};

/**
 * The Edge Function to call: `factcheck`, or a test copy named `factcheck-<suffix>` when VITE_FACTCHECK_FUNCTION
 * says so (set only on a Vercel Preview branch, to try a server change before it reaches production). Any other
 * value is ignored, so a mistyped setting can only fall back to the production function.
 */
export function factcheckFunctionName(raw) {
  const name = typeof raw === 'string' ? raw.trim() : '';
  return /^factcheck(-[a-z0-9]{1,20})?$/.test(name) ? name : 'factcheck';
}

export function createFactCheckClient({
  fetchImpl = (...args) => globalThis.fetch(...args),
  getToken = () => accessToken(),
  url = functionsUrl(factcheckFunctionName(import.meta.env?.VITE_FACTCHECK_FUNCTION)),
} = {}) {
  async function call(body, signal) {
    const token = await getToken();
    if (!token) throw new FactCheckError(401, 'signed_out');
    const headers = { Authorization: `Bearer ${token}` };
    if (!(body instanceof FormData)) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST', headers, signal,
        body: body instanceof FormData ? body : JSON.stringify(body),
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw new FactCheckError(0, 'network');
    }
    if (!response.ok) throw await toError(response);
    try { return await response.json(); } catch { throw new FactCheckError(0, 'bad_response'); }
  }
  const json = action => ({ signal, ...fields } = {}) => call({ ...fields, action }, signal);
  return {
    start: json('start'),
    extract: json('extract'),
    check: json('check'),
    stop: json('stop'),
    // One verdict checked again, for a price the user saw. Independent of any session.
    async recheck({ claimId, expectedRecheckCredits, signal } = {}) {
      const body = await call({ action: 'recheck', claim_id: claimId, expected_recheck_credits: expectedRecheckCredits }, signal);
      if (!body || typeof body.claim !== 'object' || body.claim === null) throw new FactCheckError(0, 'bad_response');
      // credits_charged is null while a delayed charge is pending (charge_pending true).
      return { claim: body.claim, creditsCharged: body.credits_charged, balance: body.balance, chargePending: body.charge_pending === true };
    },
    // Sharing (slice 2). Not part of a live session; none counts against its limits.
    videoView: ({ videoId, signal } = {}) => call({ action: 'video_view', video_id: videoId }, signal),
    unlock: ({ stretchId, expectedCredits, signal } = {}) =>
      call({ action: 'unlock', stretch_id: stretchId, expected_credits: expectedCredits }, signal),
    report: ({ claimId, reason = '', signal } = {}) => call({ action: 'report', claim_id: claimId, reason }, signal),
    transcribe({ session_id, seq, file, signal, pieceNo, posStartS, posEndS, startMs, overlapMs, videoS }) {
      const form = new FormData();
      form.append('action', 'transcribe');
      form.append('session_id', session_id);
      form.append('seq', String(seq));
      form.append('file', file, 'piece.wav');
      // Present only for a shareable recorded session; the server stores a piece when all three are there.
      if (pieceNo != null) form.append('piece_no', String(pieceNo));
      if (posStartS != null) form.append('pos_start_s', String(posStartS));
      if (posEndS != null) form.append('pos_end_s', String(posEndS));
      // F428: what the server needs to keep the line. Each is sent only in the plain form it accepts
      // (digits, up to three decimals, no sign or exponent); out of range, the field is left out (overlap: 0).
      if (startMs != null) {
        const start = wholeMs(startMs, MAX_START_MS);
        if (start !== null) form.append('start_ms', String(start));
        form.append('overlap_ms', String(wholeMs(overlapMs, MAX_OVERLAP_MS) ?? 0));
      }
      const video = videoSeconds(videoS);
      if (video !== null) form.append('video_s', video);
      return call(form, signal);
    },
  };
}
