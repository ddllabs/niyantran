// The channel list read started early (prefetchLiveTvChannels) is used once by the page's first read, and never
// when it is old, failed, or filtered.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchLiveTvChannels, prefetchLiveTvChannels } from './liveTvClient.js';

const answer = (tag) => ({ ok: true, channels: [{ id: tag }], categories: [] });
let calls;
beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url) => { calls.push(url); return { ok: true, json: async () => answer(`r${calls.length}`) }; }));
});
afterEach(async () => { await fetchLiveTvChannels(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('the channel list read ahead of the page', () => {
  it('is used by the first read, which then makes no request of its own', async () => {
    const early = prefetchLiveTvChannels();
    const first = await fetchLiveTvChannels();
    expect(calls).toEqual(['/api/livetv/channels']);
    expect(first).toEqual(await early);
  });
  it('is started once however often it is asked for, and used only once', async () => {
    prefetchLiveTvChannels(); prefetchLiveTvChannels();
    expect(calls).toHaveLength(1);
    await fetchLiveTvChannels();
    await fetchLiveTvChannels(); // a retry asks the server again
    expect(calls).toHaveLength(2);
  });
  it('is not used when it is old', async () => {
    prefetchLiveTvChannels();
    vi.advanceTimersByTime(16000);
    await fetchLiveTvChannels();
    expect(calls).toHaveLength(2);
  });
  it('is not used by a read for one category, and is kept for the unfiltered one', async () => {
    prefetchLiveTvChannels();
    await fetchLiveTvChannels('NEWS');
    expect(calls).toEqual(['/api/livetv/channels', '/api/livetv/channels?category=NEWS']);
    await fetchLiveTvChannels();
    expect(calls).toHaveLength(2);
  });
  it('is asked again when it failed', async () => {
    fetch.mockImplementationOnce(async () => { throw new Error('offline'); });
    prefetchLiveTvChannels();
    const data = await fetchLiveTvChannels();
    expect(data.ok).toBe(true);
    expect(calls).toHaveLength(1); // the failed one threw before recording; the retry made the one request
  });
});
