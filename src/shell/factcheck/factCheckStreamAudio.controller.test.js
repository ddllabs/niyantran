// F554: the controller's side of the iPhone stream-data capture and of the factcheck_capture diagnostics.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { captureClientInfo, createFactCheckController } from './factCheckController.js';

const OPTS = { onPiece() {}, onEnded() {}, onError() {} };
const hlsVideo = () => ({ muted: false, paused: false, volume: 1, isConnected: true });

function setup({ platform = 'ios', element = hlsVideo(), tap = null, handle = null, wakeEnv = {}, video = { videoId: 'nic-lstv', videoKind: 'live' }, phoneCapture, player = null, withTap = true } = {}) {
  const handlers = {};
  const views = [];
  const session = { stop: vi.fn(async () => {}), reset: vi.fn(), choose: vi.fn(), cancelChoice: vi.fn(), start: vi.fn(async () => {}) };
  const media = { el: element, tap };
  const startCapture = vi.fn(async (o) => handle ?? ({ stop() {}, path: o.microphone ? 'microphone' : o.segments ? 'segments' : 'mediaElementSource', sampleRate: 48000 }));
  const track = vi.fn();
  const controller = createFactCheckController({
    createSession: (h) => { Object.assign(handlers, h); return session; },
    readFlag: async () => ({ available: true, creditsPerMinute: 500, recheckCredits: null, sharing: null, userId: 'u1', ...(phoneCapture ? { phoneCapture } : {}) }),
    supported: () => false,
    credits: { available: () => 1000, refresh: async () => {}, subscribe: () => () => {} },
    client: { videoView: vi.fn(async () => ({ ok: true, stretches: [] })) },
    startCapture, onChange: (v) => views.push(v), mediaTest: () => false,
    getMediaElement: () => media.el, elementSupported: () => true, microphoneSupported: () => true,
    ...(withTap ? { getSegmentTap: () => media.tap } : {}),
    platform: () => platform, wakeEnv, track, player: () => player,
  });
  controller.setVideo(video);
  controller.setTarget(`ch|live|${video.videoId}`);
  return { controller, startCapture, handlers, views, last: () => views.at(-1), media, session, track };
}
const ensure = async (t) => { await t.controller.load(); t.controller.choose(); return t.handlers; };

afterEach(() => { vi.restoreAllMocks(); });

describe('F554 the page player\'s fragment tap reaches the capture on the stream route', () => {
  it('hands the tap to the capture with the <video>; the route on screen and in the event stays "element"', async () => {
    const tap = { hasAudio: () => true, subscribe: () => () => {} };
    const t = setup({ tap });
    const h = await ensure(t);
    const handle = await h.capture(OPTS);
    const call = t.startCapture.mock.calls[0][0];
    expect(call.element).toBe(t.media.el);
    expect(call.segments).toBe(tap);
    expect(handle.path).toBe('segments');
    expect(t.last().capture.route).toBe('element');
    expect(t.last().capture.lastCapture).toBe('element');
    t.handlers.onChange({ status: 'running', claims: [], transcript: [] });
    t.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason: 'user' });
    expect(t.track.mock.calls[0][1].route).toBe('element');
  });

  it('the tap is read when the capture starts, so a reloaded stream gives its new one', async () => {
    const t = setup({ tap: { id: 1 } });
    const h = await ensure(t);
    t.media.tap = { id: 2 };
    await h.capture(OPTS);
    expect(t.startCapture.mock.calls[0][0].segments).toEqual({ id: 2 });
  });

  it('no tap (no hls.js, or a page that gives none): the capture call is what it was', async () => {
    for (const t of [setup({ tap: null }), setup({ withTap: false })]) {
      const h = await ensure(t);
      await h.capture(OPTS);
      expect(t.startCapture.mock.calls[0][0]).not.toHaveProperty('segments');
    }
    const broken = setup({ tap: { id: 1 } });
    Object.defineProperty(broken.media, 'tap', { get() { throw new Error('gone'); } }); // the page's getter throws
    const h = await ensure(broken);
    await h.capture(OPTS);
    expect(broken.startCapture.mock.calls[0][0]).not.toHaveProperty('segments');
  });

  it('the microphone route never gets the tap', async () => {
    const t = setup({ tap: { id: 1 }, phoneCapture: { enabled: true, element: false, microphone: true } });
    const h = await ensure(t);
    await h.capture(OPTS);
    const call = t.startCapture.mock.calls[0][0];
    expect(call.microphone).toBe(true);
    expect(call).not.toHaveProperty('segments');
  });

  it('a stream reload still ends a session on the segments path through the ordinary stop', async () => {
    const t = setup({ tap: { id: 1 } });
    const h = await ensure(t);
    await h.capture(OPTS);
    t.handlers.onChange({ status: 'running', claims: [], transcript: [] });
    t.media.el = hlsVideo(); // "Reload stream" mounted a new <video>
    t.controller.mediaChanged();
    expect(t.session.stop).toHaveBeenCalledWith('stream_reloaded');
  });
});

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  iphone171: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  iphoneFirefox: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15',
  iphoneEdge: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/131.0.2903.68 Version/18.0 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  androidSamsung: 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
  androidFirefox: 'Mozilla/5.0 (Android 12.1; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0',
  desktopChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  desktopEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  desktopSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
};
const DIAG_KEYS = ['agc', 'audioSession', 'browser', 'ec', 'micRate', 'muted', 'ns', 'os', 'path', 'paused', 'peak', 'pieces', 'playback', 'rate', 'silentPieces', 'speed', 'volume'];

describe('F554 captureClientInfo: the OS version and the browser family from the user agent, nothing else', () => {
  it.each([
    ['iphone', 5, { os: 18, browser: 'safari' }],
    ['iphone171', 5, { os: 17.1, browser: 'safari' }],
    ['iphoneChrome', 5, { os: 18.1, browser: 'chrome' }],
    ['iphoneFirefox', 5, { os: 18.1, browser: 'firefox' }],
    ['iphoneEdge', 5, { os: 18.1, browser: 'edge' }],
    ['ipad', 5, { os: 18.2, browser: 'safari' }],
    ['androidChrome', 5, { os: 14, browser: 'chrome' }],
    ['androidSamsung', 5, { os: 13, browser: 'samsung' }],
    ['androidFirefox', 5, { os: 12.1, browser: 'firefox' }],
    ['desktopChrome', 0, { os: null, browser: 'chrome' }],
    ['desktopEdge', 0, { os: null, browser: 'edge' }],
    ['desktopSafari', 0, { os: null, browser: 'safari' }],
  ])('%s', (name, maxTouchPoints, want) => {
    expect(captureClientInfo({ userAgent: UA[name], maxTouchPoints })).toEqual(want);
  });
  it('an OS version is a number from 0 to 999, the bound the server checks; beyond it, null', () => {
    const ua = (v) => `Mozilla/5.0 (Linux; Android ${v}; X) Chrome/131.0.0.0 Mobile Safari/537.36`;
    expect(captureClientInfo({ userAgent: ua('999') }).os).toBe(999);
    expect(captureClientInfo({ userAgent: ua('999.5') }).os).toBeNull();
    expect(captureClientInfo({ userAgent: ua('1000') }).os).toBeNull();
  });
  it('an unknown or missing user agent: null and "other"', () => {
    expect(captureClientInfo({ userAgent: 'SomethingElse/1.0' })).toEqual({ os: null, browser: 'other' });
    expect(captureClientInfo(undefined)).toEqual({ os: null, browser: 'other' });
  });
});

describe('F554 the factcheck_capture event of a phone-route session carries a diag object of fixed keys', () => {
  const piece = (t, peak, silent = peak < 0.001) => t.startCapture.mock.calls[0][0].onPiece({ seq: 0, peak, silent });
  const sent = (t) => {
    expect(t.track).toHaveBeenCalledTimes(1);
    const [name, props] = t.track.mock.calls[0];
    expect(name).toBe('factcheck_capture');
    expect(Object.keys(props).sort()).toEqual(['diag', 'outcome', 'platform', 'route']);
    expect(Object.keys(props.diag).sort()).toEqual(DIAG_KEYS);
    return props;
  };

  it('the stream route on an iPhone through the segments path', async () => {
    const wakeEnv = { navigator: { userAgent: UA.iphone, maxTouchPoints: 5, audioSession: { type: 'auto' } } };
    const t = setup({ tap: { id: 1 }, wakeEnv, handle: { stop() {}, path: 'segments', sampleRate: 48000 } });
    const h = await ensure(t);
    await h.capture(OPTS);
    t.handlers.onChange({ status: 'running', claims: [], transcript: [] });
    piece(t, 0.1);
    piece(t, 0);
    piece(t, 0.25674);
    t.media.el.volume = 0.5;
    t.media.el.playbackRate = 1.25;
    t.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason: 'user' });
    expect(sent(t)).toEqual({
      route: 'element', platform: 'ios', outcome: 'ok',
      diag: {
        path: 'segments', rate: 48000, pieces: 3, silentPieces: 1, peak: 0.257,
        ec: null, ns: null, agc: null, micRate: null, audioSession: 'auto',
        muted: false, volume: 0.5, paused: false, speed: 1.25, playback: 'hls', os: 18, browser: 'safari',
      },
    });
  });

  it('the stream route without hls.js says native; with hls.js but no tap (Android) it says hls by the blob: source', async () => {
    const native = setup({ element: { ...hlsVideo(), currentSrc: 'https://playhls.media.nic.in/hls/live/lstv/lstv.m3u8' } });
    await (await ensure(native)).capture(OPTS);
    native.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason: 'user' });
    expect(sent(native).diag).toMatchObject({ path: 'mediaElementSource', playback: 'native', pieces: 0, silentPieces: 0, peak: null });
    const android = setup({ platform: 'android', element: { ...hlsVideo(), currentSrc: 'blob:https://www.nter.pro/1f0c' }, wakeEnv: { navigator: { userAgent: UA.androidChrome } } });
    await (await ensure(android)).capture(OPTS);
    android.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason: 'user' });
    expect(sent(android).diag).toMatchObject({ playback: 'hls', os: 14, browser: 'chrome', audioSession: null });
  });

  it('the microphone route: what the browser applied to the microphone, and the page player at the end', async () => {
    const wakeEnv = { navigator: { userAgent: UA.iphoneChrome, maxTouchPoints: 5, audioSession: { type: 'play-and-record' } } };
    const player = { muted: false, playing: true };
    const handle = { stop() {}, path: 'microphone', sampleRate: 48000, settings: { echoCancellation: false, noiseSuppression: true, autoGainControl: false, sampleRate: 44100 } };
    const t = setup({ element: null, wakeEnv, handle, player, video: { videoId: 'abcdefghijk', videoKind: 'live' } });
    const h = await ensure(t);
    await h.capture(OPTS);
    t.handlers.onChange({ status: 'running', claims: [], transcript: [] });
    piece(t, 0);
    piece(t, 0.0004);
    player.playing = false;
    t.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason: 'not_heard' });
    expect(sent(t)).toEqual({
      route: 'microphone', platform: 'ios', outcome: 'silent',
      diag: {
        path: 'microphone', rate: 48000, pieces: 2, silentPieces: 2, peak: 0,
        ec: false, ns: true, agc: false, micRate: 44100, audioSession: 'play-and-record',
        muted: false, volume: null, paused: true, speed: null, playback: 'youtube', os: 18.1, browser: 'chrome',
      },
    });
  });

  it('a refused capture still sends the fixed keys, with nothing measured', async () => {
    const t = setup({ element: null, video: { videoId: 'abcdefghijk', videoKind: 'live' } });
    t.startCapture.mockRejectedValueOnce(Object.assign(new Error('x'), { reason: 'denied' }));
    const h = await ensure(t);
    await expect(h.capture(OPTS)).rejects.toBeTruthy();
    expect(sent(t)).toEqual({
      route: 'microphone', platform: 'ios', outcome: 'refused',
      diag: {
        path: null, rate: null, pieces: 0, silentPieces: 0, peak: null, ec: null, ns: null, agc: null, micRate: null,
        audioSession: null, muted: null, volume: null, paused: null, speed: null, playback: 'youtube', os: null, browser: 'other',
      },
    });
  });

  it('never free text: values outside the closed sets and bounds are sent as "other" or null', async () => {
    const wakeEnv = { navigator: { userAgent: UA.iphone, maxTouchPoints: 5, audioSession: { type: 'something new <b>' } } };
    const handle = { stop() {}, path: 'a path nobody listed', sampleRate: 'fast', settings: { echoCancellation: 'yes', sampleRate: -1 } };
    const t = setup({ element: { muted: 'no', paused: 1, volume: NaN, playbackRate: 99, isConnected: true }, wakeEnv, handle, video: { videoId: 'a title, typed', videoKind: 'live' } });
    const h = await ensure(t);
    await h.capture(OPTS);
    piece(t, 7);
    piece(t, 'loud');
    t.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason: 'user' });
    expect(sent(t).diag).toEqual({
      path: null, rate: null, pieces: 2, silentPieces: 0, peak: 1, ec: null, ns: null, agc: null, micRate: null,
      audioSession: 'other', muted: null, volume: null, paused: null, speed: null, playback: 'native', os: 18, browser: 'safari',
    });
  });
});

describe('F554 diagnostics never cost the session its one event', () => {
  it('when building diag throws, the three base props are still sent, without it', async () => {
    const state = { broken: false };
    const element = { muted: false, paused: false, isConnected: true, get volume() { if (state.broken) throw new Error('gone'); return 1; } };
    const t = setup({ element });
    const h = await ensure(t);
    await h.capture(OPTS);
    t.handlers.onChange({ status: 'running', claims: [], transcript: [] });
    t.startCapture.mock.calls[0][0].onPiece({ seq: 0, peak: 0.3, silent: false });
    state.broken = true;
    t.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason: 'user' });
    expect(t.track).toHaveBeenCalledTimes(1);
    expect(t.track.mock.calls[0][1]).toEqual({ route: 'element', platform: 'ios', outcome: 'ok' });
  });
});
