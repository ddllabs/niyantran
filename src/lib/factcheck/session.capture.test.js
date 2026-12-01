// F493: the start call names the route the capture actually took, so the server can label a microphone session and
// refuse to share it. A capture that is refused never reaches the start call.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../supabaseClient.js', () => ({ accessToken: async () => 't', functionsUrl: (n) => `https://x.test/${n}` }));
import { CaptureError } from './capture.js';
import { createFactCheckSession } from './session.js';

const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const PARAMS = { videoId: 'vid1', channelId: 'ch1', videoKind: 'live', startPositionS: null, minutes: 5, seed: {} };

function world(capture) {
  const client = {
    start: vi.fn(async () => ({ session_id: 's1', credits_per_minute: 500, credits_held: 2500, ends_at: new Date(Date.now() + 300000).toISOString() })),
    extract: vi.fn(async () => ({ claims: [] })), check: vi.fn(), stop: vi.fn(async () => ({ minutes_used: 1, credits_charged: 500, balance: 1 })),
  };
  const timers = { setTimeout: () => 0, clearTimeout: () => {} };
  const session = createFactCheckSession({
    client, capture, transcriber: { transcribe: async (p) => ({ seq: p.seq, text: '' }) },
    now: () => Date.now(), timers, sleep: async () => {}, extractGapMs: 0,
  });
  return { client, session };
}

describe('start sends capture: tab | element | microphone', () => {
  it.each([
    ['displayMedia', 'tab'], ['captureStream', 'element'], ['mediaElementSource', 'element'], ['microphone', 'microphone'], [undefined, 'tab'],
  ])('a capture with path %s sends %s', async (path, sent) => {
    const w = world(async () => ({ stop: async () => {}, path }));
    await w.session.start(PARAMS);
    await settle();
    expect(w.client.start).toHaveBeenCalledTimes(1);
    expect(w.client.start.mock.calls[0][0].capture).toBe(sent);
  });

  it.each(['denied', 'blocked', 'no_microphone', 'mic_busy', 'unsupported'])('a refused microphone (%s) makes no start call', async (reason) => {
    const w = world(async () => { throw new CaptureError(reason); });
    await w.session.start(PARAMS);
    await settle();
    expect(w.client.start).not.toHaveBeenCalled();
    expect(w.session.getState()).toMatchObject({ status: 'error', error: { source: 'capture', reason } });
  });
});

// F493: the server's answer when it could not record a microphone session's route: 503, settled or not.
import { createFactCheckClient } from './client.js';

const SETTLED = { error: 'The session could not record how it hears the audio and was stopped.', reason: 'capture_unrecorded', session_id: 'sess-1', settled: true, minutes_used: 1, credits_charged: 500, balance: 4500 };
const UNSETTLED = { error: 'The session could not record how it hears the audio and was stopped.', reason: 'capture_unrecorded', session_id: 'sess-1', settled: false };
const answer = (body) => createFactCheckClient({
  fetchImpl: async () => new Response(JSON.stringify(body), { status: 503, headers: { 'Content-Type': 'application/json' } }),
  getToken: async () => 't', url: 'https://x.test/factcheck',
});

describe('503 capture_unrecorded', () => {
  it('the client reads the code from `reason` and keeps the settle figures', async () => {
    const e = await answer(SETTLED).start({ video_id: 'v' }).catch((x) => x);
    expect(e).toMatchObject({ status: 503, reason: 'capture_unrecorded', sessionId: 'sess-1', settled: true, minutesUsed: 1, creditsCharged: 500, balance: 4500 });
    expect(String(e.message)).not.toContain('could not record');
    const u = await answer(UNSETTLED).start({ video_id: 'v' }).catch((x) => x);
    expect(u).toMatchObject({ reason: 'capture_unrecorded', settled: false });
    expect(u.creditsCharged).toBeUndefined();
  });
  it('settled: the session ends in error with its figures, no live session, no stop call, the capture released', async () => {
    const stopCapture = vi.fn(async () => {});
    const w = world(async () => ({ stop: stopCapture, path: 'microphone' }));
    const real = answer(SETTLED);
    w.client.start.mockImplementation((args) => real.start(args));
    await w.session.start(PARAMS);
    await settle();
    const s = w.session.getState();
    expect(s.status).toBe('error');
    expect(s.sessionId).toBeNull();
    expect(s.error).toMatchObject({ source: 'start', reason: 'capture_unrecorded', status: 503, settled: true, creditsCharged: 500 });
    expect(s.final).toEqual({ minutes_used: 1, credits_charged: 500, balance: 4500 });
    expect(w.client.stop).not.toHaveBeenCalled();
    expect(stopCapture).toHaveBeenCalledTimes(1);
  });
  it('not settled: no figures', async () => {
    const w = world(async () => ({ stop: async () => {}, path: 'microphone' }));
    const real = answer(UNSETTLED);
    w.client.start.mockImplementation((args) => real.start(args));
    await w.session.start(PARAMS);
    await settle();
    expect(w.session.getState().final).toBeNull();
    expect(w.session.getState().error).toMatchObject({ reason: 'capture_unrecorded', settled: false });
    expect(w.client.stop).not.toHaveBeenCalled();
  });
});
