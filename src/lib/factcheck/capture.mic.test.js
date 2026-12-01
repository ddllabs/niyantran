// F492: the microphone route of the hidden capture test, with injected fakes. What only a real phone can show
// (whether the microphone hears the speaker, iPhone's routing and volume) is not claimed here.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../supabaseClient.js', () => ({ accessToken: async () => 't', functionsUrl: n => `https://x.test/${n}` }));

import { CaptureError, MICROPHONE_CONSTRAINTS, isMicrophoneSupported, startCapture } from './capture.js';
import { createFactCheckSession } from './session.js';

class FakeTrack {
  constructor(kind) { this.kind = kind; this.stopped = false; this.listeners = {}; this.readyState = 'live'; this.muted = false; }
  getSettings() { return { echoCancellation: false, noiseSuppression: false, autoGainControl: true, sampleRate: 48000, deviceId: 'x' }; }
  addEventListener(type, fn) { (this.listeners[type] ||= new Set()).add(fn); }
  removeEventListener(type, fn) { this.listeners[type]?.delete(fn); }
  stop() { this.stopped = true; this.readyState = 'ended'; }
  fire(type) { for (const fn of [...(this.listeners[type] || [])]) fn({ type }); }
}
function micStream(audio = 1) {
  const tracks = Array.from({ length: audio }, () => new FakeTrack('audio'));
  return { tracks, getTracks: () => tracks, getAudioTracks: () => tracks, getVideoTracks: () => [] };
}

function setup({ stream = micStream(), sampleRate = 48000, getUserMedia, audioSession = { type: 'auto' }, secure = true, order = [], contextThrows = false } = {}) {
  const log = { contexts: [], nodes: [], order, timers: [] };
  let timerId = 0;
  const setTimeoutFake = (fn, ms) => { const id = ++timerId; log.timers.push({ id, fn, ms }); return id; };
  const clearTimeoutFake = id => { log.timers = log.timers.filter(x => x.id !== id); };
  log.runTimers = () => { const due = log.timers.splice(0); due.forEach(x => x.fn()); return due.length; };
  class FakeNode {
    constructor() { this.connected = []; this.disconnected = false; }
    connect(to) { this.connected.push(to); return to; }
    disconnect() { this.disconnected = true; }
  }
  class FakeAudioContext {
    constructor(options) {
      if (contextThrows) throw new Error('no audio');
      order.push(`context(session=${audioSession ? audioSession.type : 'none'})`);
      this.listeners = {};
      this.options = options; this.sampleRate = sampleRate; this.state = 'suspended'; this.closed = false;
      this.destination = new FakeNode();
      this.audioWorklet = { addModule: vi.fn(async () => {}) };
      this.resume = vi.fn(() => { order.push('resume'); this.state = 'running'; return Promise.resolve(); });
      log.contexts.push(this);
    }
    createMediaStreamSource(s) { this.source = Object.assign(new FakeNode(), { stream: s }); return this.source; }
    createGain() { const n = new FakeNode(); n.gain = { value: 1 }; return n; }
    createBiquadFilter() { const n = new FakeNode(); n.frequency = { value: 0 }; log.filter = n; return n; }
    createScriptProcessor() { return new FakeNode(); }
    close() { this.closed = true; this.setState('closed'); return Promise.resolve(); }
    addEventListener(type, fn) { (this.listeners[type] ||= new Set()).add(fn); }
    removeEventListener(type, fn) { this.listeners[type]?.delete(fn); }
    setState(next) { this.state = next; for (const fn of [...(this.listeners.statechange || [])]) fn({ type: 'statechange' }); }
  }
  class FakeWorkletNode extends FakeNode {
    constructor() { super(); this.port = { onmessage: null, postMessage: vi.fn() }; log.nodes.push(this); }
  }
  const gum = getUserMedia || vi.fn(async () => { order.push('getUserMedia'); return stream; });
  const navigator = { mediaDevices: { getUserMedia: gum }, ...(audioSession ? { audioSession } : {}) };
  const deps = {
    mediaDevices: navigator.mediaDevices, navigator, isSecureContext: secure,
    setTimeout: setTimeoutFake, clearTimeout: clearTimeoutFake,
    AudioContext: FakeAudioContext, AudioWorkletNode: FakeWorkletNode,
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
  };
  const events = { pieces: [], ended: [], errors: [] };
  const handlers = { onPiece: p => events.pieces.push(p), onEnded: r => events.ended.push(r), onError: e => events.errors.push(e) };
  return { stream, deps, log, events, handlers, gum, navigator };
}
const domError = name => Object.assign(new Error(name), { name });

describe('isMicrophoneSupported', () => {
  const AC = function AudioContext() {};
  it('needs getUserMedia, Web Audio and a secure context', () => {
    const nav = { mediaDevices: { getUserMedia() {} } };
    expect(isMicrophoneSupported({ navigator: nav, AudioContext: AC, isSecureContext: true })).toBe(true);
    expect(isMicrophoneSupported({ navigator: nav, webkitAudioContext: AC })).toBe(true);
    expect(isMicrophoneSupported({ navigator: nav, AudioContext: AC, isSecureContext: false })).toBe(false);
    expect(isMicrophoneSupported({ navigator: {}, AudioContext: AC })).toBe(false);
    expect(isMicrophoneSupported({ navigator: nav })).toBe(false);
    expect(isMicrophoneSupported({})).toBe(false);
  });
});

describe('startCapture({ microphone: true })', () => {
  it('asks for the microphone with echo cancellation, noise suppression and gain control off, one channel', async () => {
    const t = setup();
    await startCapture({ ...t.handlers, deps: t.deps, microphone: true });
    expect(t.gum).toHaveBeenCalledTimes(1);
    expect(t.gum.mock.calls[0][0]).toEqual({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    expect(t.gum.mock.calls[0][0].audio.echoCancellation).toBe(false);
    expect(MICROPHONE_CONSTRAINTS.audio.echoCancellation).toBe(false);
  });

  it('never asks to share a tab', async () => {
    const t = setup();
    t.deps.mediaDevices.getDisplayMedia = vi.fn();
    await startCapture({ ...t.handlers, deps: t.deps, microphone: true });
    expect(t.deps.mediaDevices.getDisplayMedia).not.toHaveBeenCalled();
  });

  it('creates and resumes the context inside the tap, before waiting on the permission prompt', async () => {
    const order = [];
    const t = setup({ order });
    const pending = startCapture({ ...t.handlers, deps: t.deps, microphone: true });
    // synchronously, before any await: the context exists and was resumed
    expect(t.log.contexts).toHaveLength(1);
    expect(t.log.contexts[0].resume).toHaveBeenCalled();
    await pending;
    expect(order.indexOf('resume')).toBeLessThan(order.indexOf('getUserMedia'));
  });

  it('reads the microphone at the device rate, low-passed and resampled to 16 kHz pieces', async () => {
    const t = setup({ sampleRate: 48000 });
    const cap = await startCapture({ ...t.handlers, deps: t.deps, microphone: true });
    expect(cap.path).toBe('microphone');
    expect(cap.sampleRate).toBe(48000);
    expect(t.log.contexts[0].options).toBeUndefined();
    expect(t.log.contexts[0].source.stream).toBe(t.stream);
    expect(t.log.filter.frequency.value).toBe(7000);
    const port = t.log.nodes[0].port;
    for (let i = 0; i < 48000 * 13; i += 2048) port.onmessage({ data: Float32Array.from({ length: 2048 }, (_, k) => 0.3 * Math.sin(k / 7)) });
    expect(t.events.pieces.length).toBeGreaterThan(0);
    expect(t.events.pieces[0].peak).toBeGreaterThan(0.1);
  });

  it('stop releases the microphone track (the recording indicator goes off) and closes the context', async () => {
    const t = setup();
    const cap = await startCapture({ ...t.handlers, deps: t.deps, microphone: true });
    await cap.stop();
    expect(t.stream.tracks.every(tr => tr.stopped)).toBe(true);
    expect(t.log.contexts[0].closed).toBe(true);
    expect(t.log.contexts[0].source.disconnected).toBe(true);
    expect(t.log.nodes[0].port.postMessage).toHaveBeenCalledWith('stop');
    expect(t.events.ended).toEqual(['stopped']);
  });

  it('the track ending (permission revoked, another app, a call) ends the capture once, as ended', async () => {
    const t = setup();
    await startCapture({ ...t.handlers, deps: t.deps, microphone: true });
    t.stream.tracks[0].fire('ended');
    await new Promise(r => setTimeout(r, 0));
    expect(t.events.ended).toEqual(['ended']);
    expect(t.log.contexts[0].closed).toBe(true);
  });

  it('iPhone: the audio session is play-and-record while recording and its previous type comes back on stop', async () => {
    const t = setup({ audioSession: { type: 'playback' } });
    const pending = startCapture({ ...t.handlers, deps: t.deps, microphone: true });
    expect(t.navigator.audioSession.type).toBe('play-and-record');
    const cap = await pending;
    expect(t.navigator.audioSession.type).toBe('play-and-record');
    await cap.stop();
    expect(t.navigator.audioSession.type).toBe('playback');
  });

  it('the audio session is restored when the microphone is refused', async () => {
    const t = setup({ audioSession: { type: 'auto' }, getUserMedia: vi.fn(async () => { throw domError('NotAllowedError'); }) });
    await expect(startCapture({ ...t.handlers, deps: t.deps, microphone: true })).rejects.toBeInstanceOf(CaptureError);
    expect(t.navigator.audioSession.type).toBe('auto');
    expect(t.log.contexts[0].closed).toBe(true);
  });

  it('works where there is no audioSession', async () => {
    const t = setup({ audioSession: null });
    const cap = await startCapture({ ...t.handlers, deps: t.deps, microphone: true });
    await cap.stop();
    expect('audioSession' in t.navigator).toBe(false);
  });

  const FAILURES = [
    ['NotAllowedError', 'denied'],
    ['SecurityError', 'blocked'],
    ['NotFoundError', 'no_microphone'],
    ['OverconstrainedError', 'no_microphone'],
    ['NotReadableError', 'mic_busy'],
    ['AbortError', 'mic_busy'],
    ['SomethingElse', 'failed'],
  ];
  for (const [name, reason] of FAILURES) {
    it(`${name} -> ${reason}, with nothing left running`, async () => {
      const t = setup({ getUserMedia: vi.fn(async () => { throw domError(name); }) });
      const err = await startCapture({ ...t.handlers, deps: t.deps, microphone: true }).catch(e => e);
      expect(err).toBeInstanceOf(CaptureError);
      expect(err.reason).toBe(reason);
      expect(t.log.contexts.every(c => c.closed)).toBe(true);
    });
  }

  it('an insecure page or a missing API is unsupported, and nothing is asked', async () => {
    for (const patch of [{ isSecureContext: false }, { mediaDevices: {} }]) {
      const t = setup();
      const err = await startCapture({ ...t.handlers, deps: { ...t.deps, ...patch }, microphone: true }).catch(e => e);
      expect(err.reason).toBe('unsupported');
      expect(t.gum).not.toHaveBeenCalled();
      expect(t.log.contexts).toHaveLength(0);
    }
  });

  it('a stream without an audio track is no_microphone', async () => {
    const t = setup({ stream: micStream(0) });
    const err = await startCapture({ ...t.handlers, deps: t.deps, microphone: true }).catch(e => e);
    expect(err.reason).toBe('no_microphone');
  });
});

describe('F492 review: audio session order, applied settings, interruptions', () => {
  it('the audio session becomes play-and-record before the AudioContext is created', async () => {
    const order = [];
    const t = setup({ order, audioSession: { type: 'auto' } });
    await startCapture({ ...t.handlers, deps: t.deps, microphone: true });
    expect(order[0]).toBe('context(session=play-and-record)');
  });
  it('a context that cannot be created restores the audio session', async () => {
    const t = setup({ contextThrows: true, audioSession: { type: 'auto' } });
    const err = await startCapture({ ...t.handlers, deps: t.deps, microphone: true }).catch(e => e);
    expect(err).toBeInstanceOf(CaptureError);
    expect(t.navigator.audioSession.type).toBe('auto');
    expect(t.gum).not.toHaveBeenCalled();
  });
  it('the handle carries the settings the browser applied to the microphone track', async () => {
    const t = setup();
    const cap = await startCapture({ ...t.handlers, deps: t.deps, microphone: true });
    expect(cap.settings).toEqual({ echoCancellation: false, noiseSuppression: false, autoGainControl: true, sampleRate: 48000 });
  });

  const ready = async () => {
    const t = setup();
    const cap = await startCapture({ ...t.handlers, deps: t.deps, microphone: true });
    const settle = () => new Promise(r => setTimeout(r, 0));
    return { t, cap, settle, track: t.stream.tracks[0], ctx: t.log.contexts[0] };
  };
  it('a mute lasting more than 5 seconds ends the capture as ended', async () => {
    const { t, track, settle } = await ready();
    track.muted = true; track.fire('mute');
    expect(t.log.timers.map(x => x.ms)).toEqual([5000]);
    t.log.runTimers(); await settle();
    expect(t.events.ended).toEqual(['ended']);
    expect(track.stopped).toBe(true);
  });
  it('a mute that recovers within 5 seconds does not end it', async () => {
    const { t, track } = await ready();
    track.muted = true; track.fire('mute');
    track.muted = false; track.fire('unmute');
    expect(t.log.timers).toHaveLength(0);
    expect(t.events.ended).toEqual([]);
  });
  for (const state of ['interrupted', 'suspended']) {
    it(`the context ${state} for more than 5 seconds ends it; back to running within 5 s does not`, async () => {
      const { t, ctx, settle } = await ready();
      ctx.setState(state);
      ctx.setState('running');
      expect(t.log.timers).toHaveLength(0);
      ctx.setState(state);
      expect(t.log.timers.map(x => x.ms)).toEqual([5000]);
      t.log.runTimers(); await settle();
      expect(t.events.ended).toEqual(['ended']);
    });
  }
  it('our own stop is not an interruption: nothing is left armed', async () => {
    const { t, cap, ctx } = await ready();
    await cap.stop();
    ctx.setState('suspended');
    expect(t.log.timers).toHaveLength(0);
    expect(t.events.ended).toEqual(['stopped']);
  });
});

describe('the session with the microphone route: nothing is held before the microphone is granted', () => {
  function sessionWith(t) {
    const client = {
      start: vi.fn(async () => ({ session_id: 's1', credits_per_minute: 500, credits_held: 500, ends_at: new Date(Date.now() + 60000).toISOString() })),
      stop: vi.fn(async () => ({ minutes_used: 1, credits_charged: 500 })),
      extract: vi.fn(), check: vi.fn(),
    };
    const states = [];
    const session = createFactCheckSession({
      client, transcriber: { transcribe: vi.fn() },
      capture: opts => startCapture({ ...opts, microphone: true, deps: t.deps }),
      timers: { setTimeout: () => 0, clearTimeout: () => {} },
      onChange: s => states.push(s),
    });
    return { client, session, states };
  }
  for (const name of ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'SecurityError']) {
    it(`a ${name} makes no session start call`, async () => {
      const t = setup({ getUserMedia: vi.fn(async () => { throw domError(name); }) });
      const s = sessionWith(t);
      await s.session.start({ videoId: 'abcdefghijk', channelId: 'c', videoKind: 'live', minutes: 1, expectedCreditsPerMinute: 500 });
      expect(s.client.start).not.toHaveBeenCalled();
      expect(s.states.at(-1).status).toBe('error');
      expect(s.states.at(-1).error.source).toBe('capture');
    });
  }
  it('a granted microphone is followed by the start call', async () => {
    const t = setup();
    const s = sessionWith(t);
    await s.session.start({ videoId: 'abcdefghijk', channelId: 'c', videoKind: 'live', minutes: 1, expectedCreditsPerMinute: 500 });
    expect(t.gum).toHaveBeenCalledTimes(1);
    expect(s.client.start).toHaveBeenCalledTimes(1);
    expect(t.gum.mock.invocationCallOrder[0]).toBeLessThan(s.client.start.mock.invocationCallOrder[0]);
    await s.session.stop('user');
    expect(t.stream.tracks[0].stopped).toBe(true);
  });
  it('the microphone track ending mid-session ends it through the normal stop (settled, mic released)', async () => {
    const t = setup();
    const s = sessionWith(t);
    await s.session.start({ videoId: 'abcdefghijk', channelId: 'c', videoKind: 'live', minutes: 1, expectedCreditsPerMinute: 500 });
    expect(s.states.at(-1).status).toBe('running');
    t.stream.tracks[0].fire('ended');
    for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0));
    expect(s.client.stop).toHaveBeenCalledTimes(1);
    expect(s.client.stop.mock.calls[0][0]).toMatchObject({ session_id: 's1', end_reason: 'sharing_stopped' });
    expect(s.states.at(-1)).toMatchObject({ status: 'ended', endReason: 'browser' });
    expect(t.log.contexts[0].closed).toBe(true);
  });
});
