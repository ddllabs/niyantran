// Wave-1 follow-ups 1 and 2 (docs/specs/2026-09-28-wave-1-follow-ups.md):
// events carry the session's bearer so the server can record user_id, no
// email leaves or stays on the device, and an event the server rejects is
// dropped instead of retried on every page load.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ token: 'access-token-1' }));
vi.mock('./supabaseClient.js', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: auth.token ? { access_token: auth.token } : null }, error: null }),
    },
  },
}));

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

const QUEUE_KEY = 'niyAnalyticsQueue';
let calls;

function respondWith(status) {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: status < 400 }), { status });
  }));
}

async function load() {
  vi.resetModules();
  return import('./productAnalytics.js');
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const queue = () => JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  sessionStorage.setItem('niyantranUser', JSON.stringify({ email: 'reader@example.test' }));
  auth.token = 'access-token-1';
});
afterEach(() => vi.unstubAllGlobals());

describe('trackProductEvent', () => {
  it('sends the session bearer and no email', async () => {
    respondWith(200);
    const { trackProductEvent } = await load();
    trackProductEvent('desk_open', { tab: 'national' });
    await settle(); await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].headers.Authorization).toBe('Bearer access-token-1');
    expect(calls[0].body).toMatchObject({ name: 'desk_open', props: { tab: 'national' } });
    expect(JSON.stringify(calls[0].body)).not.toContain('reader@example.test');
    expect(calls[0].body).not.toHaveProperty('userEmail');
  });

  it('sends no Authorization header when signed out', async () => {
    auth.token = null;
    respondWith(200);
    const { trackProductEvent } = await load();
    trackProductEvent('desk_open');
    await settle(); await settle();
    expect(calls[0].headers.Authorization).toBeUndefined();
  });

  it('drops an event the server rejects', async () => {
    respondWith(400);
    const { trackProductEvent } = await load();
    trackProductEvent('Bad Name!');
    await settle(); await settle();
    expect(queue()).toEqual([]);
  });

  it('keeps an event when the server is unavailable, without the email', async () => {
    respondWith(503);
    const { trackProductEvent } = await load();
    trackProductEvent('desk_open');
    await settle(); await settle();
    expect(queue()).toHaveLength(1);
    expect(JSON.stringify(queue())).not.toContain('reader@example.test');
  });
});

describe('flushAnalyticsQueue', () => {
  it('strips the email older builds queued, and drops what the server rejects', async () => {
    localStorage.setItem(QUEUE_KEY, JSON.stringify([
      { name: 'desk_open', props: {}, sessionId: 's-1', userEmail: 'reader@example.test', at: '2026-09-27T00:00:00Z' },
    ]));
    respondWith(200);
    const { flushAnalyticsQueue } = await load();
    await flushAnalyticsQueue();
    expect(calls).toHaveLength(1);
    expect(calls[0].body).not.toHaveProperty('userEmail');
    expect(queue()).toEqual([]);

    localStorage.setItem(QUEUE_KEY, JSON.stringify([{ name: 'Bad Name!', props: {}, at: 'x' }]));
    respondWith(400);
    await flushAnalyticsQueue();
    expect(queue()).toEqual([]);

    localStorage.setItem(QUEUE_KEY, JSON.stringify([{ name: 'desk_open', props: {}, at: 'x' }]));
    respondWith(429);
    await flushAnalyticsQueue();
    expect(queue()).toHaveLength(1);
  });
});

// F485: page views carry landing details once per tab session, and a first-touch reference for 30 days.
describe('trackPageView', () => {
  const FIRST_TOUCH = 'niyFirstTouch';
  const DAY = 24 * 3600 * 1000;

  function place({ search = '', host = 'terminal.example', referrer = '' } = {}) {
    vi.stubGlobal('location', { search, host });
    vi.stubGlobal('document', { referrer });
  }
  const sent = () => calls.filter((c) => c.body.name === 'page_view').map((c) => c.body);

  it('sends only the page key on a later page view', async () => {
    respondWith(200);
    place({ search: '?utm_source=ig', referrer: 'https://l.instagram.com/' });
    const { trackPageView } = await load();
    trackPageView('/');
    trackPageView('#/national');
    await settle(); await settle();
    const [first, second] = sent();
    expect(first.props).toMatchObject({ page: '/', landing: true, ref: 'l.instagram.com', utm: { source: 'ig' } });
    expect(second.props).toEqual({ page: '#/national' });
  });

  it('adds the landing once per tab session, even after a reload of the module', async () => {
    respondWith(200);
    place();
    let mod = await load();
    mod.trackPageView('/');
    mod = await load(); // same sessionStorage: the same tab
    mod.trackPageView('/privacy');
    await settle(); await settle();
    expect(sent().map((b) => b.props.landing)).toEqual([true, undefined]);
  });

  it('sends a click-id name and never its value', async () => {
    respondWith(200);
    place({ search: '?fbclid=SECRETVALUE&utm_campaign=Launch' });
    const { trackPageView } = await load();
    trackPageView('/');
    await settle(); await settle();
    expect(sent()[0].props).toMatchObject({ click: 'fbclid', utm: { campaign: 'Launch' } });
    expect(JSON.stringify(calls)).not.toContain('SECRETVALUE');
  });

  it('records the first touch and credits a later session to it', async () => {
    respondWith(200);
    place();
    const { trackPageView } = await load();
    trackPageView('/');
    await settle(); await settle();
    const stored = JSON.parse(localStorage.getItem(FIRST_TOUCH));
    expect(stored.s).toBe(sent()[0].sessionId);
    expect(typeof stored.at).toBe('number');
    expect(sent()[0].props.first).toBeUndefined();

    sessionStorage.clear(); // a new tab: a new session and a new landing
    calls.length = 0;
    const next = await load();
    next.trackPageView('/');
    await settle(); await settle();
    expect(sent()[0].props.landing).toBe(true);
    expect(sent()[0].props.first).toBe(stored.s);
    expect(sent()[0].sessionId).not.toBe(stored.s);
    expect(JSON.parse(localStorage.getItem(FIRST_TOUCH))).toEqual(stored);
  });

  it('starts a new first touch when the old one is over 30 days old or unreadable', async () => {
    place();
    for (const old of [JSON.stringify({ s: 's-old', at: Date.now() - 31 * DAY }), '{not json', JSON.stringify({ s: 'x'.repeat(65), at: Date.now() }), JSON.stringify({ s: 's-future', at: Date.now() + 5 * DAY }), JSON.stringify({ s: 's-nan', at: null }), JSON.stringify({ s: 's-str', at: String(Date.now()) })]) {
      respondWith(200);
      sessionStorage.clear();
      localStorage.setItem(FIRST_TOUCH, old);
      const { trackPageView } = await load();
      trackPageView('/');
      await settle(); await settle();
      const last = sent().at(-1);
      expect(last.props.first).toBeUndefined();
      expect(JSON.parse(localStorage.getItem(FIRST_TOUCH)).s).toBe(last.sessionId);
    }
  });

  it('keeps a first touch younger than 30 days', async () => {
    respondWith(200);
    place();
    localStorage.setItem(FIRST_TOUCH, JSON.stringify({ s: 's-old', at: Date.now() - 29 * DAY }));
    const { trackPageView } = await load();
    trackPageView('/');
    await settle(); await settle();
    expect(sent()[0].props.first).toBe('s-old');
  });

  it('never throws when storage is blocked, and still sends', async () => {
    respondWith(200);
    place();
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => {} };
    vi.stubGlobal('localStorage', blocked);
    vi.stubGlobal('sessionStorage', blocked);
    const { trackPageView } = await load();
    expect(() => trackPageView('/')).not.toThrow();
    await settle(); await settle();
    expect(sent()).toHaveLength(1);
    expect(sent()[0].props.page).toBe('/');
  });

  it('sends nothing for a missing key (the admin area)', async () => {
    respondWith(200);
    place();
    const { trackPageView } = await load();
    trackPageView(null);
    trackPageView(undefined);
    await settle(); await settle();
    expect(calls).toHaveLength(0);
  });
});

// F496: the fact-check capture event asks for a keepalive request (so a page that navigates away does not cut it off)
// and one retry 2 s after a failure, before falling back to the queue. Every other event is sent exactly as before.
describe('trackProductEvent options (F496)', () => {
  function failing(times) {
    calls = [];
    let left = times;
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      if (left > 0) { left -= 1; throw new TypeError('Load failed'); }
      return new Response('{"ok":true}', { status: 200 });
    }));
  }
  afterEach(() => vi.useRealTimers());

  it('an event without options: no keepalive key, no retry, queued after one failure', async () => {
    vi.useFakeTimers();
    failing(1);
    const { trackProductEvent } = await load();
    trackProductEvent('desk_open', { tab: 'national' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0].init).sort()).toEqual(['body', 'headers', 'method']);
    expect(queue().map((e) => e.name)).toEqual(['desk_open']);
  });

  it('keepalive: the request carries keepalive: true', async () => {
    respondWith(200);
    const { trackProductEvent } = await load();
    trackProductEvent('factcheck_capture', { outcome: 'ok' }, { keepalive: true });
    await settle(); await settle();
    expect(calls).toHaveLength(1);
    expect(globalThis.fetch.mock.calls[0][1].keepalive).toBe(true);
  });

  it('retryMs: a thrown send is tried once more after that wait, and nothing is queued when it succeeds', async () => {
    vi.useFakeTimers();
    failing(1);
    const { trackProductEvent } = await load();
    trackProductEvent('factcheck_capture', { outcome: 'silent' }, { keepalive: true, retryMs: 2000 });
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    expect(calls[1].body).toEqual(calls[0].body);
    expect(queue()).toEqual([]);
  });

  it('retryMs: two failures put the event in the queue, once', async () => {
    vi.useFakeTimers();
    failing(2);
    const { trackProductEvent } = await load();
    trackProductEvent('factcheck_capture', { outcome: 'silent' }, { retryMs: 2000 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(2);
    expect(queue().map((e) => e.name)).toEqual(['factcheck_capture']);
  });

  it('a rejected event is not retried', async () => {
    vi.useFakeTimers();
    respondWith(400);
    const { trackProductEvent } = await load();
    trackProductEvent('factcheck_capture', {}, { retryMs: 2000 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(1);
    expect(queue()).toEqual([]);
  });
});

// F496 review: with retryMs the event is queued as soon as the first send throws, so a page closed during the wait
// loses nothing; the retry removes exactly that entry when it succeeds; a flush in the same page never sends it twice.
describe('trackProductEvent retry: queued first (F496)', () => {
  // fail: how many sends throw first; gate(body): a promise the response waits for, or null.
  function server({ fail = 0, gate = () => null } = {}) {
    calls = [];
    let left = fail;
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, init, body });
      const g = gate(body);
      if (g) await g;
      if (left > 0) { left -= 1; throw new TypeError('Load failed'); }
      return new Response('{"ok":true}', { status: 200 });
    }));
  }
  const names = () => queue().map((e) => e.props?.tag ?? e.name);
  afterEach(() => vi.useRealTimers());

  it('the event is in the queue during the wait, and gone after a successful retry', async () => {
    vi.useFakeTimers();
    server({ fail: 1 });
    const { trackProductEvent } = await load();
    trackProductEvent('factcheck_capture', { tag: 'mine' }, { retryMs: 2000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(names()).toEqual(['mine']); // a page closed now keeps it for the next load
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(2);
    expect(queue()).toEqual([]);
    expect(calls.every((c) => !('qid' in c.body))).toBe(true); // the queue's own id is never sent
  });

  it('removes exactly its own entry, whatever else is queued before or after it', async () => {
    vi.useFakeTimers();
    localStorage.setItem(QUEUE_KEY, JSON.stringify([{ name: 'older', props: { tag: 'older' }, at: 'x' }]));
    server({ fail: 2 }); // the capture event's first send, then the plain event's only send
    const { trackProductEvent } = await load();
    trackProductEvent('factcheck_capture', { tag: 'mine' }, { retryMs: 2000 });
    await vi.advanceTimersByTimeAsync(0);
    trackProductEvent('desk_open', { tag: 'later' }); // fails: queued after mine, the old way
    await vi.advanceTimersByTimeAsync(100);
    expect(names()).toEqual(['older', 'mine', 'later']);
    const retried = vi.fn(async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return new Response('{}', { status: 200 }); });
    vi.stubGlobal('fetch', vi.fn(async (url, init) => (JSON.parse(init.body).props?.tag === 'mine' ? retried(url, init) : Promise.reject(new TypeError('offline')))));
    await vi.advanceTimersByTimeAsync(2000);
    expect(retried).toHaveBeenCalledTimes(1);
    expect(names()).toEqual(['older', 'later']);
  });

  it('a flush during the wait does not send it; the retry sends it once', async () => {
    vi.useFakeTimers();
    server({ fail: 1 });
    const { trackProductEvent, flushAnalyticsQueue } = await load();
    trackProductEvent('factcheck_capture', { tag: 'mine' }, { retryMs: 2000 });
    await vi.advanceTimersByTimeAsync(500);
    await flushAnalyticsQueue(); // another event succeeded meanwhile
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls.filter((c) => c.body.props?.tag === 'mine')).toHaveLength(2); // the failed first send and the retry
    expect(queue()).toEqual([]);
  });

  it('a flush that read the queue before the retry succeeded does not write the entry back', async () => {
    vi.useFakeTimers();
    let release;
    const slow = new Promise((r) => { release = r; });
    let laterSends = 0; // only the first send of 'later' is slow
    server({ fail: 1, gate: (b) => (b.props?.tag === 'later' && laterSends++ === 0 ? slow : null) });
    const { trackProductEvent, flushAnalyticsQueue } = await load();
    trackProductEvent('factcheck_capture', { tag: 'mine' }, { retryMs: 2000 });
    await vi.advanceTimersByTimeAsync(500);
    localStorage.setItem(QUEUE_KEY, JSON.stringify([...queue(), { name: 'later', props: { tag: 'later' }, at: 'x' }]));
    const flushing = flushAnalyticsQueue(); // reads [mine, later]: keeps mine (being retried), waits on later
    await vi.advanceTimersByTimeAsync(2000); // the retry succeeds, removes mine, and its own flush sends later
    expect(queue()).toEqual([]);
    release();
    await flushing;
    await vi.advanceTimersByTimeAsync(0);
    expect(queue()).toEqual([]); // mine was not written back, so no second send on the next flush
    expect(calls.filter((c) => c.body.props?.tag === 'mine')).toHaveLength(2);
  });

  it('a failed retry leaves it queued once, for the next flush', async () => {
    vi.useFakeTimers();
    server({ fail: 2 });
    const { trackProductEvent } = await load();
    trackProductEvent('factcheck_capture', { tag: 'mine' }, { retryMs: 2000 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(names()).toEqual(['mine']);
  });
});
