// F503 (LTV-3): while a fact-check session runs on a device without tab sharing (a phone: the stream or microphone
// route), Reload feed is not a one-tap action. The first tap only arms it and says what it does ("Reload ends the
// fact-check. Tap again to reload."); a second tap within RELOAD_ARM_MS reloads; otherwise it disarms. Idle, and where tab
// sharing works (a reload does not touch a shared tab's capture), one tap reloads as before. Real page, hook harness.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from './hookHarness.js';

const h = vi.hoisted(() => ({ channels: [], fcView: null, tabSharing: false, hlsPlayer: null }));

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/liveTvClient.js', () => {
  const never = () => new Promise(() => {});
  return {
    fetchLiveTvChannels: async () => ({ ok: true, channels: h.channels, lists: LISTS, categories: ['NEWS'] }),
    fetchLiveTvVideos: () => Promise.resolve({ ok: true, dataOrigin: 'youtube-api', status: 'recent', liveVideo: null, recentVideos: [] }),
    fetchLiveTvSchedule: never, fetchLiveTvArchive: never,
  };
});
vi.mock('./factcheck/useFactCheck.js', () => ({
  useFactCheck: () => ({ view: h.fcView, tabSharing: h.tabSharing, actions: { confirm() {}, choose() {} } }),
}));
vi.mock('./liveTv/useYoutubePlayer.js', () => ({
  useYoutubePlayer: () => ({ iframeRef: { current: null }, requestMute: () => {}, seekS: () => false, getPositionS: () => null, getPosition: () => null }),
}));
vi.mock('./liveTv/useHlsPlayer.js', () => ({ useHlsPlayer: () => h.hlsPlayer, useHlsAutoRetry: () => {} }));
const { default: LiveTvPage } = await import('./LiveTvPage.jsx');
const { HlsControls, RELOAD_ARM_MS, RELOAD_ARMED_TEXT } = await import('./liveTv/HlsControls.jsx');

const LISTS = [{ id: 'top-hi', name: 'Top · Hindi news', short: 'Hindi', kind: 'top' }];
const CURATED = 'abcdefghijk';
const ytChannel = (over = {}) => ({
  id: 'dd-news', name: 'DD News', category: 'NEWS', status: 'recent', lang: 'Hindi', lists: ['top-hi'], deskId: 'national',
  defaultVideoId: CURATED, embedUrl: `https://www.youtube-nocookie.com/embed/${CURATED}?autoplay=1&mute=1&playsinline=1`, ...over,
});
const hlsChannel = () => ({
  id: 'sansad-tv', name: 'Sansad TV 1', category: 'POLITICS', lang: 'Hindi', status: 'live', lists: ['top-hi'], source: 'hls',
  hlsUrl: 'https://playhls.media.nic.in/hls/live/lstv/lstv.m3u8', streamId: 'nic-lstv',
});
const idle = { flag: { available: true }, rechecks: {}, session: { status: 'idle', claims: [], transcript: [] } };
const running = { flag: { available: true }, rechecks: {}, session: { status: 'running', claims: [], transcript: [], silentFor: 0 } };

const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const render = () => harness.render(LiveTvPage, { open: true, onClose() {} });
const find = (out, pred) => [...elements(out)].find(pred);
const hasClass = (e, name) => (e.props?.className || '').split(/\s+/).includes(name);
const textOf = (n) => (Array.isArray(n) ? n.map(textOf).join('') : n && typeof n === 'object' ? textOf(n.props?.children) : typeof n === 'string' ? n : '');
async function open(channels, { view = running, tabSharing = false } = {}) {
  h.channels = channels; h.fcView = view; h.tabSharing = tabSharing;
  render(); await flush(); render(); await flush();
  return render();
}

// The three places Reload feed is drawn, and what shows a reload happened (the player's key changes).
const ytReload = (out) => [...elements(find(out, (e) => hasClass(e, 'ltv-ytbar')))].find((e) => e.type === 'button' && /^Reload/.test(e.props['aria-label']));
const oldReload = (out) => [...elements(find(out, (e) => hasClass(e, 'ltv-player-controls')))].find((e) => e.type === 'button' && /Reload/.test(e.props.title));
const iframeKey = (out) => find(out, (e) => e.type === 'iframe').key;
const videoKey = (out) => find(out, (e) => e.type === 'video').key;

beforeEach(() => {
  harness.reset();
  harness.refFactory = null;
  vi.useFakeTimers();
  h.hlsPlayer = { mediaRef: { current: null }, requestMute: vi.fn(), seekS: () => false, getPositionS: () => 7, getPosition: () => ({ positionS: 7, playerState: 1 }) };
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('F503 Reload feed while a phone session runs', () => {
  it('YouTube row: one tap does not reload; it arms the button with a visible reason; the second tap reloads', async () => {
    let out = await open([ytChannel()]);
    const before = iframeKey(out);
    ytReload(out).props.onClick();
    out = render();
    expect(iframeKey(out)).toBe(before);
    const armed = ytReload(out);
    expect(armed.props['aria-label']).toBe(RELOAD_ARMED_TEXT);
    expect(textOf(armed)).toContain(RELOAD_ARMED_TEXT);
    expect(armed.props['data-armed']).toBe('true');
    armed.props.onClick();
    out = render();
    expect(iframeKey(out)).not.toBe(before);
    expect(ytReload(out).props['aria-label']).toBe('Reload feed');
  });
  it('stream bar: one tap on the bar\'s Reload feed does not reload the stream; the bar is told it is armed; the second tap reloads', async () => {
    let out = await open([hlsChannel()]);
    const before = videoKey(out);
    find(out, (e) => e.type === HlsControls).props.onReload();
    out = render();
    expect(videoKey(out)).toBe(before);
    const bar = find(out, (e) => e.type === HlsControls);
    expect(bar.props.reloadArmed).toBe(true);
    bar.props.onReload();
    out = render();
    expect(videoKey(out)).not.toBe(before);
  });
  it('the old Reload Feed button (the card chip on phones) needs the second tap too', async () => {
    let out = await open([ytChannel()]);
    const before = iframeKey(out);
    oldReload(out).props.onClick();
    out = render();
    expect(iframeKey(out)).toBe(before);
    expect(textOf(oldReload(out))).toContain(RELOAD_ARMED_TEXT);
    oldReload(out).props.onClick();
    expect(iframeKey(render())).not.toBe(before);
  });
  it('disarms after RELOAD_ARM_MS: a tap after that only arms again', async () => {
    let out = await open([ytChannel()]);
    const before = iframeKey(out);
    ytReload(out).props.onClick();
    render();
    vi.advanceTimersByTime(RELOAD_ARM_MS + 1);
    out = render();
    expect(ytReload(out).props['aria-label']).toBe('Reload feed');
    ytReload(out).props.onClick();
    out = render();
    expect(iframeKey(out)).toBe(before);
  });
});

describe('F503 Reload feed is unchanged when no phone session runs', () => {
  it('idle: one tap reloads', async () => {
    const out = await open([ytChannel()], { view: idle });
    const before = iframeKey(out);
    ytReload(out).props.onClick();
    expect(iframeKey(render())).not.toBe(before);
  });
  it('a session on a device with tab sharing (a computer): one tap reloads, the button is never armed', async () => {
    const out = await open([ytChannel()], { tabSharing: true });
    const before = iframeKey(out);
    oldReload(out).props.onClick();
    const after = render();
    expect(iframeKey(after)).not.toBe(before);
    expect(textOf(oldReload(after))).toBe('Reload Feed');
  });
});
