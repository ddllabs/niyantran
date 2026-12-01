// F344 T5: browser capture with injected fakes. Nothing here touches a real
// browser; what only a real Chrome can prove is listed in the task report.
import { describe, expect, it, vi } from 'vitest';
import { CaptureError, DISPLAY_MEDIA_OPTIONS, WORKLET_SOURCE, EXTERNAL_DISPLAY_MEDIA_OPTIONS, createResampler, isElementCaptureSupported, isSupported, startCapture } from './capture.js';

class FakeTrack {
  constructor(kind) { this.kind = kind; this.stopped = false; this.listeners = {}; this.readyState = 'live'; }
  addEventListener(type, fn) { (this.listeners[type] ||= new Set()).add(fn); }
  removeEventListener(type, fn) { this.listeners[type]?.delete(fn); }
  stop() { this.stopped = true; this.readyState = 'ended'; }
  fire(type) { for (const fn of [...(this.listeners[type] || [])]) fn({ type }); }
  get listenerCount() { return Object.values(this.listeners).reduce((n, s) => n + s.size, 0); }
}
function fakeStream({ audio = 1, video = 1 } = {}) {
  const tracks = [
    ...Array.from({ length: video }, () => new FakeTrack('video')),
    ...Array.from({ length: audio }, () => new FakeTrack('audio')),
  ];
  return {
    tracks,
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter(t => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter(t => t.kind === 'video'),
  };
}

function setup({ stream = fakeStream(), sampleRate = 16000, worklet = true, scriptProcessor = true, getDisplayMedia, duringSetup } = {}) {
  const log = { contexts: [], nodes: [], processors: [], closed: 0, urls: [], revoked: [] };
  class FakeNode {
    constructor() { this.connected = []; this.disconnected = false; }
    connect(to) { this.connected.push(to); return to; }
    disconnect() { this.disconnected = true; }
  }
  class FakeAudioContext {
    constructor(options) {
      this.options = options; this.sampleRate = sampleRate; this.state = 'running';
      this.destination = new FakeNode(); this.closed = false;
      this.audioWorklet = { addModule: vi.fn(async () => { duringSetup?.(); if (!worklet) throw new Error('blocked by CSP'); }) };
      log.contexts.push(this);
    }
    createMediaStreamSource(s) { this.source = Object.assign(new FakeNode(), { stream: s }); return this.source; }
    createGain() { const n = new FakeNode(); n.gain = { value: 1 }; return n; }
    createScriptProcessor(size) {
      if (!scriptProcessor) throw new Error('no script processor');
      const n = new FakeNode(); n.size = size; log.processors.push(n); return n;
    }
    resume() { return Promise.resolve(); }
    close() { this.closed = true; log.closed++; return Promise.resolve(); }
  }
  class FakeWorkletNode extends FakeNode {
    constructor(ctx, name, options) { super(); this.ctx = ctx; this.name = name; this.options = options; this.port = { onmessage: null }; log.nodes.push(this); }
  }
  const gdm = getDisplayMedia || vi.fn(async () => stream);
  const deps = {
    mediaDevices: { getDisplayMedia: gdm },
    AudioContext: FakeAudioContext,
    AudioWorkletNode: FakeWorkletNode,
    URL: { createObjectURL: () => { log.urls.push('blob:x'); return 'blob:x'; }, revokeObjectURL: u => log.revoked.push(u) },
  };
  const events = { pieces: [], ended: [], errors: [] };
  const handlers = {
    onPiece: p => events.pieces.push(p),
    onEnded: reason => events.ended.push(reason),
    onError: e => events.errors.push(e),
  };
  return { stream, deps, log, events, handlers, gdm };
}
const frame = (n, v = 0.3) => Float32Array.from({ length: n }, (_, i) => v * Math.sin(i / 7));
function feed(port, seconds, make = frame, rate = 16000) {
  const total = seconds * rate;
  for (let i = 0; i < total; i += 2048) port.onmessage({ data: make(Math.min(2048, total - i)) });
}

describe('startCapture setup', () => {
  it('asks for the current tab with audio and processing off, the options proven in G1/G2a', async () => {
    const t = setup();
    await startCapture({ ...t.handlers, deps: t.deps });
    expect(t.gdm).toHaveBeenCalledWith({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      preferCurrentTab: true, selfBrowserSurface: 'include', systemAudio: 'include',
    });
  });

  it('F426: external mode asks for another tab, differing from the normal options only in the tab choice', async () => {
    const t = setup();
    await startCapture({ ...t.handlers, deps: t.deps, external: true });
    expect(t.gdm).toHaveBeenCalledWith({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      preferCurrentTab: false, selfBrowserSurface: 'exclude', surfaceSwitching: 'include', systemAudio: 'include',
    });
    expect(EXTERNAL_DISPLAY_MEDIA_OPTIONS.audio).toEqual(DISPLAY_MEDIA_OPTIONS.audio);
    const changed = Object.keys({ ...DISPLAY_MEDIA_OPTIONS, ...EXTERNAL_DISPLAY_MEDIA_OPTIONS })
      .filter(k => JSON.stringify(DISPLAY_MEDIA_OPTIONS[k]) !== JSON.stringify(EXTERNAL_DISPLAY_MEDIA_OPTIONS[k])).sort();
    expect(changed).toEqual(['preferCurrentTab', 'selfBrowserSurface', 'surfaceSwitching']);
  });

  it('F426: external false or absent keeps the normal options exactly', async () => {
    for (const extra of [{}, { external: false }]) {
      const t = setup();
      await startCapture({ ...t.handlers, deps: t.deps, ...extra });
      expect(t.gdm.mock.calls[0][0]).toBe(DISPLAY_MEDIA_OPTIONS);
      expect(Object.keys(t.gdm.mock.calls[0][0])).not.toContain('surfaceSwitching');
    }
  });

  it('stops the video track immediately and keeps the audio track', async () => {
    const t = setup();
    await startCapture({ ...t.handlers, deps: t.deps });
    const [video, audio] = t.stream.tracks;
    expect(video.stopped).toBe(true);
    expect(audio.stopped).toBe(false);
  });

  it('creates a 16 kHz audio context and prefers an AudioWorklet', async () => {
    const t = setup();
    await startCapture({ ...t.handlers, deps: t.deps });
    expect(t.log.contexts[0].options).toEqual({ sampleRate: 16000 });
    expect(t.log.contexts[0].audioWorklet.addModule).toHaveBeenCalledTimes(1);
    expect(t.log.nodes).toHaveLength(1);
    expect(t.log.processors).toHaveLength(0);
    expect(t.log.revoked).toEqual(['blob:x']);
    // the node feeds a muted sink, so the tab audio is not played a second time
    expect(t.log.contexts[0].source.connected).toContain(t.log.nodes[0]);
  });

  it('falls back to a ScriptProcessor when the worklet cannot load', async () => {
    const t = setup({ worklet: false });
    const cap = await startCapture({ ...t.handlers, deps: t.deps });
    expect(t.log.nodes).toHaveLength(0);
    expect(t.log.processors).toHaveLength(1);
    // two channels (0.2 and 0.4) are mixed to mono (0.3)
    const input = { numberOfChannels: 2, length: 16000, getChannelData: c => new Float32Array(16000).fill(c ? 0.4 : 0.2) };
    t.log.processors[0].onaudioprocess({ inputBuffer: input });
    await cap.stop();
    expect(t.events.pieces).toHaveLength(1);
    const view = new DataView(await t.events.pieces[0].wav.arrayBuffer());
    expect(view.getInt16(44, true)).toBeCloseTo(0.3 * 32767, -1);
  });

  it('fails clearly when the user shared something without audio, and releases it', async () => {
    const t = setup({ stream: fakeStream({ audio: 0 }) });
    const err = await startCapture({ ...t.handlers, deps: t.deps }).catch(e => e);
    expect(err).toBeInstanceOf(CaptureError);
    expect(err.reason).toBe('no_audio');
    expect(t.stream.tracks.every(tr => tr.stopped)).toBe(true);
    expect(t.log.contexts).toHaveLength(0);
    expect(t.events.ended).toEqual([]);
  });

  it('maps a refused prompt to reason "denied"', async () => {
    const t = setup({ getDisplayMedia: async () => { throw new DOMException('no', 'NotAllowedError'); } });
    const err = await startCapture({ ...t.handlers, deps: t.deps }).catch(e => e);
    expect(err).toMatchObject({ name: 'CaptureError', reason: 'denied' });
  });

  it.each(['NotSupportedError', 'InvalidStateError', 'SecurityError', 'TypeError'])('maps %s (the browser did not allow tab sharing) to reason "blocked"', async (name) => {
    const t = setup({ getDisplayMedia: async () => { throw new DOMException('no', name); } });
    expect(await startCapture({ ...t.handlers, deps: t.deps }).catch(e => e)).toMatchObject({ name: 'CaptureError', reason: 'blocked' });
  });

  it('maps a TypeError that is not a DOMException to "blocked" too', async () => {
    const t = setup({ getDisplayMedia: async () => { throw new TypeError('Permissions policy violation'); } });
    expect(await startCapture({ ...t.handlers, deps: t.deps }).catch(e => e)).toMatchObject({ reason: 'blocked' });
  });

  it('maps any other getDisplayMedia failure to reason "failed"', async () => {
    const t = setup({ getDisplayMedia: async () => { throw new Error('boom'); } });
    expect(await startCapture({ ...t.handlers, deps: t.deps }).catch(e => e)).toMatchObject({ reason: 'failed' });
  });

  it('releases the tracks and the context when neither worklet nor script processor works', async () => {
    const t = setup({ worklet: false, scriptProcessor: false });
    const err = await startCapture({ ...t.handlers, deps: t.deps }).catch(e => e);
    expect(err).toBeInstanceOf(CaptureError);
    expect(err.reason).toBe('failed');
    expect(t.stream.tracks.every(tr => tr.stopped)).toBe(true);
    expect(t.log.closed).toBe(1);
  });

  it('is unsupported without the injected browser pieces', async () => {
    const err = await startCapture({ onPiece() {}, onEnded() {}, onError() {}, deps: {} }).catch(e => e);
    expect(err).toMatchObject({ name: 'CaptureError', reason: 'unsupported' });
  });
});

describe('a share that stops during setup is not missed', () => {
  it('the track ending while the worklet loads fires onEnded("ended") once and releases everything', async () => {
    const stream = fakeStream();
    const t = setup({ stream, duringSetup: () => stream.getAudioTracks()[0].fire('ended') });
    await startCapture({ ...t.handlers, deps: t.deps });
    await vi.waitFor(() => expect(t.events.ended).toEqual(['ended']));
    expect(stream.tracks.every(tr => tr.stopped)).toBe(true);
    expect(t.log.closed).toBe(1);
  });

  it('a track already ended when setup finishes (no event seen) is treated as ended', async () => {
    const stream = fakeStream();
    const t = setup({ stream, duringSetup: () => { stream.getAudioTracks()[0].readyState = 'ended'; } });
    await startCapture({ ...t.handlers, deps: t.deps });
    await vi.waitFor(() => expect(t.events.ended).toEqual(['ended']));
    expect(t.log.closed).toBe(1);
  });
});

describe('startCapture running', () => {
  it('emits pieces as { seq, startMs, endMs, overlapMs, silent, wav }', async () => {
    const t = setup();
    await startCapture({ ...t.handlers, deps: t.deps });
    feed(t.log.nodes[0].port, 26);
    expect(t.events.pieces.map(p => [p.seq, p.startMs, p.endMs, p.overlapMs])).toEqual([
      [0, 0, 12000, 0], [1, 11000, 24000, 1000],
    ]);
    const p = t.events.pieces[0];
    expect(p.silent).toBe(false);
    expect(p.wav).toBeInstanceOf(Blob);
    expect(p.wav.type).toBe('audio/wav');
    expect(p.wav.size).toBe(44 + 12 * 16000 * 2);
    expect(p).not.toHaveProperty('samples');
  });

  it('passes heldMs (audio held after the cut) with each piece', async () => {
    const t = setup();
    await startCapture({ ...t.handlers, deps: t.deps });
    feed(t.log.nodes[0].port, 26);
    for (const p of t.events.pieces) {
      expect(p.heldMs).toBeGreaterThanOrEqual(0);
      expect(p.heldMs).toBeLessThan(130);
    }
  });

  it('marks a piece of silence as silent but still emits it', async () => {
    const t = setup();
    await startCapture({ ...t.handlers, deps: t.deps });
    feed(t.log.nodes[0].port, 13, n => new Float32Array(n));
    expect(t.events.pieces).toHaveLength(1);
    expect(t.events.pieces[0].silent).toBe(true);
  });

  it('resamples when the context ignores the 16 kHz request', async () => {
    const t = setup({ sampleRate: 48000 });
    const cap = await startCapture({ ...t.handlers, deps: t.deps });
    feed(t.log.nodes[0].port, 3, frame, 48000);
    await cap.stop();
    expect(t.events.pieces).toHaveLength(1);
    expect(Math.abs(t.events.pieces[0].endMs - 3000)).toBeLessThanOrEqual(5);
  });

  it('reports an error thrown by onPiece through onError and keeps capturing', async () => {
    const t = setup();
    const onPiece = vi.fn(() => { throw new Error('handler broke'); });
    await startCapture({ ...t.handlers, onPiece, deps: t.deps });
    expect(() => feed(t.log.nodes[0].port, 26)).not.toThrow();
    expect(onPiece).toHaveBeenCalledTimes(2);
    expect(t.events.errors).toHaveLength(2);
  });
});

describe('startCapture exit paths', () => {
  function expectReleased(t) {
    expect(t.stream.tracks.every(tr => tr.stopped)).toBe(true);
    expect(t.stream.tracks.every(tr => tr.listenerCount === 0)).toBe(true);
    expect(t.log.closed).toBe(1);
    expect(t.log.nodes[0].disconnected).toBe(true);
    expect(t.log.nodes[0].port.onmessage).toBe(null);
  }

  it('stop() sends the final partial piece, fires onEnded("stopped") once and releases everything', async () => {
    const t = setup();
    const cap = await startCapture({ ...t.handlers, deps: t.deps });
    feed(t.log.nodes[0].port, 5);
    await cap.stop();
    expect(t.events.pieces.map(p => [p.startMs, p.endMs])).toEqual([[0, 5000]]);
    expect(t.events.ended).toEqual(['stopped']);
    expectReleased(t);
  });

  it('stop() twice releases once and fires onEnded once', async () => {
    const t = setup();
    const cap = await startCapture({ ...t.handlers, deps: t.deps });
    await Promise.all([cap.stop(), cap.stop()]);
    await cap.stop();
    expect(t.events.ended).toEqual(['stopped']);
    expect(t.log.closed).toBe(1);
  });

  it('stop({ flush: false }) discards the unsent tail', async () => {
    const t = setup();
    const cap = await startCapture({ ...t.handlers, deps: t.deps });
    feed(t.log.nodes[0].port, 5);
    await cap.stop({ flush: false });
    expect(t.events.pieces).toEqual([]);
    expect(t.events.ended).toEqual(['stopped']);
  });

  it('the browser ending the share fires onEnded("ended"), flushes, and releases everything', async () => {
    const t = setup();
    await startCapture({ ...t.handlers, deps: t.deps });
    feed(t.log.nodes[0].port, 4);
    t.stream.getAudioTracks()[0].fire('ended');
    await vi.waitFor(() => expect(t.events.ended).toEqual(['ended']));
    expect(t.events.ended).toEqual(['ended']);
    expect(t.events.pieces.map(p => p.endMs)).toEqual([4000]);
    expectReleased(t);
  });

  it('ignores audio frames that arrive after the end', async () => {
    const t = setup();
    const cap = await startCapture({ ...t.handlers, deps: t.deps });
    const { port } = t.log.nodes[0];
    await cap.stop();
    expect(port.onmessage).toBe(null);
    expect(t.events.pieces).toEqual([]);
  });

  it('ended after stop does not fire onEnded a second time', async () => {
    const t = setup();
    const cap = await startCapture({ ...t.handlers, deps: t.deps });
    const audio = t.stream.getAudioTracks()[0];
    await cap.stop();
    audio.fire('ended');
    await Promise.resolve();
    expect(t.events.ended).toEqual(['stopped']);
  });
});

describe('createResampler', () => {
  it('passes samples through at the same rate', () => {
    const f = Float32Array.of(1, 2, 3);
    expect(createResampler(16000)(f)).toBe(f);
  });
  it('downsamples 48 kHz to 16 kHz across frame boundaries without a gap', () => {
    const r = createResampler(48000);
    const ramp = Float32Array.from({ length: 4800 }, (_, i) => i);
    const out = [];
    for (let i = 0; i < ramp.length; i += 1000) out.push(...r(ramp.subarray(i, i + 1000)));
    expect(Math.abs(out.length - 1600)).toBeLessThanOrEqual(1);
    for (let i = 0; i < out.length; i++) expect(out[i]).toBeCloseTo(i * 3, 3);
  });
});

describe('isSupported', () => {
  const chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36';
  const env = (nav = {}, extra = {}) => ({
    navigator: { mediaDevices: { getDisplayMedia() {} }, userAgent: chrome, ...nav },
    AudioContext: class {}, ...extra,
  });
  it('is true on desktop Chromium, by user-agent data', () => {
    expect(isSupported(env({ userAgentData: { mobile: false, brands: [{ brand: 'Chromium', version: '157' }] } }))).toBe(true);
  });
  it('is true on desktop Chrome by user-agent string when userAgentData is missing', () => {
    expect(isSupported(env())).toBe(true);
  });
  it('is false on a Chromium phone (userAgentData.mobile)', () => {
    expect(isSupported(env({ userAgentData: { mobile: true, brands: [{ brand: 'Chromium' }] } }))).toBe(false);
  });
  it('is false on Android Chrome by user-agent string', () => {
    expect(isSupported(env({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/157.0.0.0 Mobile Safari/537.36' }))).toBe(false);
  });
  it('is false on Firefox, Safari and iOS Chrome', () => {
    expect(isSupported(env({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.0; rv:140.0) Gecko/20100101 Firefox/140.0' }))).toBe(false);
    expect(isSupported(env({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15' }))).toBe(false);
    expect(isSupported(env({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/157.0.0.0 Mobile/15E148 Safari/604.1' }))).toBe(false);
  });
  it('is false when getDisplayMedia or AudioContext is missing, or there is no navigator', () => {
    expect(isSupported(env({ mediaDevices: {} }))).toBe(false);
    expect(isSupported(env({ mediaDevices: undefined }))).toBe(false);
    expect(isSupported(env({}, { AudioContext: undefined }))).toBe(false);
    expect(isSupported({})).toBe(false);
  });
});

// F491: the second audio source, the page's own <video> (direct streams). No getDisplayMedia is used.
function elementSetup({ captureStream = 'audio', muted = false, sampleRate = 48000 } = {}) {
  const log = { contexts: [], elementSources: [], streams: [], gdm: 0 };
  class Node {
    constructor(name) { this.name = name; this.connected = []; this.disconnects = []; }
    connect(to) { this.connected.push(to); return to; }
    disconnect(to) { this.disconnects.push(to ?? 'all'); if (to === undefined) this.connected = []; else this.connected = this.connected.filter(n => n !== to); }
  }
  class Ctx {
    constructor(options) {
      this.options = options; this.sampleRate = options?.sampleRate ?? sampleRate; this.state = 'suspended';
      this.destination = new Node('destination'); this.closed = false; this.resumed = 0;
      this.audioWorklet = { addModule: vi.fn(async () => {}) };
      log.contexts.push(this);
    }
    createMediaStreamSource(s) { this.streamSource = Object.assign(new Node('streamSource'), { stream: s }); return this.streamSource; }
    createMediaElementSource(el) {
      if (el.sourced) throw Object.assign(new Error('already connected'), { name: 'InvalidStateError' });
      el.sourced = true;
      const n = Object.assign(new Node('elementSource'), { element: el, ctx: this });
      log.elementSources.push(n);
      return n;
    }
    createBiquadFilter() { const n = new Node('filter'); n.type = ''; n.frequency = { value: 0 }; this.filter = n; return n; }
    createGain() { const n = new Node('gain'); n.gain = { value: 1 }; return n; }
    createScriptProcessor() { return new Node('processor'); }
    resume() { this.resumed++; this.state = 'running'; return Promise.resolve(); }
    close() { this.closed = true; return Promise.resolve(); }
  }
  class Worklet extends Node {
    constructor(ctx) { super('tap'); this.ctx = ctx; this.port = { onmessage: null, postMessage: vi.fn() }; log.tap = this; log.taps = [...(log.taps || []), this]; }
  }
  const listen = (target) => {
    target.listeners = {};
    target.addEventListener = (type, fn) => { (target.listeners[type] ||= new Set()).add(fn); };
    target.removeEventListener = (type, fn) => { target.listeners[type]?.delete(fn); };
    target.fire = (type) => { for (const fn of [...(target.listeners[type] || [])]) fn({ type }); };
    return target;
  };
  const element = listen({
    muted, paused: false, isConnected: true,
    pause: vi.fn(), play: vi.fn(),
  });
  const document = listen({ visibilityState: 'visible' });
  const navigator = { audioSession: { type: 'auto' } };
  if (captureStream) {
    element.captureStream = vi.fn(() => {
      const s = fakeStream({ audio: captureStream === 'audio' ? 1 : 0, video: 1 });
      log.streams.push(s);
      return s;
    });
  }
  const deps = {
    mediaDevices: { getDisplayMedia: vi.fn(async () => { log.gdm++; return fakeStream(); }) },
    AudioContext: Ctx,
    AudioWorkletNode: Worklet,
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    document, navigator, location: { href: 'https://www.nter.pro/#/livetv', origin: 'https://www.nter.pro' },
  };
  const events = { pieces: [], ended: [], errors: [] };
  const handlers = { onPiece: p => events.pieces.push(p), onEnded: r => events.ended.push(r), onError: e => events.errors.push(e) };
  return { element, deps, log, events, handlers, document, navigator };
}

describe('F491 startCapture from the page\'s own media element', () => {
  it('uses captureStream audio, never getDisplayMedia, at 16 kHz, and says which path it took', async () => {
    const t = elementSetup();
    const handle = await startCapture({ ...t.handlers, deps: t.deps, element: t.element });
    expect(t.log.gdm).toBe(0);
    expect(t.deps.mediaDevices.getDisplayMedia).not.toHaveBeenCalled();
    expect(t.element.captureStream).toHaveBeenCalledTimes(1);
    expect(t.log.elementSources).toHaveLength(0);
    expect(handle.path).toBe('captureStream');
    expect(handle.sampleRate).toBe(16000);
    const [stream] = t.log.streams;
    expect(stream.getVideoTracks()[0].stopped).toBe(true); // only the sound is wanted
    expect(t.log.contexts[0].streamSource.stream).toBe(stream);
  });

  it('falls back to a MediaElementSource when captureStream is missing', async () => {
    const t = elementSetup({ captureStream: null });
    const handle = await startCapture({ ...t.handlers, deps: t.deps, element: t.element });
    expect(handle.path).toBe('mediaElementSource');
    expect(t.log.elementSources).toHaveLength(1);
    const [src] = t.log.elementSources;
    // the viewer keeps hearing the video: the element's audio still reaches the speakers
    expect(src.connected).toContain(src.ctx.destination);
    expect(handle.sampleRate).toBe(48000);
    expect(src.ctx.options).toBeUndefined(); // the viewer's context keeps its own rate
  });

  it('falls back to a MediaElementSource when captureStream yields no audio track, and releases that stream', async () => {
    const t = elementSetup({ captureStream: 'video-only' });
    const handle = await startCapture({ ...t.handlers, deps: t.deps, element: t.element });
    expect(handle.path).toBe('mediaElementSource');
    expect(t.log.streams[0].tracks.every(tr => tr.stopped)).toBe(true);
  });

  it('falls back when captureStream throws', async () => {
    const t = elementSetup();
    t.element.captureStream = vi.fn(() => { throw new Error('cross-origin'); });
    const handle = await startCapture({ ...t.handlers, deps: t.deps, element: t.element });
    expect(handle.path).toBe('mediaElementSource');
  });

  it('creates the MediaElementSource once per element and reuses it (and its context) across sessions', async () => {
    const t = elementSetup({ captureStream: null });
    const first = await startCapture({ ...t.handlers, deps: t.deps, element: t.element });
    await first.stop();
    const second = await startCapture({ ...t.handlers, deps: t.deps, element: t.element });
    expect(t.log.elementSources).toHaveLength(1);
    expect(t.log.contexts).toHaveLength(1);
    expect(second.path).toBe('mediaElementSource');
    expect(t.log.contexts[0].closed).toBe(false);
    await second.stop();
  });

  it('an element that already has a MediaElementSource keeps using it even where captureStream exists', async () => {
    const t = elementSetup({ captureStream: null });
    await (await startCapture({ ...t.handlers, deps: t.deps, element: t.element })).stop();
    t.element.captureStream = vi.fn(() => fakeStream());
    const again = await startCapture({ ...t.handlers, deps: t.deps, element: t.element });
    expect(again.path).toBe('mediaElementSource');
    expect(t.element.captureStream).not.toHaveBeenCalled();
  });

  it('low-passes the tap branch only, and resamples to 16 kHz pieces', async () => {
    const t = elementSetup({ captureStream: null });
    await startCapture({ ...t.handlers, deps: t.deps, element: t.element });
    const ctx = t.log.contexts[0];
    const [src] = t.log.elementSources;
    expect(ctx.filter.type).toBe('lowpass');
    expect(src.connected).toEqual([ctx.destination, ctx.filter]);
    expect(ctx.filter.connected).toEqual([t.log.tap]);
    feed(t.log.tap.port, 13, frame, 48000); // 48 kHz frames in, 16 kHz pieces out
    expect(t.events.pieces.map(p => [p.startMs, p.endMs])).toEqual([[0, 12000]]);
  });

  it('stop on the captureStream path stops its tracks and closes its own context, never touching the video', async () => {
    const t = elementSetup();
    const handle = await startCapture({ ...t.handlers, deps: t.deps, element: t.element });
    await handle.stop();
    expect(t.log.streams[0].tracks.every(tr => tr.stopped)).toBe(true);
    expect(t.log.contexts[0].closed).toBe(true);
    expect(t.element.pause).not.toHaveBeenCalled();
    expect(t.element.muted).toBe(false);
    expect(t.events.ended).toEqual(['stopped']);
  });

  it('stop on the MediaElementSource path detaches only the tap branch: the video stays audible, playing and unmuted', async () => {
    const t = elementSetup({ captureStream: null });
    const handle = await startCapture({ ...t.handlers, deps: t.deps, element: t.element });
    const ctx = t.log.contexts[0];
    const [src] = t.log.elementSources;
    await handle.stop();
    expect(src.connected).toEqual([ctx.destination]);
    expect(src.disconnects).toEqual([ctx.filter]); // never a bare disconnect(), which would silence the viewer
    expect(t.log.tap.connected).toEqual([]);
    expect(t.log.tap.port.onmessage).toBeNull();
    expect(ctx.closed).toBe(false);
    expect(t.element.pause).not.toHaveBeenCalled();
    expect(t.element.muted).toBe(false);
    expect(t.events.ended).toEqual(['stopped']);
  });

  it('a muted element is unmuted at start (the start is the user\'s gesture) and the context is resumed then', async () => {
    for (const captureStream of ['audio', null]) {
      const t = elementSetup({ muted: true, captureStream });
      const pending = startCapture({ ...t.handlers, deps: t.deps, element: t.element });
      // both happen synchronously, inside the click, before any await
      expect(t.element.muted).toBe(false);
      expect(t.log.contexts[0].resumed).toBe(1);
      const handle = await pending;
      await handle.stop();
      expect(t.element.muted).toBe(false); // stopping never mutes again
    }
  });

  it('the persistent context is resumed again by the next session', async () => {
    const t = elementSetup({ captureStream: null });
    await (await startCapture({ ...t.handlers, deps: t.deps, element: t.element })).stop();
    await startCapture({ ...t.handlers, deps: t.deps, element: t.element });
    expect(t.log.contexts[0].resumed).toBe(2);
  });

  it('each piece carries its peak level (0-1)', async () => {
    const t = elementSetup();
    await startCapture({ ...t.handlers, deps: t.deps, element: t.element });
    feed(t.log.tap.port, 13, n => new Float32Array(n).fill(0.25));
    expect(t.events.pieces[0].peak).toBeCloseTo(0.25, 5);
    const s = elementSetup();
    await startCapture({ ...s.handlers, deps: s.deps, element: s.element });
    feed(s.log.tap.port, 13, n => new Float32Array(n));
    expect(s.events.pieces[0].peak).toBe(0);
  });

  it('a MediaElementSource the browser refuses is a blocked capture', async () => {
    const t = elementSetup({ captureStream: null });
    t.element.sourced = true; // given to another context already
    await expect(startCapture({ ...t.handlers, deps: t.deps, element: t.element })).rejects.toMatchObject({ reason: 'blocked' });
  });

  it('is unsupported without an AudioContext', async () => {
    const t = elementSetup();
    await expect(startCapture({ ...t.handlers, deps: { ...t.deps, AudioContext: undefined }, element: t.element })).rejects.toMatchObject({ reason: 'unsupported' });
  });
});

describe('F491 isElementCaptureSupported', () => {
  class AC { createMediaElementSource() {} }
  const phone = { navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/157.0.0.0 Mobile Safari/537.36', userAgentData: { mobile: true, brands: [{ brand: 'Chromium' }] } }, AudioContext: AC };
  it('accepts a phone with a media element and Web Audio (no getDisplayMedia needed)', () => {
    expect(isElementCaptureSupported({}, phone)).toBe(true);
    expect(isElementCaptureSupported({ captureStream() {} }, { AudioContext: class {} })).toBe(true);
    expect(isElementCaptureSupported({}, { webkitAudioContext: AC })).toBe(true);
  });
  it('refuses without an element or without Web Audio', () => {
    expect(isElementCaptureSupported(null, phone)).toBe(false);
    expect(isElementCaptureSupported({}, {})).toBe(false);
    expect(isElementCaptureSupported({}, { AudioContext: class {} })).toBe(false);
  });
});

// F491 review fixes.
describe('F491 the tap worklet ends with its session', () => {
  // Runs the worklet source against a minimal AudioWorkletGlobalScope.
  function loadProcessor() {
    let Klass = null;
    class AudioWorkletProcessor { constructor() { this.port = { onmessage: null, postMessage() {} }; } }
    new Function('AudioWorkletProcessor', 'registerProcessor', WORKLET_SOURCE)(AudioWorkletProcessor, (name, k) => { Klass = k; });
    return new Klass();
  }
  it('keeps processing until told to stop, then returns false so the node is collected', () => {
    const p = loadProcessor();
    const input = [[new Float32Array(128)]];
    expect(p.process(input)).toBe(true);
    p.port.onmessage({ data: 'stop' });
    expect(p.process(input)).toBe(false);
  });
  it('release tells the tap to stop', async () => {
    const t = elementSetup({ captureStream: null });
    const handle = await startCapture({ ...t.handlers, deps: t.deps, element: t.element });
    await handle.stop();
    expect(t.log.tap.port.postMessage).toHaveBeenCalledWith('stop');
  });
  it('loads the worklet module once per context, however many sessions use it', async () => {
    const t = elementSetup({ captureStream: null });
    await (await startCapture({ ...t.handlers, deps: t.deps, element: t.element })).stop();
    await (await startCapture({ ...t.handlers, deps: t.deps, element: t.element })).stop();
    expect(t.log.contexts).toHaveLength(1);
    expect(t.log.contexts[0].audioWorklet.addModule).toHaveBeenCalledTimes(1);
    expect(t.log.taps).toHaveLength(2);
  });
});

describe('F491 the viewer keeps hearing the video through the shared context', () => {
  async function attached() {
    const t = elementSetup({ captureStream: null });
    await (await startCapture({ ...t.handlers, deps: t.deps, element: t.element })).stop();
    const ctx = t.log.contexts[0];
    ctx.state = 'suspended';
    ctx.resumed = 0;
    return { t, ctx };
  }
  it('resumes the context when the video plays', async () => {
    const { t, ctx } = await attached();
    t.element.fire('play');
    expect(ctx.resumed).toBe(1);
  });
  it('resumes it when the page becomes visible again, not when it is hidden', async () => {
    const { t, ctx } = await attached();
    t.document.visibilityState = 'hidden';
    t.document.fire('visibilitychange');
    expect(ctx.resumed).toBe(0);
    t.document.visibilityState = 'visible';
    t.document.fire('visibilitychange');
    expect(ctx.resumed).toBe(1);
  });
  it('resumes it when the user unmutes, not on a mute', async () => {
    const { t, ctx } = await attached();
    t.element.muted = true;
    t.element.fire('volumechange');
    expect(ctx.resumed).toBe(0);
    t.element.muted = false;
    t.element.fire('volumechange');
    expect(ctx.resumed).toBe(1);
  });
  it('asks for a playback audio session where the browser has one (iPhone)', async () => {
    const { t } = await attached();
    expect(t.navigator.audioSession.type).toBe('playback');
  });
  it('the captureStream path attaches no listeners and leaves the audio session alone', async () => {
    const t = elementSetup();
    await (await startCapture({ ...t.handlers, deps: t.deps, element: t.element })).stop();
    expect(Object.keys(t.element.listeners)).toEqual([]);
    expect(Object.keys(t.document.listeners)).toEqual([]);
    expect(t.navigator.audioSession.type).toBe('auto');
  });
});

describe('F491 an element whose audio cannot be read is refused before anything starts', () => {
  for (const captureStream of ['audio', null]) {
    it(`cross-origin source without crossOrigin is refused (${captureStream ? 'captureStream' : 'mediaElementSource'})`, async () => {
      const t = elementSetup({ muted: true, captureStream });
      t.element.currentSrc = 'https://playhls.media.nic.in/hls/live/rstv/rstv.m3u8';
      await expect(startCapture({ ...t.handlers, deps: t.deps, element: t.element })).rejects.toMatchObject({ reason: 'cross_origin' });
      expect(t.log.contexts).toHaveLength(0);
      expect(t.log.elementSources).toHaveLength(0);
      expect(t.element.muted).toBe(true); // untouched
    });
  }
  it('is readable with crossOrigin set, from a blob: (hls.js), or from the same origin', async () => {
    for (const [src, crossOrigin] of [
      ['https://playhls.media.nic.in/hls/live/rstv/rstv.m3u8', 'anonymous'],
      ['blob:https://www.nter.pro/1234', undefined],
      ['https://www.nter.pro/clip.mp4', undefined],
    ]) {
      const t = elementSetup({ captureStream: null });
      t.element.currentSrc = src;
      if (crossOrigin) t.element.crossOrigin = crossOrigin;
      const handle = await startCapture({ ...t.handlers, deps: t.deps, element: t.element });
      expect(handle.path).toBe('mediaElementSource');
    }
  });
});

describe('F491 one AudioContext class for the support check and the start', () => {
  it('a browser with only webkitAudioContext is supported and started with that class', async () => {
    const t = elementSetup({ captureStream: null });
    const Webkit = t.deps.AudioContext;
    const env = { webkitAudioContext: Webkit };
    expect(isElementCaptureSupported(t.element, env)).toBe(true);
    const { AudioContext: _drop, ...rest } = t.deps;
    const handle = await startCapture({ ...t.handlers, deps: { ...rest, webkitAudioContext: Webkit }, element: t.element });
    expect(handle.path).toBe('mediaElementSource');
    expect(t.log.contexts[0]).toBeInstanceOf(Webkit);
  });
});
