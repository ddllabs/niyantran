// F496: the start request names the browser's platform, and every stop request says in detail how the session ended
// (end_detail), next to the unchanged end_reason. An older server ignores both fields.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../supabaseClient.js', () => ({ accessToken: async () => 't', functionsUrl: n => `https://x.test/${n}` }));
import { FactCheckError } from './client.js';
import { END_DETAILS, createFactCheckSession, wireEndDetail } from './session.js';

const settle = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };
const PARAMS = { videoId: 'vid1', channelId: 'ch1', videoKind: 'live', startPositionS: null, minutes: 5, seed: {} };
const piece = (seq, over = {}) => ({ seq, startMs: seq * 10000, endMs: seq * 10000 + 10000, overlapMs: 0, endPauseMs: 0, silent: false, wav: new Blob([]), ...over });

function world({ transcribe = async p => ({ text: `text ${p.seq}`, secondsLeft: 250 }) } = {}) {
  const w = { now: 1_700_000_000_000, timers: [], cap: null };
  let id = 0;
  const timers = {
    setTimeout: (fn, ms) => { const t = { id: ++id, fn, ms }; w.timers.push(t); return t.id; },
    clearTimeout: tid => { w.timers = w.timers.filter(t => t.id !== tid); },
  };
  w.tick = () => { const due = w.timers.filter(t => t.ms === 1000); w.timers = w.timers.filter(t => t.ms !== 1000); due.forEach(t => t.fn()); };
  w.client = {
    start: vi.fn(async () => ({ session_id: 's1', credits_per_minute: 500, credits_held: 2500, ends_at: new Date(w.now + 300000).toISOString() })),
    extract: vi.fn(async () => ({ claims: [], ledger: null })),
    check: vi.fn(async () => ({})),
    stop: vi.fn(async () => ({ minutes_used: 1, credits_charged: 500, balance: 9500 })),
  };
  w.session = createFactCheckSession({
    client: w.client, transcriber: { transcribe }, now: () => w.now, timers, sleep: async () => {}, extractGapMs: 0,
    capture: async (h) => { w.cap = h; return { stop: async () => { h.onEnded('stopped'); } }; },
  });
  w.start = async (params = PARAMS) => { await w.session.start(params); await settle(); };
  w.emit = async (...ps) => { for (const p of ps) w.cap.onPiece(p); await settle(); };
  w.sent = () => w.client.stop.mock.calls.map(c => [c[0].end_reason, c[0].end_detail]);
  return w;
}

describe('start sends platform', () => {
  it.each(['ios', 'android', 'desktop'])('platform %s is sent as given', async (platform) => {
    const w = world();
    await w.start({ ...PARAMS, platform });
    expect(w.client.start.mock.calls[0][0].platform).toBe(platform);
  });
  it('a start without a platform sends none (the request is otherwise unchanged)', async () => {
    const w = world();
    await w.start();
    expect(w.client.start.mock.calls[0][0]).not.toHaveProperty('platform');
  });
  it('anything else is not sent', async () => {
    const w = world();
    await w.start({ ...PARAMS, platform: 'windows' });
    expect(w.client.start.mock.calls[0][0]).not.toHaveProperty('platform');
  });
});

describe('end_detail: the mapping', () => {
  it.each([
    ['user', 'user'], ['modal_close', 'user'], ['channel_change', 'user'], ['browser', 'interrupted'], ['time', 'time_up'],
    ['silent', 'silence'], ['no_speech', 'no_speech'], ['no_sound', 'no_sound'], ['not_heard', 'no_sound'],
    ['stream_reloaded', 'stream_reloaded'], ['server', 'error'], ['off', 'error'], ['error', 'error'], ['price_changed', 'error'],
    ['anything else', 'error'],
  ])('%s -> %s', (reason, detail) => {
    expect(wireEndDetail(reason)).toBe(detail);
    expect(END_DETAILS).toContain(detail);
  });
  it('a block that ran out because an open-ended session could not be extended is credits', () => {
    expect(wireEndDetail('time', { creditsShort: true })).toBe('credits');
    expect(wireEndDetail('time', { creditsShort: false })).toBe('time_up');
  });
  it('page_closed is in the set but nothing maps to it: the page sends no stop when it is closed', () => {
    expect(END_DETAILS).toEqual(['user', 'time_up', 'no_speech', 'no_sound', 'silence', 'interrupted', 'stream_reloaded', 'credits', 'page_closed', 'error']);
  });
});

describe('end_detail on every stop request, end_reason unchanged', () => {
  it.each([
    ['user', 'user_stop', 'user'], ['modal_close', 'modal_close', 'user'], ['channel_change', 'channel_change', 'user'],
    ['no_speech', 'other', 'no_speech'], ['no_sound', 'other', 'no_sound'], ['not_heard', 'other', 'no_sound'],
    ['stream_reloaded', 'other', 'stream_reloaded'],
  ])('stop(%s) sends end_reason %s and end_detail %s', async (reason, wire, detail) => {
    const w = world();
    await w.start();
    await w.session.stop(reason);
    expect(w.sent()).toEqual([[wire, detail]]);
  });

  it('the capture ending: sharing_stopped / interrupted', async () => {
    const w = world();
    await w.start();
    await w.emit(piece(0));
    w.cap.onEnded('ended');
    await vi.waitFor(() => expect(w.session.getState().status).toBe('ended'));
    expect(w.sent()).toEqual([['sharing_stopped', 'interrupted']]);
  });

  it('the block running out: time_up / time_up', async () => {
    const w = world();
    await w.start();
    w.now += 301000;
    w.tick();
    await vi.waitFor(() => expect(w.session.getState().status).toBe('ended'));
    expect(w.sent()).toEqual([['time_up', 'time_up']]);
  });

  it('an open-ended session the server could not extend for want of credits: time_up / credits', async () => {
    const w = world({ transcribe: async () => ({ text: 'x', secondsLeft: 0, extend: 'insufficient' }) });
    await w.start({ ...PARAMS, minutes: undefined, openEnded: true });
    await w.emit(piece(0));
    await vi.waitFor(() => expect(w.session.getState().status).toBe('ended'));
    expect(w.sent()).toEqual([['time_up', 'credits']]);
  });

  it('an open-ended session ended by the three-hour ceiling after a refusal for credits: time_up / time_up', async () => {
    const replies = [{ extend: 'insufficient', secondsLeft: 100 }, { extend: 'ceiling', secondsLeft: 0 }];
    const w = world({ transcribe: async () => ({ text: 'x', ...replies.shift() }) });
    await w.start({ ...PARAMS, minutes: undefined, openEnded: true });
    await w.emit(piece(0));
    expect(w.session.getState().lowCredits).toBe(true);
    await w.emit(piece(1));
    await vi.waitFor(() => expect(w.session.getState().status).toBe('ended'));
    expect(w.session.getState().lowCredits).toBe(true);
    expect(w.sent()).toEqual([['time_up', 'time_up']]);
  });

  it('the silence limit: silence / silence', async () => {
    const w = world();
    await w.start();
    await w.emit(piece(0));
    for (let i = 1; i <= 9; i++) await w.emit(piece(i, { silent: true }));
    await vi.waitFor(() => expect(w.session.getState().status).toBe('ended'));
    expect(w.sent()).toEqual([['silence', 'silence']]);
  });

  it('a 409 from the server: server / error', async () => {
    const w = world({ transcribe: async p => { if (p.seq === 1) throw new FactCheckError(409, 'settled'); return { text: 'x', secondsLeft: 100 }; } });
    await w.start();
    await w.emit(piece(0), piece(1));
    await vi.waitFor(() => expect(w.session.getState().status).toBe('ended'));
    expect(w.sent()).toEqual([['server', 'error']]);
  });

  it('repeated failures: error / error', async () => {
    const w = world({ transcribe: async () => { throw new FactCheckError(400, 'bad_request'); } });
    await w.start();
    await w.emit(piece(0), piece(1), piece(2));
    await vi.waitFor(() => expect(w.session.getState().status).toBe('error'));
    expect(w.sent()).toEqual([['error', 'error']]);
  });

  it('a start at another price than agreed: other / error', async () => {
    const w = world();
    w.client.start.mockResolvedValueOnce({ session_id: 's1', credits_per_minute: 600, credits_held: 3000 });
    await w.start({ ...PARAMS, expectedCreditsPerMinute: 500 });
    await vi.waitFor(() => expect(w.client.stop).toHaveBeenCalled());
    expect(w.sent()).toEqual([['other', 'error']]);
  });

  it('ending another session of the account ("End that session") is the user: user_stop / user', async () => {
    const w = world();
    await w.session.stopOrphan('old-1');
    expect(w.client.stop).toHaveBeenCalledWith({ session_id: 'old-1', end_reason: 'user_stop', end_detail: 'user' });
  });
});
