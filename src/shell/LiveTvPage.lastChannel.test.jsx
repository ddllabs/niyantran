// 2026-12-03, phone Live TV round 2, item 8: on a phone the page opens on the channel and list watched last
// (localStorage nterLiveTvLast) if the channel still exists; #/livetv?channel=<id> wins; desktop opens as before.
// Real page, hook harness (as LiveTvPage.phone.test.jsx).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from './hookHarness.js';

const h = vi.hoisted(() => ({ channels: [], lists: [], videoReads: [] }));

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/liveTvClient.js', () => {
  const never = () => new Promise(() => {});
  return {
    fetchLiveTvChannels: async () => ({ ok: true, channels: h.channels, lists: h.lists, categories: ['NEWS'] }),
    fetchLiveTvVideos: (id) => { h.videoReads.push(id); return Promise.resolve({ ok: true, dataOrigin: 'youtube-api', status: 'recent', liveVideo: null, recentVideos: [] }); },
    fetchLiveTvSchedule: never, fetchLiveTvArchive: never,
  };
});
vi.mock('./factcheck/useFactCheck.js', () => ({
  useFactCheck: () => ({ view: { flag: { available: false }, rechecks: {}, session: { status: 'idle', claims: [], transcript: [] } }, actions: { confirm() {}, choose() {} } }),
}));
vi.mock('./liveTv/useYoutubePlayer.js', () => ({
  useYoutubePlayer: () => ({ iframeRef: { current: null }, requestMute() {}, seekS: () => false, getPositionS: () => null, getPosition: () => null }),
}));
vi.mock('./liveTv/useHlsPlayer.js', () => ({
  useHlsPlayer: () => ({ mediaRef: { current: null }, requestMute() {}, seekS: () => false, getPositionS: () => null, getPosition: () => null }),
  useHlsAutoRetry: () => {},
}));
const { default: LiveTvPage } = await import('./LiveTvPage.jsx');
const { ChannelBar } = await import('./liveTv/ChannelBar.jsx');

const yt = (id, name, list) => ({ id, name, category: 'NEWS', status: 'recent', lang: 'Hindi', lists: [list], defaultVideoId: 'abcdefghijk', embedUrl: 'https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1&mute=1&playsinline=1' });
const LISTS = [{ id: 'top-hi', name: 'Top · Hindi news', short: 'Hindi', kind: 'top' }, { id: 'top-en', name: 'Top · English news', short: 'English', kind: 'top' }];
const CHANNELS = [yt('dd-news', 'DD News', 'top-hi'), yt('aaj-tak', 'Aaj Tak', 'top-hi'), yt('wion', 'WION', 'top-en')];

const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const render = () => harness.render(LiveTvPage, { open: true, onClose() {} });
const bar = (out) => [...elements(out)].find((e) => e.type === ChannelBar);
let stored;
function setWindow({ phone, hash = '#/livetv', last = null, throwing = false }) {
  stored = new Map(last ? [['nterLiveTvLast', JSON.stringify(last)]] : []);
  const localStorage = throwing
    ? { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } }
    : { getItem: (k) => (stored.has(k) ? stored.get(k) : null), setItem: (k, v) => stored.set(k, String(v)) };
  globalThis.window = { matchMedia: () => ({ matches: phone, addEventListener() {}, removeEventListener() {} }), location: { origin: 'https://example.test', hash }, localStorage };
}
async function open(opts) {
  setWindow(opts);
  h.channels = CHANNELS; h.lists = LISTS;
  render(); await flush(); render(); await flush();
  return render();
}

beforeEach(() => { harness.reset(); h.videoReads = []; delete globalThis.window; });
afterEach(() => { delete globalThis.window; vi.restoreAllMocks(); });

describe('restoring the last channel on a phone', () => {
  it('opens on the remembered channel and list', async () => {
    const out = await open({ phone: true, last: { channelId: 'wion', list: 'top-en' } });
    expect(h.videoReads[0]).toBe('wion');
    expect(bar(out).props.activeChannelId).toBe('wion');
    expect(bar(out).props.initial).toEqual({ top: 'top-en' });
  });
  it('a channel that is gone falls back to the default one', async () => {
    const out = await open({ phone: true, last: { channelId: 'gone', list: 'top-en' } });
    expect(bar(out).props.activeChannelId).toBe('dd-news');
  });
  it('the address wins over the memory', async () => {
    const out = await open({ phone: true, hash: '#/livetv?channel=aaj-tak', last: { channelId: 'wion', list: 'top-en' } });
    expect(h.videoReads[0]).toBe('aaj-tak');
    expect(bar(out).props.activeChannelId).toBe('aaj-tak');
    expect(bar(out).props.initial).toEqual({ top: 'top-hi' });
  });
  it('storage that throws is ignored', async () => {
    const out = await open({ phone: true, throwing: true });
    expect(bar(out).props.activeChannelId).toBe('dd-news');
  });
});

describe('remembering', () => {
  it('a picked channel and a picked list are written', async () => {
    const out = await open({ phone: true });
    bar(out).props.onSelectChannel(CHANNELS[2]);
    let next = render(); await flush(); next = render();
    bar(next).props.onListChange('top-en');
    render(); await flush(); render();
    expect(JSON.parse(stored.get('nterLiveTvLast'))).toEqual({ channelId: 'wion', list: 'top-en' });
  });
});

describe('desktop', () => {
  it('opens on the default channel whatever is remembered', async () => {
    const out = await open({ phone: false, last: { channelId: 'wion', list: 'top-en' } });
    expect(h.videoReads[0]).toBe('dd-news');
    expect(bar(out).props.activeChannelId).toBe('dd-news');
    expect(bar(out).props.initial).toBeUndefined();
  });
});
