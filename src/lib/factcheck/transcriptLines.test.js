// F428: the shared line clean-up (live panel and saved view) and the rebuild of a saved transcript.
import { describe, expect, it } from 'vitest';
import { applyPiece, linkClaims, rebuildTranscript } from './transcriptLines.js';

describe('applyPiece', () => {
  it('adds a line, startMs includes the overlap', () => {
    const lines = [];
    const r = applyPiece(lines, { seq: 0, text: 'नमस्कार दोस्तों', startMs: 5000, overlapMs: 1000 });
    expect(r.lines).toBe(lines);
    expect(lines).toEqual([{ seq: 0, text: 'नमस्कार दोस्तों', startMs: 6000, videoS: null }]);
    expect(r.clean).toBe('नमस्कार दोस्तों');
    expect(r.startMs).toBe(6000);
    expect(r.amended).toBeNull();
  });
  it('treats a missing overlap as 0', () => {
    const lines = [];
    applyPiece(lines, { seq: 0, text: 'one two', startMs: 700 });
    expect(lines[0].startMs).toBe(700);
  });
  it('strips sound tags', () => {
    const lines = [];
    const r = applyPiece(lines, { seq: 0, text: '[संगीत] hello there [music]', startMs: 0, overlapMs: 0 });
    expect(lines[0].text).toBe('hello there');
    expect(r.clean).toBe('hello there');
  });
  it('adds no line for text that is only a tag or empty, and reports clean as empty', () => {
    const lines = [];
    expect(applyPiece(lines, { seq: 0, text: '[music]', startMs: 0, overlapMs: 0 }).clean).toBe('');
    expect(applyPiece(lines, { seq: 1, text: '', startMs: 9000, overlapMs: 1000 }).clean).toBe('');
    expect(lines).toEqual([]);
  });
  it('removes words repeated from the previous consecutive line', () => {
    const lines = [];
    applyPiece(lines, { seq: 0, text: 'the budget was passed in the house', startMs: 0, overlapMs: 0 });
    const r = applyPiece(lines, { seq: 1, text: 'in the house yesterday evening', startMs: 9000, overlapMs: 1000 });
    expect(lines.map(l => l.text)).toEqual(['the budget was passed in the house', 'yesterday evening']);
    expect(r.amended).toBeNull();
    expect(r.clean).toBe('yesterday evening');
    expect(lines[1].startMs).toBe(10000);
  });
  it('amends the previous line when a half word at its end is repeated, and reports it', () => {
    const lines = [];
    applyPiece(lines, { seq: 0, text: 'we will build the infrast', startMs: 0, overlapMs: 0 });
    const r = applyPiece(lines, { seq: 1, text: 'the infrastructure of the country', startMs: 9000, overlapMs: 1000 });
    expect(r.amended).toEqual({ seq: 0, text: 'we will build' });
    expect(lines.map(l => l.text)).toEqual(['we will build', 'the infrastructure of the country']);
  });
  it('pops the previous line when the amendment leaves it empty, and still reports it', () => {
    const lines = [];
    applyPiece(lines, { seq: 0, text: 'infrast', startMs: 0, overlapMs: 0 });
    // a single half word is not an overlap (needs two words): use two words so the whole text is removed
    lines[0].text = 'the infrast';
    const r = applyPiece(lines, { seq: 1, text: 'the infrastructure grows', startMs: 9000, overlapMs: 1000 });
    expect(r.amended).toEqual({ seq: 0, text: '' });
    expect(lines.map(l => l.seq)).toEqual([1]);
  });
  it('does not merge across a gap in seq or with no overlap', () => {
    const lines = [];
    applyPiece(lines, { seq: 0, text: 'in the house', startMs: 0, overlapMs: 0 });
    applyPiece(lines, { seq: 2, text: 'in the house again', startMs: 20000, overlapMs: 1000 });
    expect(lines.map(l => l.text)).toEqual(['in the house', 'in the house again']);
    applyPiece(lines, { seq: 3, text: 'in the house again once more', startMs: 30000, overlapMs: 0 });
    expect(lines[2].text).toBe('in the house again once more');
  });
  it('a piece that is wholly repeated adds no line', () => {
    const lines = [];
    applyPiece(lines, { seq: 0, text: 'one two three', startMs: 0, overlapMs: 0 });
    const r = applyPiece(lines, { seq: 1, text: 'two three', startMs: 9000, overlapMs: 1000 });
    expect(r.clean).toBe('');
    expect(lines).toHaveLength(1);
  });
  it('videoS: a number, null, or a function of the line startMs, set on the new line only', () => {
    const lines = [];
    applyPiece(lines, { seq: 0, text: 'a b', startMs: 1000, overlapMs: 500 }, { videoS: 12.5 });
    applyPiece(lines, { seq: 1, text: 'c d', startMs: 9000, overlapMs: 0 }, { videoS: ms => ms / 1000 });
    applyPiece(lines, { seq: 2, text: 'e f', startMs: 18000, overlapMs: 0 });
    expect(lines.map(l => l.videoS)).toEqual([12.5, 9, null]);
  });
});

const row = (seq, text, start_ms, overlap_ms = 0, video_s = null) => ({ seq, text, start_ms, overlap_ms, video_s });

describe('rebuildTranscript', () => {
  const T0 = Date.UTC(2026, 10, 29, 9, 0, 0);
  it('live: atMs from startedAt, no videoS even when a row has one', () => {
    const out = rebuildTranscript([row(0, 'alpha beta', 0, 0, 3), row(1, 'gamma delta', 10000, 1000, 13)], { startedAt: T0, videoKind: 'live' });
    expect(out).toEqual([
      { seq: 0, text: 'alpha beta', startMs: 0, atMs: T0, videoS: null },
      { seq: 1, text: 'gamma delta', startMs: 11000, atMs: T0 + 11000, videoS: null },
    ]);
  });
  it('recorded: videoS from the row, rounded to 3 decimals, null stays null, numeric strings are read', () => {
    const out = rebuildTranscript([row(0, 'alpha beta', 0, 0, '3.12345'), row(1, 'gamma delta', 10000, 0, null)], { startedAt: T0, videoKind: 'recorded' });
    expect(out.map(l => l.videoS)).toEqual([3.123, null]);
  });
  it('merges overlap across rows like the live panel', () => {
    const out = rebuildTranscript([row(0, 'the budget was passed in the house', 0), row(1, 'in the house yesterday evening', 9000, 1000)], { startedAt: T0, videoKind: 'live' });
    expect(out.map(l => l.text)).toEqual(['the budget was passed in the house', 'yesterday evening']);
  });
  it('puts rows in seq order, skips empty/non-string rows, tolerates gaps in seq', () => {
    const out = rebuildTranscript([row(5, 'in the house again', 50000, 1000), row(3, 'in the house', 30000), row(4, '', 40000), { seq: 6, text: null, start_ms: 60000, overlap_ms: 0 }], { startedAt: T0, videoKind: 'live' });
    expect(out.map(l => [l.seq, l.text])).toEqual([[3, 'in the house'], [5, 'in the house again']]);
  });
  it('empty or missing rows give an empty list; bad startedAt gives null atMs', () => {
    expect(rebuildTranscript([], { startedAt: T0, videoKind: 'live' })).toEqual([]);
    expect(rebuildTranscript(null, { startedAt: T0, videoKind: 'live' })).toEqual([]);
    expect(rebuildTranscript([row(0, 'a b', 0)], { startedAt: NaN, videoKind: 'live' })[0].atMs).toBeNull();
  });
});

describe('linkClaims', () => {
  const T0 = Date.UTC(2026, 10, 29, 9, 0, 0);
  const lines = [
    { seq: 0, text: 'a', startMs: 0, atMs: T0, videoS: 1 },
    { seq: 1, text: 'b', startMs: 10000, atMs: T0 + 10000, videoS: 11 },
    { seq: 2, text: 'c', startMs: 20000, atMs: T0 + 20000, videoS: null },
  ];
  const at = ms => new Date(T0 + ms).toISOString();
  it('exact time matches that line', () => {
    const [c] = linkClaims([{ id: 'x', spoken_at: at(10000) }], lines);
    expect(c).toMatchObject({ id: 'x', lineSeqs: [1, 2], atMs: T0 + 10000, videoS: 11 });
  });
  it('after a line takes the latest line at or before it', () => {
    expect(linkClaims([{ spoken_at: at(14000) }], lines)[0].lineSeqs).toEqual([1, 2]);
    expect(linkClaims([{ spoken_at: at(99000) }], lines)[0].lineSeqs).toEqual([2]);
  });
  it('a claim up to 3 s before the first line counts; more does not', () => {
    expect(linkClaims([{ spoken_at: at(-3000) }], lines)[0].lineSeqs).toEqual([0, 1, 2]);
    expect(linkClaims([{ spoken_at: at(-3001) }], lines)[0].lineSeqs).toEqual([]);
  });
  it('the nearest line within 3 s wins, before or after (a claim 600 ms before its line is not the previous line)', () => {
    expect(linkClaims([{ spoken_at: at(9400) }], lines)[0].lineSeqs[0]).toBe(1);
    expect(linkClaims([{ spoken_at: at(10600) }], lines)[0].lineSeqs[0]).toBe(1);
    expect(linkClaims([{ spoken_at: at(9000) }], lines)[0].lineSeqs[0]).toBe(1);
  });
  it('with no line within 3 s it falls back to the latest line at or before, else none', () => {
    expect(linkClaims([{ spoken_at: at(14000) }], lines)[0].lineSeqs[0]).toBe(1);
    expect(linkClaims([{ spoken_at: at(-4000) }], lines)[0].lineSeqs).toEqual([]);
  });
  it('none: empty lineSeqs, atMs from spoken_at, videoS from position_s; bad or missing time; no lines', () => {
    const [a] = linkClaims([{ spoken_at: at(-60000), position_s: 4.00049 }], lines);
    expect(a).toMatchObject({ lineSeqs: [], atMs: T0 - 60000, videoS: 4 });
    expect(linkClaims([{ spoken_at: 'nonsense' }], lines)[0]).toMatchObject({ lineSeqs: [], atMs: null, videoS: null });
    expect(linkClaims([{}], lines)[0].lineSeqs).toEqual([]);
    expect(linkClaims([{ spoken_at: at(0) }], [])[0].lineSeqs).toEqual([]);
    expect(linkClaims(null, lines)).toEqual([]);
  });
  it('does not change the inputs and keeps the claim fields', () => {
    const claim = { id: 'k', spoken_at: at(0), verdict: 'true' };
    const out = linkClaims([claim], lines);
    expect(claim).toEqual({ id: 'k', spoken_at: at(0), verdict: 'true' });
    expect(out[0]).toMatchObject({ id: 'k', verdict: 'true' });
  });
  describe('lineSeqs and the quote', () => {
    const five = [0, 1, 2, 3, 4].map(q => ({ seq: q, text: `line ${q} words`, startMs: q * 9000, atMs: T0 + q * 9000, videoS: null }));
    it('carries the hit line and the following lines, at most 3', () => {
      expect(linkClaims([{ spoken_at: at(0) }], five)[0].lineSeqs).toEqual([0, 1, 2]);
      expect(linkClaims([{ spoken_at: at(27000) }], five)[0].lineSeqs).toEqual([3, 4]);
    });
    it('stops before the next claim\'s hit line', () => {
      const out = linkClaims([{ spoken_at: at(0) }, { spoken_at: at(18000) }, { spoken_at: at(18500) }], five);
      expect(out[0].lineSeqs).toEqual([0, 1]);
      expect(out[1].lineSeqs).toEqual([2, 3, 4]);
      expect(out[2].lineSeqs).toEqual([2, 3, 4]);
    });
    it('prefers, among those lines, the one containing the quote, for atMs and videoS', () => {
      const withV = five.map(l => ({ ...l, videoS: l.seq }));
      const [c] = linkClaims([{ spoken_at: at(0), quote: 'LINE 2, words' }], withV);
      expect(c).toMatchObject({ lineSeqs: [0, 1, 2], atMs: T0 + 18000, videoS: 2 });
      const [d] = linkClaims([{ spoken_at: at(0), quote: 'not spoken here' }], withV);
      expect(d).toMatchObject({ atMs: T0, videoS: 0 });
    });
    it('does not look past the next claim\'s line for the quote', () => {
      const out = linkClaims([{ spoken_at: at(0), quote: 'line 2' }, { spoken_at: at(18000) }], five);
      expect(out[0]).toMatchObject({ lineSeqs: [0, 1], atMs: T0 });
    });
    it('matches a quote written with different joiners and punctuation (Devanagari kept)', () => {
      const hi = [{ seq: 0, text: 'क्\u200Dष बात है', startMs: 0, atMs: T0, videoS: null }, { seq: 1, text: 'दूसरी बात', startMs: 9000, atMs: T0 + 9000, videoS: null }];
      expect(linkClaims([{ spoken_at: at(0), quote: 'दूसरी, बात!' }], hi)[0].atMs).toBe(T0 + 9000);
    });
  });
});
