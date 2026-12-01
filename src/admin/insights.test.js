// F485: the Insights store: the two reads, the percentage helper, the period controller and the realtime poller.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/userStore.js', () => ({ verifiedLocalIdentity: vi.fn() }));

import { verifiedLocalIdentity } from '../lib/userStore.js';
import {
  GOOGLE_ANALYTICS_URL, INSIGHTS_PERIODS, REALTIME_REFRESH_MS, SEARCH_CONSOLE_URL,
  createInsightsController, createRealtimePoller, formatReadTime, loadInsights, loadRealtime, stepPercent,
} from './insights.js';

const REALTIME = { ok: true, at: '2026-12-01T10:05:12Z', last5: { sessions: 3, users: 1 }, last30: { sessions: 9, users: 2 }, pages: [{ page: '#/home', sessions: 2 }] };
const INSIGHTS = { ok: true, period: '7d', traffic: { views: 5 }, flows: { transitions: [] }, funnel: { rows: [] } };

const reply = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

beforeEach(() => {
  verifiedLocalIdentity.mockReset();
  verifiedLocalIdentity.mockResolvedValue({ token: 'tok-1' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('constants', () => {
  it('match the interface of the spec', () => {
    expect(INSIGHTS_PERIODS).toEqual([{ id: 'today', label: 'Today' }, { id: '7d', label: '7 days' }, { id: '30d', label: '30 days' }]);
    expect(REALTIME_REFRESH_MS).toBe(15000);
    expect(GOOGLE_ANALYTICS_URL).toBe('https://analytics.google.com/analytics/web/');
    expect(SEARCH_CONSOLE_URL).toBe('https://search.google.com/search-console');
  });
});

describe('stepPercent', () => {
  it('gives a dash for a base of zero or an unusable base', () => {
    expect(stepPercent(3, 0)).toBe('—');
    expect(stepPercent(0, 0)).toBe('—');
    expect(stepPercent(1, undefined)).toBe('—');
    expect(stepPercent(1, -4)).toBe('—');
  });
  it('rounds to one decimal and drops a trailing zero', () => {
    expect(stepPercent(1, 8)).toBe('12.5%');
    expect(stepPercent(1, 2)).toBe('50%');
    expect(stepPercent(0, 5)).toBe('0%');
    expect(stepPercent(1, 3)).toBe('33.3%');
  });
});

describe('loadRealtime and loadInsights', () => {
  it('send the verified admin bearer and return the body', async () => {
    const fetchMock = vi.fn(() => reply(REALTIME));
    vi.stubGlobal('fetch', fetchMock);
    expect(await loadRealtime()).toEqual({ ok: true, data: REALTIME });
    expect(verifiedLocalIdentity).toHaveBeenCalledWith({ admin: true });
    expect(fetchMock).toHaveBeenCalledWith('/api/analytics/realtime', { headers: { Authorization: 'Bearer tok-1' } });

    fetchMock.mockImplementation(() => reply(INSIGHTS));
    expect(await loadInsights('30d')).toEqual({ ok: true, data: INSIGHTS });
    expect(fetchMock).toHaveBeenLastCalledWith('/api/analytics/insights?period=30d', { headers: { Authorization: 'Bearer tok-1' } });
  });

  it('return { ok: false } without a verified admin, on an error status, a bad body, an odd shape and a thrown fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    verifiedLocalIdentity.mockResolvedValueOnce(null);
    expect(await loadRealtime()).toEqual({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockImplementationOnce(() => reply({ ok: false, error: 'secret detail' }, 503));
    expect(await loadRealtime()).toEqual({ ok: false });

    fetchMock.mockImplementationOnce(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new Error('not json')) }));
    expect(await loadInsights('7d')).toEqual({ ok: false });

    fetchMock.mockImplementationOnce(() => reply({ ok: true, traffic: {} }));
    expect(await loadInsights('7d')).toEqual({ ok: false });

    fetchMock.mockImplementationOnce(() => reply({ ok: true, last5: {}, last30: {}, pages: 'x' }));
    expect(await loadRealtime()).toEqual({ ok: false });

    fetchMock.mockImplementationOnce(() => Promise.reject(new Error('offline')));
    expect(await loadRealtime()).toEqual({ ok: false });

    verifiedLocalIdentity.mockRejectedValueOnce(new Error('auth down'));
    expect(await loadRealtime()).toEqual({ ok: false });
  });
});

describe('formatReadTime', () => {
  it('shows the time in UTC and nothing for a bad value', () => {
    expect(formatReadTime('2026-12-01T10:05:12Z')).toBe('10:05:12 UTC');
    expect(formatReadTime('nope')).toBe('');
    expect(formatReadTime(undefined)).toBe('');
  });
});

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

describe('createInsightsController', () => {
  it('starts on 7 days, loading, and delivers the answer', async () => {
    const load = vi.fn(() => Promise.resolve({ ok: true, data: INSIGHTS }));
    const seen = [];
    const ctl = createInsightsController({ load, onChange: (s) => seen.push(s) });
    expect(ctl.getState()).toEqual({ period: '7d', status: 'loading', data: null });
    await ctl.select('7d');
    expect(load).toHaveBeenCalledWith('7d');
    expect(ctl.getState()).toEqual({ period: '7d', status: 'ready', data: INSIGHTS });
    expect(seen.map((s) => s.status)).toEqual(['loading', 'ready']);
  });

  it('turns a failure or a throw into the error state and retries the same period', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce({ ok: false })
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ ok: true, data: INSIGHTS });
    const ctl = createInsightsController({ load });
    await ctl.select('30d');
    expect(ctl.getState()).toEqual({ period: '30d', status: 'error', data: null });
    await ctl.retry();
    expect(ctl.getState().status).toBe('error');
    await ctl.retry();
    expect(load).toHaveBeenLastCalledWith('30d');
    expect(ctl.getState().status).toBe('ready');
  });

  it('F485: a slow answer for an earlier period does not overwrite a later choice', async () => {
    const slow = deferred();
    const fast = { ok: true, data: { ...INSIGHTS, period: 'today' } };
    const load = vi.fn((period) => (period === '30d' ? slow.promise : Promise.resolve(fast)));
    const ctl = createInsightsController({ load });
    const first = ctl.select('30d');
    await ctl.select('today');
    expect(ctl.getState()).toEqual({ period: 'today', status: 'ready', data: fast.data });
    slow.resolve({ ok: true, data: { ...INSIGHTS, period: '30d' } });
    await first;
    expect(ctl.getState().period).toBe('today');
    expect(ctl.getState().data.period).toBe('today');
  });

  it('F485: a late failure of an earlier period does not replace a later good answer', async () => {
    const slow = deferred();
    const load = vi.fn((period) => (period === '30d' ? slow.promise : Promise.resolve({ ok: true, data: INSIGHTS })));
    const ctl = createInsightsController({ load });
    const first = ctl.select('30d');
    await ctl.select('7d');
    slow.resolve({ ok: false });
    await first;
    expect(ctl.getState().status).toBe('ready');
  });

  it('delivers nothing after dispose', async () => {
    const slow = deferred();
    const onChange = vi.fn();
    const ctl = createInsightsController({ load: () => slow.promise, onChange });
    const pending = ctl.select('7d');
    onChange.mockClear();
    ctl.dispose();
    slow.resolve({ ok: true, data: INSIGHTS });
    await pending;
    expect(onChange).not.toHaveBeenCalled();
  });
});

function fakeDoc(initial = 'visible') {
  const listeners = new Set();
  return {
    visibilityState: initial,
    addEventListener: vi.fn((name, fn) => { if (name === 'visibilitychange') listeners.add(fn); }),
    removeEventListener: vi.fn((name, fn) => { if (name === 'visibilitychange') listeners.delete(fn); }),
    listenerCount: () => listeners.size,
    set(state, fire = true) {
      this.visibilityState = state;
      if (fire) listeners.forEach((fn) => fn());
    },
  };
}
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('createRealtimePoller', () => {
  beforeEach(() => vi.useFakeTimers());

  it('reads at once, then every 15 seconds while visible', async () => {
    const load = vi.fn(() => Promise.resolve({ ok: true, data: REALTIME }));
    const onUpdate = vi.fn();
    const poller = createRealtimePoller({ load, onUpdate, doc: fakeDoc() });
    poller.start();
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenLastCalledWith({ status: 'ready', data: REALTIME });
    await vi.advanceTimersByTimeAsync(REALTIME_REFRESH_MS);
    expect(load).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(REALTIME_REFRESH_MS * 2);
    expect(load).toHaveBeenCalledTimes(4);
    poller.stop();
  });

  it('F485: stops reading when the document is hidden, and reads again at once on return', async () => {
    const load = vi.fn(() => Promise.resolve({ ok: true, data: REALTIME }));
    const doc = fakeDoc();
    const poller = createRealtimePoller({ load, doc });
    poller.start();
    await flush();
    expect(load).toHaveBeenCalledTimes(1);

    doc.set('hidden');
    await vi.advanceTimersByTimeAsync(REALTIME_REFRESH_MS * 4);
    expect(load).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    doc.set('visible');
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(REALTIME_REFRESH_MS);
    expect(load).toHaveBeenCalledTimes(3);
    poller.stop();
  });

  it('F485: a tick that finds the document hidden does not read, even if no event arrived', async () => {
    const load = vi.fn(() => Promise.resolve({ ok: true, data: REALTIME }));
    const doc = fakeDoc();
    const poller = createRealtimePoller({ load, doc });
    poller.start();
    await flush();
    doc.set('hidden', false);
    await vi.advanceTimersByTimeAsync(REALTIME_REFRESH_MS * 3);
    expect(load).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    poller.stop();
  });

  it('does not read at all when it starts in a hidden document, and reads when it becomes visible', async () => {
    const load = vi.fn(() => Promise.resolve({ ok: true, data: REALTIME }));
    const doc = fakeDoc('hidden');
    const poller = createRealtimePoller({ load, doc });
    poller.start();
    await vi.advanceTimersByTimeAsync(REALTIME_REFRESH_MS * 2);
    expect(load).not.toHaveBeenCalled();
    doc.set('visible');
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    poller.stop();
  });

  it('F485: stop clears the timer and the listener, and a read still in flight is not delivered', async () => {
    const slow = deferred();
    const onUpdate = vi.fn();
    const doc = fakeDoc();
    const poller = createRealtimePoller({ load: () => slow.promise, onUpdate, doc });
    poller.start();
    expect(vi.getTimerCount()).toBe(1);
    expect(doc.listenerCount()).toBe(1);
    poller.stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(doc.listenerCount()).toBe(0);
    slow.resolve({ ok: true, data: REALTIME });
    await flush();
    expect(onUpdate).not.toHaveBeenCalled();
    doc.set('visible');
    await vi.advanceTimersByTimeAsync(REALTIME_REFRESH_MS * 2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not start a second read while one is still in flight', async () => {
    const slow = deferred();
    const load = vi.fn(() => slow.promise);
    const poller = createRealtimePoller({ load, doc: fakeDoc() });
    poller.start();
    await vi.advanceTimersByTimeAsync(REALTIME_REFRESH_MS * 3);
    expect(load).toHaveBeenCalledTimes(1);
    poller.stop();
  });

  it('keeps the last good figures when a later read fails, and recovers', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: REALTIME })
      .mockResolvedValueOnce({ ok: false })
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue({ ok: true, data: { ...REALTIME, at: '2026-12-01T10:06:00Z' } });
    const onUpdate = vi.fn();
    const poller = createRealtimePoller({ load, onUpdate, doc: fakeDoc() });
    poller.start();
    await flush();
    await vi.advanceTimersByTimeAsync(REALTIME_REFRESH_MS);
    expect(onUpdate).toHaveBeenLastCalledWith({ status: 'error', data: REALTIME });
    await vi.advanceTimersByTimeAsync(REALTIME_REFRESH_MS);
    expect(onUpdate).toHaveBeenLastCalledWith({ status: 'error', data: REALTIME });
    await vi.advanceTimersByTimeAsync(REALTIME_REFRESH_MS);
    expect(onUpdate.mock.lastCall[0].status).toBe('ready');
    poller.stop();
  });
});
