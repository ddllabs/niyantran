// 2026-12-03 (phone Live TV feedback, item 4): each channel's own YouTube avatar as `logoUrl` in the channel list.
// One channels.list call per 50 channel ids (1 unit each), kept 24 hours in memory; no key, a refusal or a bad answer
// means no `logoUrl` and the list as before. YouTube is stubbed: nothing here reaches the network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  YOUTUBE_SOURCES,
  clearCache,
  setHlsFetch,
  getLiveTvChannels,
  LOGO_TTL_MS,
  LIST_CHECK_FAILURES_PER_DAY,
} from '../../server/liveTvApi.mjs';

const CHANNEL_ID = /^UC[\w-]{22}$/;
const withIds = () => YOUTUBE_SOURCES.filter((c) => c.enabled !== false && CHANNEL_ID.test(c.channelId || ''));
const avatar = (id) => `https://yt3.ggpht.com/avatar-${id}=s88-c-k-c0x00ffffff-no-rj`;

let calls;
const logoCalls = () => calls.filter((u) => new URL(u).pathname === '/youtube/v3/channels');
const stubFetch = (impl) => vi.stubGlobal('fetch', vi.fn(async (url) => { calls.push(String(url)); return impl(String(url)); }));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
// channels.list answers with each asked id's default (88px) thumbnail; videos.list with plain, not-live videos.
function youtube(url, { thumb = avatar } = {}) {
  const u = new URL(url);
  const ids = (u.searchParams.get('id') || '').split(',').filter(Boolean);
  if (u.pathname === '/youtube/v3/channels') {
    return json({ items: ids.map((id) => ({ id, snippet: { thumbnails: { default: { url: thumb(id), width: 88, height: 88 }, medium: { url: thumb(id).replace('s88', 's240') } } } })) });
  }
  return json({ items: ids.map((id) => ({ id, snippet: { liveBroadcastContent: 'none' } })) });
}

beforeEach(() => {
  clearCache();
  setHlsFetch(async () => new Response('', { status: 503 }));
  calls = [];
  vi.stubEnv('YOUTUBE_API_KEY', 'test-key-not-real');
});
afterEach(() => {
  setHlsFetch(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('channel logos in the channel list', () => {
  it('adds each YouTube channel\'s own avatar as logoUrl, from channels.list in batches of 50 with only the thumbnails asked for', async () => {
    stubFetch((url) => youtube(url));
    const res = await getLiveTvChannels();
    const expected = Math.ceil(withIds().length / 50);
    expect(logoCalls()).toHaveLength(expected);
    const asked = [];
    for (const call of logoCalls()) {
      const u = new URL(call);
      expect(u.searchParams.get('part')).toBe('snippet');
      expect(u.searchParams.get('fields')).toBe('items(id,snippet/thumbnails)');
      const ids = u.searchParams.get('id').split(',');
      expect(ids.length).toBeLessThanOrEqual(50);
      asked.push(...ids);
    }
    expect(new Set(asked)).toEqual(new Set(withIds().map((c) => c.channelId)));
    for (const c of withIds()) expect(res.channels.find((x) => x.id === c.id).logoUrl).toBe(avatar(c.channelId));
  });

  it('leaves a channel with no YouTube channel id (the Sansad TV streams) without a logo', async () => {
    stubFetch((url) => youtube(url));
    const res = await getLiveTvChannels();
    for (const id of ['sansad-tv', 'sansad-tv-2']) expect(res.channels.find((c) => c.id === id)).not.toHaveProperty('logoUrl');
  });

  it('keeps the logos for 24 hours: later list requests ask YouTube for no more logos', async () => {
    vi.useFakeTimers();
    stubFetch((url) => youtube(url));
    await getLiveTvChannels();
    const first = logoCalls().length;
    vi.setSystemTime(Date.now() + LOGO_TTL_MS - 60 * 1000);
    const later = await getLiveTvChannels();
    expect(logoCalls()).toHaveLength(first);
    expect(later.channels.find((c) => c.id === withIds()[0].id).logoUrl).toBe(avatar(withIds()[0].channelId));
    expect(LOGO_TTL_MS).toBeGreaterThanOrEqual(24 * 60 * 60 * 1000);
    vi.setSystemTime(Date.now() + 2 * 60 * 1000);
    await getLiveTvChannels();
    expect(logoCalls().length).toBeGreaterThan(first);
  });

  it('without a key asks nothing and adds no logo', async () => {
    vi.stubEnv('YOUTUBE_API_KEY', '');
    stubFetch((url) => youtube(url));
    const res = await getLiveTvChannels();
    expect(calls).toHaveLength(0);
    expect(res.channels.some((c) => 'logoUrl' in c)).toBe(false);
  });

  it('on a failure adds no logo, keeps the list, and does not ask again on the next request', async () => {
    stubFetch((url) => (new URL(url).pathname === '/youtube/v3/channels' ? json({ error: { code: 500 } }, 500) : youtube(url)));
    const res = await getLiveTvChannels();
    expect(res.ok).toBe(true);
    expect(res.channels.length).toBe(YOUTUBE_SOURCES.filter((c) => c.enabled !== false).length);
    expect(res.channels.some((c) => 'logoUrl' in c)).toBe(false);
    const n = logoCalls().length;
    await getLiveTvChannels();
    expect(logoCalls()).toHaveLength(n);
  });

  it('tries a failing logo call at most LIST_CHECK_FAILURES_PER_DAY times a day', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-20T10:00:00Z'));
    stubFetch((url) => (new URL(url).pathname === '/youtube/v3/channels' ? json({}, 503) : youtube(url)));
    for (let i = 0; i < 40; i += 1) {
      await getLiveTvChannels();
      vi.setSystemTime(new Date(Date.now() + 31 * 60 * 1000));
    }
    const batches = Math.ceil(withIds().length / 50);
    expect(logoCalls().length).toBeLessThanOrEqual(LIST_CHECK_FAILURES_PER_DAY * batches);
    expect(logoCalls().length).toBeGreaterThan(0);
  });

  it('accepts only an https avatar on YouTube\'s image hosts (untrusted data)', async () => {
    const bad = ['http://yt3.ggpht.com/x=s88', 'https://evil.example/x.png', 'javascript:alert(1)', 'https://yt3.ggpht.com.evil.example/x'];
    let i = 0;
    stubFetch((url) => youtube(url, { thumb: (id) => (id === withIds()[0].channelId ? 'https://yt3.googleusercontent.com/ok=s88' : bad[(i += 1) % bad.length]) }));
    const res = await getLiveTvChannels();
    const logos = res.channels.filter((c) => c.logoUrl);
    expect(logos.map((c) => c.id)).toEqual([withIds()[0].id]);
    expect(logos[0].logoUrl).toBe('https://yt3.googleusercontent.com/ok=s88');
  });
});
