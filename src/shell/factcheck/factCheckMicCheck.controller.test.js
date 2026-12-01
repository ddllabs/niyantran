// F495: the controller's side of the hidden microphone check: offered only with the ?fcmedia=1 switch on the
// microphone route's start screen, never at the same time as a session, free (no session, no server call), and
// always cleaned up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { createFactCheckController } from './factCheckController.js';
import { runMicCheck } from '../../lib/factcheck/micCheck.js';
import { MIC_CHECK_CANCELLED_TEXT, MIC_CHECK_NO_UNMUTE_TEXT, MIC_CHECK_REFUSED_TEXT } from './factCheckText.js';

const ON = { available: true, creditsPerMinute: 500, userId: 'u1' };

function deferredRun() {
  let resolve;
  const done = new Promise((r) => { resolve = r; });
  return { done, cancel: vi.fn(), resolve };
}
const result = (extra = {}) => ({
  info: { when: '2026-12-02T00:00:00.000Z', mode: 'speaker', userAgent: 'UA', platform: 'ios', route: 'microphone', audioSession: null, supported: null, inputs: null, outputs: null },
  trials: [{ id: 'A', label: 'A', skipped: null, error: null, peak: 0.2, rms: 0.05, samples: 10, settings: null, session: { before: null, during: null, after: null }, context: null, player: null, note: '' }],
  refused: false, cancelled: false, ...extra,
});

function setup({ device = 'phone', mediaTest = true, mic = true, element = null, runCheck = null, player = null } = {}) {
  const handlers = {};
  const views = [];
  const session = { stop: vi.fn(async () => {}), reset: vi.fn(), choose: vi.fn(), cancelChoice: vi.fn(() => handlers.onChange?.({ status: 'idle', transcript: [], claims: [] })), start: vi.fn(async () => {}) };
  const createSession = vi.fn((h) => { Object.assign(handlers, h); return session; });
  const runs = [];
  const run = runCheck || vi.fn(() => { const r = deferredRun(); runs.push(r); return r; });
  const listeners = {};
  const doc = {
    visibilityState: 'visible',
    addEventListener: (type, fn) => { (listeners[type] ||= new Set()).add(fn); },
    removeEventListener: (type, fn) => { listeners[type]?.delete(fn); },
  };
  const page = player || { muted: true, playing: true, setMuted: vi.fn((v) => { page.muted = v; }) };
  const readFlag = vi.fn(async () => ON);
  const client = { videoView: vi.fn(async () => ({ ok: true, stretches: [] })), recheck: vi.fn(), unlock: vi.fn(), report: vi.fn() };
  const track = vi.fn();
  const credits = { available: () => 1000, refresh: vi.fn(async () => {}), subscribe: () => () => {} };
  const controller = createFactCheckController({
    createSession, readFlag, supported: () => device === 'desktop', credits, client,
    startCapture: vi.fn(async () => ({ stop() {}, path: 'microphone', sampleRate: 48000 })),
    onChange: (v) => views.push(v), mediaTest: () => mediaTest, getMediaElement: () => element,
    elementSupported: () => false, microphoneSupported: () => mic, track, platform: () => 'ios',
    wakeEnv: { navigator: {}, document: doc }, runCheck: run, player: () => page,
  });
  const fire = (type) => { for (const fn of [...(listeners[type] || [])]) fn(); };
  return { controller, handlers, views, last: () => views.at(-1), session, createSession, run, runs, page, doc, fire, listeners, readFlag, client, track, credits };
}
const open = async (t) => { await t.controller.load(); await t.controller.choose(); t.handlers.onChange({ status: 'choosing', transcript: [], claims: [] }); };
const flush = () => new Promise((r) => setTimeout(r, 0));
// F495: a minimal AudioContext for runs through the real runMicCheck (the capture itself is faked here).
function fakeContextClass(made) {
  return class {
    constructor() { this.state = 'suspended'; this.sampleRate = 48000; this.closed = false; made.push(this); }
    resume() { if (!this.closed) this.state = 'running'; return Promise.resolve(); }
    close() { this.closed = true; this.state = 'closed'; return Promise.resolve(); }
  };
}

beforeEach(() => { vi.spyOn(console, 'info').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('where the check is offered', () => {
  it('only with the switch, on a phone, on the microphone route, on the start screen', async () => {
    const t = setup();
    await t.controller.load();
    expect(t.last()).not.toHaveProperty('micCheck'); // idle
    await t.controller.choose();
    t.handlers.onChange({ status: 'choosing', transcript: [], claims: [] });
    expect(t.last().micCheck).toMatchObject({ phase: 'ready', speaker: null, other: null });
  });
  it('without the switch no view ever carries the check', async () => {
    const t = setup({ mediaTest: false });
    await open(t);
    expect(t.views.every((v) => !('micCheck' in v))).toBe(true);
  });
  it('not on desktop Chromium, nor on the stream route, nor without a microphone', async () => {
    for (const opts of [{ device: 'desktop' }, { mic: false }]) {
      const t = setup(opts);
      await open(t);
      expect(t.views.every((v) => !('micCheck' in v))).toBe(true);
    }
  });
});

describe('a run', () => {
  it('unmutes the player inside the tap, before the microphone is asked for, and mutes it again at the end', async () => {
    const t = setup();
    await open(t);
    const order = [];
    t.page.setMuted.mockImplementation((v) => { order.push(`muted=${v}`); t.page.muted = v; });
    t.run.mockImplementation((o) => { order.push(`run(${o.mode})`); const r = deferredRun(); t.runs.push(r); return r; });
    expect(t.last().micCheck.actions.start()).toBe(true);
    expect(order).toEqual(['muted=false', 'run(speaker)']);
    expect(t.last().micCheck.phase).toBe('running');
    t.runs[0].resolve(result());
    await flush();
    expect(order).toEqual(['muted=false', 'run(speaker)', 'muted=true']);
    expect(t.last().micCheck.phase).toBe('done');
  });
  it('sound from another device mutes this video and unmutes it afterwards', async () => {
    const t = setup({ player: null });
    t.page.muted = false;
    await open(t);
    t.last().micCheck.actions.start('other');
    expect(t.page.muted).toBe(true);
    expect(t.run.mock.calls[0][0].mode).toBe('other');
    t.runs[0].resolve(result({ info: { ...result().info, mode: 'other' } }));
    await flush();
    expect(t.page.muted).toBe(false);
    expect(t.last().micCheck.other.verdict.text).toMatch(/hears sound from another device/);
  });
  it('says so when the player cannot be unmuted from the page', async () => {
    const t = setup({ player: { muted: true, playing: true } });
    await open(t);
    t.last().micCheck.actions.start();
    expect(t.last().micCheck.message).toBe(MIC_CHECK_NO_UNMUTE_TEXT);
  });
  it('shows progress and, when done, the verdict and the copied text, also on the console', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const t = setup();
    await open(t);
    t.last().micCheck.actions.start();
    t.run.mock.calls[0][0].onProgress({ step: 3, total: 6, label: 'C' });
    expect(t.last().micCheck).toMatchObject({ phase: 'running', step: 3, total: 6, label: 'C' });
    t.runs[0].resolve(result());
    await flush();
    const v = t.last().micCheck;
    expect(v.speaker.verdict).toEqual({ best: 'A', text: 'Trial A hears the speaker (peak 0.20)' });
    expect(v.text).toContain('Microphone check (F495)');
    expect(info).toHaveBeenCalledWith(v.text);
  });
  it('a refused permission shows one plain sentence', async () => {
    const t = setup();
    await open(t);
    t.last().micCheck.actions.start();
    t.runs[0].resolve(result({ refused: true, trials: [] }));
    await flush();
    expect(t.last().micCheck).toMatchObject({ phase: 'done', message: MIC_CHECK_REFUSED_TEXT, speaker: null });
  });
});

describe('free: nothing is sent and no session starts', () => {
  it('a full run through runMicCheck makes no fetch, no server call, no session start and no event', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('fetch', fetchSpy);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const track = { getSettings: () => ({ echoCancellation: false }), label: 'mic', stop: vi.fn() };
    const capture = vi.fn(async ({ probe }) => {
      probe.onSamples(new Float32Array([0.1, -0.1]));
      return { stop: vi.fn(async () => {}), probe: { track, context: probe.context } };
    });
    const navigator = { userAgent: 'UA', audioSession: { type: 'auto', state: 'inactive' }, mediaDevices: { getUserMedia() {}, enumerateDevices: async () => [] } };
    const contexts = [];
    const t = setup({ runCheck: (o) => runMicCheck({ ...o, env: { navigator, AudioContext: fakeContextClass(contexts) }, startCapture: capture, sleep: async () => {} }) });
    await open(t);
    const before = { createSession: t.createSession.mock.calls.length, readFlag: t.readFlag.mock.calls.length, refresh: t.credits.refresh.mock.calls.length };
    t.last().micCheck.actions.start();
    await vi.waitFor(() => expect(t.last().micCheck.phase).toBe('done'));
    expect(capture).toHaveBeenCalledTimes(5);
    expect(contexts).toHaveLength(1);
    expect(contexts[0].closed).toBe(true); // closed when the run finishes
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(t.session.start).not.toHaveBeenCalled();
    expect(t.createSession.mock.calls.length).toBe(before.createSession);
    expect(t.readFlag.mock.calls.length).toBe(before.readFlag);
    expect(t.credits.refresh.mock.calls.length).toBe(before.refresh);
    for (const fn of Object.values(t.client)) expect(fn).not.toHaveBeenCalled();
    expect(t.track).not.toHaveBeenCalled();
  });
});

describe('never together with a session', () => {
  it('Start does nothing while the check runs', async () => {
    const t = setup();
    await open(t);
    t.last().micCheck.actions.start();
    await t.controller.start({ videoId: 'v' }, 5, 500);
    expect(t.session.start).not.toHaveBeenCalled();
    t.runs[0].resolve(result());
    await flush();
    await t.controller.start({ videoId: 'v' }, 5, 500);
    expect(t.session.start).toHaveBeenCalledTimes(1);
  });
  it('the check does not start while a session is active', async () => {
    const t = setup();
    await open(t);
    const { actions } = t.last().micCheck;
    t.handlers.onChange({ status: 'running', transcript: [], claims: [] });
    expect(actions.start()).toBe(false);
    expect(t.run).not.toHaveBeenCalled();
    expect(t.last()).not.toHaveProperty('micCheck');
  });
});

describe('cleanup', () => {
  const running = async () => { const t = setup(); await open(t); t.last().micCheck.actions.start(); expect(t.page.muted).toBe(false); return t; };
  it('Cancel cancels the run and puts the player back', async () => {
    const t = await running();
    t.last().micCheck.actions.cancel();
    expect(t.runs[0].cancel).toHaveBeenCalledTimes(1);
    expect(t.page.muted).toBe(true);
    expect(t.last().micCheck).toMatchObject({ phase: 'ready', message: MIC_CHECK_CANCELLED_TEXT });
    t.runs[0].resolve(result({ cancelled: true }));
    await flush();
    expect(t.last().micCheck.phase).toBe('ready');
  });
  it('a channel change cancels it', async () => {
    const t = await running();
    t.controller.setTarget('a');
    t.controller.setTarget('b');
    expect(t.runs[0].cancel).toHaveBeenCalled();
    expect(t.page.muted).toBe(true);
  });
  it('closing Live TV (unmount) cancels it', async () => {
    const t = await running();
    await t.controller.close();
    expect(t.runs[0].cancel).toHaveBeenCalled();
    expect(t.page.muted).toBe(true);
  });
  it('the page being hidden cancels it, and the listener is removed', async () => {
    const t = await running();
    t.doc.visibilityState = 'hidden';
    t.fire('visibilitychange');
    expect(t.runs[0].cancel).toHaveBeenCalled();
    expect(t.listeners.visibilitychange.size).toBe(0);
  });
  it('leaving the start screen cancels it and clears the results', async () => {
    const t = await running();
    t.controller.cancel();
    expect(t.runs[0].cancel).toHaveBeenCalled();
    expect(t.page.muted).toBe(true);
    await t.controller.choose();
    t.handlers.onChange({ status: 'choosing', transcript: [], claims: [] });
    expect(t.last().micCheck.phase).toBe('ready');
  });
});

describe('the run\'s one AudioContext and cleanup', () => {
  const realRun = () => {
    const contexts = [];
    const stops = [];
    const capture = vi.fn(async ({ probe }) => {
      const stop = vi.fn(async () => {});
      stops.push(stop);
      return { stop, probe: { track: { getSettings: () => ({}) }, context: probe.context } };
    });
    const navigator = { userAgent: 'UA', mediaDevices: { getUserMedia() {} } };
    // The settle wait never ends on its own: the run is still going when the page cleans up.
    const runCheck = (o) => runMicCheck({ ...o, env: { navigator, AudioContext: fakeContextClass(contexts) }, startCapture: capture, sleep: () => new Promise(() => {}) });
    return { contexts, stops, runCheck };
  };
  for (const [name, act] of [
    ['closing Live TV (unmount)', (t) => t.controller.close()],
    ['Cancel', (t) => t.last().micCheck.actions.cancel()],
    ['a channel change', (t) => { t.controller.setTarget('a'); t.controller.setTarget('b'); }],
  ]) {
    it(`${name} closes the context and stops the microphone`, async () => {
      const r = realRun();
      const t = setup({ runCheck: r.runCheck });
      await open(t);
      t.last().micCheck.actions.start();
      expect(r.contexts).toHaveLength(1); // made inside the tap
      await vi.waitFor(() => expect(r.stops).toHaveLength(1));
      await act(t);
      expect(r.contexts[0].closed).toBe(true);
      expect(r.stops[0]).toHaveBeenCalled();
    });
  }
});
