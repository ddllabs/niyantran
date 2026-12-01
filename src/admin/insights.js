// F485: the data side of the admin Insights page (docs/specs/2026-12-01-admin-insights.md sections 3 to 5).
// Two reads go to administrator-only routes with the verified admin's bearer. A failure of either becomes { ok: false }: the
// page shows one fixed sentence and never the server's text. Page keys, sources and campaign names come from visitors'
// addresses, so this module hands them on as data and the page renders them as text only.
//
// The two controllers hold the rules the page must not get wrong, so they can be tested without a browser:
//   createInsightsController  one period at a time; an answer for an earlier period never replaces a later choice
//   createRealtimePoller      reads at once, then every REALTIME_REFRESH_MS while the document is visible; stops when hidden
import { verifiedLocalIdentity } from '../lib/userStore.js';

export const INSIGHTS_PERIODS = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' },
];
export const DEFAULT_PERIOD = '7d';
// F490: the Google Analytics and Search Console sub-tabs have their own period sets (Search Console has no "today").
export const GOOGLE_PERIODS = INSIGHTS_PERIODS;
export const DEFAULT_GOOGLE_PERIOD = '7d';
export const SEARCH_PERIODS = [
  { id: '7d', label: '7 days' },
  { id: '28d', label: '28 days' },
  { id: '90d', label: '90 days' },
];
export const DEFAULT_SEARCH_PERIOD = '28d';
export const REALTIME_REFRESH_MS = 15000;
export const GOOGLE_ANALYTICS_URL = 'https://analytics.google.com/analytics/web/';
export const SEARCH_CONSOLE_URL = 'https://search.google.com/search-console';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

async function adminGet(url, valid) {
  try {
    const identity = await verifiedLocalIdentity({ admin: true });
    if (!identity) return { ok: false };
    const res = await fetch(url, { headers: { Authorization: `Bearer ${identity.token}` } });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.ok || !valid(body)) return { ok: false };
    return { ok: true, data: body };
  } catch {
    return { ok: false };
  }
}

/** Live visitors: { ok: true, data: { at, last5, last30, pages } } or { ok: false }. */
export function loadRealtime() {
  return adminGet('/api/analytics/realtime', (b) => isObject(b.last5) && isObject(b.last30) && Array.isArray(b.pages));
}

/** One period's figures: { ok: true, data: { period, traffic, flows, funnel } } or { ok: false }. */
export function loadInsights(period) {
  return adminGet(
    `/api/analytics/insights?period=${encodeURIComponent(period)}`,
    (b) => isObject(b.traffic) && isObject(b.flows) && isObject(b.funnel),
  );
}

// F490: a connected answer has a totals object; "not connected" is a valid answer with no figures.
const validGoogleAnswer = (b) => b.connected === false || (b.connected === true && isObject(b.totals));

/** Google Analytics figures for one period: { ok: true, data } (connected or not) or { ok: false }. */
export function loadGoogle(period) {
  return adminGet(`/api/analytics/google?period=${encodeURIComponent(period)}`, validGoogleAnswer);
}

/** Search Console figures for one period: { ok: true, data } (connected or not) or { ok: false }. */
export function loadSearch(period) {
  return adminGet(`/api/analytics/search?period=${encodeURIComponent(period)}`, validGoogleAnswer);
}

// F496: how fact-check sessions ended. The server passes the database function's JSON on; the shape is checked here.
export const FACTCHECK_PERIODS = INSIGHTS_PERIODS;
export const DEFAULT_FACTCHECK_PERIOD = '7d';

/** Fact-check sessions for one period: { ok: true, data: { totals, groups, recent, ... } } or { ok: false }. */
export function loadFactcheckSessions(period) {
  return adminGet(
    `/api/analytics/factcheck-sessions?period=${encodeURIComponent(period)}`,
    (b) => isObject(b.totals) && Array.isArray(b.groups) && Array.isArray(b.recent),
  );
}

const PLATFORM_LABELS = { ios: 'iPhone', android: 'Android', desktop: 'Computer', unknown: 'Unknown' };
const ROUTE_LABELS = { tab: 'Tab sharing', element: 'Stream', microphone: 'Microphone', unknown: 'Unknown' };
const END_LABELS = {
  user: 'Stopped by the user',
  time_up: 'Time ran out',
  no_speech: 'No speech for 90 seconds',
  no_sound: 'No sound could be read',
  silence: 'Silence',
  interrupted: 'Microphone interrupted',
  stream_reloaded: 'Stream reloaded',
  credits: 'Credits ran out',
  page_closed: 'Page closed',
  error: 'Error',
  sweep: 'Abandoned (settled by the server)',
  unrecorded: 'Route could not be recorded',
  unknown: 'Not recorded',
};
// F496: own-property lookups only, so a value such as "constructor" or "__proto__" is shown as the text it is.
const lookup = (table, key) => (typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : null);

/** Plain words for a platform; any other value is shown as the text it is, and a missing one as "Unknown". */
export const platformLabel = (v) => lookup(PLATFORM_LABELS, v) ?? (typeof v === 'string' && v ? v : 'Unknown');
/** Plain words for a route; any other value is shown as the text it is, and a missing one as "Unknown". */
export const routeLabel = (v) => lookup(ROUTE_LABELS, v) ?? (typeof v === 'string' && v ? v : 'Unknown');
/** Plain words for how a session ended; an older free-form reason is shown as the text it is, a missing one as "Not recorded". */
export const endLabel = (v) => lookup(END_LABELS, v) ?? (typeof v === 'string' && v ? v : END_LABELS.unknown);

const FAILED_ENDS = new Set(['no_speech', 'no_sound', 'silence', 'interrupted', 'error', 'unrecorded']);
/** F496: true for the ends that mean the session did not do its job (heard nothing, broke, or could not be recorded). */
export const isFailedEnd = (end) => typeof end === 'string' && FAILED_ENDS.has(end);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IST_OFFSET_MS = 330 * 60 * 1000;
/** F496: an instant as India time, "DD Mon, HH:mm" (no daylight saving in India, so a fixed +05:30 is exact); empty when not a date. */
export function formatIndiaTime(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t + IST_OFFSET_MS);
  const two = (n) => String(n).padStart(2, '0');
  return `${two(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}

/** F490: a click-through rate (a fraction) as a percentage with one decimal; a dash when there were no impressions. */
export function ctrPercent(ctr, impressions) {
  const c = Number(ctr);
  const i = Number(impressions);
  if (!Number.isFinite(i) || i <= 0) return '—';
  return `${(Number.isFinite(c) ? c * 100 : 0).toFixed(1)}%`;
}

/** F490: an average position with one decimal; a non-number is 0.0. */
export function formatPosition(v) {
  return (Number.isFinite(Number(v)) ? Number(v) : 0).toFixed(1);
}

/** `n` as a share of `base` with at most one decimal, or a dash when the base is not a positive number. */
export function stepPercent(n, base) {
  const a = Number(n);
  const b = Number(base);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= 0) return '—';
  return `${Number(((a / b) * 100).toFixed(1))}%`;
}

/**
 * One period at a time. F485: every select takes a new sequence number; an answer is used only while its number is still the
 * latest, so a slow answer for 30 days cannot overwrite a later choice of Today. After dispose nothing is delivered.
 */
export function createInsightsController({ load = loadInsights, onChange = () => {}, initialPeriod = DEFAULT_PERIOD } = {}) {
  let state = { period: initialPeriod, status: 'loading', data: null };
  let seq = 0;
  let disposed = false;
  const set = (next) => {
    state = next;
    if (!disposed) onChange(state);
  };
  async function select(period) {
    const mine = ++seq;
    set({ period, status: 'loading', data: null });
    let result;
    try {
      result = await load(period);
    } catch {
      result = { ok: false };
    }
    if (disposed || mine !== seq) return;
    set(result?.ok ? { period, status: 'ready', data: result.data } : { period, status: 'error', data: null });
  }
  return {
    getState: () => state,
    select,
    retry: () => select(state.period),
    dispose() {
      disposed = true;
    },
  };
}

/**
 * The realtime read. F485: a read happens only while the document is visible. It runs at once on start and on return to a
 * visible document, then on a timer; the timer is cleared when the document is hidden and by stop(). A failed read keeps the
 * last good figures and marks the strip as failed; it never throws into the page.
 */
export function createRealtimePoller({
  load = loadRealtime,
  onUpdate = () => {},
  doc = globalThis.document,
  intervalMs = REALTIME_REFRESH_MS,
} = {}) {
  let state = { status: 'loading', data: null };
  let timer = null;
  let stopped = false;
  let inFlight = false;
  const visible = () => doc?.visibilityState === 'visible';
  const clear = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  async function read() {
    if (inFlight) return;
    inFlight = true;
    let result;
    try {
      result = await load();
    } catch {
      result = { ok: false };
    }
    inFlight = false;
    if (stopped) return;
    state = result?.ok ? { status: 'ready', data: result.data } : { status: 'error', data: state.data };
    onUpdate(state);
  }
  function tick() {
    if (!visible()) {
      clear();
      return;
    }
    read();
  }
  function resume() {
    clear();
    if (stopped || !visible()) return;
    read();
    timer = setInterval(tick, intervalMs);
  }
  function onVisibility() {
    if (visible()) resume();
    else clear();
  }
  return {
    getState: () => state,
    start() {
      stopped = false;
      doc?.addEventListener?.('visibilitychange', onVisibility);
      resume();
    },
    stop() {
      stopped = true;
      clear();
      doc?.removeEventListener?.('visibilitychange', onVisibility);
    },
  };
}

/** "10:05:12 UTC", the same on every reader's clock; empty when the time is not a date. */
export function formatReadTime(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? `${new Date(t).toISOString().slice(11, 19)} UTC` : '';
}
