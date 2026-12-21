// F493 review fixes, controller side: a phone capture that never produces a piece is stopped at 20 seconds; the
// server's capture_unrecorded answer refreshes the balance; the route the start screen showed is the route captured.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { NO_SOUND, NO_SOUND_MS, createFactCheckController } from './factCheckController.js';

const OPTS = { onPiece() {}, onEnded() {}, onError() {} };
const hlsVideo = () => ({ muted: true, isConnected: true, captureStream() {} });

function setup({ device = 'android', element = null, refresh = vi.fn(async () => {}) } = {}) {
  const clock = { t: 1_000_000 };
  const handlers = {};
  const session = { stop: vi.fn(async () => {}), reset: vi.fn(), choose: vi.fn(), cancelChoice: vi.fn(), start: vi.fn(async () => {}), getState: () => ({ status: 'idle' }) };
  const startCapture = vi.fn(async (o) => ({ stop() {}, path: o.element ? 'captureStream' : o.microphone ? 'microphone' : 'displayMedia', sampleRate: 48000 }));
  const media = { el: element };
  const track = vi.fn();
  const controller = createFactCheckController({
    createSession: (h) => { Object.assign(handlers, h); return session; },
    readFlag: async () => ({ available: true, creditsPerMinute: 500, userId: 'u1' }), supported: () => device === 'chromium',
    credits: { available: () => 1000, refresh, subscribe: () => () => {} },
    client: { videoView: vi.fn(async () => ({ ok: true, stretches: [] })) },
    startCapture, mediaTest: () => false, getMediaElement: () => media.el, elementSupported: () => true,
    microphoneSupported: () => true, platform: () => (device === 'chromium' ? 'desktop' : device), wakeEnv: {}, track, now: () => clock.t,
  });
  controller.setVideo({ videoId: 'abcdefghijk', videoKind: 'live' });
  controller.setTarget('dd|live|abcdefghijk');
  const state = (status, extra = {}) => handlers.onChange({ status, claims: [], transcript: [], ...extra });
  return { controller, handlers, session, startCapture, media, track, clock, state, refresh };
}
const ensure = async (t) => { await t.controller.load(); t.controller.choose(); return t.handlers; };

afterEach(() => { vi.restoreAllMocks(); });

describe('fix 1: a phone capture that never produces a piece', () => {
  for (const [route, element] of [['microphone', null], ['element', hlsVideo()]]) {
    it(`${route}: zero pieces ends the session at 20 s through the normal stop, outcome silent`, async () => {
      const t = setup({ element });
      const h = await ensure(t);
      await h.capture(OPTS);
      t.state('running');
      t.clock.t += NO_SOUND_MS - 1; t.state('running');
      expect(t.session.stop).not.toHaveBeenCalled();
      t.clock.t += 1; t.state('running');
      expect(t.session.stop).toHaveBeenCalledTimes(1);
      expect(t.session.stop).toHaveBeenCalledWith(NO_SOUND);
      t.clock.t += 1000; t.state('running');
      expect(t.session.stop).toHaveBeenCalledTimes(1);
      t.state('ended', { endReason: NO_SOUND });
      const { diag, ...core } = t.track.mock.calls[0][1];
      expect(core).toEqual({ route, platform: 'android', outcome: 'silent' });
      expect(diag).toMatchObject({ pieces: 0, silentPieces: 0, peak: null }); // F554
    });
  }
  it('a piece arriving at 19 s keeps it going', async () => {
    const t = setup();
    const h = await ensure(t);
    await h.capture(OPTS);
    t.state('running');
    t.clock.t += 19_000;
    t.startCapture.mock.calls[0][0].onPiece({ seq: 0, peak: 0.2, silent: false });
    t.state('running');
    t.clock.t += 30_000; t.state('running');
    expect(t.session.stop).not.toHaveBeenCalled();
  });
  it('the clock starts when the session is running, not while the server start is awaited', async () => {
    const t = setup();
    const h = await ensure(t);
    await h.capture(OPTS);
    t.state('starting');
    t.clock.t += 60_000; t.state('starting');
    t.state('running');
    t.clock.t += 19_000; t.state('running');
    expect(t.session.stop).not.toHaveBeenCalled();
  });
  it('desktop tab sharing has no such stop', async () => {
    const t = setup({ device: 'chromium' });
    const h = await ensure(t);
    await h.capture(OPTS);
    t.state('running');
    t.clock.t += 60_000; t.state('running');
    expect(t.session.stop).not.toHaveBeenCalled();
  });
});

describe('fix 2: the server could not record the route (503 capture_unrecorded)', () => {
  it('the balance is refreshed', async () => {
    const t = setup();
    const h = await ensure(t);
    await h.capture(OPTS);
    t.refresh.mockClear();
    const error = { source: 'start', reason: 'capture_unrecorded', status: 503, sessionId: 'sess-1', settled: true, creditsCharged: 500 };
    t.state('error', { sessionId: null, error, final: { minutes_used: 1, credits_charged: 500, balance: 4500 } });
    t.state('error', { sessionId: null, error, final: { minutes_used: 1, credits_charged: 500, balance: 4500 } });
    expect(t.refresh).toHaveBeenCalledTimes(1); // once, not again for the same error
    expect(t.session.stop).not.toHaveBeenCalled(); // the session id in the answer is not a live session
  });
});

describe('fix 3: the route captured is the route the start screen showed', () => {
  it('stream shown, the <video> gone by the time of the capture: refused before any prompt', async () => {
    const t = setup({ element: hlsVideo() });
    const h = await ensure(t);
    t.state('choosing');
    await t.controller.start({ videoId: 'nic-rstv' }, null, 500); // "Until I stop" is allowed on the stream
    expect(t.session.start).toHaveBeenCalledTimes(1);
    t.media.el = null; // the HLS video dropped as Start was pressed: the route would now be the microphone
    await expect(h.capture(OPTS)).rejects.toMatchObject({ reason: 'unsupported' });
    expect(t.startCapture).not.toHaveBeenCalled();
  });
  it('stream shown, already gone when Start is pressed: the start is refused before any prompt too', async () => {
    const t = setup({ element: hlsVideo() });
    const h = await ensure(t);
    t.state('choosing');
    t.media.el = null;
    await t.controller.start({ videoId: 'nic-rstv' }, 1, 500);
    await expect(h.capture(OPTS)).rejects.toMatchObject({ reason: 'unsupported' });
    expect(t.startCapture).not.toHaveBeenCalled();
  });
  it('the same route as shown captures normally', async () => {
    const t = setup();
    const h = await ensure(t);
    t.state('choosing');
    await t.controller.start({ videoId: 'abcdefghijk' }, 1, 500);
    await h.capture(OPTS);
    expect(t.startCapture.mock.calls[0][0].microphone).toBe(true);
  });
});
