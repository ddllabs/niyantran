// F344 T5: browser capture of the current tab's audio for the live fact-check.
//
// The user shares the tab through getDisplayMedia (the options proven in gates
// G1 and G2a). The video track is stopped at once; the audio is resampled to
// 16 kHz mono, cut into pieces (pieces.js) and each piece is handed to onPiece
// as a WAV Blob. Every browser API is injected through `deps`, so the logic is
// tested with fakes. What only a real Chrome can show is listed in the task
// report, not claimed here.
//
// Tap: an AudioWorklet loaded from a Blob URL is preferred (it runs off the main
// thread). A page whose content security policy blocks blob: worklets falls
// back to a ScriptProcessorNode, deprecated but available in Chromium; it is a
// documented fallback, not a second design.
// Resampling: the AudioContext is created at 16 kHz, which Chromium honours by
// resampling the stream itself. If a browser ignores the request, a linear
// resampler (createResampler) takes over; it has no low-pass filter, which is
// acceptable for speech recognition at 16 kHz.
import { RATE, createPieceCutter, encodeWav, isSilent } from './pieces.js';

export const DISPLAY_MEDIA_OPTIONS = Object.freeze({
  video: true,
  audio: Object.freeze({ echoCancellation: false, noiseSuppression: false, autoGainControl: false }),
  preferCurrentTab: true,
  selfBrowserSurface: 'include',
  systemAudio: 'include',
});

// F426: a channel that plays only on YouTube plays in its own window, so the page asks for another tab.
export const EXTERNAL_DISPLAY_MEDIA_OPTIONS = Object.freeze({
  video: true,
  audio: DISPLAY_MEDIA_OPTIONS.audio,
  preferCurrentTab: false,
  selfBrowserSurface: 'exclude',
  surfaceSwitching: 'include',
  systemAudio: 'include',
});

/** reason: unsupported (no API) | denied (the user declined) | blocked (the browser refused) | no_audio | failed */
export class CaptureError extends Error {
  constructor(reason, message) {
    super(message || `capture ${reason}`);
    this.name = 'CaptureError';
    this.reason = reason;
  }
}

// NotAllowedError is the user dismissing or declining the prompt. These names mean the browser itself
// would not share (no user gesture, a policy, an unsupported combination), which choosing differently
// in the prompt cannot fix.
const BLOCKED = new Set(['NotSupportedError', 'InvalidStateError', 'SecurityError', 'TypeError']);
function captureFailure(error) {
  if (error?.name === 'NotAllowedError') return 'denied';
  return BLOCKED.has(error?.name) ? 'blocked' : 'failed';
}

/** Chromium on a desktop, with screen-capture audio and Web Audio. */
export function isSupported(env = globalThis) {
  const nav = env?.navigator;
  if (!nav || typeof nav.mediaDevices?.getDisplayMedia !== 'function') return false;
  if (typeof (env.AudioContext || env.webkitAudioContext) !== 'function') return false;
  const data = nav.userAgentData;
  if (data) {
    if (data.mobile) return false;
    return (data.brands || []).some(b => /chromium/i.test(b.brand));
  }
  const ua = String(nav.userAgent || '');
  if (/Android|Mobile|iPhone|iPad|iPod|CriOS|FxiOS/i.test(ua)) return false;
  return /\bChrome\/|\bChromium\//.test(ua) && !/Firefox\//.test(ua);
}

/**
 * F493: 'ios' (iPhone, iPad, iPod: every browser there is WebKit), 'android', or 'desktop'. iPadOS asks for desktop
 * pages with a Mac user agent, so a "Macintosh" with a touch screen is an iPad.
 */
export function capturePlatform(env = globalThis) {
  const nav = env?.navigator;
  const ua = String(nav?.userAgent || '');
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Macintosh/i.test(ua) && Number(nav?.maxTouchPoints) > 1) return 'ios';
  if (/Android/i.test(ua) || /android/i.test(String(nav?.userAgentData?.platform || ''))) return 'android';
  return 'desktop';
}

/** Linear-interpolation resampler that keeps its position across frames. */
export function createResampler(fromRate, toRate = RATE) {
  if (fromRate === toRate) return frame => frame;
  const step = fromRate / toRate;
  let pos = 0;      // input position of the next output, relative to the frame start
  let prev = 0;     // last sample of the previous frame (index -1)
  return frame => {
    const n = frame.length;
    const out = [];
    const at = i => (i < 0 ? prev : frame[i]);
    while (Math.floor(pos) + 1 <= n - 1) {
      const i = Math.floor(pos);
      const frac = pos - i;
      out.push(at(i) * (1 - frac) + at(i + 1) * frac);
      pos += step;
    }
    if (n) { pos -= n; prev = frame[n - 1]; }
    return Float32Array.from(out);
  };
}

// F491: a 'stop' message makes process() return false, so a tap on a context that outlives the session (the
// element's shared context) is let go instead of running on.
export const WORKLET_SOURCE = `
class FcTap extends AudioWorkletProcessor {
  constructor() {
    super(); this.buf = new Float32Array(2048); this.n = 0; this.done = false;
    this.port.onmessage = (event) => { if (event.data === 'stop') this.done = true; };
  }
  process(inputs) {
    if (this.done) return false;
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice()); this.n = 0; }
    }
    return true;
  }
}
registerProcessor('fc-tap', FcTap);
`;

// F491: the one rule for which AudioContext class a browser offers, used by the support check and by the start.
const audioContextClass = env => env?.AudioContext || env?.webkitAudioContext;

function resolveDeps(deps = {}) {
  const g = globalThis;
  const own = Object.hasOwn(deps, 'AudioContext') || Object.hasOwn(deps, 'webkitAudioContext');
  return {
    mediaDevices: g.navigator?.mediaDevices,
    AudioWorkletNode: g.AudioWorkletNode,
    URL: g.URL,
    Blob: g.Blob,
    navigator: g.navigator,
    document: g.document,
    location: g.location,
    isSecureContext: g.isSecureContext,
    setTimeout: (...a) => g.setTimeout(...a),
    clearTimeout: (...a) => g.clearTimeout(...a),
    ...deps,
    AudioContext: audioContextClass(own ? deps : g),
  };
}

/**
 * Starts capture and resolves, once the user has chosen a tab and audio is
 * flowing into the cutter, with { stop, path, sampleRate }. Rejects with a CaptureError.
 * onPiece({ seq, startMs, endMs, overlapMs, endPauseMs, silent, peak, wav: Blob })
 * onEnded('stopped' | 'ended') fires exactly once, after the last piece.
 * onError(error) reports a failure while running (for example in onPiece).
 * F491: with `element` (the page's own <video>), the audio is read from that element instead and no tab is shared.
 * F492: with `microphone: true`, the audio is read from the device microphone instead and no tab is shared.
 * F495: `probe` is for the hidden microphone check only (micCheck.js), with `microphone: true`:
 *   { sessionType, constraints, onSamples, context }. sessionType is the navigator.audioSession type to set (null:
 *   leave the session alone; absent: 'play-and-record' as a real capture), constraints replaces MICROPHONE_CONSTRAINTS,
 *   onSamples(frame) receives every 16 kHz mono frame before it is cut into pieces, and context is an AudioContext
 *   the check made inside the user's tap: it is used instead of a new one and never closed here. The handle then
 *   carries probe: { track, context }. A real capture passes no probe and is unchanged.
 */
export async function startCapture({ onPiece = () => {}, onEnded = () => {}, onError = () => {}, deps, external = false, element = null, microphone = false, probe = null } = {}) {
  const d = resolveDeps(deps);
  const handlers = { onPiece, onEnded, onError };
  if (element) return startElementCapture(element, handlers, d);
  if (microphone) return startMicrophoneCapture(handlers, d, probe);
  if (typeof d.mediaDevices?.getDisplayMedia !== 'function' || typeof d.AudioContext !== 'function') {
    throw new CaptureError('unsupported');
  }
  let stream;
  try {
    stream = await d.mediaDevices.getDisplayMedia(external ? EXTERNAL_DISPLAY_MEDIA_OPTIONS : DISPLAY_MEDIA_OPTIONS);
  } catch (error) {
    throw new CaptureError(captureFailure(error));
  }
  // Only the sound is wanted: stop the picture at once.
  stream.getVideoTracks().forEach(track => track.stop());
  const audioTracks = stream.getAudioTracks();
  if (!audioTracks.length) {
    stream.getTracks().forEach(track => track.stop());
    throw new CaptureError('no_audio', 'The shared tab has no audio. Share a tab and tick "Also share tab audio".');
  }
  return runCapture(d, handlers, streamInput('displayMedia', stream, d));
}

// A MediaStream of our own (a shared tab, or a captureStream of the page's video): a 16 kHz context made for the
// session, closed with it, and every track stopped.
function streamInput(path, stream, d) {
  return {
    path,
    tracks: stream.getAudioTracks(),
    openContext: () => new d.AudioContext({ sampleRate: RATE }),
    makeSource: ctx => ctx.createMediaStreamSource(stream),
    detachSource: source => source.disconnect(),
    async releaseInput(ctx) {
      stream.getTracks().forEach(track => track.stop());
      try { await ctx?.close(); } catch { /* already closed */ }
    },
  };
}

/** F491: the page's own media element can be read here (any device, phones included). */
export function isElementCaptureSupported(element, env = globalThis) {
  if (!element || typeof element !== 'object') return false;
  const AC = audioContextClass(env);
  if (typeof AC !== 'function') return false;
  return typeof element.captureStream === 'function' || typeof AC.prototype?.createMediaElementSource === 'function';
}

// F491: an element can be given only one MediaElementAudioSourceNode, ever, and from then on its sound plays only
// through that node's context. So one context per AudioContext class (one in a browser) is kept for the page's
// life, never closed, each element's source is made once and stays connected to the speakers, and a session only
// adds and removes its own tap branch. Sources of elements that have left the page are let go when a new one is made.
const workletLoaded = new WeakSet(); // F491: contexts whose tap module is registered (addModule once per context)
const elementAudio = new WeakMap(); // AudioContext class -> { ctx, sources: Map(element -> { node, unlisten }) }
// F491: once an element plays through the shared context, a suspended or interrupted context means the viewer hears
// nothing. It is resumed whenever the video plays, the page comes back into view, or the user unmutes.
const wakeContext = ctx => {
  if (ctx.state === 'running' || ctx.state === 'closed') return;
  try { Promise.resolve(ctx.resume?.()).catch(() => {}); } catch { /* the next event tries again */ }
};
function elementSourceFor(element, d) {
  let store = elementAudio.get(d.AudioContext);
  const known = store?.sources.get(element);
  if (known) return { ctx: store.ctx, source: known.node };
  if (!store) {
    // The context keeps the device's own rate: the viewer's sound plays through it.
    let ctx;
    try { ctx = new d.AudioContext(); } catch (error) { throw new CaptureError('failed', error?.message); }
    store = { ctx, sources: new Map() };
    elementAudio.set(d.AudioContext, store);
    const doc = d.document;
    doc?.addEventListener?.('visibilitychange', () => { if (doc.visibilityState === 'visible') wakeContext(ctx); });
  }
  for (const [el, entry] of store.sources) {
    if (el.isConnected === false) { entry.unlisten(); try { entry.node.disconnect(); } catch { /* gone */ } store.sources.delete(el); }
  }
  let source;
  try { source = store.ctx.createMediaElementSource(element); } catch (error) { throw new CaptureError('blocked', error?.message); }
  source.connect(store.ctx.destination); // F491: the viewer keeps hearing the video
  // iPhone: play through the ring/silent switch as a video would, not as a sound effect.
  try { if (d.navigator?.audioSession) d.navigator.audioSession.type = 'playback'; } catch { /* not settable here */ }
  const ctx = store.ctx;
  const onPlay = () => wakeContext(ctx);
  const onVolume = () => { if (!element.muted) wakeContext(ctx); };
  element.addEventListener?.('play', onPlay);
  element.addEventListener?.('volumechange', onVolume);
  const unlisten = () => {
    element.removeEventListener?.('play', onPlay);
    element.removeEventListener?.('volumechange', onVolume);
  };
  store.sources.set(element, { node: source, unlisten });
  return { ctx, source };
}

// F491: Web Audio reads silence from a cross-origin source fetched without CORS (and a MediaElementSource would then
// silence the viewer too). hls.js plays from a same-origin blob:, so this only refuses a native cross-origin play
// on an element without crossOrigin.
function unreadable(element, d) {
  if (element.crossOrigin) return false;
  const src = String(element.currentSrc || element.src || '');
  if (!src || src.startsWith('blob:')) return false;
  try { return new URL(src, d.location?.href).origin !== d.location?.origin; } catch { return true; }
}

function startElementCapture(element, handlers, d) {
  if (typeof d.AudioContext !== 'function') return Promise.reject(new CaptureError('unsupported'));
  if (unreadable(element, d)) return Promise.reject(new CaptureError('cross_origin', 'The stream is cross-origin and was not loaded with CORS.'));
  // F491: a muted element gives silence to a MediaElementSource, and whether captureStream hears a muted element
  // differs between browsers. The start is the user's own click, so the video is unmuted here, synchronously, as
  // the Start button already does through the page. Nothing here ever mutes it again.
  if (element.muted) element.muted = false;
  const known = elementAudio.get(d.AudioContext)?.sources.has(element);
  if (!known && typeof element.captureStream === 'function') {
    // F491: mozCaptureStream is not used: Firefox takes the element's sound off the speakers while it is captured.
    let stream = null;
    try { stream = element.captureStream(); } catch { stream = null; }
    if (stream?.getAudioTracks?.().length) {
      stream.getVideoTracks().forEach(track => track.stop());
      return runCapture(d, handlers, streamInput('captureStream', stream, d));
    }
    try { stream?.getTracks?.().forEach(track => track.stop()); } catch { /* nothing to release */ }
  }
  let entry;
  try { entry = elementSourceFor(element, d); } catch (error) { return Promise.reject(error); }
  return runCapture(d, handlers, {
    path: 'mediaElementSource',
    tracks: [],
    lowPass: true,
    openContext: () => entry.ctx,
    makeSource: () => entry.source,
    // Only the link into our own branch: a bare disconnect() would cut the viewer's sound too.
    detachSource: (source, head) => { if (head) source.disconnect(head); },
    async releaseInput() { /* the context and the source belong to the element, not to the session */ },
  });
}

// F492: the microphone hears the device's own speaker playing the video. Echo cancellation must be off: it removes
// exactly the sound the speaker is playing. Noise suppression and gain control would also reshape the broadcast.
export const MICROPHONE_CONSTRAINTS = Object.freeze({
  audio: Object.freeze({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }),
});

/** F492: the device microphone can be read here (a secure page with getUserMedia and Web Audio). */
export function isMicrophoneSupported(env = globalThis) {
  if (env?.isSecureContext === false) return false;
  return typeof env?.navigator?.mediaDevices?.getUserMedia === 'function' && typeof audioContextClass(env) === 'function';
}

// F492: getUserMedia failures by name. NotAllowedError is the user (or the browser for the user) refusing;
// SecurityError is a page policy; NotFound/Overconstrained is no usable microphone; NotReadable/Abort is the
// microphone held by another app or the system.
const MIC_FAILURES = {
  NotAllowedError: 'denied', SecurityError: 'blocked',
  NotFoundError: 'no_microphone', OverconstrainedError: 'no_microphone',
  NotReadableError: 'mic_busy', AbortError: 'mic_busy',
};

// F492: a microphone muted by the system (a call, another app) or a context interrupted or suspended by the browser
// for longer than this is treated as the microphone stopping. A shorter blip that recovers is ignored.
export const MIC_INTERRUPT_MS = 5000;

async function startMicrophoneCapture(handlers, d, probe = null) {
  if (d.isSecureContext === false || typeof d.mediaDevices?.getUserMedia !== 'function' || typeof d.AudioContext !== 'function') {
    throw new CaptureError('unsupported');
  }
  // F492: iPhone plays through the speaker while recording only in a play-and-record session. It is set before the
  // AudioContext is created, so the context starts in that session; the previous type comes back on every release
  // and refusal path, so playback returns to normal afterwards.
  // F495: the microphone check may ask for another type, or for the session to be left alone (null).
  const sessionType = probe && Object.hasOwn(probe, 'sessionType') ? probe.sessionType : 'play-and-record';
  const session = sessionType === null ? null : d.navigator?.audioSession;
  let previousType = null;
  try { if (session) { previousType = session.type; session.type = sessionType; } } catch { previousType = null; }
  let restored = false;
  const restoreSession = () => {
    if (restored || previousType === null) return;
    restored = true;
    try { session.type = previousType; } catch { /* not settable here */ }
  };
  // F492: the context is made and resumed here, synchronously inside the user's tap, before the permission prompt
  // takes the gesture away. It keeps the device's own rate: a microphone track joined to a context at another rate
  // fails in Firefox and has been unreliable in Safari, so the shared low-pass and linear resampler make 16 kHz.
  // F495: the microphone check's one context for its whole run, owned (and closed) by the check.
  const sharedCtx = probe?.context || null;
  let ctx = sharedCtx;
  if (!ctx) { try { ctx = new d.AudioContext(); } catch (error) { restoreSession(); throw new CaptureError('failed', error?.message); } }
  try { Promise.resolve(ctx.resume?.()).catch(() => {}); } catch { /* runCapture resumes it again */ }
  const abandon = async () => {
    restoreSession();
    if (!sharedCtx) { try { await ctx.close?.(); } catch { /* already closed */ } }
  };

  let stream;
  try {
    stream = await d.mediaDevices.getUserMedia(probe?.constraints ?? MICROPHONE_CONSTRAINTS);
  } catch (error) {
    await abandon();
    const failure = new CaptureError(MIC_FAILURES[error?.name] || 'failed', error?.message);
    failure.errorName = error?.name ?? null; // F495: the browser's own error name, for the microphone check's table
    throw failure;
  }
  const tracks = stream?.getAudioTracks?.() || [];
  if (!tracks.length) {
    try { stream?.getTracks?.().forEach(track => track.stop()); } catch { /* nothing to release */ }
    await abandon();
    throw new CaptureError('no_microphone');
  }
  // F492: what the browser really applied (it may ignore a constraint), for the test's diagnostic line.
  let settings = null;
  try {
    const all = tracks[0].getSettings?.() || {};
    settings = { echoCancellation: all.echoCancellation, noiseSuppression: all.noiseSuppression, autoGainControl: all.autoGainControl, sampleRate: all.sampleRate };
  } catch { settings = null; }
  return runCapture(d, handlers, {
    path: 'microphone',
    tracks,
    lowPass: true,
    settings,
    ...(probe ? { onSamples: probe.onSamples, probe: { track: tracks[0], context: ctx } } : {}),
    openContext: () => ctx,
    makeSource: c => c.createMediaStreamSource(stream),
    detachSource: source => source.disconnect(),
    // F492: a mute of the track or an interrupted/suspended context that lasts longer than MIC_INTERRUPT_MS ends the
    // capture as 'ended', the same as the track ending. Removed by release() before our own stop closes the context.
    watch(onLost) {
      let timer = null;
      const disarm = () => { if (timer !== null) { d.clearTimeout(timer); timer = null; } };
      const check = () => {
        const down = tracks.some(track => track.muted === true) || ctx.state === 'interrupted' || ctx.state === 'suspended';
        if (!down) disarm();
        else if (timer === null) timer = d.setTimeout(() => { timer = null; onLost(); }, MIC_INTERRUPT_MS);
      };
      for (const track of tracks) { track.addEventListener?.('mute', check); track.addEventListener?.('unmute', check); }
      ctx.addEventListener?.('statechange', check);
      check();
      return () => {
        disarm();
        for (const track of tracks) { track.removeEventListener?.('mute', check); track.removeEventListener?.('unmute', check); }
        ctx.removeEventListener?.('statechange', check);
      };
    },
    async releaseInput() {
      // F492: stopping every track turns the browser's recording indicator off.
      stream.getTracks().forEach(track => track.stop());
      restoreSession();
      if (!sharedCtx) { try { await ctx.close?.(); } catch { /* already closed */ } }
    },
  });
}

function peakOf(samples) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) { const v = Math.abs(samples[i]); if (v > peak) peak = v; }
  return Math.min(1, peak);
}

// The part shared by every source: from a source node on a context to WAV pieces. The context is resumed before
// the first await, so a start reached straight from a click resumes it inside that click.
async function runCapture(d, { onPiece, onEnded, onError }, input) {
  const audioTracks = input.tracks;
  const cutter = createPieceCutter();
  let ctx = null;
  let source = null;
  let head = null; // the first node of our branch, once the source is connected to it
  let filter = null;
  let tap = null;
  let sink = null;
  let resample = frame => frame;
  let finishing = null;
  let released = false;
  let unwatch = null; // F492: removes the microphone's interruption watch

  const emit = piece => {
    try {
      onPiece({
        seq: piece.seq, startMs: piece.startMs, endMs: piece.endMs, overlapMs: piece.overlapMs,
        endPauseMs: piece.endPauseMs, heldMs: piece.heldMs ?? 0, silent: isSilent(piece.samples), peak: peakOf(piece.samples),
        wav: new d.Blob([encodeWav(piece.samples, RATE)], { type: 'audio/wav' }),
      });
    } catch (error) { onError(error); }
  };
  const onFrame = frame => {
    if (finishing) return;
    const samples = resample(frame);
    if (input.onSamples) { try { input.onSamples(samples); } catch { /* F495: a measurement never stops the capture */ } }
    for (const piece of cutter.push(samples)) emit(piece);
  };
  const onTrackEnded = () => { void finish('ended', { flush: true }); };

  async function release() {
    if (released) return;
    released = true;
    try { unwatch?.(); } catch { /* already removed */ }
    for (const track of audioTracks) track.removeEventListener?.('ended', onTrackEnded);
    if (tap) {
      try { tap.port?.postMessage?.('stop'); } catch { /* already gone */ }
      if (tap.port) tap.port.onmessage = null;
      tap.onaudioprocess = null;
    }
    if (source) { try { input.detachSource(source, head); } catch { /* already disconnected */ } }
    for (const node of [filter, tap, sink]) { try { node?.disconnect(); } catch { /* already disconnected */ } }
    await input.releaseInput(ctx);
  }

  function finish(reason, { flush = true } = {}) {
    if (!finishing) {
      finishing = (async () => {
        if (flush) for (const piece of cutter.flush()) emit(piece);
        await release();
        onEnded(reason);
      })();
    }
    return finishing;
  }

  // Listen before any further await, so a share that stops during setup is seen.
  for (const track of audioTracks) track.addEventListener('ended', onTrackEnded);
  const handle = { stop: options => finish('stopped', options), path: input.path, sampleRate: null };
  if (input.settings) handle.settings = input.settings; // F492: microphone only
  if (input.probe) handle.probe = input.probe; // F495: the microphone check only

  try {
    ctx = input.openContext();
    handle.sampleRate = ctx.sampleRate || null;
    if (ctx.sampleRate && ctx.sampleRate !== RATE) resample = createResampler(ctx.sampleRate, RATE);
    try { await ctx.resume?.(); } catch { /* the first frames will start it */ }
    if (finishing) return handle; // the share ended while the context started
    source = input.makeSource(ctx);
    sink = ctx.createGain();
    sink.gain.value = 0; // keeps the graph pulled without playing the tab twice
    // F491: a context at the device's rate is resampled linearly; cut what 16 kHz cannot hold first.
    if (input.lowPass && ctx.sampleRate > RATE && typeof ctx.createBiquadFilter === 'function') {
      filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 7000;
    }

    if (typeof d.AudioWorkletNode === 'function' && ctx.audioWorklet && d.URL?.createObjectURL) {
      const url = workletLoaded.has(ctx) ? null : d.URL.createObjectURL(new d.Blob([WORKLET_SOURCE], { type: 'text/javascript' }));
      try {
        if (url) { await ctx.audioWorklet.addModule(url); workletLoaded.add(ctx); }
        if (finishing) return handle;
        tap = new d.AudioWorkletNode(ctx, 'fc-tap', {
          numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit',
        });
        tap.port.onmessage = event => onFrame(event.data);
      } catch {
        tap = null; // blocked by the page's content security policy, or unsupported
      } finally {
        if (url) d.URL.revokeObjectURL?.(url);
      }
    }
    if (!tap) {
      tap = ctx.createScriptProcessor(4096, 1, 1);
      tap.onaudioprocess = event => {
        const input = event.inputBuffer;
        const mono = new Float32Array(input.length);
        for (let c = 0; c < input.numberOfChannels; c++) {
          const data = input.getChannelData(c);
          for (let i = 0; i < mono.length; i++) mono[i] += data[i] / input.numberOfChannels;
        }
        onFrame(mono);
      };
    }
    if (finishing) return handle;
    head = filter || tap;
    source.connect(head);
    if (filter) filter.connect(tap);
    tap.connect(sink);
    sink.connect(ctx.destination);
    if (input.watch) unwatch = input.watch(onTrackEnded);
    // A share that stopped without an event reaching us.
    if (audioTracks.some(track => track.readyState === 'ended')) void finish('ended');
  } catch (error) {
    if (finishing) return handle;
    finishing = Promise.resolve(); // a failed start never fires onEnded
    await release();
    throw new CaptureError('failed', error?.message);
  }

  return handle;
}
