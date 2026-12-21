// F554: the stream-data capture's pure parts: the hls.js fragment tap, the paced queue, the wall-clock pacer and the
// mono / low-pass helpers. No browser API here.
import { describe, expect, it, vi } from 'vitest';
import { concatBytes, createFragmentTap, createLowPass, createPacedQueue, createPacer, mixToMono } from './segmentAudio.js';

const RATE = 16000;
// An fMP4 box header: 4 bytes of size, 4 of type, then padding.
const box = (type, size = 16, fill = 0) => {
  const out = new Uint8Array(size).fill(fill);
  out.set([0, 0, 0, size], 0);
  out.set([...type].map((c) => c.charCodeAt(0)), 4);
  return out;
};
const init = (fill = 1) => box('ftyp', 24, fill);
const media = (fill = 2) => box('moof', 32, fill);
const appending = (type, data, sn = 1, start = 0, duration = 10) => ({ type, data, frag: { sn, start, duration, level: 0 }, part: null });
// A chunk whose every sample is `v`, so a test can see which chunk a sample came from.
const chunk = (seconds, v) => new Float32Array(Math.round(seconds * RATE)).fill(v);

describe('createFragmentTap: hls.js BUFFER_APPENDING events to audio fragments', () => {
  it('keeps the init segment and hands each later audio fragment on with it and its media time', () => {
    const tap = createFragmentTap();
    const got = [];
    tap.subscribe((f) => got.push(f));
    tap.onAppending(appending('audio', init()));
    expect(got).toEqual([]);
    expect(tap.hasAudio()).toBe(false); // an init segment alone is not audio yet
    tap.onAppending(appending('audio', media(7), 5, 50, 10));
    expect(tap.hasAudio()).toBe(true);
    expect(got).toHaveLength(1);
    expect(got[0].startS).toBe(50);
    expect(got[0].durationS).toBe(10);
    expect([...got[0].init]).toEqual([...init()]);
    expect([...got[0].data]).toEqual([...media(7)]);
  });

  it('ignores video and muxed appends: only separate audio counts', () => {
    const tap = createFragmentTap();
    const got = [];
    tap.subscribe((f) => got.push(f));
    tap.onAppending(appending('video', init()));
    tap.onAppending(appending('video', media()));
    tap.onAppending(appending('audiovideo', init()));
    tap.onAppending(appending('audiovideo', media()));
    expect(got).toEqual([]);
    expect(tap.hasAudio()).toBe(false);
  });

  it('isMuxed() says a muxed (audiovideo) append has been seen; video and audio appends do not set it', () => {
    const tap = createFragmentTap();
    expect(tap.isMuxed()).toBe(false);
    tap.onAppending(appending('video', init()));
    tap.onAppending(appending('audio', init()));
    tap.onAppending(appending('audio', media(), 1, 0));
    expect(tap.isMuxed()).toBe(false);
    tap.onAppending(appending('audiovideo', media()));
    expect(tap.isMuxed()).toBe(true);
  });

  it('an init segment starts the fragment numbering again: the same fragment after a recovery has its own start', () => {
    const tap = createFragmentTap();
    const got = [];
    tap.subscribe((f) => got.push(f));
    tap.onAppending(appending('audio', init()));
    tap.onAppending(appending('audio', media(), 5, 50));
    tap.onAppending(appending('audio', init()));
    tap.onAppending(appending('audio', media(), 5, 50)); // appended again, not a further chunk
    expect(got.map((f) => f.startS)).toEqual([50, 50]);
  });

  it('replay(onFragment, fromS) hands the kept fragments that end after fromS on again, in order', () => {
    const tap = createFragmentTap();
    tap.onAppending(appending('audio', init()));
    for (let sn = 0; sn < 6; sn++) tap.onAppending(appending('audio', media(sn), sn, sn * 10));
    const got = [];
    tap.replay((f) => got.push(f), 25);
    expect(got.map((f) => f.atS)).toEqual([20, 30, 40, 50]);
    expect(() => tap.replay(() => { throw new Error('x'); }, 0)).not.toThrow();
    tap.close();
    const late = [];
    tap.replay((f) => late.push(f), 0);
    expect(late).toEqual([]);
  });

  it('copies the bytes: hls.js may reuse or detach what it appended', () => {
    const tap = createFragmentTap();
    const got = [];
    tap.subscribe((f) => got.push(f));
    const i = init(); const m = media(9);
    tap.onAppending(appending('audio', i));
    tap.onAppending(appending('audio', m, 1, 0));
    i.fill(0); m.fill(0);
    expect(got[0].init[8]).toBe(1);
    expect(got[0].data[8]).toBe(9);
  });

  it('uses the newest init segment after a level switch or a recovery', () => {
    const tap = createFragmentTap();
    const got = [];
    tap.subscribe((f) => got.push(f));
    tap.onAppending(appending('audio', init(1)));
    tap.onAppending(appending('audio', media(), 1, 0));
    tap.onAppending(appending('audio', init(3))); // again: not a fragment
    tap.onAppending(appending('audio', media(), 2, 10));
    expect(got).toHaveLength(2);
    expect(got[0].init[8]).toBe(1);
    expect(got[1].init[8]).toBe(3);
  });

  it('treats the first audio append as the init segment when its box type is not recognised', () => {
    const tap = createFragmentTap();
    const got = [];
    tap.subscribe((f) => got.push(f));
    tap.onAppending(appending('audio', new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9, 9])));
    tap.onAppending(appending('audio', new Uint8Array([8, 8, 8, 8, 8, 8, 8, 8, 8]), 1, 20));
    expect(got).toHaveLength(1);
    expect(got[0].init[0]).toBe(9);
    expect(got[0].startS).toBe(20);
  });

  it('a second chunk of the same fragment has no start of its own (it follows the first)', () => {
    const tap = createFragmentTap();
    const got = [];
    tap.subscribe((f) => got.push(f));
    tap.onAppending(appending('audio', init()));
    tap.onAppending(appending('audio', media(), 4, 40));
    tap.onAppending(appending('audio', media(), 4, 40));
    tap.onAppending(appending('audio', media(), 5, 50));
    expect(got.map((f) => f.startS)).toEqual([40, null, 50]);
    expect(got.map((f) => f.atS)).toEqual([40, 40, 50]);
  });

  // hls.js buffers minutes ahead of a viewer who is behind live, so what plays now was appended long ago.
  it('replays the fragments already appended to a new subscriber: about ten minutes, never more than 64', () => {
    const tap = createFragmentTap();
    tap.onAppending(appending('audio', init()));
    for (let sn = 0; sn < 40; sn++) tap.onAppending(appending('audio', media(sn), sn, sn * 10));
    const got = [];
    tap.subscribe((f) => got.push(f));
    expect(got).toHaveLength(40);
    expect(got[0].atS).toBe(0);
    for (let sn = 40; sn < 100; sn++) tap.onAppending(appending('audio', media(sn), sn, sn * 10));
    expect(got.at(-1).atS).toBe(990);
    const late = [];
    tap.subscribe((f) => late.push(f));
    expect(late.map((f) => f.atS)).toEqual(Array.from({ length: 61 }, (_, i) => 390 + i * 10)); // 600 s back from the newest
    const short = createFragmentTap();
    short.onAppending(appending('audio', init()));
    for (let sn = 0; sn < 200; sn++) short.onAppending(appending('audio', media(), sn, sn * 2, 2));
    const few = [];
    short.subscribe((f) => few.push(f));
    expect(few).toHaveLength(64);
    expect(few.at(-1).atS).toBe(398);
  });

  it('stops handing fragments on after unsubscribe, and tells subscribers when the player closes it', () => {
    const tap = createFragmentTap();
    const got = [];
    const closed = vi.fn();
    const off = tap.subscribe((f) => got.push(f), closed);
    const other = [];
    tap.subscribe((f) => other.push(f));
    tap.onAppending(appending('audio', init()));
    tap.onAppending(appending('audio', media(), 1, 0));
    off();
    tap.onAppending(appending('audio', media(), 2, 10));
    expect(got).toHaveLength(1);
    expect(other).toHaveLength(2);
    tap.close();
    expect(closed).not.toHaveBeenCalled(); // unsubscribed before the close
    tap.onAppending(appending('audio', media(), 3, 20));
    expect(other).toHaveLength(2);
    expect(tap.hasAudio()).toBe(false);
    const late = [];
    tap.subscribe((f) => late.push(f));
    expect(late).toEqual([]); // nothing is replayed from a closed tap
  });

  it('a malformed event or a throwing subscriber never throws into hls.js', () => {
    const tap = createFragmentTap();
    tap.subscribe(() => { throw new Error('subscriber'); });
    expect(() => {
      tap.onAppending(null);
      tap.onAppending({ type: 'audio' });
      tap.onAppending(appending('audio', init()));
      tap.onAppending({ type: 'audio', data: media() });
      tap.onAppending(appending('audio', media(), 1, 0));
    }).not.toThrow();
  });
});

describe('createPacedQueue: decoded audio is released only up to the video position', () => {
  it('releases what the viewer has watched since the last pull and never runs ahead', () => {
    const q = createPacedQueue();
    q.push(100, chunk(10, 0.5));
    expect([...q.pull(100, 3200)].every((v) => v === 0)).toBe(true); // the first pull only notes where the video is
    const a = q.pull(100.2, 3200);
    expect(a).toHaveLength(3200);
    expect([...a].every((v) => v === 0.5)).toBe(true);
    // The video moved 0.1 s while the wall clock asked for 0.2 s: half is audio, the rest silence.
    const b = q.pull(100.3, 3200);
    expect([...b.subarray(0, 1600)].every((v) => v === 0.5)).toBe(true);
    expect([...b.subarray(1600)].every((v) => v === 0)).toBe(true);
  });

  it('feeds silence while the video is paused or buffering, then carries on where it was', () => {
    const q = createPacedQueue();
    q.push(0, Float32Array.from({ length: 10 * RATE }, (_, i) => i));
    q.pull(1, 1600);
    q.pull(1.1, 1600);
    for (let i = 0; i < 20; i++) expect([...q.pull(1.1, 1600)].every((v) => v === 0)).toBe(true);
    const next = q.pull(1.2, 1600);
    expect(next[0]).toBe(Math.round(1.1 * RATE));
    expect(next[1599]).toBe(Math.round(1.1 * RATE) + 1599);
  });

  it('feeds silence when the audio for the current position has not arrived', () => {
    const q = createPacedQueue();
    q.pull(50, 1600);
    expect([...q.pull(50.1, 1600)].every((v) => v === 0)).toBe(true);
    q.push(50, chunk(10, 0.4)); // it arrives late: what was passed is gone, the rest is released
    const out = q.pull(50.2, 1600);
    expect([...out].every((v) => Math.abs(v - 0.4) < 1e-6)).toBe(true);
  });

  it('follows the fragments by their media time: a gap between two is silence, an overlap is skipped', () => {
    const q = createPacedQueue();
    q.push(0, chunk(0.95, 0.1)); // ends 50 ms before the next starts
    q.push(1, chunk(1.1, 0.2)); // runs 100 ms into the next
    q.push(2, chunk(1, 0.3));
    q.pull(0.9, 1600);
    const out = q.pull(1.1, 3200); // 0.9 to 1.1
    expect(out[0]).toBeCloseTo(0.1);
    expect(out[799]).toBeCloseTo(0.1);
    expect(out[800]).toBe(0);
    expect(out[1599]).toBe(0);
    expect(out[1600]).toBeCloseTo(0.2);
    // 1.1 to 2.1: the second fragment plays to its own end, so the first 100 ms of the third are never repeated.
    const later = q.pull(2.1 + 1e-9, 16000);
    expect(later[0]).toBeCloseTo(0.2);
    expect(later[15999]).toBeCloseTo(0.2);
    const third = q.pull(2.2 + 1e-9, 1600);
    expect(third[0]).toBeCloseTo(0.3);
    expect(third[1599]).toBeCloseTo(0.3);
  });

  it('accepts fragments out of order and replaces one appended again at the same time', () => {
    const q = createPacedQueue();
    q.push(10, chunk(10, 0.2));
    q.push(0, chunk(10, 0.1));
    q.push(10, chunk(10, 0.7)); // the same fragment from another level
    expect(q.seconds()).toBeCloseTo(20);
    q.pull(9.9, 1600);
    const out = q.pull(10.1, 3200);
    expect(out[0]).toBeCloseTo(0.1);
    expect(out[3199]).toBeCloseTo(0.7);
  });

  it('a seek drops what was queued for the old position and starts again from the new one', () => {
    const q = createPacedQueue();
    q.push(0, chunk(10, 0.1));
    q.push(10, chunk(10, 0.2));
    q.push(40, chunk(10, 0.4));
    q.pull(1, 1600);
    q.pull(1.1, 1600);
    // The viewer jumps to the live edge: silence on that pull, nothing from before 45 s is ever released.
    expect([...q.pull(45, 1600)].every((v) => v === 0)).toBe(true);
    expect(q.seconds()).toBeCloseTo(10); // only the fragment under the new position is kept
    const out = q.pull(45.1, 1600);
    expect([...out].every((v) => Math.abs(v - 0.4) < 1e-6)).toBe(true);
  });

  it('a jump backwards (a player recovery) also starts again, without releasing anything twice', () => {
    const q = createPacedQueue();
    q.push(20, chunk(10, 0.3));
    q.pull(25, 1600);
    q.pull(25.1, 1600);
    expect([...q.pull(0, 1600)].every((v) => v === 0)).toBe(true);
    expect([...q.pull(0.1, 1600)].every((v) => v === 0)).toBe(true);
  });

  it('onJump is told of each jump of the position, with where it was and where it is, and of nothing else', () => {
    const jumps = [];
    const q = createPacedQueue({ onJump: (from, to) => jumps.push([from, to]) });
    q.push(0, chunk(10, 0.1));
    q.pull(5, 1600); // the first pull is not a jump
    q.pull(5.1, 1600);
    q.pull(5.1, 1600); // paused
    expect(jumps).toEqual([]);
    q.pull(1, 1600);
    q.pull(40, 1600);
    expect(jumps).toHaveLength(2);
    expect(jumps[0][0]).toBeCloseTo(5.1);
    expect(jumps[0][1]).toBe(1);
    expect(jumps[1]).toEqual([1, 40]);
    const bad = createPacedQueue({ onJump: () => { throw new Error('x'); } });
    bad.pull(5, 1600);
    expect(() => bad.pull(0, 1600)).not.toThrow();
  });

  it('clear() drops everything (a stream reload)', () => {
    const q = createPacedQueue();
    q.push(0, chunk(10, 0.1));
    q.pull(1, 1600);
    q.clear();
    expect(q.seconds()).toBe(0);
    expect([...q.pull(1.1, 1600)].every((v) => v === 0)).toBe(true);
    expect([...q.pull(1.2, 1600)].every((v) => v === 0)).toBe(true);
  });

  it('is bounded: beyond about 60 seconds the oldest audio is dropped', () => {
    const q = createPacedQueue();
    for (let i = 0; i < 9; i++) q.push(i * 10, chunk(10, i / 10));
    expect(q.seconds()).toBeCloseTo(60);
    q.pull(30, 1600);
    const out = q.pull(30.1, 1600);
    expect(out[0]).toBeCloseTo(0.3); // 30 s onwards survived; 0 to 30 s was dropped
    const q2 = createPacedQueue();
    for (let i = 0; i < 9; i++) q2.push(i * 10, chunk(10, 0.5));
    q2.pull(5, 1600);
    expect([...q2.pull(5.1, 1600)].every((v) => v === 0)).toBe(true);
  });

  it('a position that is not a number gives silence and changes nothing', () => {
    const q = createPacedQueue();
    q.push(0, chunk(10, 0.1));
    expect([...q.pull(NaN, 800)]).toEqual(new Array(800).fill(0));
    expect([...q.pull(undefined, 800)]).toEqual(new Array(800).fill(0));
    expect(q.seconds()).toBeCloseTo(10);
  });
});

describe('createPacer: how many samples the wall clock is owed', () => {
  it('owes exactly the time that passed, whatever the timer jitter', () => {
    const p = createPacer();
    expect(p.due(1000)).toBe(0);
    expect(p.due(1200)).toBe(3200);
    expect(p.due(1437)).toBe(3792);
    expect(p.due(1437)).toBe(0);
    expect(p.due(2000)).toBe(16000 - 3200 - 3792);
  });

  it('does not make up a long suspension (a locked phone): the clock starts again', () => {
    const p = createPacer();
    p.due(0);
    p.due(200);
    expect(p.due(600200)).toBe(0);
    expect(p.due(600400)).toBe(3200);
  });
});

describe('mixToMono, createLowPass, concatBytes', () => {
  it('mixes every channel of a decoded buffer into one', () => {
    const left = Float32Array.from([1, 0, -1, 0.5]);
    const right = Float32Array.from([0, 1, -1, 0.5]);
    const buffer = { numberOfChannels: 2, length: 4, getChannelData: (c) => (c === 0 ? left : right) };
    expect([...mixToMono(buffer)]).toEqual([0.5, 0.5, -1, 0.5]);
    const mono = { numberOfChannels: 1, length: 4, getChannelData: () => left };
    expect([...mixToMono(mono)]).toEqual([...left]);
  });

  it('the low-pass keeps speech and removes what 16 kHz cannot hold', () => {
    const tone = (hz) => Float32Array.from({ length: 48000 }, (_, i) => Math.sin((2 * Math.PI * hz * i) / 48000));
    const rms = (x) => Math.sqrt(x.subarray(4800).reduce((s, v) => s + v * v, 0) / (x.length - 4800));
    expect(rms(createLowPass(48000)(tone(1000)))).toBeGreaterThan(0.65);
    expect(rms(createLowPass(48000)(tone(15000)))).toBeLessThan(0.1);
  });

  it('joins the init segment and a fragment into one new buffer', () => {
    const a = Uint8Array.from([1, 2]); const b = Uint8Array.from([3, 4, 5]);
    const out = concatBytes(a, b);
    expect([...out]).toEqual([1, 2, 3, 4, 5]);
    expect(out.buffer).not.toBe(a.buffer);
    expect(out.byteLength).toBe(out.buffer.byteLength);
  });
});
