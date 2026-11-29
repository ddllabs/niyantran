// F428 P: the hook reads a session's lines with its claims; a failed read of the lines leaves the claims alone.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness } from '../hookHarness.js';
import { fakePastClient } from './pastSessionsFake.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const { usePastSessions } = await import('./usePastSessions.js');

const START = '2026-11-18T10:00:00Z';
const t0 = Date.parse(START);
const session = { id: 's1', video_id: 'v', channel_id: 'dd-news', video_kind: 'recorded', started_at: START, minutes_used: 5, credits_charged: 2500, status: 'settled' };
const claim = { id: 'a', session_id: 's1', spoken_at: new Date(t0 + 12000).toISOString(), position_s: 12, checked_at: START, supersedes: null, hidden_at: null, claim_en: 'a', status: 'checked' };

function world(state = {}) {
  const w = { lines: [{ seq: 0, start_ms: 0, overlap_ms: 0, video_s: 5, text: 'Good evening' }, { seq: 1, start_ms: 12000, overlap_ms: 0, video_s: 17, text: 'GDP grew' }], linesError: false, gate: null, ...state };
  w.client = fakePastClient(async ({ table }) => {
    if (table === 'factcheck_sessions') return { data: [session] };
    if (table === 'factcheck_lines') {
      if (w.gate) await w.gate;
      return w.linesError ? { error: { message: 'FATAL' } } : { data: w.lines };
    }
    return { data: [claim] };
  });
  return w;
}
const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
let props;
const render = () => harness.render(usePastSessions, props);
const settle = async () => { render(); await flush(); return render(); };
beforeEach(() => { harness.reset(); props = {}; });

describe('the lines of an opened session', () => {
  it('are read with the claims, rebuilt, and the claims linked to them', async () => {
    const w = world(); props = { client: w.client };
    await settle();
    render().toggle('s1');
    await flush();
    const d = render().details.s1;
    expect(w.client.log.filter((e) => e.table === 'factcheck_lines')).toHaveLength(1);
    expect(d.phase).toBe('ready');
    expect(d.linesPhase).toBe('ready');
    expect(d.lines.map((l) => [l.seq, l.text, l.videoS, l.atMs])).toEqual([[0, 'Good evening', 5, t0], [1, 'GDP grew', 17, t0 + 12000]]);
    expect(d.claims[0]).toMatchObject({ id: 'a', lineSeqs: [1], atMs: t0 + 12000, videoS: 17 });
  });

  it('are loading while the claims view is loading, so the "not saved" message cannot show early', async () => {
    let release; const w = world({ gate: new Promise((r) => { release = r; }) }); props = { client: w.client };
    await settle();
    render().toggle('s1');
    await flush();
    expect(render().details.s1).toMatchObject({ phase: 'loading', linesPhase: 'loading', lines: [] });
    release();
    await flush();
    expect(render().details.s1.phase).toBe('ready');
  });

  it('a failed read of the lines keeps the claims and says so', async () => {
    const w = world({ linesError: true }); props = { client: w.client };
    await settle();
    render().toggle('s1');
    await flush();
    const d = render().details.s1;
    expect(d.phase).toBe('ready');
    expect(d.claims.map((c) => c.id)).toEqual(['a']);
    expect(d.linesPhase).toBe('error');
    expect(d.lines).toEqual([]);
    expect(JSON.stringify(d)).not.toContain('FATAL');
  });

  it('a session with no saved lines is ready with none', async () => {
    const w = world({ lines: [] }); props = { client: w.client };
    await settle();
    render().toggle('s1');
    await flush();
    expect(render().details.s1).toMatchObject({ phase: 'ready', linesPhase: 'ready', lines: [] });
  });

  it('a quiet re-read whose lines read fails keeps the transcript already shown', async () => {
    vi.useFakeTimers();
    try {
      const pendingClaim = { ...claim, status: 'pending', checked_at: null };
      const ended = { ...session, ended_at: new Date(Date.now() - 10000).toISOString() };
      const w = { linesError: false };
      w.client = fakePastClient(async ({ table }) => {
        if (table === 'factcheck_sessions') return { data: [ended] };
        if (table === 'factcheck_lines') return w.linesError ? { error: { message: 'FATAL' } } : { data: [{ seq: 0, start_ms: 0, overlap_ms: 0, video_s: 5, text: 'Good evening' }] };
        return { data: [pendingClaim] };
      });
      props = { client: w.client };
      const go = async () => { render(); await vi.advanceTimersByTimeAsync(0); return render(); };
      let s = await go();
      s.toggle('s1');
      s = await go();
      expect(s.details.s1.lines).toHaveLength(1);
      w.linesError = true;
      await vi.advanceTimersByTimeAsync(200000); // the one quiet re-read fires
      s = await go();
      expect(s.details.s1.phase).toBe('ready');
      expect(s.details.s1.claims[0].status).toBe('unchecked'); // proves the re-read ran
      expect(s.details.s1.linesPhase).toBe('ready');
      expect(s.details.s1.lines.map((l) => l.text)).toEqual(['Good evening']);
    } finally { vi.useRealTimers(); }
  });
});
