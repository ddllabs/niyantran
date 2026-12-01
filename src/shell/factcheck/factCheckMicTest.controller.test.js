// F492: fact-check through the device microphone. F493: public on devices without tab sharing (phones, Safari,
// Firefox); `mediaTest` in these tests is now the diagnostic switch only.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { createFactCheckController } from './factCheckController.js';

const ON = { available: true, creditsPerMinute: 500, userId: 'u1' };
const OPTS = { onPiece() {}, onEnded() {}, onError() {} };

function fakeWakeEnv() {
  const listeners = {};
  const sentinels = [];
  const doc = {
    visibilityState: 'visible',
    addEventListener: vi.fn((type, fn) => { (listeners[type] ||= new Set()).add(fn); }),
    removeEventListener: vi.fn((type, fn) => { listeners[type]?.delete(fn); }),
  };
  const request = vi.fn(async (type) => {
    const s = { type, released: false, release: vi.fn(async () => { s.released = true; }) };
    sentinels.push(s);
    return s;
  });
  const fire = (type) => { for (const fn of [...(listeners[type] || [])]) fn(); };
  return { env: { navigator: { wakeLock: { request } }, document: doc }, request, sentinels, doc, fire, listeners };
}

// desktop: tab sharing works (isSupported true); phone: it does not. mic: the microphone API exists.
function setup({ device = 'desktop', mediaTest = false, element = null, mic = true, handle = { stop() {}, path: 'microphone', sampleRate: 48000 }, wake = null, now = null } = {}) {
  const handlers = {};
  const views = [];
  const session = { stop: vi.fn(async () => {}), reset: vi.fn(), choose: vi.fn(), cancelChoice: vi.fn(), start: vi.fn(async () => {}), getState: () => ({ status: 'idle' }) };
  const createSession = vi.fn((h) => { Object.assign(handlers, h); return session; });
  const startCapture = vi.fn(async () => handle);
  const media = { el: element };
  const controller = createFactCheckController({
    createSession, readFlag: async () => ON, supported: () => device === 'desktop',
    credits: { available: () => 1000, refresh: async () => {}, subscribe: () => () => {} },
    client: { videoView: vi.fn(async () => ({ ok: true, stretches: [] })) },
    startCapture, onChange: (v) => views.push(v),
    mediaTest: () => mediaTest,
    getMediaElement: () => media.el,
    elementSupported: () => true,
    microphoneSupported: () => mic,
    track: () => {},
    ...(wake ? { wakeEnv: wake.env } : {}),
    ...(now ? { now } : {}),
  });
  return { controller, startCapture, handlers, views, last: () => views.at(-1), media, session };
}
const hlsVideo = () => ({ muted: true, captureStream() {} });
const ensure = async (t) => { await t.controller.load(); t.controller.choose(); return t.handlers; };

afterEach(() => { vi.restoreAllMocks(); });

// F493: the route no longer depends on the switch; the full route table is in factCheckPhoneRoute.controller.test.js.
describe('the microphone route without the switch (F493)', () => {
  it('desktop Chromium asks for no wake lock', async () => {
    const wake = fakeWakeEnv();
    const t = setup({ device: 'desktop', wake });
    const h = await ensure(t);
    await h.capture(OPTS);
    t.handlers.onChange({ status: 'running', claims: [] });
    wake.fire('visibilitychange');
    t.handlers.onChange({ status: 'ended', claims: [] });
    expect(wake.request).not.toHaveBeenCalled();
    expect(wake.doc.addEventListener).not.toHaveBeenCalled();
  });
  it('the start screen is told the microphone route before any capture', async () => {
    const t = setup({ device: 'phone' });
    await ensure(t);
    expect(t.last().capture).toEqual({ route: 'microphone', lastCapture: null, external: false, capable: true, platform: 'desktop', audible: false });
  });
  it('desktop with tab sharing keeps tab sharing even though a microphone exists', async () => {
    const t = setup({ device: 'desktop', mic: true });
    const h = await ensure(t);
    await h.capture(OPTS);
    expect(t.startCapture.mock.calls[0][0]).toBe(OPTS);
    expect(t.last()).not.toHaveProperty('capture');
  });
  it('a refused element capture does not fall back to the microphone', async () => {
    const t = setup({ device: 'phone', element: hlsVideo() });
    t.startCapture.mockRejectedValueOnce(Object.assign(new Error('x'), { reason: 'cross_origin' }));
    const h = await ensure(t);
    await expect(h.capture(OPTS)).rejects.toMatchObject({ reason: 'cross_origin' });
    expect(t.startCapture).toHaveBeenCalledTimes(1);
    expect(t.startCapture.mock.calls[0][0].element).toBeTruthy();
  });
  it('a silent element capture does not switch to the microphone mid-session', async () => {
    const t = setup({ device: 'phone', mediaTest: true, element: hlsVideo(), handle: { stop() {}, path: 'captureStream', sampleRate: 16000 } });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const h = await ensure(t);
    await h.capture(OPTS);
    const { onPiece } = t.startCapture.mock.calls[0][0];
    onPiece({ seq: 0, peak: 0 }); onPiece({ seq: 1, peak: 0 }); onPiece({ seq: 2, peak: 0 });
    expect(t.last().mediaDiag.silent).toBe(true);
    expect(t.startCapture).toHaveBeenCalledTimes(1);
    expect(t.session.stop).not.toHaveBeenCalled();
  });
});

describe('switch on: the microphone diagnostic', () => {
  it('reads microphone, its rate, and counts pieces with the same silent rule', async () => {
    const t = setup({ device: 'phone', mediaTest: true });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const h = await ensure(t);
    const opts = { ...OPTS, onPiece: vi.fn() };
    await h.capture(opts);
    expect(t.last().mediaDiag).toEqual({ path: 'microphone', sampleRate: 48000, pieces: 0, peak: null, silent: false });
    const { onPiece } = t.startCapture.mock.calls[0][0];
    onPiece({ seq: 0, peak: 0.0002 }); onPiece({ seq: 1, peak: 0 }); onPiece({ seq: 2, peak: 0.0001 });
    expect(opts.onPiece).toHaveBeenCalledTimes(3);
    expect(t.last().mediaDiag).toMatchObject({ pieces: 3, silent: true });
    expect(info).toHaveBeenCalledTimes(3);
  });
});

describe('switch on: the screen wake lock', () => {
  async function started({ element = null, device = 'phone' } = {}) {
    const wake = fakeWakeEnv();
    const t = setup({ device, mediaTest: true, element, wake, handle: { stop() {}, path: element ? 'captureStream' : 'microphone', sampleRate: 48000 } });
    const h = await ensure(t);
    await h.capture(OPTS);
    t.handlers.onChange({ status: 'running', claims: [] });
    await Promise.resolve();
    return { t, wake };
  }
  for (const route of ['microphone', 'element']) {
    it(`${route} route: asked for when the session starts, asked again on return to view, released on stop`, async () => {
      const { t, wake } = await started({ element: route === 'element' ? hlsVideo() : null });
      expect(wake.request).toHaveBeenCalledTimes(1);
      expect(wake.request).toHaveBeenCalledWith('screen');
      wake.sentinels[0].released = true; // the browser lets it go when the page is hidden
      wake.doc.visibilityState = 'hidden';
      wake.fire('visibilitychange');
      expect(wake.request).toHaveBeenCalledTimes(1);
      wake.doc.visibilityState = 'visible';
      wake.fire('visibilitychange');
      await Promise.resolve();
      expect(wake.request).toHaveBeenCalledTimes(2);
      t.handlers.onChange({ status: 'ending', claims: [] });
      expect(wake.sentinels[1].release).not.toHaveBeenCalled();
      t.handlers.onChange({ status: 'ended', claims: [] });
      expect(wake.sentinels[1].release).toHaveBeenCalledTimes(1);
      expect(wake.doc.removeEventListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
      wake.fire('visibilitychange');
      expect(wake.request).toHaveBeenCalledTimes(2);
    });
  }
  it('tab sharing (switch on, desktop YouTube) asks for no wake lock', async () => {
    const { wake } = await started({ device: 'desktop' });
    expect(wake.request).not.toHaveBeenCalled();
  });
  it('a refused wake lock is ignored', async () => {
    const wake = fakeWakeEnv();
    wake.request.mockRejectedValue(new Error('NotAllowedError'));
    const t = setup({ device: 'phone', mediaTest: true, wake });
    const h = await ensure(t);
    await expect(h.capture(OPTS)).resolves.toBeTruthy();
    t.handlers.onChange({ status: 'running', claims: [] });
    t.handlers.onChange({ status: 'ended', claims: [] });
  });
  it('a lock that arrives after the session ended is released at once', async () => {
    const wake = fakeWakeEnv();
    let resolveLock;
    const s = { released: false, release: vi.fn(async () => {}) };
    wake.request.mockImplementationOnce(() => new Promise((r) => { resolveLock = r; }));
    const t = setup({ device: 'phone', mediaTest: true, wake });
    const h = await ensure(t);
    await h.capture(OPTS);
    t.handlers.onChange({ status: 'error', claims: [], error: { source: 'start', reason: 'x', status: 500 } });
    resolveLock(s);
    await Promise.resolve(); await Promise.resolve();
    expect(s.release).toHaveBeenCalledTimes(1);
  });
  it('a capture that fails releases the lock', async () => {
    const wake = fakeWakeEnv();
    const t = setup({ device: 'phone', mediaTest: true, wake });
    t.startCapture.mockRejectedValueOnce(Object.assign(new Error('x'), { reason: 'denied' }));
    const h = await ensure(t);
    await expect(h.capture(OPTS)).rejects.toBeTruthy();
    await Promise.resolve();
    t.handlers.onChange({ status: 'error', claims: [], error: { source: 'capture', reason: 'denied', status: 0 } });
    await Promise.resolve();
    for (const s of wake.sentinels) expect(s.release).toHaveBeenCalled();
  });
});

// ---- F492 review fixes ----

describe('switch on, microphone route: no open-ended sessions', () => {
  it('an "Until I stop" start is refused by the controller: no session start, no hold', async () => {
    const t = setup({ device: 'phone', mediaTest: true });
    await ensure(t);
    await t.controller.start({ videoId: 'abcdefghijk' }, null, 500);
    expect(t.session.start).not.toHaveBeenCalled();
  });
  it('a fixed length still starts', async () => {
    const t = setup({ device: 'phone', mediaTest: true });
    await ensure(t);
    await t.controller.start({ videoId: 'abcdefghijk' }, 1, 500);
    expect(t.session.start).toHaveBeenCalledTimes(1);
    expect(t.session.start.mock.calls[0][0]).toMatchObject({ minutes: 1 });
  });
  it('open-ended stays allowed on the element and tab routes, and with the switch off', async () => {
    for (const opts of [
      { device: 'phone', mediaTest: true, element: hlsVideo() },
      { device: 'desktop', mediaTest: true },
      { device: 'desktop', mediaTest: false },
      { device: 'phone', mediaTest: false, element: hlsVideo() },
    ]) {
      const t = setup(opts);
      await ensure(t);
      await t.controller.start({ videoId: 'abcdefghijk' }, null, 500);
      expect(t.session.start).toHaveBeenCalledTimes(1);
      expect(t.session.start.mock.calls[0][0]).toMatchObject({ openEnded: true });
    }
  });
});

describe('switch on, microphone route: no speech for 90 seconds ends the session', () => {
  async function runningMic({ element = null } = {}) {
    const clock = { t: 1_000_000 };
    const t = setup({ device: 'phone', mediaTest: true, element, now: () => clock.t, handle: { stop() {}, path: element ? 'captureStream' : 'microphone', sampleRate: 48000 } });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const h = await ensure(t);
    await h.capture(OPTS);
    const piece = (seq) => t.startCapture.mock.calls[0][0].onPiece({ seq, peak: 0.2 });
    const state = (transcript = []) => t.handlers.onChange({ status: 'running', claims: [], transcript });
    state();
    return { t, clock, piece, state };
  }
  it('pieces captured but no words for 90 s: stopped once with no_speech', async () => {
    const { t, clock, piece, state } = await runningMic();
    piece(0);
    clock.t += 89_000; state();
    expect(t.session.stop).not.toHaveBeenCalled();
    clock.t += 1_000; state();
    expect(t.session.stop).toHaveBeenCalledTimes(1);
    expect(t.session.stop).toHaveBeenCalledWith('no_speech');
    clock.t += 1_000; state();
    expect(t.session.stop).toHaveBeenCalledTimes(1);
  });
  it('words arriving restart the 90 seconds', async () => {
    const { t, clock, piece, state } = await runningMic();
    piece(0);
    clock.t += 60_000; state([{ seq: 0, text: 'hello' }]);
    clock.t += 60_000; piece(1); state([{ seq: 0, text: 'hello' }]);
    expect(t.session.stop).not.toHaveBeenCalled();
    clock.t += 30_000; state([{ seq: 0, text: 'hello' }]);
    expect(t.session.stop).toHaveBeenCalledWith('no_speech');
  });
  it('words added to the same line count as words', async () => {
    const { t, clock, piece, state } = await runningMic();
    piece(0);
    clock.t += 80_000; state([{ seq: 0, text: 'hello' }]);
    clock.t += 80_000; state([{ seq: 0, text: 'hello there' }]);
    expect(t.session.stop).not.toHaveBeenCalled();
  });
  // F493 review: a capture that never produces a piece is not left to run its block; it is stopped at 20 seconds.
  it('no piece at all: stopped at 20 s with no_sound, not at 19 s', async () => {
    const { t, clock, state } = await runningMic();
    clock.t += 19_000; state();
    expect(t.session.stop).not.toHaveBeenCalled();
    clock.t += 1_000; state();
    expect(t.session.stop).toHaveBeenCalledWith('no_sound');
    expect(t.session.stop).not.toHaveBeenCalledWith('no_speech');
  });
  it('the element route has no such guard', async () => {
    const { t, clock, piece, state } = await runningMic({ element: hlsVideo() });
    piece(0);
    clock.t += 200_000; state();
    expect(t.session.stop).not.toHaveBeenCalled();
  });
});

describe('switch on: route-dependent wording follows the capture actually taken', () => {
  it('the view says microphone as soon as the microphone capture begins, before it resolves', async () => {
    const t = setup({ device: 'phone', mediaTest: true });
    let release;
    t.startCapture.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const h = await ensure(t);
    const pending = h.capture(OPTS);
    expect(t.last().capture.lastCapture).toBe('microphone');
    t.media.el = hlsVideo(); // a stream element appears while the prompt is open
    t.controller.mediaChanged();
    expect(t.last().capture.lastCapture).toBe('microphone');
    release({ stop() {}, path: 'microphone', sampleRate: 48000 });
    await pending;
  });
});

describe('switch on: the diagnostic shows what the browser applied', () => {
  it('carries the track settings and logs them', async () => {
    const settings = { echoCancellation: false, noiseSuppression: true, autoGainControl: false, sampleRate: 48000 };
    const t = setup({ device: 'phone', mediaTest: true, handle: { stop() {}, path: 'microphone', sampleRate: 48000, settings } });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const h = await ensure(t);
    await h.capture(OPTS);
    expect(t.last().mediaDiag.settings).toEqual(settings);
    t.startCapture.mock.calls[0][0].onPiece({ seq: 0, peak: 0.1 });
    expect(info.mock.calls[0][1]).toMatchObject({ settings });
  });
});

describe('switch on: the capture-failure counter', () => {
  it('no_microphone and mic_busy neither add nor reset, like a decline', async () => {
    const t = setup({ device: 'phone', mediaTest: true });
    await ensure(t);
    const err = (reason) => t.handlers.onChange({ status: 'error', claims: [], error: { source: 'capture', reason, status: 0 } });
    const idle = () => t.handlers.onChange({ status: 'choosing', claims: [] });
    err('failed'); idle();
    for (const reason of ['no_microphone', 'mic_busy']) { err(reason); idle(); }
    expect(t.last().captureFailures).toBe(1);
    err('failed');
    expect(t.last().captureFailures).toBe(2);
  });
});
