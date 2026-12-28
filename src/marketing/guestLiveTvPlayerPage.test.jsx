// F556: what the signed-out Live TV page mounts, from opening it to stopping a check.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from '../shell/hookHarness.js';

const h = vi.hoisted(() => ({ hls: null, youtube: null, capture: null, requests: [], ytMute: null }));
vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../shell/liveTv/useHlsPlayer.js', () => ({
  useHlsPlayer: (active, options) => {
    h.hls = { ...h.hls, active, options };
    return { mediaRef: h.hls.mediaRef, getAudioTap: () => null, requestMute: (muted) => { h.hls.mediaRef.current.muted = muted; options.onMutedChange(muted); } };
  },
}));
vi.mock('../shell/liveTv/useYoutubePlayer.js', () => ({
  useYoutubePlayer: (active, options) => {
    h.youtube = { active, options };
    return { iframeRef: { current: null }, requestMute: h.ytMute, isAudible: () => true };
  },
}));
vi.mock('../lib/factcheck/capture.js', async (importOriginal) => ({
  ...(await importOriginal()),
  isElementCaptureSupported: Boolean, isMicrophoneSupported: () => true, isSupported: () => false,
  startCapture: (options) => h.capture(options),
}));
const { default: Page } = await import('./guestLiveTvPlayerPage.jsx');
const { HlsControls } = await import('../shell/liveTv/HlsControls.jsx');
const { FactCheckPanel } = await import('../shell/factcheck/FactCheckPanel.jsx');
const { ChannelBar } = await import('../shell/liveTv/ChannelBar.jsx');
const { default: Challenge } = await import('./guestLiveTvPlayerChallenge.jsx');
const { default: Dialog } = await import('./GuestLiveTvDialog.jsx');

const sansad = { id: 'sansad-tv', name: 'Sansad TV 1', status: 'live', hlsUrl: 'https://example.test/lok.m3u8' };
const news = { id: 'dd-news', name: 'DD News', status: 'live', defaultVideoId: 'abc123def45' };
const outbound = { id: 'yt-only', name: 'On YouTube', status: 'live', defaultVideoId: 'abc123def46', playsOnYouTubeOnly: true };
const embedUrl = 'https://www.youtube-nocookie.com/embed/abc123def45?autoplay=1&mute=1&playsinline=1';
let first;
let refusal;

async function answer(url, options = {}) {
  h.requests.push(`${options.method || 'GET'} ${url}`);
  const now = Date.now();
  const body = refusal && options.method === 'POST' ? { status: refusal } : url.includes('channel_id') ? { status: 'ready', channel: { ...news, embedUrl } }
    : options.method === 'POST' && url === '/api/livetv/preview' ? {
      status: 'active', minutes: 5, channel: first === news ? { ...news, embedUrl } : first, stream_url: first.hlsUrl,
      started_at: new Date(now).toISOString(), server_now: new Date(now).toISOString(), expires_at: new Date(now + 300000).toISOString(),
    } : url === '/api/livetv/preview' ? { status: 'ready', channels: [sansad, news, outbound], lists: [], activeChannelId: first.id } : {};
  return new Response(JSON.stringify(body));
}
const settle = () => new Promise((resolve) => { setTimeout(resolve, 5); });
const render = () => harness.render(Page, {});
async function open(channel) {
  first = channel;
  render();
  await settle();
  return render();
}
const find = (tree, type) => [...elements(tree)].find((e) => e.type === type);
const text = (node) => [node].flat(Infinity).map((n) => (n?.props ? text(n.props.children) : typeof n === 'string' || typeof n === 'number' ? n : '')).join('');
const controls = (tree) => find(tree, FactCheckPanel).props.preview.controls;
const primary = (tree) => [...elements(controls(tree))].find((e) => e.type === 'button' && /primary/.test(e.props.className));
async function pass(tree) {
  find(tree, 'video')?.props.onCanPlay();
  render();
  find(controls(render()), Challenge).props.onToken('fixture-token');
  return render();
}

beforeEach(() => {
  harness.reset();
  h.requests = [];
  refusal = null;
  h.ytMute = vi.fn();
  h.hls = { mediaRef: { current: { readyState: 4, muted: true, paused: false, play: async () => {}, pause: vi.fn() } } };
  h.capture = vi.fn(async () => ({ stop: async () => {} }));
  vi.stubGlobal('fetch', vi.fn(answer));
  vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('window', { location: { origin: 'https://example.test' } });
  vi.stubEnv('VITE_F556_TURNSTILE_SITE_KEY', 'fixture-site-key');
});
afterEach(() => { harness.unmount(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('the signed-out Live TV page', () => {
  it('plays a stream channel muted on open, with its own controls and no paid request', async () => {
    const tree = await open(sansad);
    expect(find(tree, 'video').props).toMatchObject({ muted: true, autoPlay: true, playsInline: true });
    expect(find(tree, 'video').props['aria-hidden']).toBeFalsy();
    expect(h.hls).toMatchObject({ active: true, options: { src: sansad.hlsUrl } });
    expect(h.hls.options.autoPlay).not.toBe(false);
    expect(find(tree, HlsControls).props.muted).toBe(true);
    expect(h.requests).toEqual(['GET /api/livetv/preview']);
    expect(h.capture).not.toHaveBeenCalled();
  });

  it('plays a YouTube channel in its own muted player on open, with nothing of ours over it', async () => {
    const tree = await open(news);
    const src = new URL(find(tree, 'iframe').props.src);
    expect(src.pathname).toBe('/embed/abc123def45');
    expect(Object.fromEntries(src.searchParams)).toMatchObject({ autoplay: '1', mute: '1', playsinline: '1' });
    const box = [...elements(tree)].find((e) => e.props.className === 'ltv-video-container');
    expect([...elements(box.props.children)].map((e) => e.type)).toEqual(['iframe']);
    expect(h.requests).toEqual(['GET /api/livetv/preview', 'GET /api/livetv/preview?channel_id=dd-news']);
  });

  it('plays the next channel muted, even after the visitor unmuted the last one', async () => {
    let tree = await open(sansad);
    find(tree, HlsControls).props.onToggleMute();
    tree = render();
    expect(find(tree, HlsControls).props.muted).toBe(false);
    find(tree, ChannelBar).props.onSelectChannel(news);
    await settle();
    tree = render();
    expect(find(tree, 'video')).toBeUndefined();
    expect(new URL(find(tree, 'iframe').props.src).searchParams.get('mute')).toBe('1');
    expect(primary(await pass(tree)).props.children).toMatch(/^Unmute and check/);
  });

  it('unmutes and starts checking with one button, then stops both', async () => {
    let tree = await pass(await open(sansad));
    expect(text(primary(tree))).toBe('Unmute and check for 5 minutes');
    primary(tree).props.onClick();
    await settle();
    tree = render();
    expect(h.hls.mediaRef.current.muted).toBe(false);
    expect(h.requests.filter((r) => r.startsWith('POST'))).toEqual(['POST /api/livetv/preview']);
    expect(find(tree, FactCheckPanel).props).toMatchObject({ isMuted: false, view: { session: { status: 'running' } }, preview: { playing: true } });
    find(tree, FactCheckPanel).props.onStop();
    tree = render();
    expect(h.hls.mediaRef.current.pause).toHaveBeenCalled();
    expect(h.hls.active).toBe(false);
    expect(find(tree, 'video')).toBeUndefined();
    expect(find(tree, Dialog).props.ended).toBe(true);
  });

  it('unmutes a YouTube player in place, and mounts it with sound when it does not answer', async () => {
    let tree = await pass(await open(news));
    const before = find(tree, 'iframe').props.src;
    primary(tree).props.onClick();
    await settle();
    tree = render();
    expect(h.ytMute.mock.calls).toEqual([[false]]);
    expect(find(tree, 'iframe').props.src).toBe(before);
    h.youtube.options.onFallback();
    expect(new URL(find(render(), 'iframe').props.src).searchParams.get('mute')).toBe('0');
  });

  it('resumes a running trial from a muted feed, and warns about mute only while checking', async () => {
    let tree = await open(sansad);
    const now = Date.now();
    fetch.mockImplementation(async (url) => new Response(JSON.stringify(url === '/api/livetv/preview' ? {
      status: 'active', minutes: 5, channel: sansad, stream_url: sansad.hlsUrl, started_at: new Date(now - 60000).toISOString(),
      server_now: new Date(now).toISOString(), expires_at: new Date(now + 240000).toISOString(),
    } : { channels: [sansad], lists: [] })));
    harness.unmount(); harness.reset();
    tree = await open(sansad);
    expect(find(tree, 'video').props.muted).toBe(true);
    expect(find(tree, FactCheckPanel).props).toMatchObject({ isMuted: false, view: { session: { status: 'running' } } });
    find(tree, 'video').props.onCanPlay();
    tree = render();
    expect(text(primary(tree))).toBe('Unmute and check for the remaining time');
    primary(tree).props.onClick();
    await settle();
    find(render(), HlsControls).props.onToggleMute();
    tree = render();
    expect(find(tree, FactCheckPanel).props.isMuted).toBe(true);
    find(tree, FactCheckPanel).props.onUnmute();
    expect(h.hls.mediaRef.current.muted).toBe(false);
  });

  it('keeps a YouTube feed on screen and says why when a start is refused', async () => {
    refusal = 'rate_limited';
    primary(await pass(await open(news))).props.onClick();
    await settle();
    const tree = render();
    expect(new URL(find(tree, 'iframe').props.src).searchParams.get('mute')).toBe('1');
    expect(h.ytMute).not.toHaveBeenCalled();
    expect(text(find(controls(tree), 'p'))).toBe('Too many preview requests. Try again later.');
    expect(primary(tree)).toBeUndefined();
  });

  it('needs verification before the button works, and offers no preview for a channel that only plays on YouTube', async () => {
    let tree = await open(sansad);
    find(tree, 'video').props.onCanPlay();
    tree = render();
    expect(primary(tree).props.disabled).toBe(true);
    find(tree, ChannelBar).props.onSelectChannel(outbound);
    tree = render();
    expect(text(find(tree, 'a'))).toBe('Watch on YouTube');
    expect(primary(tree)).toBeUndefined();
    expect(find(controls(tree), Challenge)).toBeUndefined();
  });

  it('offers a retry when the stream cannot play', async () => {
    await open(sansad);
    h.hls.options.onError('hls-fatal');
    let tree = render();
    expect(find(tree, 'video')).toBeUndefined();
    const retry = [...elements(controls(tree))].find((e) => e.type === 'button' && text(e) === 'Try the feed again');
    retry.props.onClick();
    tree = render();
    expect(find(tree, 'video')).toBeTruthy();
  });
});
