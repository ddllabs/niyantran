// F428 P: reading a past session's saved transcript lines, and rebuilding and linking them.
import { describe, expect, it } from 'vitest';
import { callArgs, fakePastClient, hasCall } from './pastSessionsFake.js';
import { CLAIM_CAP, LINE_CAP, buildSessionTranscript, fetchSessionClaims, fetchSessionLines } from './pastSessions.js';

const RAW = 'FATAL: password authentication failed for user postgres';
const row = (seq, text, over = {}) => ({ seq, start_ms: seq * 10000, overlap_ms: 0, video_s: null, text, ...over });
const START = '2026-11-18T10:00:00Z';

describe('the claim read', () => {
  it('selects the quote, so a claim can be matched to its line', async () => {
    const client = fakePastClient(() => ({ data: [] }));
    await fetchSessionClaims({ client, sessionId: 's1' });
    expect(callArgs(client.log[0], 'select')[0].split(',').map((c) => c.trim())).toContain('quote');
  });
});

describe('fetchSessionLines', () => {
  it('reads factcheck_lines of the one session, in seq order, with the five columns', async () => {
    const client = fakePastClient(() => ({ data: [row(0, 'a')] }));
    const out = await fetchSessionLines({ client, sessionId: 's1' });
    const [q] = client.log;
    expect(q.table).toBe('factcheck_lines');
    expect(callArgs(q, 'select')).toEqual(['seq,start_ms,overlap_ms,video_s,text']);
    expect(hasCall(q, 'eq', 'session_id', 's1')).toBe(true);
    expect(callArgs(q, 'order')).toEqual(['seq', { ascending: true }]);
    expect(out).toEqual({ ok: true, rows: [row(0, 'a')] });
  });

  it('asks for as many rows as the largest session can have (12 a minute for 180 minutes, plus 20)', async () => {
    const client = fakePastClient((q) => { const [f, t] = callArgs(q, 'range'); return { data: Array.from({ length: t - f + 1 }, (_, i) => row(f + i, 't')) }; });
    await fetchSessionLines({ client, sessionId: 's1' });
    expect(LINE_CAP).toBe(2180);
    const ranges = client.log.map((q) => callArgs(q, 'range'));
    expect(ranges[0]).toEqual([0, 999]);
    expect(ranges.at(-1)[1]).toBe(LINE_CAP); // the last page ends at the cap, one spare row past it
  });

  // F480: the API returns at most 1,000 rows a request, so a long session is read in pages.
  const paged = (total, extra = {}) => fakePastClient((q) => {
    const [from, to] = callArgs(q, 'range');
    if (extra.failAt === from) return { error: { message: RAW } };
    return { data: Array.from({ length: Math.max(0, Math.min(to + 1, total) - from) }, (_, i) => row(from + i, 't')) };
  });
  it('reads 1,460 lines over two requests, in order', async () => {
    const client = paged(1460);
    const out = await fetchSessionLines({ client, sessionId: 's1' });
    expect(client.log.map((q) => callArgs(q, 'range'))).toEqual([[0, 999], [1000, 1999]]);
    expect(out.rows).toHaveLength(1460);
    expect(out.rows.map((r) => r.seq)).toEqual(Array.from({ length: 1460 }, (_, i) => i));
  });
  it('an exact multiple of the page asks once more and stops on the empty page', async () => {
    const client = paged(1000);
    const out = await fetchSessionLines({ client, sessionId: 's1' });
    expect(client.log).toHaveLength(2);
    expect(out.rows).toHaveLength(1000);
  });
  it('stops at the cap, keeping LINE_CAP rows', async () => {
    const client = paged(5000);
    const out = await fetchSessionLines({ client, sessionId: 's1' });
    expect(client.log).toHaveLength(3);
    expect(out.rows).toHaveLength(LINE_CAP);
  });
  it('an error on the second page is a plain failure, with no rows', async () => {
    const out = await fetchSessionLines({ client: paged(1460, { failAt: 1000 }), sessionId: 's1' });
    expect(out).toEqual({ ok: false });
  });
  it('reads claims in pages as well, in order, and flags the cap', async () => {
    const cap = (n) => fakePastClient((q) => {
      const [from, to] = callArgs(q, 'range');
      return { data: Array.from({ length: Math.max(0, Math.min(to + 1, n) - from) }, (_, i) => ({ id: `c${from + i}`, session_id: 's1', spoken_at: `2026-11-18T10:${String(i % 60).padStart(2, '0')}:00Z`, checked_at: null, status: 'checked', verdict: 'supported' })) };
    });
    const client = cap(CLAIM_CAP + 20);
    const out = await fetchSessionClaims({ client, sessionId: 's1', session: { ended_at: START, status: 'ended' } });
    expect(client.log.map((q) => callArgs(q, 'range'))).toEqual([[0, 999], [1000, CLAIM_CAP]]);
    expect(out.capped).toBe(true);
  });

  it('never filters by a user id', async () => {
    const client = fakePastClient(() => ({ data: [] }));
    await fetchSessionLines({ client, sessionId: 's1' });
    expect(client.log[0].calls.filter((c) => c[0] === 'eq').map((c) => c[1])).toEqual(['session_id']);
  });

  it('maps a database error and a thrown error to a plain failure with no server text', async () => {
    const a = await fetchSessionLines({ client: fakePastClient(() => ({ error: { message: RAW } })), sessionId: 's1' });
    const b = await fetchSessionLines({ client: fakePastClient(() => { throw new Error(RAW); }), sessionId: 's1' });
    expect(a).toEqual({ ok: false });
    expect(b).toEqual({ ok: false });
    expect(JSON.stringify([a, b])).not.toContain('password');
  });

  it('a body that is not a list is a failure', async () => {
    expect(await fetchSessionLines({ client: fakePastClient(() => ({ data: { x: 1 } })), sessionId: 's1' })).toEqual({ ok: false });
  });
});

describe('buildSessionTranscript', () => {
  const t0 = Date.parse(START);
  it('rebuilds the lines with the session start and links each claim to its line', () => {
    const out = buildSessionTranscript({
      rows: [row(1, 'GDP grew', { start_ms: 12000 }), row(0, 'Good evening', { start_ms: 0 })],
      claims: [{ id: 'c1', spoken_at: new Date(t0 + 12500).toISOString(), position_s: 9 }],
      session: { started_at: START, video_kind: 'live' },
    });
    expect(out.lines.map((l) => [l.seq, l.text, l.atMs])).toEqual([[0, 'Good evening', t0], [1, 'GDP grew', t0 + 12000]]);
    expect(out.claims[0]).toMatchObject({ id: 'c1', lineSeqs: [1], atMs: t0 + 12000 });
  });

  it('keeps video time for a recorded session only', () => {
    const rows = [row(0, 'x', { video_s: '754.25' })];
    const rec = buildSessionTranscript({ rows, claims: [], session: { started_at: START, video_kind: 'recorded' } });
    const live = buildSessionTranscript({ rows, claims: [], session: { started_at: START, video_kind: 'live' } });
    expect(rec.lines[0].videoS).toBe(754.25);
    expect(live.lines[0].videoS).toBeNull();
  });

  it('an unreadable start time gives lines without a clock time, and claims without a line', () => {
    const out = buildSessionTranscript({ rows: [row(0, 'x')], claims: [{ id: 'c', spoken_at: START, position_s: 3 }], session: { started_at: 'nope', video_kind: 'recorded' } });
    expect(out.lines[0].atMs).toBeNull();
    expect(out.claims[0].lineSeqs).toEqual([]);
  });

  it('no rows: no lines, and the claims are returned with their own time', () => {
    const out = buildSessionTranscript({ rows: [], claims: [{ id: 'c', spoken_at: START, position_s: 3 }], session: { started_at: START, video_kind: 'recorded' } });
    expect(out.lines).toEqual([]);
    expect(out.claims[0]).toMatchObject({ id: 'c', lineSeqs: [], videoS: 3 });
  });
});
