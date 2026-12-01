// F360 T1: reading and deleting a signed-in user's finished fact-check sessions.
//
// The browser reads public.factcheck_sessions and public.factcheck_claims directly, under the signed-in
// user's own row-level access (select: user_id = auth.uid(); delete: own, live, settled sessions only). No
// user id is ever sent: the session's own sign-in decides whose rows come back. Every failure is reduced
// to { ok: false }; server error text never leaves this module.
import { supabase } from '../../lib/supabaseClient.js';
import { LIMITS } from '../../lib/factcheck/session.js';
import { linkClaims, rebuildTranscript } from '../../lib/factcheck/transcriptLines.js';

export const PAGE_SIZE = 20;
// F480: the API returns at most 1,000 rows a request (max_rows), so the two long reads go in pages of this size.
const READ_PAGE = 1000;
// F480: the most checks one session can make is the server's budget, 8 a minute bought plus 4 (factcheck_touch), and
// 180 minutes is the most that can be bought. The read asks for that many, so no session's report is cut.
export const CLAIM_CAP = 8 * 180 + 4;
// F428: the most saved lines one session can have: the server's cap is 12 a minute bought plus 20, and 30 minutes is
// the most that can be bought. The read asks for that many (and one spare), so no session's transcript is cut.
// F480: an open-ended session can buy up to 180 minutes.
export const LINE_CAP = 12 * 180 + 20;

// ended_at is read to tell when an unanswered claim can no longer be answered (settleUnchecked).
const SESSION_COLUMNS = 'id, video_id, channel_id, video_kind, started_at, ended_at, minutes_used, credits_charged, status';
// F493: how the session's audio was captured (null, 'tab', 'element' or 'microphone'; null before F493). While the
// release rolls out the column may not exist yet: a read that fails with it is made once more without it, and the
// rows then carry no capture_route (shown as before).
const SESSION_COLUMNS_WITH_ROUTE = `${SESSION_COLUMNS}, capture_route`;
const CLAIM_COLUMNS = 'id, session_id, position_s, spoken_at, claim_en, quote, claimant, reported_by, kind, status, verdict, reason, sources, checked_at, supersedes, hidden_at, fail_reason';

const LINE_COLUMNS = 'seq,start_ms,overlap_ms,video_s,text';

const FAILED = Object.freeze({ ok: false });

const time = (iso) => { const t = Date.parse(iso); return Number.isNaN(t) ? 0 : t; };
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The results to show. Rows are grouped into re-check chains by following `supersedes` to the root (a row
 * whose `supersedes` is empty, or points outside the fetched set; cycles stop at the first repeat). The
 * server only follows a successor with status 'checked' (a re-check starts 'pending' and a failed one ends
 * 'error'), so from a chain exactly one row is shown: the newest checked re-check (checked_at, then id), else
 * the root. A row with `supersedes` set and a status other than 'checked' is never shown. A chain whose root
 * an administrator hid (`hidden_at`) is dropped whole, and any single hidden row is never chosen.
 * Chains are ordered by the root's spoken_at, then checked_at, then id.
 */
export function newestResults(rows) {
  const list = rows.filter(Boolean);
  const byId = new Map(list.map((r) => [r.id, r]));
  const rootOf = (row) => {
    const seen = new Set([row.id]);
    let cur = row;
    while (cur.supersedes && byId.has(cur.supersedes) && !seen.has(cur.supersedes)) {
      cur = byId.get(cur.supersedes);
      seen.add(cur.id);
    }
    return cur;
  };
  const chains = new Map();
  for (const r of list) {
    const root = rootOf(r);
    if (!chains.has(root.id)) chains.set(root.id, { root, members: [] });
    if (r !== root) chains.get(root.id).members.push(r);
  }
  const shown = [];
  for (const { root, members } of chains.values()) {
    if (root.hidden_at) continue;
    const later = members
      .filter((m) => m.status === 'checked' && !m.hidden_at)
      .sort((a, b) => time(b.checked_at) - time(a.checked_at) || compare(String(b.id), String(a.id)));
    const pick = later[0] || (root.supersedes && root.status !== 'checked' ? null : root);
    if (pick) shown.push({ pick, root });
  }
  return shown
    .sort((x, y) => time(x.root.spoken_at) - time(y.root.spoken_at) || time(x.root.checked_at) - time(y.root.checked_at) || compare(String(x.root.id), String(y.root.id)))
    .map((x) => x.pick);
}

/** The server accepts a check call for a session until this long after `ended_at` (migration 20261116090000). */
export const SERVER_CHECK_WINDOW_MS = 120000;
/** ...and a check call already sent may take up to the client's call timeout to answer. */
export const PENDING_SETTLE_MARGIN_MS = SERVER_CHECK_WINDOW_MS + LIMITS.callTimeoutMs;

/**
 * When a root claim of this session can no longer be answered, as a time in ms: `ended_at` plus the margin.
 * A session with no usable `ended_at` counts as long over when it is settled (the past view only reads settled
 * sessions), and as not yet over otherwise. Returns -Infinity (over), +Infinity (not over) or a time.
 */
function settlesAt(session) {
  const ended = Date.parse(session?.ended_at);
  if (!Number.isNaN(ended)) return ended + PENDING_SETTLE_MARGIN_MS;
  return session?.status === 'settled' ? -Infinity : Infinity;
}

/**
 * A1 (F376): the results of a SETTLED session. A root claim still `pending` after the margin was never
 * checked (the session ended first; the server leaves the row as it was), so it is shown as `unchecked` with
 * `ended_unchecked` set for the card's note. Before the margin a check may still be on its way, so the claim
 * keeps its "Checking…" badge and `pendingUntil` says when to read the session again. A row with `supersedes`
 * set is never turned: a pending re-check is ignored by newestResults.
 * Returns { claims, pendingUntil } (pendingUntil: ms, or null when no root is waiting on the margin).
 */
export function settleUnchecked(rows, session, now = Date.now()) {
  const at = settlesAt(session);
  const over = now > at;
  let waiting = false;
  const claims = rows.map((r) => {
    if (r.status !== 'pending' || r.supersedes) return r;
    if (over) return { ...r, status: 'unchecked', ended_unchecked: true };
    waiting = true;
    return r;
  });
  return { claims, pendingUntil: waiting && Number.isFinite(at) ? at : null };
}

/** One page of the user's settled sessions, newest first: { ok: true, rows, hasMore } or { ok: false }. */
export async function listSettledSessions({ client = supabase, offset = 0 } = {}) {
  try {
    const read = (columns) => client
      .from('factcheck_sessions')
      .select(columns)
      .eq('status', 'settled')
      .order('started_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + PAGE_SIZE); // one spare row tells whether there is a next page
    let { data, error } = await read(SESSION_COLUMNS_WITH_ROUTE);
    if (error) ({ data, error } = await read(SESSION_COLUMNS)); // F493: the column is not there yet
    if (error || !Array.isArray(data)) return FAILED;
    return { ok: true, rows: data.slice(0, PAGE_SIZE), hasMore: data.length > PAGE_SIZE };
  } catch {
    return FAILED;
  }
}

/** Up to `limit` rows, read READ_PAGE at a time until a short page or the limit; null on any error. A fresh query per page. */
async function readPages(makeQuery, limit) {
  const rows = [];
  while (rows.length < limit) {
    const size = Math.min(READ_PAGE, limit - rows.length);
    const { data, error } = await makeQuery().range(rows.length, rows.length + size - 1);
    if (error || !Array.isArray(data)) return null;
    rows.push(...data);
    if (data.length < size) break;
  }
  return rows;
}

/** One session's results: { ok: true, claims, capped, pendingUntil } or { ok: false }. `session` is its row (ended_at, status). */
export async function fetchSessionClaims({ client = supabase, sessionId, session = null, now = Date.now } = {}) {
  try {
    // one spare row tells whether the cap cut the list
    const data = await readPages(() => client
      .from('factcheck_claims')
      .select(CLAIM_COLUMNS)
      .eq('session_id', sessionId)
      .order('spoken_at', { ascending: true })
      .order('checked_at', { ascending: true })
      .order('id', { ascending: true }), CLAIM_CAP + 1);
    if (!data) return FAILED;
    const capped = data.length > CLAIM_CAP;
    const settled = settleUnchecked(newestResults(capped ? data.slice(0, CLAIM_CAP) : data), session, now());
    return { ok: true, claims: settled.claims, capped, pendingUntil: settled.pendingUntil };
  } catch {
    return FAILED;
  }
}

/** One session's saved transcript rows, in order: { ok: true, rows } or { ok: false }. Read under the signed-in user's own access. */
export async function fetchSessionLines({ client = supabase, sessionId } = {}) {
  try {
    const data = await readPages(() => client
      .from('factcheck_lines')
      .select(LINE_COLUMNS)
      .eq('session_id', sessionId)
      .order('seq', { ascending: true }), LINE_CAP + 1);
    if (!data) return FAILED;
    return { ok: true, rows: data.slice(0, LINE_CAP) };
  } catch {
    return FAILED;
  }
}

/**
 * The transcript of a past session: the stored rows rebuilt with the live clean-up (transcriptLines.js), and each
 * claim linked to the line it came from. Returns { lines, claims }.
 */
export function buildSessionTranscript({ rows, claims, session }) {
  const lines = rebuildTranscript(rows, { startedAt: Date.parse(session?.started_at), videoKind: session?.video_kind });
  return { lines, claims: linkClaims(claims, lines) };
}

/** Deletes one live-stream session (its claims go with it). A recorded session is never sent. */
export async function deleteLiveSession({ client = supabase, session } = {}) {
  if (!session || session.video_kind !== 'live' || !session.id) return FAILED;
  try {
    const { data, error } = await client
      .from('factcheck_sessions')
      .delete()
      .eq('id', session.id)
      .eq('video_kind', 'live')
      .eq('status', 'settled')
      .select('id');
    // The row policy refuses silently by removing nothing; that is a failure, not a success.
    if (error || !Array.isArray(data) || data.length === 0) return FAILED;
    return { ok: true };
  } catch {
    return FAILED;
  }
}
