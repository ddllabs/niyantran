// F492: every way a microphone session can end early releases everything it took: the microphone track (recording
// indicator off), the iPhone audio session type, the AudioContext and the screen wake lock; and leaves no hold (the
// server stop is called whenever a session id exists). The controller, the real session and the real capture are
// wired together; only the browser and the server are fakes.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { createFactCheckController } from './factCheckController.js';
import { createFactCheckSession } from '../../lib/factcheck/session.js';
import { startCapture } from '../../lib/factcheck/capture.js';

const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

class FakeTrack {
  constructor() { this.kind = 'audio'; this.stopped = false; this.listeners = {}; this.readyState = 'live'; this.muted = false; }
  addEventListener(type, fn) { (this.listeners[type] ||= new Set()).add(fn); }
  removeEventListener(type, fn) { this.listeners[type]?.delete(fn); }
  stop() { this.stopped = true; this.readyState = 'ended'; }
  fire(type) { for (const fn of [...(this.listeners[type] || [])]) fn({ type }); }
  getSettings() { return { echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: 48000 }; }
}

function world({ gum, startFails = false, sourceThrows = false } = {}) {
  const track = new FakeTrack();
  const stream = { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
  const contexts = [];
  class Node { connect(to) { return to; } disconnect() { this.disconnected = true; } }
  class Ctx {
    constructor() { this.sampleRate = 48000; this.state = 'running'; this.closed = false; this.destination = new Node(); this.audioWorklet = { addModule: async () => {} }; contexts.push(this); }
    resume() { return Promise.resolve(); }
    createMediaStreamSource() { if (sourceThrows) throw new Error('pipeline'); return new Node(); }
    createGain() { const n = new Node(); n.gain = { value: 1 }; return n; }
    createBiquadFilter() { const n = new Node(); n.frequency = { value: 0 }; return n; }
    addEventListener() {} removeEventListener() {}
    close() { this.closed = true; this.state = 'closed'; return Promise.resolve(); }
  }
  class Worklet extends Node { constructor() { super(); this.port = { onmessage: null, postMessage() {} }; } }
  const audioSession = { type: 'auto' };
  const getUserMedia = gum || vi.fn(async () => stream);
  const deps = {
    mediaDevices: { getUserMedia }, navigator: { audioSession }, isSecureContext: true,
    AudioContext: Ctx, AudioWorkletNode: Worklet, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    setTimeout: () => 0, clearTimeout() {},
  };
  const sentinels = [];
  const wakeEnv = {
    navigator: { wakeLock: { request: vi.fn(async () => { const s = { released: false, release: vi.fn(async () => { s.released = true; }) }; sentinels.push(s); return s; }) } },
    document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
  };
  const client = {
    start: vi.fn(async () => {
      if (startFails) throw Object.assign(new Error('server'), { status: 500, reason: 'server_error' });
      return { session_id: 's1', credits_per_minute: 500, credits_held: 500, ends_at: new Date(Date.now() + 60000).toISOString() };
    }),
    stop: vi.fn(async () => ({ minutes_used: 1, credits_charged: 500 })),
    extract: vi.fn(), check: vi.fn(), videoView: vi.fn(async () => ({ stretches: [] })),
  };
  const views = [];
  const controller = createFactCheckController({
    createSession: (h) => createFactCheckSession({ ...h, client, transcriber: { transcribe: vi.fn() }, timers: { setTimeout: () => 0, clearTimeout() {} } }),
    startCapture: (o) => startCapture({ ...o, deps }),
    readFlag: async () => ({ available: true, creditsPerMinute: 500, userId: 'u1' }),
    supported: () => false, mediaTest: () => true, microphoneSupported: () => true, getMediaElement: () => null,
    credits: { available: () => 1000, refresh: async () => {}, subscribe: () => () => {} },
    client, wakeEnv, onChange: (v) => views.push(v),
    // The real tracker posts with node's fetch, which throws on the relative URL, and retries on a real 2 s timer that
    // fires during a later test file and posts to that file's fetch stub. Analytics is not what this file tests.
    track: () => {},
  });
  const begin = async () => { await controller.load(); controller.choose(); };
  const startOneMinute = () => controller.start({ videoId: 'abcdefghijk', channelId: 'c', videoKind: 'live' }, 1, 500);
  const released = () => {
    expect(track.stopped).toBe(true); // the recording indicator goes off
    expect(audioSession.type).toBe('auto');
    expect(contexts.length).toBeGreaterThan(0);
    expect(contexts.every((c) => c.closed)).toBe(true);
    expect(sentinels.length).toBeGreaterThan(0);
    expect(sentinels.every((s) => s.release.mock.calls.length > 0)).toBe(true);
  };
  return { controller, client, track, contexts, audioSession, sentinels, views, begin, startOneMinute, released, status: () => views.at(-1).session.status, getUserMedia };
}

describe('F492: release paths of the microphone route', () => {
  it('the server start fails after the microphone was granted', async () => {
    const w = world({ startFails: true });
    await w.begin();
    await w.startOneMinute();
    await settle();
    expect(w.client.start).toHaveBeenCalledTimes(1);
    expect(w.status()).toBe('error');
    w.released();
    expect(w.client.stop).not.toHaveBeenCalled(); // no session id was given, so no hold exists to end
  });

  it('Cancel while the microphone prompt is open, then a late grant', async () => {
    let grant;
    const w = world({ gum: vi.fn(() => new Promise((r) => { grant = r; })) });
    await w.begin();
    const starting = w.startOneMinute();
    await settle(2);
    expect(w.status()).toBe('sharing');
    await w.controller.stop(); // the waiting screen's Cancel
    grant({ getTracks: () => [w.track], getAudioTracks: () => [w.track], getVideoTracks: () => [] });
    await starting;
    await settle();
    expect(w.client.start).not.toHaveBeenCalled();
    w.released();
  });

  it('the audio pipeline fails after the grant', async () => {
    const w = world({ sourceThrows: true });
    await w.begin();
    await w.startOneMinute();
    await settle();
    expect(w.status()).toBe('error');
    expect(w.views.at(-1).session.error).toMatchObject({ source: 'capture', reason: 'failed' });
    expect(w.client.start).not.toHaveBeenCalled();
    w.released();
  });

  it('the microphone stops mid-session: the server stop is called for the session id', async () => {
    const w = world();
    await w.begin();
    await w.startOneMinute();
    await settle();
    expect(w.status()).toBe('running');
    w.track.fire('ended');
    await settle();
    expect(w.client.stop).toHaveBeenCalledTimes(1);
    expect(w.client.stop.mock.calls[0][0]).toMatchObject({ session_id: 's1' });
    expect(w.status()).toBe('ended');
    w.released();
  });
});
