import { describe, expect, it } from 'vitest';
import { savedHomeNews, newsCheckLabel, newsPublication, NEWS_CACHE_MS } from './homeNews.js';
const now = Date.parse('2026-10-25T00:00:00Z');
const body = { delivery: 'publisher', rows: [{ title: 'Current' }], checked_at: new Date(now).toISOString(), updated: '2026-10-24T14:39:07Z' };
describe('news cache and publication labels', () => {
  it('rejects the old seed/cache and expired or undated saved news', () => {
    expect(savedHomeNews({ ...body, delivery: 'rss' }, now)).toBeNull();
    expect(savedHomeNews({ rows: [{ title: 'September seed' }] }, now)).toBeNull();
    expect(savedHomeNews({ ...body, checked_at: null }, now)).toBeNull();
    expect(savedHomeNews(body, now + 86400_001)).toBeNull();
  });
  it('keeps old publication time separate from the latest successful source check', () => {
    expect(savedHomeNews(body, now)).toMatchObject({ archive: false, stale: false });
    expect(newsCheckLabel(body, now)).toBe('checked · just now');
    expect(newsPublication(body.updated)).toBe('24 Oct 2026');
    expect(newsPublication('invalid')).toBe('');
    expect(newsPublication(null)).toBe('');
  });
  it('marks saved results stale after five minutes, including a successful empty feed', () => {
    expect(savedHomeNews(body, now + NEWS_CACHE_MS).archive).toBe(true);
    expect(newsCheckLabel(body, now + NEWS_CACHE_MS)).toBe('previously fetched · 5m ago');
    expect(savedHomeNews({ ...body, rows: [] }, now).rows).toEqual([]);
  });
});

describe('F545: the phone news states', () => {
  it('keeps the saved stories after a failed check and says the check failed', async () => {
    const { afterNewsCheck } = await import('./homeNews.js');
    const saved = savedHomeNews(body, now);
    const down = { ok: false, rows: [], note: 'nter.news stories are temporarily unavailable.' };
    expect(afterNewsCheck(down, saved)).toMatchObject({ failed: true, body: { rows: [{ title: 'Current' }], stale: true, archive: true, note: down.note } });
    expect(afterNewsCheck(down, null)).toEqual({ failed: true, body: down });
    const up = { ok: true, delivery: 'publisher', rows: [{ title: 'New' }] };
    expect(afterNewsCheck(up, saved)).toEqual({ failed: false, body: up });
  });
  it('names the four states: live, saved, loading, down', async () => {
    const { homeNewsState } = await import('./homeNews.js');
    expect(homeNewsState({ rows: 3 })).toBe('live');
    expect(homeNewsState({ rows: 3, failed: true })).toBe('saved');
    expect(homeNewsState({ rows: 0, loading: true })).toBe('loading');
    expect(homeNewsState({ rows: 0, failed: true })).toBe('down');
    expect(homeNewsState({ rows: 0 })).toBe('down');
  });
  it('gives a story card its age', async () => {
    const { newsAgo } = await import('./homeNews.js');
    expect(newsAgo(new Date(now - 47 * 60_000).toISOString(), now)).toBe('47m ago');
    expect(newsAgo(new Date(now - 3 * 3600_000).toISOString(), now)).toBe('3h ago');
    expect(newsAgo(new Date(now - 20_000).toISOString(), now)).toBe('just now');
    expect(newsAgo('2026-10-20T10:00:00Z', now)).toBe('20 Oct 2026');
    expect(newsAgo('nope', now)).toBe('');
  });
});
