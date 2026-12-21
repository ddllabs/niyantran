// F554: fact-check audio from the stream's own data, for iPhone and iPad. Web Audio reads silence from a <video>
// there (measured in the iOS 18.0 simulator), but the audio fragments hls.js appends decode to real sound. This file
// holds the parts with no browser API: the tap on hls.js's appends, the queue that releases decoded audio only as
// far as the viewer has watched, the wall-clock pacer, and the mono / low-pass helpers. capture.js joins them to
// decodeAudioData and the piece cutter.
import { RATE } from './pieces.js';

const QUEUE_S = 60; // the decoded queue holds about this much
// The tap keeps fragments encoded (about 90 kB each for Sansad TV) for this long and never more than this many: hls.js
// buffers minutes ahead of a viewer who is behind live, so the audio under the video's position can be that old.
// The count is sized for 10 s fragments: a channel with short fragments (2 s) would keep only about two minutes.
const KEEP_S = 600;
const KEEP_FRAGMENTS = 64;
const INIT_BOXES = new Set(['ftyp', 'moov']);

// The type of the first MP4 box: an init segment starts with ftyp (or moov), a fragment with moof (or styp).
function firstBox(bytes) {
  if (!bytes || bytes.length < 8) return '';
  return String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
}

/** A new buffer holding `a` then `b` (decodeAudioData detaches what it is given, so each decode gets its own). */
export function concatBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * Turns hls.js BUFFER_APPENDING events into audio fragments. Only appends of type 'audio' count (a muxed stream
 * appends 'audiovideo' and is left to the other capture paths). The newest init segment is kept and goes with every
 * later fragment; it arrives again after a level switch or a recovery.
 *   onAppending(data)             the hls.js event's data; never throws
 *   hasAudio()                    an init segment and at least one separate audio fragment have been appended
 *   isMuxed()                     a muxed ('audiovideo') append has been seen: this stream has no separate audio
 *   replay(onFragment, fromS)     hands the kept fragments that end after fromS on again (the viewer went back)
 *   subscribe(onFragment, onClosed)  onFragment({ init, data, startS, durationS, atS }) for the fragments kept so far
 *                                 (what hls.js buffered ahead before the capture began) and then for each new one.
 *                                 atS is the fragment's start in media seconds; startS is the same, or null for a
 *                                 further chunk of the same fragment (it follows the chunk before it). Returns the
 *                                 unsubscribe function. onClosed() when the player lets the stream go.
 *   close()                       the player is gone: nothing more is kept or handed on
 */
export function createFragmentTap({ keepS = KEEP_S, keepFragments = KEEP_FRAGMENTS } = {}) {
  let init = null;
  let lastSn = null;
  let kept = [];
  let closed = false;
  let muxed = false;
  const subscribers = new Set();

  const hand = (entry, fragment) => { try { entry.onFragment(fragment); } catch { /* a subscriber never stops the player */ } };

  function onAppending(data) {
    try {
      if (closed) return;
      if (data?.type === 'audiovideo') muxed = true;
      if (data?.type !== 'audio') return;
      const bytes = data.data;
      if (!bytes || typeof bytes.slice !== 'function' || !bytes.length) return;
      // An init segment starts the stream again (a level switch, a recovery): the fragment after it is never a
      // further chunk of the one before, even with the same number.
      if (INIT_BOXES.has(firstBox(bytes)) || !init) { init = bytes.slice(); lastSn = null; return; }
      const frag = data.frag;
      const start = Number(frag?.start);
      if (!Number.isFinite(start)) return;
      const duration = Number(frag?.duration);
      const sn = `${frag?.level ?? ''}:${frag?.sn ?? ''}`;
      const fragment = {
        init, data: bytes.slice(),
        startS: sn === lastSn ? null : start,
        durationS: Number.isFinite(duration) && duration > 0 ? duration : 0,
        atS: start,
      };
      lastSn = sn;
      kept.push(fragment);
      while (kept.length > keepFragments || kept[kept.length - 1].atS - kept[0].atS > keepS) kept.shift();
      for (const entry of [...subscribers]) hand(entry, fragment);
    } catch { /* a malformed event is ignored */ }
  }

  function subscribe(onFragment, onClosed = () => {}) {
    if (closed) return () => {};
    const entry = { onFragment, onClosed };
    subscribers.add(entry);
    for (const fragment of [...kept]) hand(entry, fragment);
    return () => { subscribers.delete(entry); };
  }

  function replay(onFragment, fromS = -Infinity) {
    if (closed) return;
    const entry = { onFragment };
    for (const fragment of [...kept]) {
      if (fragment.atS + fragment.durationS > fromS) hand(entry, fragment);
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    init = null;
    kept = [];
    const all = [...subscribers];
    subscribers.clear();
    for (const entry of all) { try { entry.onClosed(); } catch { /* nothing to tell */ } }
  }

  return { onAppending, hasAudio: () => !closed && Boolean(init) && kept.length > 0, isMuxed: () => muxed, subscribe, replay, close };
}

/**
 * Decoded 16 kHz mono audio keyed by media time, released only as far as the video has played.
 *   push(startS, samples)     one decoded fragment that starts at startS seconds of media time
 *   pull(currentTime, want)   exactly `want` samples: the audio between the last pull and currentTime, then silence.
 *                             Nothing past currentTime is ever released, so a paused or buffering video, or audio
 *                             that has not arrived, gives silence. A jump of the position (a seek, a recovery)
 *                             gives silence once, drops what lies before the new position and carries on from it;
 *                             onJump(fromS, toS) is then called (the capture queues a seek back's audio again).
 *   clear()                   drop everything (the stream was reloaded)
 *   seconds()                 how much audio is queued
 * The queue holds about maxS seconds; beyond that the oldest audio is dropped.
 */
export function createPacedQueue({ rate = RATE, maxS = QUEUE_S, jumpS = 2, backS = 0.5, onJump = null } = {}) {
  let chunks = []; // { startS, endS, samples }, ordered by startS
  let cursor = null; // media time of the next sample to release; null until the first pull

  const total = () => chunks.reduce((n, c) => n + c.samples.length, 0);
  const dropBefore = (t) => { chunks = chunks.filter((c) => c.endS > t); };

  function push(startS, samples) {
    if (!Number.isFinite(startS) || !samples?.length) return;
    const entry = { startS, endS: startS + samples.length / rate, samples };
    if (cursor !== null && entry.endS <= cursor) return; // already watched
    const same = chunks.findIndex((c) => Math.abs(c.startS - startS) < 0.001);
    if (same >= 0) chunks[same] = entry;
    else {
      const after = chunks.findIndex((c) => c.startS > startS);
      if (after < 0) chunks.push(entry); else chunks.splice(after, 0, entry);
    }
    while (chunks.length > 1 && total() > maxS * rate) chunks.shift();
  }

  function pull(currentTime, want) {
    const out = new Float32Array(Math.max(0, want | 0));
    const t = typeof currentTime === 'number' && Number.isFinite(currentTime) ? currentTime : null;
    if (t === null) return out;
    const span = cursor === null ? null : t - cursor;
    if (span === null || span < -backS || span > out.length / rate + jumpS) {
      const from = cursor;
      cursor = t;
      dropBefore(t);
      if (from !== null && onJump) { try { onJump(from, t); } catch { /* the capture's own business */ } }
      return out;
    }
    const n = Math.min(out.length, Math.round(span * rate));
    if (n <= 0) return out;
    let pos = cursor;
    let i = 0;
    for (const c of chunks) {
      if (i >= n) break;
      if (c.endS <= pos) continue;
      if (c.startS > pos) { // nothing for this stretch: it stays silent
        const gap = Math.min(n - i, Math.round((c.startS - pos) * rate));
        i += gap;
        pos += gap / rate;
        if (i >= n) break;
      }
      const from = Math.max(0, Math.round((pos - c.startS) * rate));
      const take = Math.min(n - i, c.samples.length - from);
      if (take > 0) {
        out.set(c.samples.subarray(from, from + take), i);
        i += take;
        pos += take / rate;
      }
    }
    cursor += n / rate;
    dropBefore(cursor);
    return out;
  }

  return { push, pull, clear() { chunks = []; }, seconds: () => total() / rate };
}

/**
 * How many samples the wall clock is owed at `nowMs`, so the piece timeline runs on the wall clock whatever the
 * timer does. A gap longer than maxCatchUpMs (the page was suspended) is not made up: the clock starts again, as
 * a suspended AudioContext does on the other routes.
 */
export function createPacer({ rate = RATE, maxCatchUpMs = 2000 } = {}) {
  let startMs = null;
  let given = 0;
  return {
    due(nowMs) {
      if (startMs === null) { startMs = nowMs; return 0; }
      const owed = Math.floor(((nowMs - startMs) * rate) / 1000) - given;
      if (owed < 0 || owed > (maxCatchUpMs * rate) / 1000) { startMs = nowMs; given = 0; return 0; }
      given += owed;
      return owed;
    },
  };
}

/** Every channel of a decoded AudioBuffer mixed into one Float32Array. */
export function mixToMono(buffer) {
  const channels = buffer.numberOfChannels || 1;
  if (channels === 1) return Float32Array.from(buffer.getChannelData(0));
  const mono = new Float32Array(buffer.length);
  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += data[i] / channels;
  }
  return mono;
}

// One second-order low-pass section (the Audio EQ Cookbook form), as a function over a block of samples.
function biquad(rate, cutoff, q) {
  const w = (2 * Math.PI * cutoff) / rate;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  const b0 = (1 - cos) / 2 / a0;
  const b1 = (1 - cos) / a0;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
  return (input) => {
    const out = new Float32Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const x = input[i];
      const y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      out[i] = y;
    }
    return out;
  };
}

/**
 * A fourth-order Butterworth low-pass for audio decoded at the stream's own rate: the linear resampler has no
 * filter, so what 16 kHz cannot hold is cut first (the other routes use a BiquadFilterNode for this).
 */
export function createLowPass(rate, cutoff = 7000) {
  const first = biquad(rate, cutoff, 0.5412);
  const second = biquad(rate, cutoff, 1.3066);
  return (input) => second(first(input));
}
