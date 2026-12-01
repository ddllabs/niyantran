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

const NOT_CONNECTED = { ok: true, connected: false, reason: 'no service account' };
const GOOGLE = {
  ok: true, connected: true, period: '7d', from: '2026-11-24', to: '2026-11-30',
  totals: { users: 40, new_users: 25, sessions: 55, views: 130, key_events: 7 },
  days: [{ day: '2026-11-29', users: 10, sessions: 12, views: 100 }, { day: '2026-11-30', users: 5, sessions: 6, views: 25 }],
  channels: [{ channel: 'Organic Search', sessions: 30, users: 20, key_events: 3 }],
  sources: [{ source: 'google', medium: 'organic', campaign: '(not set)', sessions: 30, users: 20, key_events: 3 }],
  pages: [{ path: '/pricing', title: 'Pricing | Niyantran', views: 60, users: 22 }],
  devices: [{ device: 'mobile', sessions: 30, users: 20 }, { device: 'desktop', sessions: 10, users: 8 }, { device: 'tablet', sessions: 10, users: 4 }],
  countries: [{ country: 'India', users: 33 }],
  events: [{ name: 'page_view', count: 130 }],
  realtime: { users_30m: 4 },
};
const EMPTY_GOOGLE = { ...GOOGLE, totals: { users: 0, new_users: 0, sessions: 0, views: 0, key_events: 0 }, days: [], channels: [], sources: [], pages: [], devices: [], countries: [], events: [], realtime: { users_30m: 0 } };
const SEARCH = {
  ok: true, connected: true, period: '28d', from: '2026-11-01', to: '2026-11-28',
  totals: { clicks: 12, impressions: 480, ctr: 0.025, position: 8.46 },
  days: [{ day: '2026-11-27', clicks: 8, impressions: 300 }, { day: '2026-11-28', clicks: 4, impressions: 180 }],
  queries: [{ query: 'niyantran terminal', clicks: 9, impressions: 100, ctr: 0.09, position: 1.234 }, { query: 'unseen', clicks: 0, impressions: 0, ctr: 0, position: 0 }],
  pages: [{ page: 'https://example.test/pricing', clicks: 5, impressions: 50, ctr: 0.1, position: 3 }],
  countries: [{ country: 'ind', clicks: 10, impressions: 400 }],
  devices: [{ device: 'MOBILE', clicks: 9, impressions: 300 }],
};
const EMPTY_SEARCH = { ...SEARCH, totals: { clicks: 0, impressions: 0, ctr: 0, position: 0 }, days: [], queries: [], pages: [], countries: [], devices: [] };
const ready = (period, data) => ({ period, status: 'ready', data });

describe('view: Google Analytics and Search, not connected', () => {
  it.each([
    ['analytics', 'google', '7d', 'https://analytics.google.com/analytics/web/'],
    ['search', 'search', '28d', 'https://search.google.com/search-console'],
  ])('%s says it is not connected, shows no numbers and links out in a new tab', (tab, key, period, href) => {
    const html = markup({ tab, [key]: ready(period, NOT_CONNECTED) });
    const t = plain(html);
    expect(t).toContain('Not connected yet.');
    expect(t).toContain('Figures appear here once the developer adds a Google service account with read access to the Analytics property (Search Console for Search).');
    expect(html).not.toContain('<table');
    expect(html).not.toContain('adm-bar');
    expect(t.replace(/&#?\w+;/g, '')).not.toMatch(/\d/);
    expect(html).not.toContain('Period');
    const link = html.match(/<a [^>]*>/)[0];
    expect(link).toContain(`href="${href}"`);
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
  });
});

describe('view: Google Analytics', () => {
  const g = (data = GOOGLE, period = '7d') => ({ tab: 'analytics', google: ready(period, data) });

  it('shows Loading… and the period switch while loading, with 7 days pressed', () => {
    const html = markup({ tab: 'analytics' });
    expect(plain(html)).toContain('Loading…');
    expect(html).not.toContain('<table');
    const tree = expand(InsightsView(view({ tab: 'analytics' })));
    expect(button(tree, '7 days').props['aria-pressed']).toBe(true);
  });

  it('shows one fixed sentence and Try again on failure, never server text', () => {
    const onGoogleRetry = vi.fn();
    const failed = { period: '7d', status: 'error', data: null };
    expect(plain(markup({ tab: 'analytics', google: failed }))).toContain(LOAD_ERROR);
    button(expand(InsightsView(view({ tab: 'analytics', google: failed, onGoogleRetry }))), 'Try again').props.onClick();
    expect(onGoogleRetry).toHaveBeenCalledTimes(1);
  });

  it('shows the empty sentence when every total and list is empty', () => {
    const html = markup(g(EMPTY_GOOGLE));
    expect(plain(html)).toContain('No data from Google for this period yet.');
    expect(html).not.toContain('<table');
    expect(html).toContain('Open in Google Analytics');
  });

  it('shows the KPIs, the users of the last 30 minutes, and bars for views by day', () => {
    const html = markup(g());
    const t = plain(html);
    for (const [label, n] of [['Users', '40'], ['New users', '25'], ['Sessions', '55'], ['Page views', '130'], ['Key events', '7']]) {
      expect(t).toContain(`${label} ${n}`);
    }
    expect(t).toContain('4 users in the last 30 minutes');
    expect(html).toContain('width:100%');
    expect(html).toContain('width:25%');
    expect(t).toContain('2026-11-24 – 2026-11-30');
  });

  it('says 1 user, not 1 users', () => {
    expect(plain(markup(g({ ...GOOGLE, realtime: { users_30m: 1 } })))).toContain('1 user in the last 30 minutes');
  });

  it('lists channels, sources with medium and campaign, pages with path and title, countries and events', () => {
    const t = plain(markup(g()));
    expect(t).toContain('Organic Search 30 20 3');
    expect(t).toContain('google organic (not set) 30 20 3');
    expect(t).toContain('/pricing Pricing | Niyantran 60 22');
    expect(t).toContain('India 33');
    expect(t).toContain('page_view 130');
  });

  it('shows each device with its share of sessions', () => {
    const t = plain(markup(g()));
    expect(t).toContain('mobile 30 60% 20');
    expect(t).toContain('desktop 10 20% 8');
    expect(t).toContain('tablet 10 20% 4');
  });

  it('shows a dash for the share when no device has sessions', () => {
    const t = plain(markup(g({ ...GOOGLE, devices: [{ device: 'mobile', sessions: 0, users: 2 }] })));
    expect(t).toContain('mobile 0 — 2');
  });

  it('renders odd numbers as 0 and tolerates missing lists', () => {
    const t = plain(markup(g({ ok: true, connected: true, totals: { users: 'x', sessions: null, views: 3 }, pages: [{ path: '/a', views: undefined, users: NaN }] })));
    expect(t).toContain('Users 0');
    expect(t).toContain('/a 0 0');
    expect(t).not.toContain('NaN');
    expect(t).not.toContain('undefined');
  });

  it('has the period switch with Today, 7 days, 30 days and hands the choice on', () => {
    const onGooglePeriod = vi.fn();
    const tree = expand(InsightsView(view({ ...g(), onGooglePeriod })));
    button(tree, 'Today').props.onClick();
    button(tree, '30 days').props.onClick();
    expect(onGooglePeriod.mock.calls).toEqual([['today'], ['30d']]);
  });

  it('links out to Google Analytics in a new tab and keeps tables in a scrolling wrapper', () => {
    const html = markup(g());
    const link = html.match(/<a [^>]*>/)[0];
    expect(link).toContain('href="https://analytics.google.com/analytics/web/"');
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(html.match(/<table/g).length).toBe(html.match(/class="adm-table-wrap adm-ins-wrap"/g).length);
  });

  it('F490: hostile strings appear only as text, never as markup or a link address', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const html = markup(g({
      ...GOOGLE,
      pages: [{ path: 'javascript:alert(1)', title: evil, views: 1, users: 1 }],
      sources: [{ source: evil, medium: evil, campaign: evil, sessions: 1, users: 1, key_events: 0 }],
      countries: [{ country: evil, users: 1 }],
      events: [{ name: evil, count: 1 }],
    }));
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('javascript:alert(1)');
    expect(html).not.toMatch(/href="javascript/);
    expect(html.match(/href="/g).length).toBe(1);
    expect(html).not.toContain('dangerouslySetInnerHTML');
  });

  it('puts the whole value in the title of a long path', () => {
    const long = `/${'a'.repeat(400)}`;
    expect(markup(g({ ...GOOGLE, pages: [{ path: long, title: 't', views: 1, users: 1 }] }))).toContain(`title="${long}"`);
  });
});

describe('view: Search', () => {
  const sr = (data = SEARCH, period = '28d') => ({ tab: 'search', search: ready(period, data) });

  it('shows Loading… with 28 days pressed, and 7, 28 and 90 day buttons', () => {
    const tree = expand(InsightsView(view({ tab: 'search' })));
    expect(plain(markup({ tab: 'search' }))).toContain('Loading…');
    expect(button(tree, '28 days').props['aria-pressed']).toBe(true);
    expect(button(tree, '7 days').props['aria-pressed']).toBe(false);
    expect(button(tree, '90 days')).toBeTruthy();
    expect(button(tree, 'Today')).toBeUndefined();
  });

  it('shows the failure sentence with Try again', () => {
    const onSearchRetry = vi.fn();
    const failed = { period: '28d', status: 'error', data: null };
    expect(plain(markup({ tab: 'search', search: failed }))).toContain(LOAD_ERROR);
    button(expand(InsightsView(view({ tab: 'search', search: failed, onSearchRetry }))), 'Try again').props.onClick();
    expect(onSearchRetry).toHaveBeenCalledTimes(1);
  });

  it('shows the empty sentence for no data', () => {
    const t = plain(markup(sr(EMPTY_SEARCH)));
    expect(t).toContain('No search data for this period yet. A new site can take a few days to appear.');
    expect(t).toContain('Open in Search Console');
  });

  it('shows clicks, impressions, CTR and position with one decimal, the real dates and the delay line', () => {
    const t = plain(markup(sr()));
    expect(t).toContain('Clicks 12');
    expect(t).toContain('Impressions 480');
    expect(t).toContain('CTR 2.5%');
    expect(t).toContain('Average position 8.5');
    expect(t).toContain('2026-11-01 – 2026-11-28');
    expect(t).toContain('Search Console figures run two to three days behind.');
  });

  it('draws clicks by day as bars scaled to the busiest day', () => {
    const html = markup(sr());
    expect(html).toContain('width:100%');
    expect(html).toContain('width:50%');
  });

  it('lists queries with CTR and position, a dash for CTR with no impressions, pages, countries and devices', () => {
    const t = plain(markup(sr()));
    expect(t).toContain('niyantran terminal 9 100 9.0% 1.2');
    expect(t).toContain('unseen 0 0 — 0.0');
    expect(t).toContain('https://example.test/pricing 5 50 10.0% 3.0');
    expect(t).toContain('ind 10 400');
    expect(t).toContain('MOBILE 9 300');
  });

  it('keeps the delay line and the dates off the failure and not-connected states', () => {
    expect(plain(markup({ tab: 'search', search: { period: '28d', status: 'error', data: null } }))).not.toContain('days behind');
    expect(plain(markup({ tab: 'search', search: ready('28d', NOT_CONNECTED) }))).not.toContain('days behind');
  });

  it('F490: a hostile query appears only as text', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const html = markup(sr({ ...SEARCH, queries: [{ query: evil, clicks: 1, impressions: 1, ctr: 1, position: 1 }], pages: [{ page: 'javascript:alert(1)', clicks: 1, impressions: 1, ctr: 1, position: 1 }] }));
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toMatch(/href="javascript/);
    expect(html.match(/href="/g).length).toBe(1);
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

describe('component: the Google sub-tabs (F490)', () => {
  const GOOGLE_BODY = { ...GOOGLE };
  beforeEach(() => {
    fetchMock.mockImplementation((url) => {
      if (url.includes('/google')) return reply({ ...GOOGLE_BODY, period: new URL(url, 'http://x').searchParams.get('period') });
      if (url.includes('/search')) return reply({ ...SEARCH, period: new URL(url, 'http://x').searchParams.get('period') });
      return reply(url.includes('realtime') ? REALTIME : INSIGHTS);
    });
  });
  const tree = () => expand(InsightsView(render().props));
  const open = async (id) => { render().props.onTab(id); render(); await flush(); render(); };

  it('F490: reads nothing from Google until the sub-tab is opened', async () => {
    render();
    await flush();
    await flush(30000);
    expect(callsTo('/api/analytics/google')).toBe(0);
    expect(callsTo('/api/analytics/search')).toBe(0);
    await open('analytics');
    expect(callsTo('/api/analytics/google')).toBe(1);
    expect(fetchMock.mock.calls.map(([u]) => u)).toContain('/api/analytics/google?period=7d');
    expect(callsTo('/api/analytics/search')).toBe(0);
    expect(plain(renderToStaticMarkup(render()))).toContain('Users 40');
  });

  it('opens Search on 28 days', async () => {
    render();
    await flush();
    await open('search');
    expect(fetchMock.mock.calls.map(([u]) => u)).toContain('/api/analytics/search?period=28d');
    expect(plain(renderToStaticMarkup(render()))).toContain('Clicks 12');
  });

  it('does not read again when the sub-tab is left and opened again', async () => {
    render();
    await flush();
    await open('analytics');
    render().props.onTab('platform');
    render();
    await open('analytics');
    expect(callsTo('/api/analytics/google')).toBe(1);
  });

  it('reads again on its own period change', async () => {
    render();
    await flush();
    await open('analytics');
    button(tree(), '30 days').props.onClick();
    await flush();
    expect(fetchMock.mock.calls.map(([u]) => u)).toContain('/api/analytics/google?period=30d');
    expect(button(tree(), '30 days').props['aria-pressed']).toBe(true);
  });

  it('F490: a slow answer for an earlier period does not overwrite a later choice', async () => {
    let releaseSlow;
    fetchMock.mockImplementation((url) => {
      if (url.includes('realtime')) return reply(REALTIME);
      if (url.includes('/search')) {
        const period = new URL(url, 'http://x').searchParams.get('period');
        if (period === '90d') return new Promise((r) => { releaseSlow = () => r({ ok: true, status: 200, json: () => Promise.resolve({ ...SEARCH, totals: { ...SEARCH.totals, clicks: 9999 } }) }); });
        return reply({ ...SEARCH, period });
      }
      return reply(INSIGHTS);
    });
    render();
    await flush();
    await open('search');
    button(tree(), '90 days').props.onClick();
    await flush();
    button(tree(), '7 days').props.onClick();
    await flush();
    releaseSlow();
    await flush();
    const after = tree();
    expect(button(after, '7 days').props['aria-pressed']).toBe(true);
    expect(text(after)).toContain('12');
    expect(text(after)).not.toContain('9,999');
  });

  it('Try again reads the same period again after a failure', async () => {
    fetchMock.mockImplementation((url) => (url.includes('/google') ? Promise.resolve({ ok: false, status: 502, json: () => Promise.resolve({ ok: false, error: 'Google said no' }) }) : reply(url.includes('realtime') ? REALTIME : INSIGHTS)));
    render();
    await flush();
    await open('analytics');
    const failed = renderToStaticMarkup(render());
    expect(plain(failed)).toContain(LOAD_ERROR);
    expect(failed).not.toContain('Google said no');
    fetchMock.mockImplementation((url) => (url.includes('/google') ? reply(GOOGLE) : reply(url.includes('realtime') ? REALTIME : INSIGHTS)));
    button(tree(), 'Try again').props.onClick();
    await flush();
    expect(plain(renderToStaticMarkup(render()))).toContain('Users 40');
    expect(callsTo('period=7d')).toBe(3);
  });

  it('shows the not-connected block when Google says so', async () => {
    fetchMock.mockImplementation((url) => (url.includes('/google') ? reply(NOT_CONNECTED) : reply(url.includes('realtime') ? REALTIME : INSIGHTS)));
    render();
    await flush();
    await open('analytics');
    expect(plain(renderToStaticMarkup(render()))).toContain('Not connected yet.');
  });

  it('F490: nothing is set after unmount', async () => {
    let release;
    fetchMock.mockImplementation((url) => {
      if (url.includes('/google')) return new Promise((r) => { release = () => r({ ok: true, status: 200, json: () => Promise.resolve(GOOGLE) }); });
      return reply(url.includes('realtime') ? REALTIME : INSIGHTS);
    });
    render();
    await flush();
    await open('analytics');
    const before = h.slots.map((v) => v);
    unmount();
    release();
    await flush();
    expect(h.slots).toEqual(before);
    expect(plain(renderToStaticMarkup(render()))).toContain('Loading…');
  });
});

// F496: the Fact-check sub-tab.
describe('F496: the Fact-check sub-tab', () => {
  const FC = {
    ok: true, period: '7d', from: '2026-11-25T00:00:00Z', to: '2026-12-02T00:00:00Z',
    totals: { sessions: 5, minutes: 11, claims: 7, users: 3 },
    groups: [
      { platform: 'ios', route: 'microphone', end: 'no_speech', sessions: 3, minutes: 0, claims: 0, no_claims: 3 },
      { platform: 'desktop', route: 'tab', end: 'user', sessions: 2, minutes: 11, claims: 7, no_claims: 0 },
    ],
    recent: [
      { started_at: '2026-12-01T20:00:00Z', ended_at: '2026-12-01T20:02:00Z', seconds: 120, channel_id: 'UCabc', video_kind: 'live', route: 'tab', platform: 'desktop', end: 'user', status: 'ended', minutes_used: 2, claims: 4 },
    ],
  };
  const EMPTY_FC = { ok: true, period: '7d', totals: { sessions: 0, minutes: 0, claims: 0, users: 0 }, groups: [], recent: [] };
  const fcReply = (url, body = FC) => reply({ ...body, period: new URL(url, 'http://x').searchParams.get('period') });
  const withFc = (body) => fetchMock.mockImplementation((url) => (url.includes('factcheck-sessions') ? fcReply(url, body) : reply(url.includes('realtime') ? REALTIME : INSIGHTS)));
  const tree = () => expand(InsightsView(render().props));
  const open = async () => { render().props.onTab('factcheck'); render(); await flush(); render(); };

  it('has a fourth sub-tab after Search', () => {
    const labels = nodes(expand(InsightsView(view())), (n) => n.type === 'button' && n.props['aria-pressed'] !== undefined && n.props.className?.includes('adm-chip')).map((n) => text(n).trim());
    expect(labels).toEqual(['Platform', 'Google Analytics', 'Search', 'Fact-check']);
  });

  it('F496: reads nothing until the sub-tab is opened, then reads 7 days once', async () => {
    withFc();
    render();
    await flush();
    await flush(30000);
    expect(callsTo('factcheck-sessions')).toBe(0);
    await open();
    expect(callsTo('factcheck-sessions')).toBe(1);
    expect(fetchMock.mock.calls.map(([u]) => u)).toContain('/api/analytics/factcheck-sessions?period=7d');
    render().props.onTab('platform');
    render();
    await open();
    expect(callsTo('factcheck-sessions')).toBe(1);
  });

  it('shows the KPI row, both tables and the failed tag as text', async () => {
    withFc();
    render();
    await flush();
    await open();
    const html = renderToStaticMarkup(render());
    const t = plain(html);
    expect(t).toContain('Sessions 5');
    expect(t).toContain('Minutes charged 11');
    expect(t).toContain('Claims 7');
    expect(t).toContain('Users 3');
    expect(t).toContain('By device and route');
    expect(t).toContain('Device Route How it ended Sessions Minutes Claims Sessions with no claims');
    expect(t).toContain('iPhone Microphone No speech for 90 seconds Failed 3 0 0 3');
    expect(t).toContain('Computer Tab sharing Stopped by the user 2 11 7 0');
    expect(t).toContain('Recent sessions');
    expect(t).toContain('02 Dec, 01:30');
    expect(t).toContain('UCabc Live Computer Tab sharing Stopped by the user 120 2 4');
    expect(html.match(/adm-fc-flag/g)).toHaveLength(1);
    expect(html).toContain('adm-ins-wrap');
  });

  it('shows the empty sentence', async () => {
    withFc(EMPTY_FC);
    render();
    await flush();
    await open();
    expect(plain(renderToStaticMarkup(render()))).toContain('No fact-check sessions in this period yet.');
  });

  it('shows Loading… before the answer', () => {
    expect(plain(markup({ tab: 'factcheck' }))).toContain('Loading…');
  });

  it('shows one fixed sentence on failure and Try again reads the same period again', async () => {
    fetchMock.mockImplementation((url) => (url.includes('factcheck-sessions') ? Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve({ ok: false, error: 'provider detail' }) }) : reply(url.includes('realtime') ? REALTIME : INSIGHTS)));
    render();
    await flush();
    await open();
    const failed = renderToStaticMarkup(render());
    expect(plain(failed)).toContain(LOAD_ERROR);
    expect(failed).not.toContain('provider detail');
    withFc();
    button(tree(), 'Try again').props.onClick();
    await flush();
    expect(plain(renderToStaticMarkup(render()))).toContain('Sessions 5');
    expect(callsTo('factcheck-sessions')).toBe(2);
  });

  it('reads again on its own period change and ignores a slow answer for an earlier period', async () => {
    let releaseSlow;
    fetchMock.mockImplementation((url) => {
      if (!url.includes('factcheck-sessions')) return reply(url.includes('realtime') ? REALTIME : INSIGHTS);
      const period = new URL(url, 'http://x').searchParams.get('period');
      if (period === '30d') return new Promise((r) => { releaseSlow = () => r({ ok: true, status: 200, json: () => Promise.resolve({ ...FC, totals: { ...FC.totals, sessions: 9999 } }) }); });
      return fcReply(url);
    });
    render();
    await flush();
    await open();
    button(tree(), '30 days').props.onClick();
    await flush();
    button(tree(), 'Today').props.onClick();
    await flush();
    releaseSlow();
    await flush();
    const after = tree();
    expect(button(after, 'Today').props['aria-pressed']).toBe(true);
    expect(fetchMock.mock.calls.map(([u]) => u)).toContain('/api/analytics/factcheck-sessions?period=today');
    expect(text(after)).not.toContain('9,999');
    expect(text(after)).toContain('5');
  });

  it('nothing is set after unmount', async () => {
    let release;
    fetchMock.mockImplementation((url) => {
      if (url.includes('factcheck-sessions')) return new Promise((r) => { release = () => r({ ok: true, status: 200, json: () => Promise.resolve(FC) }); });
      return reply(url.includes('realtime') ? REALTIME : INSIGHTS);
    });
    render();
    await flush();
    await open();
    const before = h.slots.map((v) => v);
    unmount();
    release();
    await flush();
    expect(h.slots).toEqual(before);
  });

  it('renders hostile strings only as text', async () => {
    const evil = '<img src=x onerror=alert(1)>';
    withFc({
      ...FC,
      groups: [{ platform: evil, route: evil, end: evil, sessions: 1, minutes: 0, claims: 0, no_claims: 1 }],
      recent: [{ ...FC.recent[0], channel_id: evil, end: evil, video_kind: evil, route: evil, platform: evil }],
    });
    render();
    await flush();
    await open();
    const html = renderToStaticMarkup(render());
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});
