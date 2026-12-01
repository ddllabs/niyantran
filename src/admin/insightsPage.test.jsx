// F485: the Insights page. The view is checked as markup and as an element tree (clicks are made by calling the handlers of
// the buttons found in it); the component is checked with a small hook harness so its effects, timers and cleanup really run
// against fake timers, a fake document and a mocked fetch.
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ slots: [], i: 0, pending: [], applied: new Map() }));
vi.mock('react', async (original) => ({
  ...(await original()),
  useState(initial) {
    const i = h.i++;
    if (!(i in h.slots)) h.slots[i] = typeof initial === 'function' ? initial() : initial;
    return [h.slots[i], (v) => { h.slots[i] = typeof v === 'function' ? v(h.slots[i]) : v; }];
  },
  useRef(initial) {
    const i = h.i++;
    if (!(i in h.slots)) h.slots[i] = { current: initial };
    return h.slots[i];
  },
  useEffect(fn, deps) {
    h.pending.push({ i: h.i++, fn, deps });
  },
}));
vi.mock('../lib/userStore.js', () => ({ verifiedLocalIdentity: vi.fn() }));

import { verifiedLocalIdentity } from '../lib/userStore.js';
import { EMPTY, InsightsPage, InsightsView, LOAD_ERROR } from './InsightsPage.jsx';

const REALTIME = { ok: true, at: '2026-12-01T10:05:12Z', last5: { sessions: 3, users: 1 }, last30: { sessions: 9, users: 2 }, pages: [{ page: '#/home', sessions: 2 }, { page: '/pricing', sessions: 1 }] };
const INSIGHTS = {
  ok: true,
  period: '7d',
  traffic: {
    views: 120, sessions: 40, users: 6,
    days: [{ day: '2026-11-30', views: 100, sessions: 30 }, { day: '2026-12-01', views: 20, sessions: 10 }],
    top_pages: [{ page: '#/home', views: 80, sessions: 30 }],
    top_landings: [{ page: '/', sessions: 25 }],
  },
  flows: { transitions: [{ from: '/', to: '#/home', n: 14 }], exits: [{ page: '#/livetv', n: 5 }] },
  funnel: {
    rows: [
      { source: 'meta', campaign: 'launch', sessions: 20, signups: 5, asked: 2, factchecked: 3, paid: 1 },
      { source: '(direct)', campaign: '(none)', sessions: 0, signups: 0, asked: 0, factchecked: 0, paid: 0 },
    ],
    totals: { sessions: 20, signups: 5, asked: 2, factchecked: 3, paid: 1 },
    truncated: false,
  },
};
const EMPTY_INSIGHTS = { ok: true, period: 'today', traffic: { views: 0, sessions: 0, users: 0, days: [], top_pages: [], top_landings: [] }, flows: { transitions: [], exits: [] }, funnel: { rows: [], totals: { sessions: 0, signups: 0, asked: 0, paid: 0 }, truncated: false } };

const noop = () => {};
const view = (over = {}) => ({
  tab: 'platform', onTab: noop, onPeriod: noop, onRetry: noop,
  insights: { period: '7d', status: 'ready', data: INSIGHTS },
  realtime: { status: 'ready', data: REALTIME },
  ...over,
});
const markup = (over) => renderToStaticMarkup(createElement(InsightsView, view(over)));

// Expand function components so buttons inside them can be found in the tree.
function expand(node) {
  if (node == null || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(expand);
  if (typeof node.type === 'function') return expand(node.type(node.props));
  const children = node.props?.children;
  return children === undefined ? node : { ...node, props: { ...node.props, children: expand(children) } };
}
function nodes(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach((n) => nodes(n, predicate, out)); return out; }
  if (predicate(node)) out.push(node);
  nodes(node.props?.children, predicate, out);
  return out;
}
const text = (node) => (node == null || typeof node === 'boolean' ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node === 'object' ? text(node.props?.children) : String(node));
const button = (tree, label) => nodes(tree, (n) => n.type === 'button' && text(n).trim() === label)[0];
const plain = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

describe('view: sub-tabs and periods', () => {
  it('shows Platform by default with the three sub-tab buttons and the period switch, 7 days pressed', () => {
    const tree = expand(InsightsView(view()));
    expect(button(tree, 'Platform').props['aria-pressed']).toBe(true);
    expect(button(tree, 'Google Analytics').props['aria-pressed']).toBe(false);
    expect(button(tree, 'Search').props['aria-pressed']).toBe(false);
    expect(button(tree, '7 days').props['aria-pressed']).toBe(true);
    expect(button(tree, 'Today').props['aria-pressed']).toBe(false);
    expect(button(tree, '30 days').props['aria-pressed']).toBe(false);
    expect(nodes(tree, (n) => n.type === 'h1').map(text)).toEqual(['Insights']);
  });

  it('calls the handlers with the chosen sub-tab and period', () => {
    const onTab = vi.fn();
    const onPeriod = vi.fn();
    const tree = expand(InsightsView(view({ onTab, onPeriod })));
    button(tree, 'Search').props.onClick();
    button(tree, 'Today').props.onClick();
    button(tree, '30 days').props.onClick();
    expect(onTab).toHaveBeenCalledWith('search');
    expect(onPeriod.mock.calls).toEqual([['today'], ['30d']]);
  });

  it('adds the Insights entry after Overview in the admin navigation and renders the page for it', () => {
    const src = readFileSync(new URL('./AdminApp.jsx', import.meta.url), 'utf8');
    expect(src).toMatch(/\{ id: 'overview', label: 'Overview' \},\s*\{ id: 'insights', label: 'Insights' \}/);
    expect(src).toContain("view === 'insights' && <InsightsPage />");
  });
});

describe('view: states', () => {
  it('shows Loading… while the period loads', () => {
    const html = markup({ insights: { period: '7d', status: 'loading', data: null } });
    expect(plain(html)).toContain('Loading…');
    expect(html).not.toContain('<table');
  });

  it('shows the empty sentence when there are no page views', () => {
    const html = markup({ insights: { period: 'today', status: 'ready', data: EMPTY_INSIGHTS } });
    expect(plain(html)).toContain(EMPTY);
    expect(EMPTY).toBe('No page views in this period yet.');
    expect(html).not.toContain('Views by day');
  });

  it('shows one fixed sentence and Try again on failure, never server text', () => {
    const onRetry = vi.fn();
    const tree = expand(InsightsView(view({ insights: { period: '7d', status: 'error', data: null }, onRetry })));
    expect(LOAD_ERROR).toBe('The figures could not be loaded.');
    expect(text(tree)).toContain(LOAD_ERROR);
    button(tree, 'Try again').props.onClick();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('a failed realtime read does not blank the rest of the page', () => {
    const html = markup({ realtime: { status: 'error', data: null } });
    expect(plain(html)).toContain('The live figures could not be read.');
    expect(plain(html)).toContain('Top pages');
    expect(plain(html)).toContain('Sign-up funnel by campaign');
    const kept = plain(markup({ realtime: { status: 'error', data: REALTIME } }));
    expect(kept).toContain('3 visitors in the last 5 minutes');
    expect(kept).toContain('Showing the last reading.');
  });
});

describe('view: figures', () => {
  it('shows the realtime strip with the read time and the pages open now', () => {
    const t = plain(markup());
    expect(t).toContain('3 visitors in the last 5 minutes, 1 signed in · 9 in the last 30 minutes');
    expect(t).toContain('Read at 10:05:12 UTC.');
    expect(t).toContain('#/home');
    expect(plain(markup({ realtime: { status: 'ready', data: { ...REALTIME, last5: { sessions: 1, users: 0 } } } }))).toContain('1 visitor in the last 5 minutes, 0 signed in');
  });

  it('draws views by day as bars scaled to the busiest day', () => {
    const html = markup();
    expect(html).toContain('2026-11-30');
    expect(html).toContain('width:100%');
    expect(html).toContain('width:20%');
    expect(html.match(/class="adm-bar"/g)).toHaveLength(2);
  });

  it('lists top pages, landing pages, transitions as "from → to", and exits', () => {
    const t = plain(markup());
    expect(t).toContain('Top pages');
    expect(t).toContain('Top landing pages');
    expect(t).toContain('/ → #/home');
    expect(t).toContain('#/livetv');
    expect(t).toMatch(/Exits/);
  });

  it('shows the funnel with percentages, a dash for a zero base and a totals row', () => {
    const tree = expand(InsightsView(view()));
    const rows = nodes(tree, (n) => n.type === 'tr').map((r) => nodes(r, (c) => c.type === 'th' || c.type === 'td').map(text));
    const meta = rows.find((r) => r[0] === 'meta');
    expect(meta).toEqual(['meta', 'launch', '20', '5 25%', '2 40%', '3 60%', '1 20%']);
    const zero = rows.find((r) => r[0] === '(direct)');
    expect(zero).toEqual(['(direct)', '(none)', '0', '0 —', '0 —', '0 —', '0 —']);
    const total = rows.find((r) => r[0] === 'Total');
    expect(total).toEqual(['Total', '', '20', '5 25%', '2 40%', '3 60%', '1 20%']);
    const funnelTable = nodes(tree, (n) => n.type === 'table' && n.props['aria-label'] === 'Sign-up funnel by source and campaign')[0];
    const heads = nodes(funnelTable, (n) => n.type === 'th' && n.props.scope === 'col').map(text);
    expect(heads).toEqual(['Source', 'Campaign', 'Sessions', 'Sign-ups', 'Asked', 'Fact-checked', 'Paid']);
    expect(plain(markup())).toContain('asked, fact-checked and paid of sign-ups');
  });

  it('F489: an answer without factchecked (the old shape) shows a single dash in that column, never 0, NaN or a crash', () => {
    const drop = ({ factchecked: _f, ...rest }) => rest;
    const old = { ...INSIGHTS, funnel: { ...INSIGHTS.funnel, rows: INSIGHTS.funnel.rows.map(drop), totals: drop(INSIGHTS.funnel.totals) } };
    const html = markup({ insights: { period: '7d', status: 'ready', data: old } });
    expect(html).not.toContain('NaN');
    const tree = expand(InsightsView(view({ insights: { period: '7d', status: 'ready', data: old } })));
    const rows = nodes(tree, (n) => n.type === 'tr').map((r) => nodes(r, (c) => c.type === 'th' || c.type === 'td').map(text));
    expect(rows.find((r) => r[0] === 'meta')).toEqual(['meta', 'launch', '20', '5 25%', '2 40%', '—', '1 20%']);
    expect(rows.find((r) => r[0] === 'Total')).toEqual(['Total', '', '20', '5 25%', '2 40%', '—', '1 20%']);
    const nulled = { ...INSIGHTS, funnel: { ...INSIGHTS.funnel, rows: [{ ...INSIGHTS.funnel.rows[0], factchecked: null }], totals: { ...INSIGHTS.funnel.totals, factchecked: 'x' } } };
    const rows2 = nodes(expand(InsightsView(view({ insights: { period: '7d', status: 'ready', data: nulled } }))), (n) => n.type === 'tr')
      .map((r) => nodes(r, (c) => c.type === 'th' || c.type === 'td').map(text));
    expect(rows2.find((r) => r[0] === 'meta')[5]).toBe('—');
    expect(rows2.find((r) => r[0] === 'Total')[5]).toBe('—');
  });

  it('notes a truncated funnel and says nothing otherwise', () => {
    const cut = { ...INSIGHTS, funnel: { ...INSIGHTS.funnel, truncated: true } };
    expect(plain(markup({ insights: { period: '7d', status: 'ready', data: cut } }))).toContain('Only the first 50 rows are shown');
    expect(plain(markup())).not.toContain('Only the first 50 rows');
  });

  it('keeps tables inside a scrolling wrapper', () => {
    const html = markup();
    expect((html.match(/<table/g) || []).length).toBe((html.match(/class="adm-table-wrap adm-ins-wrap"/g) || []).length);
  });

  it('renders page keys, sources and campaigns as text only, never as markup or a link', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const data = {
      ...INSIGHTS,
      traffic: { ...INSIGHTS.traffic, top_pages: [{ page: evil, views: 1, sessions: 1 }] },
      flows: { transitions: [{ from: 'javascript:alert(1)', to: evil, n: 1 }], exits: [] },
      funnel: { rows: [{ source: evil, campaign: 'javascript:alert(2)', sessions: 1, signups: 0, asked: 0, paid: 0 }], totals: { sessions: 1, signups: 0, asked: 0, paid: 0 }, truncated: false },
    };
    const html = markup({ insights: { period: '7d', status: 'ready', data }, realtime: { status: 'ready', data: { ...REALTIME, pages: [{ page: evil, sessions: 1 }] } } });
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toMatch(/<a[\s>]/);
    expect(html).not.toContain('href=');
  });
});

describe('view: Google Analytics and Search', () => {
  it.each([
    ['analytics', 'https://analytics.google.com/analytics/web/'],
    ['search', 'https://search.google.com/search-console'],
  ])('%s says it is not connected, shows no numbers and links out in a new tab', (tab, href) => {
    const html = markup({ tab });
    const t = plain(html);
    expect(t).toContain('Not connected yet.');
    expect(t).toContain('Figures appear here once the developer adds a Google service account with read access to the Analytics property (Search Console for Search).');
    expect(html).not.toContain('<table');
    expect(html).not.toContain('adm-bar');
    expect(t.replace(/&#?\w+;/g, '')).not.toMatch(/\d/);
    const link = html.match(/<a [^>]*>/)[0];
    expect(link).toContain(`href="${href}"`);
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(t).not.toContain('visitors in the last');
  });
});

// ---- the component, with its effects run ----

function fakeDoc(state = 'visible') {
  const listeners = new Set();
  return {
    visibilityState: state,
    addEventListener: (n, fn) => { if (n === 'visibilitychange') listeners.add(fn); },
    removeEventListener: (n, fn) => { if (n === 'visibilitychange') listeners.delete(fn); },
    listenerCount: () => listeners.size,
    set(s) { this.visibilityState = s; [...listeners].forEach((fn) => fn()); },
  };
}

// One render with the effects committed the way React would: an effect runs when it is new or its deps changed, after the
// previous run's cleanup.
function render() {
  h.i = 0;
  h.pending = [];
  const element = InsightsPage();
  for (const { i, fn, deps } of h.pending) {
    const prev = h.applied.get(i);
    const same = prev && deps && prev.deps && deps.length === prev.deps.length && deps.every((d, k) => Object.is(d, prev.deps[k]));
    if (same) continue;
    prev?.cleanup?.();
    h.applied.set(i, { deps, cleanup: fn() });
  }
  return element;
}
const unmount = () => { for (const { cleanup } of h.applied.values()) cleanup?.(); h.applied.clear(); };
const reply = (body) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });

let doc;
let fetchMock;
const callsTo = (fragment) => fetchMock.mock.calls.filter(([url]) => url.includes(fragment)).length;
const flush = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  h.slots = [];
  h.applied = new Map();
  doc = fakeDoc();
  vi.stubGlobal('document', doc);
  verifiedLocalIdentity.mockReset();
  verifiedLocalIdentity.mockResolvedValue({ token: 'tok' });
  fetchMock = vi.fn((url) => reply(url.includes('realtime') ? REALTIME : { ...INSIGHTS, period: new URL(url, 'http://x').searchParams.get('period') }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('component: loading and periods', () => {
  it('reads the realtime figures and the 7-day period at once, then shows them', async () => {
    render();
    await flush();
    expect(callsTo('/api/analytics/realtime')).toBe(1);
    expect(fetchMock.mock.calls.map(([u]) => u)).toContain('/api/analytics/insights?period=7d');
    const html = renderToStaticMarkup(render());
    expect(plain(html)).toContain('3 visitors in the last 5 minutes');
    expect(plain(html)).toContain('Sign-up funnel by campaign');
  });

  it('F485: a slow answer for an earlier period does not overwrite a later choice', async () => {
    let releaseSlow;
    fetchMock.mockImplementation((url) => {
      if (url.includes('realtime')) return reply(REALTIME);
      const period = new URL(url, 'http://x').searchParams.get('period');
      if (period === '30d') return new Promise((r) => { releaseSlow = () => r({ ok: true, status: 200, json: () => Promise.resolve({ ...INSIGHTS, period: '30d', traffic: { ...INSIGHTS.traffic, views: 3000 } }) }); });
      return reply({ ...INSIGHTS, period });
    });
    render();
    await flush();
    const tree = () => expand(InsightsView(render().props));
    button(tree(), '30 days').props.onClick();
    await flush();
    button(tree(), 'Today').props.onClick();
    await flush();
    releaseSlow();
    await flush();
    const after = tree();
    expect(button(after, 'Today').props['aria-pressed']).toBe(true);
    expect(text(after)).toContain('120');
    expect(text(after)).not.toContain('3,000');
  });

  it('Try again reads the same period again', async () => {
    fetchMock.mockImplementation((url) => (url.includes('realtime') ? reply(REALTIME) : Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve({ ok: false, error: 'Analytics storage unavailable' }) })));
    render();
    await flush();
    const failed = renderToStaticMarkup(render());
    expect(plain(failed)).toContain(LOAD_ERROR);
    expect(failed).not.toContain('Analytics storage unavailable');
    fetchMock.mockImplementation((url) => (url.includes('realtime') ? reply(REALTIME) : reply(INSIGHTS)));
    button(expand(InsightsView(render().props)), 'Try again').props.onClick();
    await flush();
    expect(plain(renderToStaticMarkup(render()))).toContain('Sign-up funnel by campaign');
    expect(callsTo('period=7d')).toBe(2);
  });
});

describe('component: the realtime refresh', () => {
  it('refreshes every 15 seconds while visible', async () => {
    render();
    await flush();
    await flush(15000);
    await flush(15000);
    expect(callsTo('/api/analytics/realtime')).toBe(3);
  });

  it('F485: stops refreshing while the document is hidden and reads again at once on return', async () => {
    render();
    await flush();
    doc.set('hidden');
    await flush(60000);
    expect(callsTo('/api/analytics/realtime')).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    doc.set('visible');
    await flush();
    expect(callsTo('/api/analytics/realtime')).toBe(2);
  });

  it('F485: leaving the Platform sub-tab stops the refresh; coming back reads at once', async () => {
    render();
    await flush();
    const first = render();
    first.props.onTab('search');
    render();
    expect(vi.getTimerCount()).toBe(0);
    expect(doc.listenerCount()).toBe(0);
    await flush(60000);
    expect(callsTo('/api/analytics/realtime')).toBe(1);
    render().props.onTab('platform');
    render();
    await flush();
    expect(callsTo('/api/analytics/realtime')).toBe(2);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('F485: unmounting leaves no timer and no listener, and later answers are ignored', async () => {
    render();
    await flush();
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(doc.listenerCount()).toBe(0);
    await flush(60000);
    expect(callsTo('/api/analytics/realtime')).toBe(1);
  });

  it('a failing realtime read leaves the period figures on screen', async () => {
    fetchMock.mockImplementation((url) => (url.includes('realtime') ? Promise.reject(new Error('offline')) : reply(INSIGHTS)));
    render();
    await flush();
    const t = plain(renderToStaticMarkup(render()));
    expect(t).toContain('The live figures could not be read.');
    expect(t).toContain('Sign-up funnel by campaign');
  });
});
