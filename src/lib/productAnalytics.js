/**
 * Lightweight product analytics (A-19).
 * Posts to /api/analytics/event; queues in localStorage while the endpoint is
 * unreachable. The session's bearer lets the server record user_id; no email
 * is sent or kept on the device.
 */
import { supabase } from './supabaseClient.js';
import { landingProps } from './pageKey.js';

const QUEUE_KEY = 'niyAnalyticsQueue';
const SESSION_KEY = 'niyAnalyticsSession';

function sessionId() {
  try {
    let id = sessionStorage.getItem(SESSION_KEY);
    if (!id) {
      id = `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem(SESSION_KEY, id);
    }
    return id;
  } catch {
    return `s-${Date.now().toString(36)}`;
  }
}

// Older builds queued the signed-in email with each event; drop it on read.
function withoutEmail(evt) {
  if (!evt || typeof evt !== 'object') return null;
  const { userEmail: _email, ...rest } = evt;
  return rest;
}

function readQueue() {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.map(withoutEmail).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function writeQueue(list) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(list.slice(-200)));
  } catch {
    /* ignore */
  }
}

async function bearer() {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

/** A 4xx other than 408/429 is the event's fault: retrying cannot succeed. */
function rejected(status) {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

// Resolves 'sent' or 'rejected'; throws while the endpoint is unreachable.
// F496: keepalive lets the request outlive the page; only an event that asks for it carries the key. The queue's own
// id (qid) is never sent.
async function postOne(evt, { keepalive = false } = {}) {
  const { qid: _qid, ...body } = withoutEmail(evt);
  const res = await fetch('/api/analytics/event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await bearer()) },
    body: JSON.stringify(body),
    ...(keepalive ? { keepalive: true } : {}),
  });
  if (res.ok) return 'sent';
  if (rejected(res.status)) return 'rejected';
  throw new Error(`HTTP ${res.status}`);
}

// F496: queue ids of events this page is about to retry (a flush leaves them alone) and of events a retry in this
// page has delivered (a flush that read them earlier never writes them back). Only events sent with retryMs have one.
const retrying = new Set();
const delivered = new Set();
let qidCount = 0;
const newQid = () => `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${++qidCount}`;
const ownedHere = (evt) => typeof evt?.qid === 'string' && (retrying.has(evt.qid) || delivered.has(evt.qid));

export async function flushAnalyticsQueue() {
  const q = readQueue();
  if (!q.length) return;
  const remain = [];
  for (const evt of q) {
    if (ownedHere(evt)) {
      if (retrying.has(evt.qid)) remain.push(evt);
      continue;
    }
    try {
      await postOne(evt);
    } catch {
      remain.push(evt);
    }
  }
  writeQueue(remain.filter((evt) => !(typeof evt.qid === 'string' && delivered.has(evt.qid))));
}

// F496: the first send threw: the event is queued at once (a page closed during the wait loses nothing), tried once
// more after retryMs, and its own entry is removed when that try is answered (sent or rejected).
function queueThenRetry(evt, { keepalive, retryMs }) {
  const queued = { ...evt, qid: newQid() };
  retrying.add(queued.qid);
  writeQueue([...readQueue(), queued]);
  return new Promise((resolve) => { setTimeout(resolve, retryMs); })
    .then(() => postOne(queued, { keepalive }))
    .then(() => {
      delivered.add(queued.qid);
      retrying.delete(queued.qid);
      writeQueue(readQueue().filter((e) => e.qid !== queued.qid));
      return flushAnalyticsQueue();
    }, () => {
      retrying.delete(queued.qid);
      // A flush that read the queue before this entry was added may have written it away; put it back once.
      const q = readQueue();
      if (!q.some((e) => e.qid === queued.qid)) writeQueue([...q, queued]);
    });
}

/**
 * @param {string} name  e.g. persona_selected | tour_done | ai_export | desk_open
 * @param {Record<string, unknown>} [props]
 * @param {{ keepalive?: boolean, retryMs?: number }} [options] F496: keepalive on the request; retryMs: when the first
 *   send throws (network failure, 5xx, 408, 429), the event is queued at once and tried once more that long after.
 *   Without options an event is sent exactly as before.
 */
export function trackProductEvent(name, props = {}, { keepalive = false, retryMs = 0 } = {}) {
  const evt = {
    name: String(name || '').slice(0, 120),
    props: props && typeof props === 'object' ? props : {},
    sessionId: sessionId(),
    at: new Date().toISOString(),
  };
  if (!evt.name) return;

  if (retryMs > 0) {
    postOne(evt, { keepalive })
      .then(() => flushAnalyticsQueue(), () => queueThenRetry(evt, { keepalive, retryMs }))
      .catch(() => { /* the queue keeps what was not sent */ });
    return;
  }
  postOne(evt, { keepalive })
    .then(() => flushAnalyticsQueue())
    .catch(() => {
      const q = readQueue();
      q.push(evt);
      writeQueue(q);
    });
}

// F485: page views. The first one of a tab session also carries where the visit came from. The first
// visit of a browser is remembered for 30 days, so a sign-up in another tab (an email link) can be
// credited to the visit that brought the person. Storage can be blocked, so nothing here may throw.
const LANDED_KEY = 'niyAnalyticsLanded';
const FIRST_TOUCH_KEY = 'niyFirstTouch';
const FIRST_TOUCH_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const MAX_FIRST = 64;

/** True once per tab session. When session storage is blocked every view is its own session, so each is a landing. */
function claimLanding() {
  try {
    if (sessionStorage.getItem(LANDED_KEY)) return false;
    sessionStorage.setItem(LANDED_KEY, '1');
  } catch {
    /* blocked: treat as a landing */
  }
  return true;
}

/** The session of the remembered first visit when this landing is a different session, else null. Writes it when absent or stale. */
function firstTouchFor(session) {
  try {
    let stored = null;
    try {
      stored = JSON.parse(localStorage.getItem(FIRST_TOUCH_KEY) || 'null');
    } catch {
      stored = null;
    }
    const usable =
      stored && typeof stored.s === 'string' && stored.s.length > 0 && stored.s.length <= MAX_FIRST &&
      Number.isFinite(stored.at) && stored.at <= Date.now() && Date.now() - stored.at <= FIRST_TOUCH_MAX_AGE_MS;
    if (!usable) {
      localStorage.setItem(FIRST_TOUCH_KEY, JSON.stringify({ s: session, at: Date.now() }));
      return null;
    }
    return stored.s === session ? null : stored.s;
  } catch {
    return null;
  }
}

/** @param {string | null} page a key from pageKey(); null (the admin area) records nothing */
export function trackPageView(page) {
  if (typeof page !== 'string' || !page) return;
  const props = { page };
  try {
    if (claimLanding()) {
      props.landing = true;
      Object.assign(props, landingProps({
        search: typeof location !== 'undefined' ? location.search : '',
        referrer: typeof document !== 'undefined' ? document.referrer : '',
        host: typeof location !== 'undefined' ? location.host : '',
      }));
      const first = firstTouchFor(sessionId());
      if (first) props.first = first;
    }
  } catch {
    /* landing details are best effort */
  }
  trackProductEvent('page_view', props);
}

// Best-effort flush on load (dev server up).
if (typeof window !== 'undefined') {
  setTimeout(() => {
    flushAnalyticsQueue().catch(() => {});
  }, 1500);
}
