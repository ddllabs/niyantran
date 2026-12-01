// F495: the hidden microphone check, run through the real capture pipeline (capture.js) with injected fakes. What only
// a real iPhone can show (which setup hears its own speaker) is what the check exists to find out; nothing here claims it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MICROPHONE_CONSTRAINTS, startCapture } from './capture.js';
import {
  HEARS_PEAK, MEASURE_MS, OTHER_MEASURE_MS, RUNNING_WAIT_MS, SETTLE_MS, createMeter, micCheckText, micCheckVerdict, runMicCheck,
} from './micCheck.js';

class FakeTrack {
  constructor(settings) { this.kind = 'audio'; this.stopped = false; this.listeners = {}; this.readyState = 'live'; this.muted = false; this.settings = settings; }
  getSettings() { return this.settings; }
  addEventListener(type, fn) { (this.listeners[type] ||= new Set()).add(fn); }
  removeEventListener(type, fn) { this.listeners[type]?.delete(fn); }
  stop() { this.stopped = true; this.readyState = 'ended'; }
}

// One fake device. `levels` gives the amplitude of the square wave each capture hears while it is measured (by order of
// capture); the settle second always hears a loud 0.9 that must not be counted.
function fakeDevice({ stuck = null, levels = [], audioSession = { type: 'auto', state: 'inactive' }, inputs = [{ deviceId: 'default', label: 'iPhone Microphone' }], outputs = [], gum = null, supported = null } = {}) {
  const log = { constraints: [], tracks: [], contexts: [], sessionAtGum: [], nodes: [] };
  class Node { connect(to) { return to; } disconnect() {} }
  class Ctx {
    constructor() { this.sampleRate = 16000; this.state = 'suspended'; this.closed = false; this.resumes = 0; this.listeners = new Set(); this.destination = new Node(); this.audioWorklet = { addModule: async () => {} }; log.contexts.push(this); }
    // stuck(n): the state the n-th resume leaves (by count of resumes), else 'running'.
    resume() { this.resumes += 1; if (!this.closed) this.state = stuck?.(this.resumes) || 'running'; return Promise.resolve(); }
    close() { this.closed = true; this.state = 'closed'; return Promise.resolve(); }
    createMediaStreamSource() { return new Node(); }
    createGain() { return Object.assign(new Node(), { gain: { value: 1 } }); }
    createScriptProcessor() { return new Node(); }
    addEventListener(type, fn) { if (type === 'statechange') this.listeners.add(fn); }
    removeEventListener(type, fn) { this.listeners.delete(fn); }
  }
  class Worklet extends Node { constructor() { super(); this.port = { onmessage: null, postMessage() {} }; log.nodes.push(this); } }
  const getUserMedia = vi.fn(gum || (async (constraints) => {
    log.constraints.push(constraints);
    log.sessionAtGum.push(audioSession ? audioSession.type : null);
    const a = constraints.audio;
    const track = new FakeTrack({
      echoCancellation: a.echoCancellation, noiseSuppression: a.noiseSuppression, autoGainControl: a.autoGainControl,
      sampleRate: 48000, channelCount: 1, deviceId: a.deviceId?.exact || 'default',
    });
    track.label = 'Track Mic';
    log.tracks.push(track);
    return { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
  }));
  const mediaDevices = {
    getUserMedia,
    enumerateDevices: vi.fn(async () => [
      ...inputs.map((d) => ({ kind: 'audioinput', ...d })),
      ...outputs.map((d) => ({ kind: 'audiooutput', ...d })),
    ]),
    getSupportedConstraints: () => supported || { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: true, deviceId: true, sampleRate: true, width: true },
  };
  const navigator = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)', mediaDevices, ...(audioSession ? { audioSession } : {}) };
  const deps = {
    navigator, mediaDevices, isSecureContext: true, AudioContext: Ctx, AudioWorkletNode: Worklet,
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} }, setTimeout: () => 0, clearTimeout() {},
  };
  const capture = (opts) => startCapture({ ...opts, deps });
  const square = (amp, n = 2048) => Float32Array.from({ length: n }, (_, i) => (i % 2 ? amp : -amp));
  let measured = 0;
  const feed = (amp) => { const tap = log.nodes.at(-1); tap?.port.onmessage?.({ data: square(amp) }); };
  const sleeps = [];
  const sleep = vi.fn(async (ms) => {
    sleeps.push(ms);
    if (ms === SETTLE_MS) feed(0.9);
    if (ms === MEASURE_MS || ms === OTHER_MEASURE_MS) { feed(levels[measured] ?? 0); measured += 1; }
  });
  return { navigator, deps, capture, sleep, sleeps, log, getUserMedia, mediaDevices, env: { navigator, AudioContext: Ctx } };
}

const run = (dev, extra = {}) => runMicCheck({
  mode: 'speaker', env: dev.env, startCapture: dev.capture, sleep: dev.sleep, platform: 'ios', ...extra,
}).done;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('the meter', () => {
  it('peak and RMS of a known signal', () => {
    const m = createMeter();
    m.push(Float32Array.from([0.5, -0.5, 0.5, -0.5]));
    m.push(Float32Array.from([0, 0, 0, 0]));
    const r = m.result();
    expect(r.peak).toBeCloseTo(0.5, 6);
    expect(r.rms).toBeCloseTo(Math.sqrt(0.125), 6);
    expect(r.samples).toBe(8);
  });
  it('nothing measured gives null figures', () => {
    expect(createMeter().result()).toEqual({ peak: null, rms: null, samples: 0 });
  });
});

describe('the trial sequence', () => {
  it('runs A to E with the exact constraints and audio session of each, then skips F on a single microphone', async () => {
    const dev = fakeDevice({ levels: [0.01, 0.31, 0, 0.02, 0.05] });
    const result = await run(dev);
    expect(result.trials.map((t) => t.id)).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
    const off = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    expect(dev.log.constraints).toEqual([
      MICROPHONE_CONSTRAINTS,
      MICROPHONE_CONSTRAINTS,
      MICROPHONE_CONSTRAINTS,
      { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } },
      { audio: { ...off, voiceIsolation: false } },
    ]);
    expect(dev.log.constraints[4].audio).not.toHaveProperty('channelCount');
    // The session type in force when the microphone was asked for: A set, B untouched, C playback, D and E set.
    expect(dev.log.sessionAtGum).toEqual(['play-and-record', 'auto', 'playback', 'play-and-record', 'play-and-record']);
    expect(result.trials[5].skipped).toMatch(/only one microphone/i);
  });

  it('measures only after the settle second: 1 s settle, 4 s measure, 0.5 s gap per trial', async () => {
    const dev = fakeDevice({ levels: [0.01, 0.31, 0, 0.02, 0.05] });
    const result = await run(dev);
    expect(dev.sleeps.slice(0, 3)).toEqual([1000, 4000, 500]);
    expect(result.trials[0].peak).toBeCloseTo(0.01, 6);
    expect(result.trials[0].rms).toBeCloseTo(0.01, 6);
    expect(result.trials[1].peak).toBeCloseTo(0.31, 6);
    expect(result.trials[2].peak).toBe(0);
  });

  it('records the applied settings, session before and during, context and player per trial, and the device once', async () => {
    const audioSession = { type: 'auto', state: 'inactive' };
    const dev = fakeDevice({ levels: [0.2], audioSession, outputs: [{ deviceId: 'o', label: 'Speaker' }], supported: { echoCancellation: true, voiceIsolation: true, width: true } });
    const player = { muted: false, playing: true, element: { muted: false, volume: 0.8, paused: false } };
    const result = await run(dev, { readPlayer: () => player });
    const a = result.trials[0];
    expect(a.settings).toEqual({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: 48000, channelCount: 1, deviceId: true, label: 'Track Mic' });
    expect(a.session.before).toEqual({ type: 'auto', state: 'inactive' });
    expect(a.session.during.type).toBe('play-and-record');
    expect(a.session.after).toBe('auto');
    expect(a.context).toEqual({ sampleRate: 16000, state: 'running' });
    expect(a.player).toEqual({ muted: false, playing: true, element: { muted: false, volume: 0.8, paused: false } });
    expect(result.info).toMatchObject({
      userAgent: dev.navigator.userAgent, platform: 'ios', route: 'microphone', mode: 'speaker',
      inputs: ['iPhone Microphone'], outputs: ['Speaker'], supported: { echoCancellation: true, voiceIsolation: true },
      audioSession: { type: 'auto', state: 'inactive' },
    });
    expect(result.info.supported).not.toHaveProperty('width');
  });

  it('tries each microphone other than the default once, by its label', async () => {
    const dev = fakeDevice({ inputs: [{ deviceId: 'default', label: 'Default' }, { deviceId: 'bottom', label: 'Bottom' }, { deviceId: 'front', label: 'Front' }] });
    const result = await run(dev);
    expect(result.trials.map((t) => t.id)).toEqual(['A', 'B', 'C', 'D', 'E', 'F1', 'F2']);
    expect(result.trials[5].label).toContain('Bottom');
    expect(dev.log.constraints[5]).toEqual({ audio: { ...MICROPHONE_CONSTRAINTS.audio, deviceId: { exact: 'bottom' } } });
    expect(dev.log.constraints[6].audio.deviceId).toEqual({ exact: 'front' });
  });
});

describe('teardown after every trial', () => {
  it('stops every microphone track, closes every context and restores the session type', async () => {
    const audioSession = { type: 'auto', state: 'inactive' };
    const dev = fakeDevice({ audioSession, inputs: [{ deviceId: 'default', label: 'a' }, { deviceId: 'b', label: 'b' }] });
    const result = await run(dev);
    expect(dev.log.tracks).toHaveLength(6);
    expect(dev.log.tracks.every((t) => t.stopped)).toBe(true);
    expect(dev.log.contexts.every((c) => c.closed)).toBe(true);
    expect(result.trials.filter((t) => !t.skipped).every((t) => t.session.after === 'auto')).toBe(true);
    expect(audioSession.type).toBe('auto');
  });

  it('restores the audio session after an error, and goes on to the next trial', async () => {
    const audioSession = { type: 'auto', state: 'inactive' };
    let n = 0;
    const dev = fakeDevice({ audioSession });
    const gum = dev.getUserMedia.getMockImplementation();
    dev.mediaDevices.getUserMedia = vi.fn(async (c) => {
      n += 1;
      if (n === 3) throw Object.assign(new Error('x'), { name: 'NotReadableError' });
      return gum(c);
    });
    const result = await run(dev);
    expect(result.trials[2]).toMatchObject({ id: 'C', error: 'NotReadableError' });
    expect(result.trials[2].session.after).toBe('auto');
    expect(audioSession.type).toBe('auto');
    expect(result.trials[3].error).toBeNull();
  });

  it('a refused permission stops the check with refused set and nothing left open', async () => {
    const audioSession = { type: 'auto', state: 'inactive' };
    const dev = fakeDevice({ audioSession, gum: async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); } });
    const result = await run(dev);
    expect(result.refused).toBe(true);
    expect(dev.getUserMedia).toHaveBeenCalledTimes(1);
    expect(audioSession.type).toBe('auto');
    expect(dev.log.contexts.every((c) => c.closed)).toBe(true);
  });

  it('cancel in the middle of a trial tears it down at once and runs no further trial', async () => {
    const audioSession = { type: 'auto', state: 'inactive' };
    const dev = fakeDevice({ audioSession });
    let handle;
    dev.sleep.mockImplementation(async (ms) => { if (ms === MEASURE_MS) { handle.cancel(); } });
    handle = runMicCheck({ mode: 'speaker', env: dev.env, startCapture: dev.capture, sleep: dev.sleep, platform: 'ios' });
    const result = await handle.done;
    expect(result.cancelled).toBe(true);
    expect(dev.getUserMedia).toHaveBeenCalledTimes(1);
    expect(dev.log.tracks[0].stopped).toBe(true);
    expect(dev.log.contexts[0].closed).toBe(true);
    expect(audioSession.type).toBe('auto');
  });

  it('cancel while the microphone prompt is open releases the capture when it arrives', async () => {
    const dev = fakeDevice();
    let release;
    const gum = dev.getUserMedia.getMockImplementation();
    dev.mediaDevices.getUserMedia = vi.fn((c) => new Promise((resolve) => { release = () => resolve(gum(c)); }));
    const handle = runMicCheck({ mode: 'speaker', env: dev.env, startCapture: dev.capture, sleep: dev.sleep, platform: 'ios' });
    await Promise.resolve();
    handle.cancel();
    release();
    const result = await handle.done;
    expect(result.cancelled).toBe(true);
    await vi.waitFor(() => expect(dev.log.tracks[0]?.stopped).toBe(true));
    expect(dev.log.contexts[0].closed).toBe(true);
  });
});

describe('skipped trials', () => {
  it('without navigator.audioSession B and C are skipped with a reason', async () => {
    const dev = fakeDevice({ audioSession: null });
    const result = await run(dev);
    const byId = Object.fromEntries(result.trials.map((t) => [t.id, t]));
    expect(byId.B.skipped).toMatch(/no navigator\.audioSession/);
    expect(byId.C.skipped).toMatch(/no navigator\.audioSession/);
    expect(byId.A.skipped).toBeNull();
    expect(dev.getUserMedia).toHaveBeenCalledTimes(3);
  });
  it('without enumerateDevices F is skipped with a reason', async () => {
    const dev = fakeDevice();
    delete dev.mediaDevices.enumerateDevices;
    const result = await run(dev);
    expect(result.trials.at(-1)).toMatchObject({ id: 'F' });
    expect(result.trials.at(-1).skipped).toMatch(/enumerateDevices/);
  });
  it('without getUserMedia nothing is measured and every trial says why', async () => {
    const dev = fakeDevice();
    delete dev.mediaDevices.getUserMedia;
    const result = await runMicCheck({ mode: 'speaker', env: dev.env, startCapture: dev.capture, sleep: dev.sleep, platform: 'ios' }).done;
    expect(result.trials.every((t) => /getUserMedia/.test(t.skipped))).toBe(true);
  });
});

describe('sound from another device', () => {
  it('runs trial A only, for 5 seconds', async () => {
    const dev = fakeDevice({ levels: [0.21] });
    const result = await run(dev, { mode: 'other' });
    expect(result.trials.map((t) => t.id)).toEqual(['A']);
    expect(dev.sleeps).toEqual([SETTLE_MS, OTHER_MEASURE_MS, 500]);
    expect(OTHER_MEASURE_MS).toBe(5000);
    expect(result.trials[0].peak).toBeCloseTo(0.21, 6);
  });
});

describe('verdict and the copied text', () => {
  const trial = (id, peak, extra = {}) => ({ id, label: id, skipped: null, error: null, peak, rms: peak === null ? null : peak / 2, settings: null, session: { before: null, during: null, after: null }, context: null, player: null, note: '', ...extra });
  it('names the best trial when it hears the speaker', () => {
    const r = { info: { mode: 'speaker' }, trials: [trial('A', 0.01), trial('B', 0.31), trial('C', null, { skipped: 'x' })] };
    expect(micCheckVerdict(r)).toEqual({ best: 'B', text: 'Trial B hears the speaker (peak 0.31)' });
  });
  it('says no setup hears it below the line', () => {
    const r = { info: { mode: 'speaker' }, trials: [trial('A', 0.004), trial('B', 0.002)] };
    expect(HEARS_PEAK).toBeGreaterThan(0.004);
    expect(micCheckVerdict(r)).toEqual({ best: 'A', text: 'No setup hears this device’s own speaker (best peak 0.004). Try with the sound playing on another device.' });
  });
  it('the plain-text block has every trial, the verdict and no identity', async () => {
    const dev = fakeDevice({ levels: [0.01, 0.31, 0, 0.02, 0.05] });
    const result = await run(dev, { readPlayer: () => ({ muted: false, playing: true, element: null }), now: () => Date.UTC(2026, 11, 2, 10, 0, 0) });
    const text = micCheckText(result);
    expect(text).toContain('Microphone check (F495)');
    expect(text).toContain('2026-12-02T10:00:00.000Z');
    expect(text).toContain(dev.navigator.userAgent);
    for (const id of ['A', 'B', 'C', 'D', 'E', 'F']) expect(text).toMatch(new RegExp(`^${id} `, 'm'));
    expect(text).toContain('Verdict: Trial B hears the speaker (peak 0.31)');
    expect(text).toMatch(/^B .*peak 0\.310 .*rms 0\.310/m);
    expect(text).toContain('echo off');
    expect(text).not.toMatch(/user|email|@/i);
  });
});

describe('no network', () => {
  it('a full run makes no fetch, no XMLHttpRequest and no beacon', async () => {
    const fetchSpy = vi.fn();
    const xhr = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('XMLHttpRequest', xhr);
    const dev = fakeDevice({ levels: [0.1, 0.1, 0.1, 0.1, 0.1] });
    dev.navigator.sendBeacon = vi.fn();
    await run(dev);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(xhr).not.toHaveBeenCalled();
    expect(dev.navigator.sendBeacon).not.toHaveBeenCalled();
  });
});

describe('one AudioContext for the whole run (iPhone keeps a context made outside a tap suspended)', () => {
  it('is made and resumed inside the tap, before the first microphone request, and reused by every trial', async () => {
    const dev = fakeDevice({ inputs: [{ deviceId: 'default', label: 'a' }, { deviceId: 'b', label: 'b' }, { deviceId: 'c', label: 'c' }] });
    const resumesAtGum = [];
    const gum = dev.getUserMedia.getMockImplementation();
    dev.mediaDevices.getUserMedia = vi.fn(async (c) => { resumesAtGum.push(dev.log.contexts[0]?.resumes); return gum(c); });
    const handle = runMicCheck({ mode: 'speaker', env: dev.env, startCapture: dev.capture, sleep: dev.sleep, platform: 'ios' });
    // Synchronously, still inside the tap: one context, resumed, and the first microphone request made.
    expect(dev.log.contexts).toHaveLength(1);
    expect(dev.log.contexts[0].resumes).toBeGreaterThanOrEqual(1);
    expect(dev.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
    const result = await handle.done;
    expect(dev.log.contexts).toHaveLength(1);
    expect(result.trials.filter((t) => !t.skipped)).toHaveLength(7);
    // resume() is called again before each trial's microphone request.
    expect(resumesAtGum).toHaveLength(7);
    for (let i = 1; i < resumesAtGum.length; i++) expect(resumesAtGum[i]).toBeGreaterThan(resumesAtGum[i - 1]);
    expect(result.trials.filter((t) => !t.skipped).every((t) => t.context.state === 'running' && t.context.sampleRate === 16000)).toBe(true);
    expect(dev.log.contexts[0].closed).toBe(true); // closed when the run ends
  });

  it('a trial whose context is not running at measure time is not measured, never best and not in the verdict', async () => {
    let dev;
    dev = fakeDevice({ levels: [0.01, 0.02, 0.02, 0.02], stuck: () => (dev.log.constraints.length === 2 ? 'suspended' : null) });
    const result = await run(dev);
    const b = result.trials.find((t) => t.id === 'B');
    expect(b).toMatchObject({ notMeasured: 'audio context suspended', peak: null, rms: null });
    expect(dev.sleeps).toContain(RUNNING_WAIT_MS); // waited for it to run, inside the settle time
    expect(result.trials.find((t) => t.id === 'C').peak).toBeCloseTo(0.02, 6);
    const v = micCheckVerdict(result);
    expect(v.best).not.toBe('B');
    expect(v.text).toBe('No setup hears this device’s own speaker (best peak 0.020). Try with the sound playing on another device.');
    expect(micCheckText(result)).toMatch(/^B .*not measured \(audio context suspended\)/m);
  });

  it('a context interrupted by the audio session change is resumed and measured', async () => {
    let dev;
    let calls = 0;
    dev = fakeDevice({ levels: [0.01, 0.01, 0.2], stuck: () => { if (dev.log.constraints.length !== 3) return null; calls += 1; return calls <= 1 ? 'interrupted' : null; } });
    const result = await run(dev);
    const c = result.trials.find((t) => t.id === 'C');
    expect(c.notMeasured).toBeNull();
    expect(c.context.state).toBe('running');
    expect(c.peak).toBeCloseTo(0.2, 6);
  });

  it('when no trial could be measured the verdict says so plainly', async () => {
    const dev = fakeDevice({ levels: [0.5, 0.5], stuck: () => 'suspended' });
    const result = await run(dev);
    expect(result.trials.filter((t) => !t.skipped).every((t) => t.notMeasured === 'audio context suspended')).toBe(true);
    const v = micCheckVerdict(result);
    expect(v).toEqual({ best: null, text: 'The test could not measure on this device: audio context suspended.' });
    expect(v.text).not.toMatch(/hears/);
  });

  it('the context is closed on cancel at once', async () => {
    const dev = fakeDevice();
    let handle;
    dev.sleep.mockImplementation(async (ms) => { if (ms === SETTLE_MS) handle.cancel(); });
    handle = runMicCheck({ mode: 'speaker', env: dev.env, startCapture: dev.capture, sleep: dev.sleep, platform: 'ios' });
    await handle.done;
    expect(dev.log.contexts).toHaveLength(1);
    expect(dev.log.contexts[0].closed).toBe(true);
  });

  it('sound from another device uses the same one-context rule', async () => {
    const dev = fakeDevice({ levels: [0.2] });
    const handle = runMicCheck({ mode: 'other', env: dev.env, startCapture: dev.capture, sleep: dev.sleep, platform: 'ios' });
    expect(dev.log.contexts).toHaveLength(1);
    await handle.done;
    expect(dev.log.contexts[0].closed).toBe(true);
  });

  it('without Web Audio every trial is skipped with the reason', async () => {
    const dev = fakeDevice();
    const result = await runMicCheck({ mode: 'speaker', env: { navigator: dev.navigator }, startCapture: dev.capture, sleep: dev.sleep, platform: 'ios' }).done;
    expect(result.trials.slice(0, 5).every((t) => t.skipped === 'This browser has no Web Audio.')).toBe(true);
    expect(dev.getUserMedia).not.toHaveBeenCalled();
  });
});

describe('a repeated permission prompt shows as time', () => {
  it('records how long each microphone took to open', async () => {
    const dev = fakeDevice({ levels: [0.1, 0.1, 0.1, 0.1, 0.1] });
    let t = 0;
    const gum = dev.getUserMedia.getMockImplementation();
    dev.mediaDevices.getUserMedia = vi.fn(async (c) => { t += dev.log.constraints.length === 0 ? 2500 : 40; return gum(c); });
    const result = await run(dev, { now: () => t });
    expect(result.trials.slice(0, 5).map((x) => x.micOpenMs)).toEqual([2500, 40, 40, 40, 40]);
    expect(micCheckText(result)).toContain('microphone opened in 2500 ms');
  });
});

describe('the copied block fits a chat message', () => {
  it('starts with the verdict and stays under 40 lines with every trial', async () => {
    const dev = fakeDevice({ levels: [0.01, 0.31], inputs: [{ deviceId: 'default', label: 'a' }, { deviceId: 'b', label: 'b' }, { deviceId: 'c', label: 'c' }, { deviceId: 'd', label: 'd' }, { deviceId: 'e', label: 'e' }] });
    const text = micCheckText(await run(dev));
    const lines = text.split('\n');
    expect(lines[0]).toBe('Verdict: Trial B hears the speaker (peak 0.31)');
    expect(lines.filter((l) => /^F\d /.test(l))).toHaveLength(3);
    expect(lines.length).toBeLessThanOrEqual(40);
  });
});
