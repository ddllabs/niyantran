// F491: the hidden test of fact-check on direct streams. With the switch off every decision is today's; with it
// on, an HLS channel with a live <video> is supported on any device and captured from that element.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { createFactCheckController } from './factCheckController.js';

const ON = { available: true, creditsPerMinute: 500, userId: 'u1' };
const OPTS = { onPiece() {}, onEnded() {}, onError() {} };

// desktop: tab sharing works (isSupported true); phone: it does not
function setup({ device = 'desktop', mediaTest = false, element = null, elementSupported = () => true, handle = { stop() {}, path: 'captureStream', sampleRate: 16000 } } = {}) {
  const handlers = {};
  const views = [];
  const session = { stop: vi.fn(async () => {}), reset: vi.fn(), choose: vi.fn(), cancelChoice: vi.fn(), start: vi.fn(async () => {}), getState: () => ({ status: 'idle' }) };
  const createSession = vi.fn((h) => { Object.assign(handlers, h); return session; });
  const startCapture = vi.fn(async () => handle);
  const media = { el: element };
  const options = {
    createSession, readFlag: async () => ON, supported: () => device === 'desktop',
    credits: { available: () => 1000, refresh: async () => {}, subscribe: () => () => {} },
    client: { videoView: vi.fn(async () => ({ ok: true, stretches: [] })) },
    startCapture, onChange: (v) => views.push(v),
    mediaTest: () => mediaTest,
    getMediaElement: () => media.el,
    elementSupported,
  };
  const controller = createFactCheckController(options);
  return { controller, startCapture, handlers, views, last: () => views.at(-1), media, session };
}
const hlsVideo = () => ({ muted: true, captureStream() {} });
const ensure = async (t) => { await t.controller.load(); t.controller.choose(); return t.handlers; };

afterEach(() => { vi.restoreAllMocks(); });

describe('switch off: decisions are today\'s (pinned before the change)', () => {
  for (const device of ['desktop', 'phone']) {
    for (const channel of ['hls', 'youtube']) {
      it(`${device}, ${channel} channel: supported is the tab-sharing answer and capture gets the options unchanged`, async () => {
        const t = setup({ device, element: channel === 'hls' ? hlsVideo() : null });
        t.controller.setVideo({ videoId: channel === 'hls' ? 'nic-rstv' : 'abcdefghijk', videoKind: 'live' });
        const h = await ensure(t);
        expect(t.last().supported).toBe(device === 'desktop');
        await h.capture(OPTS);
        expect(t.startCapture).toHaveBeenCalledWith(OPTS);
        expect(Object.keys(t.startCapture.mock.calls[0][0])).toEqual(Object.keys(OPTS));
        expect(t.views.every((v) => !('mediaDiag' in v))).toBe(true);
      });
    }
  }
  it('the page reporting its <video> changes nothing', async () => {
    const t = setup({ device: 'phone', element: hlsVideo() });
    await ensure(t);
    const before = t.views.length;
    t.controller.mediaChanged();
    expect(t.views.length).toBe(before);
    expect(t.last().supported).toBe(false);
  });
  it('the external YouTube window keeps external: true', async () => {
    const t = setup({ element: null });
    t.controller.setVideo({ videoId: 'abcdefghijk', videoKind: 'live', external: true });
    const h = await ensure(t);
    await h.capture(OPTS);
    expect(t.startCapture).toHaveBeenCalledWith({ ...OPTS, external: true });
  });
});

describe('switch on', () => {
  it('phone + HLS channel with a live <video>: supported, and the capture reads that element', async () => {
    const element = hlsVideo();
    const t = setup({ device: 'phone', mediaTest: true, element });
    t.controller.setVideo({ videoId: 'nic-rstv', videoKind: 'live' });
    const h = await ensure(t);
    expect(t.last().supported).toBe(true);
    await h.capture(OPTS);
    const call = t.startCapture.mock.calls[0][0];
    expect(call.element).toBe(element);
    expect(call.onEnded).toBe(OPTS.onEnded);
    expect(call.onError).toBe(OPTS.onError);
    expect(call).not.toHaveProperty('external');
  });

  it('desktop + HLS channel also uses the element (no tab prompt)', async () => {
    const element = hlsVideo();
    const t = setup({ device: 'desktop', mediaTest: true, element });
    const h = await ensure(t);
    await h.capture(OPTS);
    expect(t.startCapture.mock.calls[0][0].element).toBe(element);
  });

  it('YouTube channel (no media element): unchanged on phone and desktop', async () => {
    for (const device of ['phone', 'desktop']) {
      const t = setup({ device, mediaTest: true, element: null });
      const h = await ensure(t);
      expect(t.last().supported).toBe(device === 'desktop');
      await h.capture(OPTS);
      expect(t.startCapture).toHaveBeenCalledWith(OPTS);
    }
  });

  it('an element this browser cannot read is today\'s answer', async () => {
    const t = setup({ device: 'phone', mediaTest: true, element: hlsVideo(), elementSupported: () => false });
    await ensure(t);
    expect(t.last().supported).toBe(false);
  });

  it('the element is looked up when the page says it changed, and when the capture starts', async () => {
    const t = setup({ device: 'phone', mediaTest: true, element: null });
    await ensure(t);
    expect(t.last().supported).toBe(false);
    t.media.el = hlsVideo();
    t.controller.mediaChanged();
    expect(t.last().supported).toBe(true);
    t.media.el = null; // the stream went down between render and the click
    await t.handlers.capture(OPTS);
    expect(t.startCapture).toHaveBeenCalledWith(OPTS);
  });
});

describe('switch on: the diagnostic', () => {
  async function running(handle = { stop() {}, path: 'mediaElementSource', sampleRate: 48000 }) {
    const t = setup({ device: 'phone', mediaTest: true, element: hlsVideo(), handle });
    const h = await ensure(t);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const opts = { ...OPTS, onPiece: vi.fn() };
    await h.capture(opts);
    const piece = (peak) => t.startCapture.mock.calls[0][0].onPiece({ seq: 0, peak });
    return { t, opts, piece, info };
  }

  it('says the path and rate once the capture starts, then counts pieces and the last peak', async () => {
    const { t, opts, piece, info } = await running();
    expect(t.last().mediaDiag).toEqual({ path: 'mediaElementSource', sampleRate: 48000, pieces: 0, peak: null, silent: false });
    piece(0.4321);
    expect(opts.onPiece).toHaveBeenCalledTimes(1); // the session still gets every piece
    expect(t.last().mediaDiag).toMatchObject({ pieces: 1, peak: 0.4321, silent: false });
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0][1]).toEqual({ path: 'mediaElementSource', sampleRate: 48000, pieces: 1, peak: 0.43 });
  });

  it('three silent pieces at the start are reported as silent, without stopping anything', async () => {
    const { t, piece } = await running();
    piece(0.0004); piece(0);
    expect(t.last().mediaDiag.silent).toBe(false);
    piece(0.0009);
    expect(t.last().mediaDiag.silent).toBe(true);
    expect(t.session.stop).not.toHaveBeenCalled();
    piece(0.2); // sound arrived after all
    expect(t.last().mediaDiag.silent).toBe(false);
  });

  it('audio that drops later is reported again: the last three pieces decide', async () => {
    const { t, piece } = await running();
    piece(0.3); piece(0); piece(0);
    expect(t.last().mediaDiag.silent).toBe(false);
    piece(0);
    expect(t.last().mediaDiag.silent).toBe(true);
  });

  it('is cleared when the session goes back to idle', async () => {
    const { t } = await running();
    t.handlers.onChange({ status: 'idle', claims: [] });
    expect(t.last()).not.toHaveProperty('mediaDiag');
  });
});

describe('switch on: what the panel needs to word things for the stream', () => {
  it('says the element route is offered and which route the last capture used', async () => {
    const t = setup({ device: 'phone', mediaTest: true, element: hlsVideo() });
    const h = await ensure(t);
    expect(t.last().mediaTest).toEqual({ route: 'element', lastCapture: null });
    await h.capture(OPTS);
    expect(t.last().mediaTest).toEqual({ route: 'element', lastCapture: 'element' });
  });
  it('a YouTube channel with the switch on offers the tab route', async () => {
    const t = setup({ device: 'desktop', mediaTest: true, element: null });
    const h = await ensure(t);
    await h.capture(OPTS);
    t.controller.mediaChanged();
    t.handlers.onChange({ status: 'error', claims: [], error: { source: 'capture', reason: 'denied' } });
    expect(t.last().mediaTest).toEqual({ route: 'display', lastCapture: 'display' });
  });
  it('without the switch the view has no mediaTest key', async () => {
    const t = setup({ device: 'phone', element: hlsVideo() });
    await ensure(t);
    expect(t.views.every((v) => !('mediaTest' in v))).toBe(true);
  });
});

describe('switch on: a session whose <video> is replaced stops like a user stop', () => {
  async function runningOn(element) {
    const t = setup({ device: 'phone', mediaTest: true, element });
    const h = await ensure(t);
    t.controller.mediaChanged();
    await h.capture(OPTS);
    t.handlers.onChange({ status: 'running', claims: [] });
    return t;
  }
  it('the page reporting a new <video> (Reload stream) ends the session with stream_reloaded', async () => {
    const t = await runningOn({ ...hlsVideo(), isConnected: true });
    t.media.el = { ...hlsVideo(), isConnected: true };
    t.controller.mediaChanged();
    expect(t.session.stop).toHaveBeenCalledTimes(1);
    expect(t.session.stop).toHaveBeenCalledWith('stream_reloaded');
    t.controller.mediaChanged();
    expect(t.session.stop).toHaveBeenCalledTimes(1);
  });
  it('the stream going down (no <video>) ends it too', async () => {
    const t = await runningOn({ ...hlsVideo(), isConnected: true });
    t.media.el = null;
    t.controller.mediaChanged();
    expect(t.session.stop).toHaveBeenCalledWith('stream_reloaded');
  });
  it('the same <video> reported again changes nothing', async () => {
    const t = await runningOn({ ...hlsVideo(), isConnected: true });
    t.controller.mediaChanged();
    expect(t.session.stop).not.toHaveBeenCalled();
  });
  it('backstop: a piece from an element that has left the page ends the session', async () => {
    const el = { ...hlsVideo(), isConnected: true };
    const t = await runningOn(el);
    el.isConnected = false;
    t.startCapture.mock.calls[0][0].onPiece({ seq: 1, peak: 0.2 });
    expect(t.session.stop).toHaveBeenCalledWith('stream_reloaded');
  });
  it('backstop: a piece from an element that is no longer the page\'s current one ends the session', async () => {
    const t = await runningOn({ ...hlsVideo(), isConnected: true });
    t.media.el = { ...hlsVideo(), isConnected: true }; // replaced, but no render has reported it yet
    t.startCapture.mock.calls[0][0].onPiece({ seq: 1, peak: 0.2 });
    expect(t.session.stop).toHaveBeenCalledWith('stream_reloaded');
  });
  it('a session that is already over is not stopped again', async () => {
    const t = await runningOn({ ...hlsVideo(), isConnected: true });
    t.handlers.onChange({ status: 'ended', claims: [], endReason: 'user' });
    t.media.el = null;
    t.controller.mediaChanged();
    expect(t.session.stop).not.toHaveBeenCalled();
  });
});
