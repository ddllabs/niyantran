// 2026-12-03, phone Live TV round 2, item 4: on a phone My sessions is a short list (date and channel, minutes and
// credits at the right), the latest few, with "See all" opening a full-height sheet. Each row still opens the same
// detail as before. Desktop (PastSessionsView) is unchanged: PastSessions.test.jsx renders it as it was.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
const { PastSessionsView, PastSessionsPhoneView, PHONE_SHORT_LIST } = await import('./PastSessions.jsx');

const session = (n, over = {}) => ({
  id: `s${n}`, video_id: 'v', channel_id: n % 2 ? 'dd-news' : 'aaj-tak', video_kind: 'live', started_at: `2026-11-${String(20 - n).padStart(2, '0')}T10:05:00Z`,
  minutes_used: 5 + n, credits_charged: 2500 + n * 500, status: 'settled', ...over,
});
const noop = () => {};
const past = (over = {}) => ({
  phase: 'ready', rows: [1, 2, 3, 4, 5, 6].map((n) => session(n)), hasMore: false, moreBusy: false, moreFailed: false, openId: null, details: {}, removal: null, notice: '',
  retry: noop, showMore: noop, toggle: noop, retryDetail: noop, askDelete: noop, cancelDelete: noop, confirmDelete: noop, ...over,
});
const channels = [{ id: 'dd-news', name: 'DD News' }, { id: 'aaj-tak', name: 'Aaj Tak' }];
const view = (over = {}, extra = {}) => renderToStaticMarkup(<PastSessionsPhoneView past={past(over)} channels={channels} {...extra} />);
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const count = (html, re) => (html.match(re) || []).length;

describe('the short list', () => {
  it('shows the latest few rows and a See all button', () => {
    const html = view();
    expect(PHONE_SHORT_LIST).toBe(3);
    expect(count(html, /data-pst="row"/g)).toBe(3);
    expect(html).toMatch(/<button type="button" class="ltv-action-btn pst-seeall" data-pst="see-all" aria-haspopup="dialog">See all<\/button>/);
  });
  // 2026-12-03: on a phone the section sits under its own "My sessions" tab, so a heading repeating the tab's label is
  // not drawn; the section keeps that accessible name, and stays the focus target after a deletion (tabindex -1).
  it('draws no heading repeating the tab label; the section is still named My sessions', () => {
    const html = view();
    expect(html).not.toMatch(/<h[1-6][^>]*>My sessions<\/h[1-6]>/);
    expect(html).not.toContain('id="pst-heading"');
    expect(html).toMatch(/^<section class="pst pst--phone" aria-label="My sessions" tabindex="-1">/);
    expect(text(html)).not.toContain('My sessions');
  });
  it('a row: date and channel at the left, minutes and credits at the right; no ▸ disclosure', () => {
    const html = view();
    expect(html).toMatch(/<button type="button" class="pst-toggle pst-toggle--compact" data-pst="row" aria-expanded="false" aria-controls="pst-detail-s1"><span class="pst-c-main"><span class="pst-c-date"><time dateTime="2026-11-19T10:05:00Z">[^<]+<\/time><\/span><span class="pst-c-channel">DD News<\/span><\/span><span class="pst-c-side"><span class="pst-used">6 minutes<\/span><span class="pst-charged">3,000 credits<\/span><\/span><\/button>/);
  });
  it('no See all when every row is already shown', () => {
    expect(view({ rows: [session(1), session(2)] })).not.toContain('see-all');
    expect(view({ rows: [session(1)], hasMore: true })).toContain('data-pst="see-all"');
  });
  it('a row opens the same detail as before, under it', () => {
    const html = view({ openId: 's2', details: { s2: { phase: 'ready', claims: [], capped: false, lines: [], linesPhase: 'ready' } } });
    expect(html).toMatch(/aria-controls="pst-detail-s2"[^>]*>|aria-expanded="true"/);
    expect(html).toContain('id="pst-detail-s2"');
    expect(html).toContain('data-pst="delete"');
  });
  it('loading, error and empty read as before', () => {
    expect(text(view({ phase: 'loading', rows: [] }))).toContain('Loading past sessions');
    expect(view({ phase: 'error', rows: [] })).toContain('data-pst="retry"');
    expect(text(view({ rows: [] }))).toContain('No past sessions yet.');
  });
});

describe('the See all sheet', () => {
  const sheet = view({ hasMore: true }, { initialSheet: true });
  it('is a labelled modal dialog over the page with every row and Show more', () => {
    expect(sheet).toMatch(/<div class="pst-sheet" role="dialog" aria-modal="true" aria-labelledby="pst-sheet-title"/);
    const inSheet = sheet.slice(sheet.indexOf('class="pst-sheet"'));
    expect(count(inSheet, /data-pst="row"/g)).toBe(6);
    expect(inSheet).toContain('data-pst="more"');
    expect(inSheet).toMatch(/aria-label="Close my sessions"/);
  });
  it('the opened detail is drawn once, in the sheet (no duplicate ids)', () => {
    const html = view({ openId: 's1', details: { s1: { phase: 'ready', claims: [], capped: false, lines: [], linesPhase: 'ready' } } }, { initialSheet: true });
    expect(count(html, /id="pst-detail-s1"/g)).toBe(1);
    expect(html.indexOf('id="pst-detail-s1"')).toBeGreaterThan(html.indexOf('class="pst-sheet"'));
    expect(count(html, /id="pst-sheet-title"/g)).toBe(1);
    expect(count(html, /id="pst-heading"/g)).toBe(0); // 2026-12-03: the phone section has no heading of its own
  });
});

describe('desktop', () => {
  it('the desktop view is the old list (▸ rows, no See all)', () => {
    const html = renderToStaticMarkup(<PastSessionsView past={past()} channels={channels} />);
    expect(count(html, /data-pst="row"/g)).toBe(6);
    expect(html).not.toContain('see-all');
    expect(html).not.toContain('pst-toggle--compact');
  });
});
