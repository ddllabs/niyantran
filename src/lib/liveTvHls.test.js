// F425: Sansad TV plays from the official NIC streams (HLS), not YouTube. The server lists two channels with the
// stream's fields, checks each playlist with a plain GET (cached about a minute), makes no YouTube call for them,
// and marks the eleven channels that refuse embedding. Mocked fetches only; no test reaches the network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  YOUTUBE_SOURCES,
  HLS_CHECK_TIMEOUT_MS,
  HLS_STATUS_TTL_MS,
  HLS_OFFLINE_TTL_MS,
  clearCache,
  fetchYouTubeChannelVideos,
  getLiveTvChannels,
  getLiveTvVideos,
  getLiveTvSchedule,
  handleLiveTvApi,
  setHlsFetch,
} from '../../server/liveTvApi.mjs';
import { LIVE_TV_LISTS } from '../../server/liveTvChannels.mjs';
import { catalogueChannelName } from './liveTvChannelNames.js';

const LS_URL = 'https://playhls.media.nic.in/hls/live/lstv/lstv.m3u8';
const RS_URL = 'https://playhls.media.nic.in/hls/live/rstv/rstv.m3u8';
const PLAYLIST = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n'; // a media playlist: accepted as it is
const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720\n/live/x/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=500000\n/live/x-360p/index.m3u8\n';
const ELEVEN = ['wion', 'cnbc-tv18', 'india-today', 'aaj-tak', 'zee-news', 'news18-india', 'the-lallantop', 'cnbc-awaaz', 'zee-business', 'zee-24-taas', 'news18-bihar-jharkhand'];
const byId = (res, id) => res.channels.find((c) => c.id === id);

let hlsCalls; // what the playlist check asked for
let youtubeCalls; // what reached the global fetch (YouTube)
const answerWith = (impl) => setHlsFetch(vi.fn(async (url, init) => { hlsCalls.push({ url: String(url), init }); return impl(String(url), init); }));
const playlistOk = () => new Response(PLAYLIST, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });

beforeEach(() => {
  clearCache();
  hlsCalls = [];
  youtubeCalls = [];
  vi.stubGlobal('fetch', vi.fn(async (url) => { youtubeCalls.push(String(url)); return new Response('{"items":[]}', { status: 200 }); }));
  vi.stubEnv('YOUTUBE_API_KEY', 'test-key-not-real');
});
afterEach(() => {
  setHlsFetch(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the two Sansad TV channels', () => {
  it('are in the list as the page receives them, next to each other, with the stream fields and no YouTube fields', async () => {
    answerWith(playlistOk);
    const res = await getLiveTvChannels();
    const a = byId(res, 'sansad-tv');
    const b = byId(res, 'sansad-tv-2');
    expect(a).toMatchObject({
      id: 'sansad-tv', name: 'Sansad TV 1 · Lok Sabha', short: 'STV1', source: 'hls', hlsUrl: LS_URL, streamId: 'nic-lstv',
      sourceCredit: 'Sansad TV via NIC webcast', sourceUrl: 'https://webcast.gov.in/', channelUrl: 'https://www.youtube.com/@sansadtv', status: 'live',
    });
    expect(b).toMatchObject({
      id: 'sansad-tv-2', name: 'Sansad TV 2 · Rajya Sabha', short: 'STV2', source: 'hls', hlsUrl: RS_URL, streamId: 'nic-rstv',
      sourceCredit: 'Sansad TV via NIC webcast', sourceUrl: 'https://webcast.gov.in/', channelUrl: 'https://www.youtube.com/@sansadtv', status: 'live',
    });
    for (const c of [a, b]) {
      for (const gone of ['defaultVideoId', 'embedUrl', 'liveHintVideoId', 'channelId']) expect(c[gone], `${c.id} ${gone}`).toBeUndefined();
      expect(c.lists).toEqual(['top-hi', 'parliament']);
      expect(c.color).toBe('#1B365D');
      expect(c.deskId).toBe('legislative');
      expect(c.category).toBe('NEWS');
      expect(c.lang).toBe('Hindi · English');
    }
    const ids = res.channels.map((c) => c.id);
    expect(ids.indexOf('sansad-tv-2')).toBe(ids.indexOf('sansad-tv') + 1);
  });

  it('are in the Top Hindi and Parliament lists only, and those lists exist', async () => {
    answerWith(playlistOk);
    const res = await getLiveTvChannels();
    for (const list of ['top-hi', 'parliament']) {
      expect(LIVE_TV_LISTS.map((l) => l.id)).toContain(list);
      expect(res.channels.filter((c) => c.lists.includes(list)).map((c) => c.id)).toEqual(expect.arrayContaining(['sansad-tv', 'sansad-tv-2']));
    }
  });

  it('keep the catalogue names, so the usage screen shows them', () => {
    expect(catalogueChannelName('sansad-tv')).toBe('Sansad TV 1 · Lok Sabha');
    expect(catalogueChannelName('sansad-tv-2')).toBe('Sansad TV 2 · Rajya Sabha');
  });

  it('are the only HLS channels, and each stream id is a valid fact-check video id', () => {
    const hls = YOUTUBE_SOURCES.filter((c) => c.source === 'hls');
    expect(hls.map((c) => c.id)).toEqual(['sansad-tv', 'sansad-tv-2']);
    for (const c of hls) expect(c.streamId).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
  });
});

describe('no YouTube call for an HLS channel', () => {
  it('the batched live check never asks about them (no id of theirs, not even the old live_stream placeholder)', async () => {
    answerWith(playlistOk);
    await getLiveTvChannels();
    expect(youtubeCalls.length).toBeGreaterThan(0); // the check still runs for the YouTube channels
    const asked = youtubeCalls.flatMap((u) => new URL(u).searchParams.get('id').split(','));
    expect(asked).not.toContain('live_stream');
    expect(youtubeCalls.join(' ')).not.toMatch(/sansad|UCISgnSNwqQ2i8lhCun3KtQg/i);
  });

  it('even if an HLS channel carried a video id, the batched check would not ask about it', async () => {
    answerWith(playlistOk);
    const sansad = YOUTUBE_SOURCES.find((c) => c.id === 'sansad-tv');
    sansad.defaultVideoId = 'SANSADVID01';
    sansad.liveHintVideoId = 'SANSADHINT1';
    try {
      await getLiveTvChannels();
    } finally {
      delete sansad.defaultVideoId;
      delete sansad.liveHintVideoId;
    }
    const asked = youtubeCalls.flatMap((u) => new URL(u).searchParams.get('id').split(','));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked).not.toContain('SANSADVID01');
    expect(asked).not.toContain('SANSADHINT1');
  });

  it('a list made of the two HLS channels alone sends no YouTube request', async () => {
    answerWith(playlistOk);
    const keep = YOUTUBE_SOURCES.filter((c) => c.source !== 'hls');
    const saved = keep.map((c) => c.enabled);
    keep.forEach((c) => { c.enabled = false; });
    try {
      const res = await getLiveTvChannels();
      expect(res.channels.map((c) => c.id)).toEqual(['sansad-tv', 'sansad-tv-2']);
      expect(youtubeCalls).toEqual([]);
    } finally {
      keep.forEach((c, i) => { c.enabled = saved[i]; });
    }
  });

  it('the per-channel lookup answers without any YouTube request, even with a key', async () => {
    answerWith(playlistOk);
    const channel = YOUTUBE_SOURCES.find((c) => c.id === 'sansad-tv');
    await getLiveTvVideos('sansad-tv');
    await getLiveTvVideos('sansad-tv-2');
    await fetchYouTubeChannelVideos(channel);
    expect(youtubeCalls).toEqual([]);
  });

  it('/api/livetv/videos answers the HLS shape through the HTTP handler', async () => {
    answerWith(playlistOk);
    const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(body) { this.body = JSON.parse(body); } };
    await handleLiveTvApi({ method: 'GET', url: '/api/livetv/videos?channel=sansad-tv-2', headers: { host: 'x' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      ok: true, channelId: 'sansad-tv-2', channelName: 'Sansad TV 2 · Rajya Sabha', status: 'live', liveVideo: null, recentVideos: [], upcomingVideos: [], dataOrigin: 'hls',
    });
    expect(youtubeCalls).toEqual([]);
  });
});

describe('the videos answer of an HLS channel', () => {
  it('is { ok, status, liveVideo: null, recentVideos: [], upcomingVideos: [], dataOrigin: "hls" } and follows the playlist', async () => {
    answerWith(playlistOk);
    expect(await getLiveTvVideos('sansad-tv')).toMatchObject({ ok: true, status: 'live', liveVideo: null, recentVideos: [], upcomingVideos: [], dataOrigin: 'hls' });
    clearCache();
    answerWith(() => new Response('', { status: 404 }));
    expect(await getLiveTvVideos('sansad-tv')).toMatchObject({ ok: true, status: 'offline', liveVideo: null, recentVideos: [], upcomingVideos: [], dataOrigin: 'hls' });
  });
});

describe('the playlist check', () => {
  it('asks for the channel playlist with a plain GET and a time limit, and says live for a 200 playlist', async () => {
    answerWith(playlistOk);
    const res = await getLiveTvChannels();
    expect(hlsCalls.map((c) => c.url).sort()).toEqual([LS_URL, RS_URL]);
    for (const c of hlsCalls) {
      expect(c.init.method).toBeUndefined(); // a plain GET
      expect(c.init.signal).toBeInstanceOf(AbortSignal);
    }
    expect(byId(res, 'sansad-tv').status).toBe('live');
    expect(byId(res, 'sansad-tv-2').status).toBe('live');
  });

  it.each([
    ['a 404', () => new Response('not found', { status: 404 })],
    ['a 503', () => new Response('', { status: 503 })],
    ['a 200 that is not a playlist', () => new Response('<html>maintenance</html>', { status: 200 })],
    ['an empty 200', () => new Response('', { status: 200 })],
    ['a thrown fetch', () => { throw new Error('network down'); }],
    ['a body that fails to read', () => ({ status: 200, text: async () => { throw new Error('reset'); } })],
  ])('says offline for %s, and the list still answers', async (_label, impl) => {
    answerWith(impl);
    const res = await getLiveTvChannels();
    expect(res.ok).toBe(true);
    expect(byId(res, 'sansad-tv').status).toBe('offline');
    expect(byId(res, 'sansad-tv-2').status).toBe('offline');
    expect(res.channels.length).toBe(YOUTUBE_SOURCES.length);
  });

  describe('a master playlist', () => {
    const asMaster = (variant) => (url) => (url === LS_URL || url === RS_URL ? new Response(MASTER, { status: 200 }) : variant(url));
    it('is offline when the master answers 200 but its first variant is a 404 (the stale NIC master)', async () => {
      answerWith(asMaster(() => new Response('nope', { status: 404 })));
      expect(byId(await getLiveTvChannels(), 'sansad-tv-2').status).toBe('offline');
    });
    it('is live when the first variant answers 200 with #EXTINF, and only the first variant is asked', async () => {
      answerWith(asMaster(() => new Response('#EXTM3U\n#EXTINF:6,\nseg.ts\n', { status: 200 })));
      expect(byId(await getLiveTvChannels(), 'sansad-tv-2').status).toBe('live');
      expect(hlsCalls.map((c) => c.url)).toContain('https://playhls.media.nic.in/live/x/index.m3u8');
      expect(hlsCalls.map((c) => c.url)).not.toContain('https://playhls.media.nic.in/live/x-360p/index.m3u8');
    });
    it('is offline when the first variant answers 200 without #EXTINF', async () => {
      answerWith(asMaster(() => new Response('#EXTM3U\n#EXT-X-ENDLIST\n', { status: 200 })));
      expect(byId(await getLiveTvChannels(), 'sansad-tv').status).toBe('offline');
    });
    it('is offline, and the variant is not fetched, when the first variant is on another host', async () => {
      answerWith((url) => (url === LS_URL || url === RS_URL ? new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://evil.example.com/a.m3u8\n', { status: 200 }) : new Response('#EXTM3U\n#EXTINF:6,\n', { status: 200 })));
      expect(byId(await getLiveTvChannels(), 'sansad-tv').status).toBe('offline');
      expect(hlsCalls.map((c) => c.url).some((u) => u.includes('evil.example.com'))).toBe(false);
    });
    it('reads at most 64 KB of a body', async () => {
      answerWith(() => new Response('#EXTM3U\n' + 'x'.repeat(5 * 1024 * 1024), { status: 200 }));
      const t = Date.now();
      await getLiveTvChannels();
      expect(Date.now() - t).toBeLessThan(2000);
    });
  });

  it('says offline when the playlist does not answer in time, and aborts the request', async () => {
    vi.useFakeTimers();
    let aborted = 0;
    answerWith((_u, init) => new Promise((_, reject) => { init.signal.addEventListener('abort', () => { aborted += 1; reject(new Error('aborted')); }); }));
    const pending = getLiveTvChannels();
    await vi.advanceTimersByTimeAsync(HLS_CHECK_TIMEOUT_MS + 100);
    const res = await pending;
    expect(HLS_CHECK_TIMEOUT_MS).toBeLessThanOrEqual(5000);
    expect(aborted).toBe(2);
    expect(byId(res, 'sansad-tv').status).toBe('offline');
  });

  it('is kept about a minute per channel, then asked again', async () => {
    vi.useFakeTimers();
    answerWith(playlistOk);
    await getLiveTvChannels();
    await getLiveTvChannels();
    expect(hlsCalls).toHaveLength(2); // one per channel, the second list came from the cache
    await getLiveTvVideos('sansad-tv'); // the per-channel answer shares the same cache
    expect(hlsCalls).toHaveLength(2);
    expect(HLS_STATUS_TTL_MS).toBe(60 * 1000);
    vi.setSystemTime(Date.now() + HLS_STATUS_TTL_MS - 1000);
    await getLiveTvChannels();
    expect(hlsCalls).toHaveLength(2);
    vi.setSystemTime(Date.now() + 2000);
    answerWith(() => new Response('', { status: 503 })); // the stream went down meanwhile
    const res = await getLiveTvChannels();
    expect(hlsCalls).toHaveLength(4);
    expect(byId(res, 'sansad-tv').status).toBe('offline');
  });

  it('keeps an offline answer only 15 seconds, much shorter than a live one', async () => {
    vi.useFakeTimers();
    answerWith(() => new Response('', { status: 503 }));
    await getLiveTvChannels();
    expect(hlsCalls).toHaveLength(2);
    expect(HLS_OFFLINE_TTL_MS).toBe(15 * 1000);
    expect(HLS_OFFLINE_TTL_MS).toBeLessThan(HLS_STATUS_TTL_MS);
    vi.setSystemTime(Date.now() + HLS_OFFLINE_TTL_MS - 1000);
    await getLiveTvChannels();
    expect(hlsCalls).toHaveLength(2);
    vi.setSystemTime(Date.now() + 2000);
    answerWith(playlistOk); // the stream came back
    const res = await getLiveTvChannels();
    expect(hlsCalls).toHaveLength(4); // asked again once the 15 s had passed
    expect(byId(res, 'sansad-tv').status).toBe('live');
  });

  it('runs the playlist checks and the YouTube batched check together, not one after the other', async () => {
    const order = [];
    const releases = [];
    answerWith(() => new Promise((resolve) => { order.push('hls-started'); releases.push(() => resolve(playlistOk())); }));
    vi.stubGlobal('fetch', vi.fn(async (url) => { order.push('youtube-started'); youtubeCalls.push(String(url)); return new Response('{"items":[]}', { status: 200 }); }));
    const pending = getLiveTvChannels();
    await new Promise((r) => setTimeout(r, 20)); // the playlist answer is still held back
    expect(order).toContain('hls-started');
    expect(order).toContain('youtube-started'); // sequential code would not have reached YouTube yet
    releases.forEach((r) => r());
    const res = await pending;
    expect(res.ok).toBe(true);
  });

  it('under Vitest with no fetch given, answers offline and makes no network call', async () => {
    setHlsFetch(null);
    const globalFetch = vi.fn(async () => new Response('#EXTM3U\n', { status: 200 }));
    vi.stubGlobal('fetch', globalFetch);
    const res = await getLiveTvChannels();
    expect(byId(res, 'sansad-tv').status).toBe('offline');
    expect(byId(res, 'sansad-tv-2').status).toBe('offline');
    expect(youtubeCalls.concat(globalFetch.mock.calls.map((c) => String(c[0]))).filter((u) => /nic\.in/.test(u))).toEqual([]);
  });

  it('shares one check between callers that arrive together', async () => {
    let release;
    answerWith(() => new Promise((resolve) => { release = () => resolve(playlistOk()); }));
    const calls = [getLiveTvVideos('sansad-tv'), getLiveTvVideos('sansad-tv'), getLiveTvVideos('sansad-tv')];
    await Promise.resolve();
    await Promise.resolve();
    release();
    const out = await Promise.all(calls);
    expect(hlsCalls).toHaveLength(1);
    expect(out.every((o) => o.status === 'live')).toBe(true);
  });

  it('does not touch the YouTube budget or the quota block', async () => {
    answerWith(() => new Response('', { status: 503 }));
    await getLiveTvVideos('sansad-tv');
    youtubeCalls = [];
    await getLiveTvVideos('dd-news'); // an ordinary channel still gets its YouTube lookup
    expect(youtubeCalls.length).toBeGreaterThan(0);
  });
});

describe('the "plays only on YouTube" flag', () => {
  it('is on the eleven channels in the list the page receives', async () => {
    answerWith(playlistOk);
    const res = await getLiveTvChannels();
    for (const id of ELEVEN) expect(byId(res, id).playsOnYouTubeOnly, id).toBe(true);
  });

  it('is on no other channel, PTC News and DD News (which play embedded) and the two Sansad TV streams included', async () => {
    answerWith(playlistOk);
    const res = await getLiveTvChannels();
    const flagged = res.channels.filter((c) => 'playsOnYouTubeOnly' in c).map((c) => c.id);
    expect(flagged.sort()).toEqual([...ELEVEN].sort());
    for (const id of ['ptc-news', 'dd-news', 'sansad-tv', 'sansad-tv-2', 'cnn-news18', 'moneycontrol']) expect(byId(res, id), id).not.toHaveProperty('playsOnYouTubeOnly');
  });
});

describe('server answers that must not leak or mislead', () => {
  it('an unknown schedule channel is an error, not the first channel', () => {
    expect(getLiveTvSchedule('nope')).toMatchObject({ ok: false, items: [] });
    expect(getLiveTvSchedule('x'.repeat(500)).error.length).toBeLessThan(100);
  });
  it('an unknown video channel id is echoed at most 64 characters', async () => {
    expect((await getLiveTvVideos('y'.repeat(500))).error.length).toBeLessThan(100);
  });
  it('a failing handler answers a fixed 500 message, not the error text', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = { head: null, body: '' };
    const res = { writeHead: (c) => { out.head = c; }, setHeader() {}, end: (b) => { out.body = b; }, statusCode: 0 };
    const req = { method: 'GET', url: '/api/livetv/schedule?channel=dd-news', headers: {} };
    const orig = Object.getOwnPropertyDescriptor(URL.prototype, 'searchParams');
    Object.defineProperty(URL.prototype, 'searchParams', { get() { throw new Error('secret internal detail'); }, configurable: true });
    try { await handleLiveTvApi(req, res); } finally { Object.defineProperty(URL.prototype, 'searchParams', orig); }
    expect(out.body).not.toContain('secret internal detail');
    expect(JSON.parse(out.body)).toEqual({ ok: false, error: 'Live TV is unavailable' });
  });
});
