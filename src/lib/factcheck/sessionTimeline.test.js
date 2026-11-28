// F427 T1: the session snapshot carries the times the timeline needs.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../supabaseClient.js', () => ({ accessToken: async () => 't', functionsUrl: n => `https://x.test/${n}` }));

import { createFactCheckSession } from './session.js';

const T0 = 1_700_000_000_000;
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };
// Pieces as the cutter makes them: from piece 1 on, 1 s of overlap before the previous cut.
const rp = seq => ({ seq, startMs: seq ? seq * 10000 - 1000 : 0, endMs: (seq + 1) * 10000, overlapMs: seq ? 1000 : 0, heldMs: 0, endPauseMs: 0, silent: false, wav: new Blob([new Uint8Array(4)]) });
const claim = (id, over = {}) => ({ id, quote: `q${id}`, claim_en: `c${id}`, claimant: 'A', reported_by: null, kind: 'claim', status: 'pending', ...over });

function make({ extract, getPosition } = {}) {
  const w = { handlers: null, statuses: [] };
  const client = {
    start: vi.fn(async () => ({ session_id: 's1', credits_per_minute: 500, credits_held: 2500, ends_at: 'x' })),
    extract: vi.fn(extract || (async () => ({ claims: [], ledger: null }))),
    check: vi.fn(async ({ claim_id }) => ({ id: claim_id, status: 'checked', verdict: 'supported', reason: 'r', sources: [], checked_at: 'x' })),
    stop: vi.fn(async () => ({ minutes_used: 1, credits_charged: 500, balance: 1 })),
  };
  w.client = client;
  w.session = createFactCheckSession({
    client,
    capture: async handlers => { w.handlers = handlers; return { stop: async () => handlers.onEnded('stopped') }; },
    transcriber: { transcribe: async p => ({ seq: p.seq, text: `text ${p.seq}`, secondsLeft: 250 }) },
    now: () => T0, timers: { setTimeout: () => 1, clearTimeout: () => {} }, sleep: async () => {}, extractGapMs: 0,
    onChange: () => {}, getPosition,
  });
  w.start = async params => { await w.session.start({ videoId: 'v', channelId: 'c', startPositionS: null, minutes: 5, seed: {}, ...params }); await settle(); };
  w.emit = async (...ps) => { for (const p of ps) w.handlers.onPiece(p); await settle(); };
  return w;
}

describe('snapshot times', () => {
  it('idle has startedAt and videoKind null', () => {
    const s = make().session.getState();
    expect(s).toMatchObject({ startedAt: null, videoKind: null });
  });

  it('live: videoKind, startedAt, atMs = startedAt + startMs, videoS null', async () => {
    const w = make();
    await w.start({ videoKind: 'live' });
    await w.emit(rp(0), rp(1));
    const s = w.session.getState();
    expect(s).toMatchObject({ videoKind: 'live', startedAt: T0 });
    expect(s.transcript.map(l => [l.startMs, l.atMs, l.videoS])).toEqual([[0, T0, null], [10000, T0 + 10000, null]]);
    await w.session.stop();
  });

  it('live ignores startPositionS and positions', async () => {
    const w = make({ getPosition: () => ({ positionS: 50, playerState: 1 }) });
    await w.start({ videoKind: 'live', startPositionS: 30 });
    await w.emit(rp(0), rp(1));
    expect(w.session.getState().transcript.map(l => l.videoS)).toEqual([null, null]);
    await w.session.stop();
  });

  it('recorded with samples: posStartS + overlap, with sharing off', async () => {
    let pos = 100;
    const w = make({ getPosition: () => ({ positionS: pos, playerState: 1 }) });
    await w.start({ videoKind: 'recorded', startPositionS: 30 });
    for (let i = 0; i < 3; i++) { pos = 100 + (i + 1) * 10; await w.emit(rp(i)); }
    // the player was read at capture start (100); pieces 1 and 2 start at 109 and 119, plus the 1 s overlap
    expect(w.session.getState().transcript.map(l => l.videoS)).toEqual([100, 110, 120]);
    expect(w.session.getState().videoKind).toBe('recorded');
    await w.session.stop();
  });

  it('recorded without samples falls back to startPositionS + startMs / 1000, 3 decimals', async () => {
    const w = make();
    await w.start({ videoKind: 'recorded', startPositionS: 60 });
    await w.emit(rp(0), { ...rp(1), startMs: 9500.4 });
    expect(w.session.getState().transcript.map(l => l.videoS)).toEqual([60, 70.5]);
    await w.session.stop();
  });

  it('recorded with neither samples nor startPositionS is null', async () => {
    const w = make();
    await w.start({ videoKind: 'recorded', startPositionS: null });
    await w.emit(rp(0), rp(1));
    expect(w.session.getState().transcript.map(l => l.videoS)).toEqual([null, null]);
    await w.session.stop();
  });
});

describe('recorded line times after a pause or a seek', () => {
  // Each step is [positionS, playerState] as read when that piece arrives; the first read (capture start) is 100.
  async function run(steps, startPositionS = 30) {
    let cur = [100, 1];
    const w = make({ getPosition: () => ({ positionS: cur[0], playerState: cur[1] }) });
    await w.start({ videoKind: 'recorded', startPositionS });
    for (let i = 0; i < steps.length; i++) { cur = steps[i]; await w.emit(rp(i)); }
    const out = w.session.getState().transcript.map(l => l.videoS);
    await w.session.stop();
    return out;
  }

  it('a pause: lines are counted from the nearest right sample, never from the start position', async () => {
    // piece 2 ends paused at 120 (refused); piece 3 plays again (refused: the reading before it was paused);
    // piece 4 is sampled and starts at 130 after its overlap, so piece 3's line began 10 s earlier.
    const out = await run([[110, 1], [120, 1], [120, 2], [130, 1], [140, 1]]);
    expect(out).toEqual([100, 110, 120, 120, 130]); // the stale start-position fallback would say 60 and 70 for pieces 2 and 3
  });

  it('a seek: the piece that follows it is counted from the later sample', async () => {
    // piece 2 plays on after a seek from 120 to 300 (refused: position jumped); piece 3 is sampled again
    const out = await run([[110, 1], [120, 1], [300, 1], [310, 1]]);
    expect(out).toEqual([100, 110, 290, 300]);
  });
});

describe('claim times', () => {
  it('a single-line turn: lineSeqs, atMs, videoS from its line', async () => {
    const w = make({
      extract: async () => ({ claims: [claim('a')], ledger: null }),
    });
    await w.start({ videoKind: 'recorded', startPositionS: 60 });
    await w.emit({ ...rp(0), endPauseMs: 900 });
    const [c] = w.session.getState().claims;
    expect(c).toMatchObject({ lineSeqs: [0], atMs: T0, videoS: 60 });
    await w.session.stop();
  });

  it('a merged batch carries every seq and the first turn time', async () => {
    let release;
    const gate = new Promise(r => { release = r; });
    let n = 0;
    const w = make({ extract: async () => { n++; if (n === 1) await gate; return { claims: n === 1 ? [] : [claim('m')], ledger: null }; } });
    await w.start({ videoKind: 'recorded', startPositionS: 60 });
    await w.emit(rp(0), rp(1));          // turn 0-1 goes out and waits
    await w.emit(rp(2), rp(3), rp(4), rp(5)); // two turns queue behind it and merge
    release();
    await settle();
    const c = w.session.getState().claims.find(x => x.id === 'm');
    expect(c.lineSeqs).toEqual([2, 3, 4, 5]);
    expect(c.atMs).toBe(T0 + 20000 - 1000 + 1000);
    expect(c.videoS).toBe(80);
    await w.session.stop();
  });

  it('live claim: videoS null, atMs set; recorded without line time uses nothing but null', async () => {
    const w = make({ extract: async () => ({ claims: [claim('a')], ledger: null }) });
    await w.start({ videoKind: 'live' });
    await w.emit({ ...rp(0), endPauseMs: 900 });
    expect(w.session.getState().claims[0]).toMatchObject({ lineSeqs: [0], atMs: T0, videoS: null });
    await w.session.stop();
  });

  it('a held claim returned again keeps its first lineSeqs, atMs and videoS', async () => {
    let n = 0;
    const w = make({ extract: async () => { n++; return { claims: [claim('h', n === 1 ? { status: 'held' } : {})], ledger: null }; } });
    await w.start({ videoKind: 'recorded', startPositionS: 60 });
    await w.emit({ ...rp(0), endPauseMs: 900 });
    await w.emit({ ...rp(1), endPauseMs: 900 });
    const c = w.session.getState().claims[0];
    expect(n).toBe(2);
    expect(c.status).not.toBe('held');
    expect(c).toMatchObject({ lineSeqs: [0], atMs: T0, videoS: 60 });
    await w.session.stop();
  });

  it('the snapshot copy of lineSeqs cannot change the session', async () => {
    const w = make({ extract: async () => ({ claims: [claim('a')], ledger: null }) });
    await w.start({ videoKind: 'live' });
    await w.emit({ ...rp(0), endPauseMs: 900 });
    w.session.getState().claims[0].lineSeqs.push(99);
    expect(w.session.getState().claims[0].lineSeqs).toEqual([0]);
    await w.session.stop();
  });
});
