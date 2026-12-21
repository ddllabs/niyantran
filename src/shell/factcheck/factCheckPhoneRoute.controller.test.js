// F493: fact-check on phones. One function decides the capture route; this is its whole table:
// {desktop Chromium, desktop Safari/Firefox, Android, iPhone} x {YouTube channel, HLS channel with its <video>,
// HLS channel without it, pasted video, own-window channel} x flags {default, all off, microphone off, element off,
// iPhone off}. The desktop Chromium rows were pinned against the code before F493 and must stay identical.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { createFactCheckController } from './factCheckController.js';

const OPTS = { onPiece() {}, onEnded() {}, onError() {} };
const DEVICES = ['chromium', 'desktop-other', 'android', 'ios'];
const CHANNELS = ['youtube', 'hls-element', 'hls-no-element', 'pasted', 'own-window'];
const FLAGS = {
  default: undefined,
  'all off': { enabled: false, microphone: true, element: true, ios: true, android: true },
  'microphone off': { enabled: true, microphone: false, element: true, ios: true, android: true },
  'element off': { enabled: true, microphone: true, element: false, ios: true, android: true },
  'ios off': { enabled: true, microphone: true, element: true, ios: false, android: true },
};

const hlsVideo = () => ({ muted: true, isConnected: true, captureStream() {} });
const VIDEOS = {
  youtube: { videoId: 'abcdefghijk', videoKind: 'live' },
  'hls-element': { videoId: 'nic-rstv', videoKind: 'live' },
  'hls-no-element': { videoId: 'nic-rstv', videoKind: 'live' },
  pasted: { videoId: 'zyxwvutsrqp', videoKind: 'recorded' },
  'own-window': { videoId: 'abcdefghijk', videoKind: 'live', external: true },
};

function setup({ device, channel = 'youtube', flags = 'default', diag = false, mic = true, track = vi.fn() }) {
  const handlers = {};
  const views = [];
  const session = { stop: vi.fn(async () => {}), reset: vi.fn(), choose: vi.fn(), cancelChoice: vi.fn(), start: vi.fn(async () => {}), getState: () => ({ status: 'idle' }) };
  const createSession = vi.fn((h) => { Object.assign(handlers, h); return session; });
  const startCapture = vi.fn(async (o) => ({ stop() {}, path: o.element ? 'captureStream' : o.microphone ? 'microphone' : 'displayMedia', sampleRate: 48000 }));
  const flag = { available: true, creditsPerMinute: 500, recheckCredits: null, sharing: null, userId: 'u1', ...(FLAGS[flags] ? { phoneCapture: FLAGS[flags] } : {}) };
  const media = { el: channel === 'hls-element' ? hlsVideo() : null };
  const controller = createFactCheckController({
    createSession, readFlag: async () => flag, supported: () => device === 'chromium',
    credits: { available: () => 1000, refresh: async () => {}, subscribe: () => () => {} },
    client: { videoView: vi.fn(async () => ({ ok: true, stretches: [] })) },
    startCapture, onChange: (v) => views.push(v),
    mediaTest: () => diag,
    getMediaElement: () => media.el,
    elementSupported: () => true,
    microphoneSupported: () => mic,
    platform: () => (device === 'ios' ? 'ios' : device === 'android' ? 'android' : 'desktop'),
    wakeEnv: {},
    track,
  });
  controller.setVideo(VIDEOS[channel]);
  controller.setTarget(channel === 'pasted' ? 'link|live|zyxwvutsrqp' : `${channel}|live|${VIDEOS[channel].videoId}`);
  return { controller, startCapture, handlers, views, last: () => views.at(-1), media, session, track };
}
const ensure = async (t) => { await t.controller.load(); t.controller.choose(); return t.handlers; };

// What the table says. null: fact-check is not offered on that row.
function expected(device, channel, flags) {
  if (device === 'chromium') return 'tab';
  if (flags === 'all off' || (flags === 'ios off' && device === 'ios')) return null;
  if (channel === 'hls-element' && flags !== 'element off') return 'element';
  if (channel === 'own-window') return null;
  if (flags !== 'microphone off') return 'microphone';
  return null;
}

afterEach(() => { vi.restoreAllMocks(); });

// Pinned against the code before F493: on desktop Chromium every channel is tab sharing, the session's own options
// reach the capture untouched (with external: true for the own-window channel only), and the view carries no key
// of the phone routes, whatever the flags and the diagnostic switch say.
describe('desktop Chromium: tab sharing on every channel, exactly as before', () => {
  for (const channel of CHANNELS) {
    for (const flags of Object.keys(FLAGS)) {
      it(`${channel}, flags ${flags}`, async () => {
        const t = setup({ device: 'chromium', channel, flags });
        const h = await ensure(t);
        expect(t.last().supported).toBe(true);
        await h.capture(OPTS);
        if (channel === 'own-window') expect(t.startCapture).toHaveBeenCalledWith({ ...OPTS, external: true });
        else expect(t.startCapture.mock.calls[0][0]).toBe(OPTS);
        t.handlers.onChange({ status: 'running', claims: [], transcript: [] });
        t.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason: 'user' });
        for (const v of t.views) {
          expect(Object.keys(v).sort()).toEqual([
            'announcement', 'balance', 'captureFailures', 'flag', 'flagKnown', 'orphanFailed', 'orphanNotice', 'priceNotice',
            'ready', 'recheckActions', 'recheckNotices', 'rechecks', 'session', 'shareActions', 'shared', 'supported',
          ]);
        }
        await t.controller.start({ videoId: 'abcdefghijk' }, null, 500);
        expect(t.session.start).toHaveBeenCalledTimes(1); // "Until I stop" stays offered
      });
    }
  }
});

describe('the route table on devices without tab sharing', () => {
  for (const device of DEVICES.filter((d) => d !== 'chromium')) {
    for (const channel of CHANNELS) {
      for (const flags of Object.keys(FLAGS)) {
        const route = expected(device, channel, flags);
        it(`${device}, ${channel}, flags ${flags} -> ${route ?? 'not offered'}`, async () => {
          const t = setup({ device, channel, flags });
          const h = await ensure(t);
          expect(t.last().supported).toBe(route !== null);
          expect(t.last().capture.route).toBe(route);
          if (route === null) {
            // A flag switched off (or a channel the device cannot hear) never reaches a capture or a start call.
            await expect(h.capture(OPTS)).rejects.toMatchObject({ reason: 'unsupported' });
            expect(t.startCapture).not.toHaveBeenCalled();
            await t.controller.start({ videoId: 'abcdefghijk' }, 1, 500);
            expect(t.session.start).not.toHaveBeenCalled();
            return;
          }
          await h.capture(OPTS);
          const call = t.startCapture.mock.calls[0][0];
          expect(call).not.toHaveProperty('external');
          if (route === 'element') {
            expect(call.element).toBe(t.media.el);
            expect(call).not.toHaveProperty('microphone');
          } else {
            expect(call.microphone).toBe(true);
            expect(call).not.toHaveProperty('element');
          }
        });
      }
    }
  }

  it('no microphone API: only the HLS <video> is offered; the rest is not', async () => {
    for (const channel of CHANNELS) {
      const t = setup({ device: 'android', channel, mic: false });
      await ensure(t);
      expect(t.last().capture.route).toBe(channel === 'hls-element' ? 'element' : null);
    }
  });

  it('the own-window channel says why it is not offered', async () => {
    const t = setup({ device: 'ios', channel: 'own-window' });
    await ensure(t);
    expect(t.last().capture).toMatchObject({ route: null, external: true });
  });

  it('a flag switched off while the start screen is open closes it, and the start is refused', async () => {
    const t = setup({ device: 'android', channel: 'youtube' });
    let off = false;
    const base = { available: true, creditsPerMinute: 500, userId: 'u1' };
    const c = createFactCheckController({
      createSession: (h) => { Object.assign(t.handlers, h); return t.session; },
      readFlag: async () => (off ? { ...base, phoneCapture: FLAGS['all off'] } : base),
      supported: () => false, credits: { available: () => 1000, refresh: async () => {}, subscribe: () => () => {} },
      client: { videoView: vi.fn(async () => ({ ok: true, stretches: [] })) },
      startCapture: t.startCapture, mediaTest: () => false, getMediaElement: () => null, elementSupported: () => true,
      microphoneSupported: () => true, platform: () => 'android', wakeEnv: {}, track: vi.fn(),
    });
    await c.load();
    off = true;
    const choosing = c.choose();
    t.handlers.onChange({ status: 'choosing', claims: [], transcript: [] });
    await choosing;
    expect(t.session.cancelChoice).toHaveBeenCalled();
    await c.start({ videoId: 'abcdefghijk' }, 1, 500);
    expect(t.session.start).not.toHaveBeenCalled();
  });
});

describe('the diagnostic switch decides only the diagnostic, never the route', () => {
  for (const device of DEVICES) {
    for (const channel of CHANNELS) {
      it(`${device}, ${channel}: the same route with ?fcmedia=1 as without`, async () => {
        const plain = setup({ device, channel });
        const withDiag = setup({ device, channel, diag: true });
        await ensure(plain);
        await ensure(withDiag);
        expect(withDiag.last().supported).toBe(plain.last().supported);
        expect(withDiag.last().capture).toEqual(plain.last().capture);
      });
    }
  }
  it('without the switch no diagnostic in the view and no console line; with it, both', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    for (const diag of [false, true]) {
      info.mockClear();
      const t = setup({ device: 'android', channel: 'youtube', diag });
      const h = await ensure(t);
      await h.capture(OPTS);
      t.startCapture.mock.calls[0][0].onPiece({ seq: 0, peak: 0.3, silent: false });
      expect(t.views.some((v) => 'mediaDiag' in v)).toBe(diag);
      expect(info).toHaveBeenCalledTimes(diag ? 1 : 0);
    }
  });
});

describe('the safeguards hold without the switch', () => {
  it('microphone route: "Until I stop" is refused, fixed lengths start', async () => {
    const t = setup({ device: 'ios', channel: 'youtube' });
    await ensure(t);
    await t.controller.start({ videoId: 'abcdefghijk' }, null, 500);
    expect(t.session.start).not.toHaveBeenCalled();
    await t.controller.start({ videoId: 'abcdefghijk' }, 1, 500);
    expect(t.session.start).toHaveBeenCalledTimes(1);
  });
  it('element route: "Until I stop" stays offered', async () => {
    const t = setup({ device: 'ios', channel: 'hls-element' });
    await ensure(t);
    await t.controller.start({ videoId: 'nic-rstv' }, null, 500);
    expect(t.session.start).toHaveBeenCalledTimes(1);
  });
  it('microphone route: 90 seconds without words ends the session with no_speech', async () => {
    const clock = { t: 1_000_000 };
    const t = setup({ device: 'android', channel: 'youtube' });
    const c = createFactCheckController({
      createSession: (h) => { Object.assign(t.handlers, h); return t.session; },
      readFlag: async () => ({ available: true, creditsPerMinute: 500, userId: 'u1' }), supported: () => false,
      credits: { available: () => 1000, refresh: async () => {}, subscribe: () => () => {} },
      client: { videoView: vi.fn(async () => ({ ok: true, stretches: [] })) }, startCapture: t.startCapture,
      mediaTest: () => false, getMediaElement: () => null, elementSupported: () => true, microphoneSupported: () => true,
      platform: () => 'android', wakeEnv: {}, track: vi.fn(), now: () => clock.t,
    });
    await c.load(); c.choose();
    await t.handlers.capture(OPTS);
    t.handlers.onChange({ status: 'running', claims: [], transcript: [] });
    t.startCapture.mock.calls[0][0].onPiece({ seq: 0, peak: 0.2, silent: false });
    clock.t += 90_000;
    t.handlers.onChange({ status: 'running', claims: [], transcript: [] });
    expect(t.session.stop).toHaveBeenCalledWith('no_speech');
  });
  it('element route: a replaced <video> ends the session with stream_reloaded', async () => {
    const t = setup({ device: 'android', channel: 'hls-element' });
    const h = await ensure(t);
    t.controller.mediaChanged();
    await h.capture(OPTS);
    t.handlers.onChange({ status: 'running', claims: [], transcript: [] });
    t.media.el = hlsVideo();
    t.controller.mediaChanged();
    expect(t.session.stop).toHaveBeenCalledWith('stream_reloaded');
  });
  it('desktop Chromium: the page reporting its <video> changes nothing', async () => {
    const t = setup({ device: 'chromium', channel: 'hls-element' });
    await ensure(t);
    const before = t.views.length;
    t.media.el = hlsVideo();
    t.controller.mediaChanged();
    expect(t.views.length).toBe(before);
  });
});

describe('field evidence: one factcheck_capture event per session', () => {
  const KEYS = ['diag', 'outcome', 'platform', 'route']; // F554: diag is checked in factCheckStreamAudio.controller.test.js
  async function running(device, channel, { audible = true } = {}) {
    const t = setup({ device, channel });
    const h = await ensure(t);
    await h.capture(OPTS);
    t.handlers.onChange({ status: 'running', claims: [], transcript: [] });
    if (audible !== null) t.startCapture.mock.calls[0][0].onPiece({ seq: 0, peak: audible ? 0.3 : 0, silent: !audible });
    return t;
  }
  const only = (t) => {
    expect(t.track).toHaveBeenCalledTimes(1);
    const [name, props] = t.track.mock.calls[0];
    expect(name).toBe('factcheck_capture');
    expect(Object.keys(props).sort()).toEqual(KEYS);
    const { diag: _diag, ...core } = props;
    return core;
  };
  it('ok: an audible session the user stopped', async () => {
    const t = await running('android', 'youtube');
    t.handlers.onChange({ status: 'ending', claims: [], transcript: [] });
    t.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason: 'user' });
    t.handlers.onChange({ status: 'idle', claims: [], transcript: [] });
    expect(only(t)).toEqual({ route: 'microphone', platform: 'android', outcome: 'ok' });
  });
  it('silent: never an audible piece', async () => {
    const t = await running('ios', 'hls-element', { audible: false });
    t.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason: 'time' });
    expect(only(t)).toEqual({ route: 'element', platform: 'ios', outcome: 'silent' });
  });
  it('silent: no piece at all', async () => {
    const t = await running('desktop-other', 'youtube', { audible: null });
    t.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason: 'user' });
    expect(only(t)).toEqual({ route: 'microphone', platform: 'desktop', outcome: 'silent' });
  });
  it.each([
    ['browser', 'interrupted'], ['no_speech', 'no_speech'], ['stream_reloaded', 'reloaded'],
  ])('end reason %s -> %s', async (endReason, outcome) => {
    const t = await running('android', 'youtube');
    t.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason });
    expect(only(t).outcome).toBe(outcome);
  });
  it.each(['denied', 'blocked', 'no_microphone', 'mic_busy', 'cross_origin'])('refused: the capture was refused (%s)', async (reason) => {
    const t = setup({ device: 'ios', channel: 'youtube' });
    t.startCapture.mockRejectedValueOnce(Object.assign(new Error('x'), { reason }));
    const h = await ensure(t);
    await expect(h.capture(OPTS)).rejects.toBeTruthy();
    t.handlers.onChange({ status: 'error', claims: [], transcript: [], error: { source: 'capture', reason, status: 0 } });
    expect(only(t)).toEqual({ route: 'microphone', platform: 'ios', outcome: 'refused' });
  });
  it('error: the capture failed, or the session failed after it started', async () => {
    const t = setup({ device: 'android', channel: 'youtube' });
    t.startCapture.mockRejectedValueOnce(Object.assign(new Error('x'), { reason: 'failed' }));
    const h = await ensure(t);
    await expect(h.capture(OPTS)).rejects.toBeTruthy();
    expect(only(t).outcome).toBe('error');
    const u = await running('android', 'youtube');
    u.handlers.onChange({ status: 'error', claims: [], transcript: [], sessionId: 's', error: { source: 'capture', reason: 'handler', status: 0 } });
    expect(only(u).outcome).toBe('error');
  });
  it('a second session sends a second event', async () => {
    const t = await running('android', 'youtube');
    t.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason: 'user' });
    t.handlers.onChange({ status: 'idle', claims: [], transcript: [] });
    await t.handlers.capture(OPTS);
    t.handlers.onChange({ status: 'running', claims: [], transcript: [] });
    t.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason: 'user' });
    expect(t.track).toHaveBeenCalledTimes(2);
  });
  it('tab sharing sends nothing', async () => {
    const t = setup({ device: 'chromium', channel: 'youtube' });
    const h = await ensure(t);
    await h.capture(OPTS);
    t.handlers.onChange({ status: 'running', claims: [], transcript: [] });
    t.handlers.onChange({ status: 'ended', claims: [], transcript: [], endReason: 'user' });
    expect(t.track).not.toHaveBeenCalled();
  });
});
