// F554: the element route on iPhone and iPad takes its audio from the fragments hls.js appends ("segments" path).
// Everything a browser gives is faked: the AudioContext (decodeAudioData only), the <video>, the timer and the clock.
// The fragment tap, the paced queue, the resampler and the piece cutter are the real ones.
import { describe, expect, it, vi } from 'vitest';
import { startCapture } from './capture.js';
import { createFragmentTap } from './segmentAudio.js';

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  desktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
};
const BAD = 0xee; // a fragment filled with this does not decode
const HANG = 0xdd; // and with this, decodeAudioData never answers
const box = (type, size, fill) => {
  const out = new Uint8Array(size).fill(fill);
  out.set([0, 0, 0, size], 0);
  out.set([...type].map((c) => c.charCodeAt(0)), 4);
  return out;
};
const INIT = box('ftyp', 24, 1);
const appendInit = (tap, type = 'audio') => tap.onAppending({ type, data: INIT, frag: { sn: 0, start: 0, duration: 10, level: 0 }, part: null });
const appendFragment = (tap, sn, { fill = 2, type = 'audio' } = {}) =>
  tap.onAppending({ type, data: box('moof', 64, fill), frag: { sn, start: sn * 10, duration: 10, level: 0 }, part: null });
// Lets the decode chain (promises only) run.
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function setup({ device = 'iphone', captureStream = false, muted = false, currentTime = 100, fragments = [10, 11, 12], tap = createFragmentTap(), audio = true } = {}) {
  const log = { contexts: [], decoded: [], elementSources: [], intervals: new Map(), cleared: [], timeouts: new Map() };
  const clock = { now: 1000000, id: 0 };
  class Node {
    connect(to) { return to; }
    disconnect() {}
  }
  class Ctx {
    constructor(options) {
      this.options = options; this.sampleRate = 48000; this.state = 'suspended'; this.resumed = 0; this.closed = false;
      this.destination = new Node();
      this.audioWorklet = { addModule: vi.fn(async () => {}) };
      log.contexts.push(this);
    }
    // The callback form, as measured on iOS: 10 s of 48 kHz stereo, a 300 Hz tone at 0.25.
    decodeAudioData(buffer, ok, fail) {
      const bytes = new Uint8Array(buffer);
      log.decoded.push(bytes);
      if (bytes[bytes.length - 1] === HANG) return;
      queueMicrotask(() => {
        if (bytes[bytes.length - 1] === BAD) { fail(new Error('decode')); return; }
        const data = Float32Array.from({ length: 480000 }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 300 * i) / 48000));
        ok({ numberOfChannels: 2, length: data.length, sampleRate: 48000, getChannelData: () => data });
      });
    }
    createMediaElementSource(el) { const n = Object.assign(new Node(), { element: el }); log.elementSources.push(n); return n; }
    createMediaStreamSource() { return new Node(); }
    createBiquadFilter() { return Object.assign(new Node(), { frequency: { value: 0 } }); }
    createGain() { return Object.assign(new Node(), { gain: { value: 1 } }); }
    createScriptProcessor() { return new Node(); }
    resume() { this.resumed += 1; this.state = 'running'; return Promise.resolve(); }
    close() { this.closed = true; return Promise.resolve(); }
  }
  class Worklet extends Node {
    constructor() { super(); this.port = { onmessage: null, postMessage() {} }; }
  }
  const element = { muted, paused: false, isConnected: true, currentTime, addEventListener() {}, removeEventListener() {} };
  if (captureStream) {
    const track = (kind) => ({ kind, readyState: 'live', stop() {}, addEventListener() {}, removeEventListener() {} });
    const tracks = [track('audio'), track('video')];
    element.captureStream = vi.fn(() => ({ getTracks: () => tracks, getAudioTracks: () => [tracks[0]], getVideoTracks: () => [tracks[1]] }));
  }
  if (tap) {
    if (audio) appendInit(tap);
    for (const sn of fragments) appendFragment(tap, sn);
  }
  const deps = {
    AudioContext: Ctx, AudioWorkletNode: Worklet,
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    document: { addEventListener() {}, visibilityState: 'visible' },
    navigator: { userAgent: UA[device], maxTouchPoints: device === 'desktop' ? 0 : 5, audioSession: { type: 'auto' } },
    location: { href: 'https://www.nter.pro/#/livetv', origin: 'https://www.nter.pro' },
    setInterval: (fn, ms) => { const id = ++clock.id; log.intervals.set(id, { fn, ms }); return id; },
    clearInterval: (id) => { log.cleared.push(id); log.intervals.delete(id); },
    setTimeout: (fn, ms) => { const id = ++clock.id; log.timeouts.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => { log.timeouts.delete(id); },
    now: () => clock.now,
  };
  const events = { pieces: [], ended: [], errors: [] };
  const handlers = { onPiece: (p) => events.pieces.push(p), onEnded: (r) => events.ended.push(r), onError: (e) => events.errors.push(e) };
  // Wall-clock time passes in the timer's own steps; the video plays along unless it is paused.
  async function run(seconds, { playing = true } = {}) {
    for (let ms = 0; ms < seconds * 1000; ms += 200) {
      clock.now += 200;
      if (playing) element.currentTime += 0.2;
      for (const t of [...log.intervals.values()]) t.fn();
      if (ms % 1000 === 0) await settle();
    }
  }
  const start = () => startCapture({ ...handlers, deps, element, ...(tap ? { segments: tap } : {}) });
  return { log, clock, element, tap, deps, events, handlers, run, start };
}

describe('F554 route choice inside the element route', () => {
  it('iPhone with separate audio fragments from hls.js: the segments path, and Web Audio never touches the <video>', async () => {
    const t = setup();
    const handle = await t.start();
    expect(handle.path).toBe('segments');
    expect(handle.sampleRate).toBe(48000);
    expect(t.log.elementSources).toHaveLength(0);
    expect(t.log.contexts).toHaveLength(1);
    expect(t.log.contexts[0].options).toBeUndefined();
    // Only decodeAudioData is used, which a suspended context does: it is never started, so the viewer's own
    // sound and the phone's audio session are left alone.
    expect(t.log.contexts[0].resumed).toBe(0);
    expect(t.deps.navigator.audioSession.type).toBe('auto');
    await handle.stop();
  });

  it('iPad (a Mac user agent with a touch screen) takes it too', async () => {
    const t = setup({ device: 'ipad' });
    const handle = await t.start();
    expect(handle.path).toBe('segments');
    await handle.stop();
  });

  it('Android keeps captureStream, and a desktop keeps its own path, even when a tap is given', async () => {
    const android = setup({ device: 'android', captureStream: true });
    expect((await android.start()).path).toBe('captureStream');
    const desktop = setup({ device: 'desktop' });
    expect((await desktop.start()).path).toBe('mediaElementSource');
    expect(android.log.decoded).toHaveLength(0);
    expect(desktop.log.decoded).toHaveLength(0);
  });

  it('iPhone without hls.js (iOS before 17.1: no tap) is unchanged', async () => {
    const t = setup({ tap: null });
    const handle = await t.start();
    expect(handle.path).toBe('mediaElementSource');
    expect(t.log.elementSources).toHaveLength(1);
  });

  it('iPhone where hls.js gave muxed fragments is unchanged', async () => {
    const muxed = createFragmentTap();
    appendInit(muxed, 'audiovideo');
    appendFragment(muxed, 10, { type: 'audiovideo' });
    const a = setup({ tap: muxed, fragments: [], audio: false });
    expect((await a.start()).path).toBe('mediaElementSource');
  });

  // The path it would otherwise fall back to is the one measured silent on iPhone, so a Start pressed just after a
  // reload, before hls.js has appended anything, waits for the fragments instead.
  it('iPhone with a tap that has no fragment yet still takes the segments path, and hears the stream once it arrives', async () => {
    const t = setup({ currentTime: 0, fragments: [], audio: false });
    const handle = await t.start();
    expect(handle.path).toBe('segments');
    expect(t.log.elementSources).toHaveLength(0);
    await t.run(2, { playing: false }); // still loading
    appendInit(t.tap);
    for (const sn of [0, 1, 2, 3]) appendFragment(t.tap, sn);
    await t.run(25);
    expect(t.events.pieces.length).toBeGreaterThanOrEqual(2);
    expect(t.events.pieces.at(-1).silent).toBe(false);
    await handle.stop();
  });

  it('the video is unmuted at the start, as on the other element paths', async () => {
    const t = setup({ muted: true });
    const handle = await t.start();
    expect(t.element.muted).toBe(false);
    await handle.stop();
  });
});

describe('F554 the segments path: pieces from the stream data, paced by the video', () => {
  it('cuts 16 kHz WAV pieces with real sound from fragments hls.js had buffered before the start', async () => {
    const t = setup({ currentTime: 100, fragments: [8, 10, 11, 12] });
    const handle = await t.start();
    await t.run(25);
    expect(t.events.errors).toEqual([]);
    expect(t.events.pieces.length).toBeGreaterThanOrEqual(2);
    const [first, second] = t.events.pieces;
    expect(first.seq).toBe(0);
    expect(first.silent).toBe(false);
    expect(first.peak).toBeGreaterThan(0.2);
    expect(first.peak).toBeLessThan(0.3);
    expect(second.silent).toBe(false);
    expect(first.wav.type).toBe('audio/wav');
    // The piece timeline is the wall clock: about 12 s per piece at most, nothing made up or lost.
    expect(first.endMs).toBeGreaterThanOrEqual(8000);
    expect(first.endMs).toBeLessThanOrEqual(12000);
    // Each decode got the init segment joined to one fragment, in a buffer of its own. The fragment that ended
    // before the video's position (sn 8) was not decoded at all.
    expect(t.log.decoded).toHaveLength(3);
    expect([...t.log.decoded[0].subarray(0, 24)]).toEqual([...INIT]);
    expect(t.log.decoded[0]).toHaveLength(24 + 64);
    await handle.stop();
  });

  it('takes the fragments hls.js appends while it runs', async () => {
    const t = setup({ currentTime: 100, fragments: [10] });
    const handle = await t.start();
    await t.run(8);
    appendFragment(t.tap, 11);
    await t.run(17);
    expect(t.events.pieces.length).toBeGreaterThanOrEqual(2);
    expect(t.events.pieces.every((p) => p.silent === false)).toBe(true);
    await handle.stop();
  });

  // hls.js buffers minutes ahead when the viewer is behind live (after a pause): the audio under the video's position
  // was appended long before it plays. It is kept encoded and decoded only as the video approaches it.
  it('a viewer far behind live: audio appended minutes earlier is there when the video reaches it', async () => {
    const t = setup({ currentTime: 100, fragments: Array.from({ length: 40 }, (_, i) => 10 + i) }); // 100 s to 500 s
    const handle = await t.start();
    await t.run(25);
    expect(t.events.pieces.length).toBeGreaterThanOrEqual(2);
    expect(t.events.pieces.every((p) => p.silent === false)).toBe(true);
    expect(t.log.decoded.length).toBeLessThanOrEqual(7); // about half a minute ahead, not everything appended
    t.element.currentTime = 400; // the viewer skips ahead, still inside what hls.js has buffered
    const before = t.events.pieces.length;
    await t.run(30);
    const after = t.events.pieces.slice(before + 1);
    expect(after.length).toBeGreaterThanOrEqual(1);
    expect(after.every((p) => p.silent === false)).toBe(true);
    expect(t.log.decoded.length).toBeLessThanOrEqual(15);
    await handle.stop();
  });

  it('a paused video gives silent pieces on the same wall-clock timeline, and sound again when it plays', async () => {
    const t = setup({ currentTime: 100, fragments: [10, 11, 12, 13] });
    const handle = await t.start();
    await t.run(13, { playing: false });
    expect(t.events.pieces.length).toBeGreaterThanOrEqual(1);
    expect(t.events.pieces.every((p) => p.silent === true)).toBe(true);
    const before = t.events.pieces.length;
    await t.run(25);
    const after = t.events.pieces.slice(before + 1); // the piece that spans the resume may be either
    expect(after.length).toBeGreaterThanOrEqual(1);
    expect(after.every((p) => p.silent === false)).toBe(true);
    await handle.stop();
  });

  it('skips a fragment that does not decode and carries on with the next', async () => {
    const t = setup({ currentTime: 100, fragments: [] });
    appendFragment(t.tap, 10, { fill: BAD });
    appendFragment(t.tap, 11);
    appendFragment(t.tap, 12);
    const handle = await t.start();
    await t.run(9.8); // 100 to 109.8 s: only the fragment that failed
    await t.run(24);
    expect(t.events.errors).toEqual([]);
    expect(t.events.pieces[0].silent).toBe(true);
    expect(t.events.pieces.at(-1).silent).toBe(false);
    await handle.stop();
  });

  it('a second chunk of the same fragment follows the first, where the first one ended', async () => {
    const t = setup({ currentTime: 100, fragments: [] });
    appendFragment(t.tap, 10);
    appendFragment(t.tap, 10); // 10 more seconds of the same fragment: 110 s to 120 s
    const handle = await t.start();
    await t.run(19); // the last piece ends inside the second chunk
    await handle.stop();
    expect(t.log.decoded).toHaveLength(2);
    expect(t.events.pieces.length).toBeGreaterThanOrEqual(2);
    expect(t.events.pieces.every((p) => p.silent === false)).toBe(true);
  });

  it('with nothing decoded the pieces still arrive, silent, so the silent-session safeguards see them', async () => {
    const t = setup({ currentTime: 100, fragments: [] });
    appendFragment(t.tap, 10, { fill: BAD });
    const handle = await t.start();
    await t.run(13);
    expect(t.events.pieces.length).toBeGreaterThanOrEqual(1);
    expect(t.events.pieces.every((p) => p.silent === true && p.peak === 0)).toBe(true);
    await handle.stop();
  });

  it('a stream reload (the player lets the tap go) drops what was queued', async () => {
    const t = setup({ currentTime: 100, fragments: [10, 11, 12, 13, 14] });
    const handle = await t.start();
    await t.run(1);
    t.tap.close();
    await t.run(25);
    const late = t.events.pieces.slice(1);
    expect(late.length).toBeGreaterThanOrEqual(1);
    expect(late.every((p) => p.silent === true)).toBe(true);
    await handle.stop();
  });

  it('a seek past everything appended is silent; a seek back inside what hls.js still holds has its audio again', async () => {
    const t = setup({ currentTime: 100, fragments: [10, 11, 12, 13, 14, 15, 16, 17] }); // 100 s to 180 s
    const handle = await t.start();
    await t.run(1);
    t.element.currentTime = 400; // far past everything appended
    await t.run(24);
    const away = t.events.pieces.slice(1);
    expect(away.length).toBeGreaterThanOrEqual(1);
    expect(away.every((p) => p.silent === true)).toBe(true);
    // Back to 101 s: the decoded audio of that stretch was dropped, the tap's encoded fragments are queued again.
    t.element.currentTime = 101;
    const before = t.events.pieces.length;
    const decodedBefore = t.log.decoded.length;
    await t.run(40);
    const back = t.events.pieces.slice(before + 1); // the piece that spans the seek may be either
    expect(back.length).toBeGreaterThanOrEqual(2);
    expect(back.every((p) => p.silent === false)).toBe(true);
    expect(t.log.decoded.length).toBeGreaterThan(decodedBefore);
    await handle.stop();
  });

  it('a seek back while playing (20 s) loses no more than the tick it happened in', async () => {
    const t = setup({ currentTime: 100, fragments: [10, 11, 12, 13, 14, 15, 16, 17] });
    const handle = await t.start();
    await t.run(35); // at 135 s
    t.element.currentTime = 115;
    const before = t.events.pieces.length;
    await t.run(30);
    await handle.stop();
    // Seconds of exact silence in everything cut after the seek (pieces overlap by 1 s, so this counts a little twice).
    let silentS = 0;
    for (const p of t.events.pieces.slice(before)) {
      const samples = new Int16Array((await p.wav.arrayBuffer()).slice(44));
      silentS += samples.filter((v) => v === 0).length / 16000;
    }
    expect(silentS).toBeLessThan(1);
  });

  it('a decodeAudioData that never answers is given 5 seconds, then that fragment is skipped and the next decoded', async () => {
    const t = setup({ currentTime: 100, fragments: [] });
    appendFragment(t.tap, 10, { fill: HANG });
    appendFragment(t.tap, 11);
    appendFragment(t.tap, 12);
    const handle = await t.start();
    await t.run(1);
    expect(t.log.decoded).toHaveLength(1); // the others wait behind it
    expect([...t.log.timeouts.values()].map((x) => x.ms)).toEqual([5000]);
    for (const [id, x] of [...t.log.timeouts]) { t.log.timeouts.delete(id); x.fn(); } // 5 s pass
    await t.run(24);
    expect(t.log.decoded).toHaveLength(3);
    expect(t.log.timeouts.size).toBe(0); // a decode that answered took its timer away
    expect(t.events.pieces.at(-1).silent).toBe(false);
    await handle.stop();
  });

  it('stop() resolves and onEnded fires even when the context\'s close() never settles, or rejects', async () => {
    for (const close of [() => new Promise(() => {}), () => Promise.reject(new Error('closed')), () => { throw new Error('no close'); }]) {
      const t = setup({ currentTime: 100, fragments: [10, 11] });
      const handle = await t.start();
      const closed = vi.fn(close);
      t.log.contexts[0].close = closed;
      await t.run(2);
      const outcome = await Promise.race([handle.stop().then(() => 'stopped'), new Promise((r) => setTimeout(() => r('hung'), 100))]);
      expect(outcome).toBe('stopped');
      expect(closed).toHaveBeenCalledTimes(1);
      expect(t.events.ended).toEqual(['stopped']);
    }
  });

  it('stop() flushes the last piece, stops the timer, leaves the tap and closes its context; onEnded fires once', async () => {
    const t = setup({ currentTime: 100, fragments: [10, 11] });
    const handle = await t.start();
    expect(t.log.intervals.size).toBe(1);
    expect([...t.log.intervals.values()][0].ms).toBeLessThanOrEqual(250);
    await t.run(4);
    expect(t.events.pieces).toHaveLength(0);
    await handle.stop();
    await handle.stop();
    expect(t.events.pieces).toHaveLength(1);
    expect(t.events.pieces[0].silent).toBe(false);
    expect(t.events.ended).toEqual(['stopped']);
    expect(t.log.intervals.size).toBe(0);
    expect(t.log.contexts[0].closed).toBe(true);
    const decodedBefore = t.log.decoded.length;
    appendFragment(t.tap, 12);
    await settle();
    expect(t.log.decoded).toHaveLength(decodedBefore);
  });

  it('a browser that cannot make an AudioContext refuses the start as the other paths do', async () => {
    const t = setup();
    t.deps.AudioContext = class { constructor() { throw new Error('no audio'); } };
    await expect(t.start()).rejects.toMatchObject({ name: 'CaptureError', reason: 'failed' });
  });
});
