// F496: the page-side factcheck_capture event, end to end in the browser: the REAL controller, the REAL session state
// machine and the REAL trackProductEvent, with only fetch, the factcheck client, the transcriber and the capture faked.
// A phone session that ends by any rule (or by the user) posts exactly one factcheck_capture event to
// /api/analytics/event, with the outcome of that ending.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } }, error: null }) } },
  accessToken: async () => 'tok', functionsUrl: () => 'https://x.test/factcheck',
}));
import { createFactCheckSession } from '../../lib/factcheck/session.js';
import { trackProductEvent } from '../../lib/productAnalytics.js';
import { createFactCheckController } from './factCheckController.js';
import { handleAnalyticsApi } from '../../../server/analyticsApi.mjs';

const ON = { available: true, creditsPerMinute: 500, userId: 'u1' };
const PARAMS = { videoId: 'abcdefghijk', channelId: 'ch1', videoKind: 'live', startPositionS: null, seed: { channel: 'DD News', title: '' } };
const PIECE_MS = 5000;

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k), clear: () => map.clear() };
}

let posts;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T17:00:00Z'));
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  posts = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    posts.push({ url, init, body: JSON.parse(init.body) });
    return new Response('{"ok":true}', { status: 200 });
  }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

// route: 'microphone' | 'element'. words(piece) is the transcription of a piece. state.player is the page's player as
// it reports itself, state.position the player position of a recorded video (playerState 1 = playing); the stream
// route's <video> is media.el.
function world({ route = 'microphone', platform = 'ios', words = () => '', tabSharing = false, videoKind = 'live' } = {}) {
  const cap = { opts: null, stopped: 0 };
  const media = { el: route === 'element' ? { isConnected: true, muted: false, paused: false, volume: 1, captureStream() {} } : null };
  const state = { player: { playing: true, muted: false }, position: null };
  const client = {
    start: vi.fn(async () => ({ session_id: 's1', credits_per_minute: 500, credits_held: 2500, ends_at: new Date(Date.now() + 5 * 60000).toISOString() })),
    extract: vi.fn(async () => ({ claims: [], ledger: null })),
    check: vi.fn(async () => ({})),
    stop: vi.fn(async () => ({ minutes_used: 2, credits_charged: 1000, balance: 9000 })),
  };
  const views = [];
  const controller = createFactCheckController({
    onChange: (v) => views.push(v),
    createSession: (h) => createFactCheckSession({
      client, transcriber: { transcribe: async (p) => ({ text: words(p), secondsLeft: 250 }) }, extractGapMs: 0, ...h,
    }),
    startCapture: async (opts) => {
      cap.opts = opts;
      return { stop: async () => { cap.stopped += 1; }, path: opts.microphone ? 'microphone' : opts.element ? 'captureStream' : 'displayMedia', sampleRate: 48000 };
    },
    readFlag: async () => ON, supported: () => tabSharing,
    credits: { available: () => 10000, refresh: async () => {}, subscribe: () => () => {} },
    client: { videoView: vi.fn(async () => ({ ok: true, stretches: [] })) },
    mediaTest: () => false, getMediaElement: () => media.el, elementSupported: () => true, microphoneSupported: () => true,
    platform: () => platform, wakeEnv: {},
    track: trackProductEvent,
    player: () => state.player, getPosition: () => state.position,
  });
  const seqs = { n: 0 };
  // One piece of audio, PIECE_MS long, as the capture hands it on after that much time has passed.
  async function piece({ silent }) {
    await vi.advanceTimersByTimeAsync(PIECE_MS);
    const seq = seqs.n++;
    cap.opts.onPiece({ seq, startMs: seq * PIECE_MS, endMs: (seq + 1) * PIECE_MS, silent, peak: silent ? 0 : 0.3, blob: new Blob([]), overlapMs: 0, endPauseMs: 0 });
    await vi.advanceTimersByTimeAsync(0);
  }
  async function begin() {
    await controller.load();
    controller.setVideo({ videoId: PARAMS.videoId, videoKind });
    controller.setTarget(`ch1|${videoKind}|${PARAMS.videoId}`);
    controller.choose();
    await vi.advanceTimersByTimeAsync(0);
    void controller.start({ ...PARAMS, videoKind }, 5, 500);
    await vi.advanceTimersByTimeAsync(0);
  }
  return { controller, client, cap, media, state, piece, begin, views };
}

const events = () => posts.filter((p) => p.url === '/api/analytics/event' && p.body.name === 'factcheck_capture');
// F554: the three props every session has sent since F493; `diag` beside them is checked on its own below.
const core = ({ diag: _diag, ...rest }) => rest;
async function finish(w) {
  await vi.advanceTimersByTimeAsync(5000);
  expect(w.client.stop).toHaveBeenCalledTimes(1);
  return w.client.stop.mock.calls[0][0];
}

describe('exactly one factcheck_capture event per phone session, whatever ends it', () => {
  it('the user stops an audible session: ok', async () => {
    const w = world({ words: (p) => `words ${p.seq}` });
    await w.begin();
    for (let i = 0; i < 3; i++) await w.piece({ silent: false });
    await w.controller.stop();
    await finish(w);
    expect(events().map((e) => core(e.body.props))).toEqual([{ route: 'microphone', platform: 'ios', outcome: 'ok' }]);
  });

  it('no speech for 90 seconds (audible pieces, no words): no_speech', async () => {
    const w = world();
    await w.begin();
    for (let i = 0; i < 21 && w.client.stop.mock.calls.length === 0; i++) await w.piece({ silent: false });
    const stop = await finish(w);
    expect(stop.end_reason).toBe('other');
    expect(events().map((e) => e.body.props.outcome)).toEqual(['no_speech']);
  });

  it('no piece at all for 20 seconds: silent', async () => {
    const w = world();
    await w.begin();
    await vi.advanceTimersByTimeAsync(21000);
    await finish(w);
    expect(events().map((e) => e.body.props.outcome)).toEqual(['silent']);
  });

  it("the session's own silence rule (90 s of quiet pieces after an audible one): one event", async () => {
    // A quiet piece can still come back with words (a transcription of room noise), which keeps the no-speech rule
    // away, so only the loudness rule can end this one.
    const w = world({ words: (p) => `noise ${p.seq}` });
    await w.begin();
    await w.piece({ silent: false });
    for (let i = 0; i < 20 && w.client.stop.mock.calls.length === 0; i++) await w.piece({ silent: true });
    const stop = await finish(w);
    expect(stop.end_reason).toBe('silence');
    expect(events()).toHaveLength(1);
    expect(events()[0].body.props).toMatchObject({ route: 'microphone', platform: 'ios' });
  });

  it('the microphone is interrupted: interrupted', async () => {
    const w = world({ words: (p) => `words ${p.seq}` });
    await w.begin();
    await w.piece({ silent: false });
    w.cap.opts.onEnded('ended');
    await finish(w);
    expect(events().map((e) => e.body.props.outcome)).toEqual(['interrupted']);
  });

  it('the stream is reloaded: reloaded', async () => {
    const w = world({ route: 'element', platform: 'android', words: (p) => `words ${p.seq}` });
    await w.begin();
    w.controller.mediaChanged();
    await w.piece({ silent: false });
    w.media.el = { isConnected: true, muted: false, paused: false, volume: 1, captureStream() {} };
    w.controller.mediaChanged();
    await finish(w);
    expect(events().map((e) => core(e.body.props))).toEqual([{ route: 'element', platform: 'android', outcome: 'reloaded' }]);
  });
});

describe('F496: platform in every start request, end_detail in every stop request', () => {
  it.each([
    [{ platform: 'ios' }, 'ios'], [{ platform: 'android', route: 'element' }, 'android'], [{ platform: 'desktop' }, 'desktop'],
    [{ platform: 'desktop', tabSharing: true }, 'desktop'],
  ])('start with %o sends platform %s', async (opts, platform) => {
    const w = world(opts);
    await w.begin();
    expect(w.client.start).toHaveBeenCalledTimes(1);
    expect(w.client.start.mock.calls[0][0].platform).toBe(platform);
  });

  it('desktop tab sharing: the start request differs from before only by platform, the stop only by end_detail', async () => {
    const w = world({ platform: 'desktop', tabSharing: true, words: (p) => `words ${p.seq}` });
    await w.begin();
    await w.piece({ silent: false });
    await w.controller.stop();
    const stop = await finish(w);
    const { signal: _s, ...start } = w.client.start.mock.calls[0][0];
    expect(start).toEqual({
      video_id: PARAMS.videoId, channel_id: 'ch1', video_kind: 'live', start_position_s: null, minutes: 5,
      expected_credits_per_minute: 500, capture: 'tab', platform: 'desktop',
    });
    const { signal: _t, ...body } = stop;
    expect(body).toEqual({ session_id: 's1', end_reason: 'user_stop', end_detail: 'user' });
    expect(events()).toHaveLength(0); // tab sharing sends no capture event
  });

  it.each([
    ['the user', 'user_stop', 'user', async (w) => { await w.piece({ silent: false }); await w.controller.stop(); }],
    ['closing Live TV', 'modal_close', 'user', async (w) => { await w.piece({ silent: false }); await w.controller.close(); }],
    ['a channel change', 'channel_change', 'user', async (w) => { await w.piece({ silent: false }); w.controller.setTarget('ch2|live|zzzzzzzzzzz'); }],
    ['an interruption', 'sharing_stopped', 'interrupted', async (w) => { await w.piece({ silent: false }); w.cap.opts.onEnded('ended'); }],
    ['20 s with no piece', 'other', 'no_sound', async () => { await vi.advanceTimersByTimeAsync(21000); }],
  ])('%s: end_reason %s, end_detail %s', async (_name, reason, detail, act) => {
    const w = world({ words: (p) => `words ${p.seq}` });
    await w.begin();
    await act(w);
    const stop = await finish(w);
    expect([stop.end_reason, stop.end_detail]).toEqual([reason, detail]);
  });
});

describe('F496: a session whose first 30 seconds were all silent pieces stops then (microphone and stream routes)', () => {
  it('the production case: only silent pieces on an iPhone stop 30 s after the first, not at 86 s: no_sound, outcome silent', async () => {
    const w = world();
    await w.begin();
    let pieces = 0;
    while (w.client.stop.mock.calls.length === 0 && pieces < 20) { await w.piece({ silent: true }); pieces += 1; }
    expect(pieces * PIECE_MS).toBe(35000); // the first piece at 5 s, then 30 s
    const stop = await finish(w);
    expect([stop.end_reason, stop.end_detail]).toEqual(['other', 'no_sound']);
    expect(events().map((e) => core(e.body.props))).toEqual([{ route: 'microphone', platform: 'ios', outcome: 'silent' }]);
  });

  it('the stream route stops the same way', async () => {
    const w = world({ route: 'element', platform: 'android' });
    await w.begin();
    for (let i = 0; i < 7 && w.client.stop.mock.calls.length === 0; i++) await w.piece({ silent: true });
    const stop = await finish(w);
    expect(stop.end_detail).toBe('no_sound');
    expect(events().map((e) => e.body.props.outcome)).toEqual(['silent']);
  });

  it('one audible piece in the first 30 s cancels it', async () => {
    const w = world({ words: (p) => (p.seq === 3 ? 'words' : '') });
    await w.begin();
    for (let i = 0; i < 3; i++) await w.piece({ silent: true });
    await w.piece({ silent: false });
    for (let i = 0; i < 4; i++) await w.piece({ silent: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(w.client.stop).not.toHaveBeenCalled();
  });

  it('a few silent seconds, then speech: never stopped by it', async () => {
    const w = world({ words: (p) => `words ${p.seq}` });
    await w.begin();
    await w.piece({ silent: true });
    for (let i = 0; i < 10; i++) await w.piece({ silent: false });
    expect(w.client.stop).not.toHaveBeenCalled();
  });

  it('needs two pieces: one silent piece 30 s ago does not stop it; the second does', async () => {
    const w = world();
    await w.begin();
    await vi.advanceTimersByTimeAsync(10000);
    await w.piece({ silent: true }); // at 15 s: a piece, so the 20-second rule does not apply
    await vi.advanceTimersByTimeAsync(31000);
    expect(w.client.stop).not.toHaveBeenCalled();
    await w.piece({ silent: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(w.client.stop).toHaveBeenCalledTimes(1);
    expect(w.client.stop.mock.calls[0][0].end_detail).toBe('no_sound');
  });

  it('never on desktop tab sharing', async () => {
    const w = world({ platform: 'desktop', tabSharing: true });
    await w.begin();
    for (let i = 0; i < 12; i++) await w.piece({ silent: true });
    expect(w.client.stop).not.toHaveBeenCalled();
  });

  it('the ended session is named not_heard, with the stop answer as its final account', async () => {
    const w = world();
    await w.begin();
    for (let i = 0; i < 7; i++) await w.piece({ silent: true });
    await finish(w);
    expect(w.views.at(-1).session).toMatchObject({ status: 'ended', endReason: 'not_heard', final: { minutes_used: 2, credits_charged: 1000 } });
  });
});

describe('F496: the event survives one failed send and a page that goes away', () => {
  it('sent with keepalive; a send that throws is tried again after 2 s, and one event is stored', async () => {
    let fail = 1;
    globalThis.fetch.mockImplementation(async (url, init) => {
      posts.push({ url, init, body: JSON.parse(init.body) });
      if (fail > 0) { fail -= 1; throw new TypeError('Load failed'); }
      return new Response('{"ok":true}', { status: 200 });
    });
    const w = world();
    await w.begin();
    for (let i = 0; i < 7; i++) await w.piece({ silent: true });
    await finish(w);
    expect(events()).toHaveLength(2); // the failed attempt and the retry
    expect(events().every((e) => e.init.keepalive === true)).toBe(true);
    expect(events()[1].body).toEqual(events()[0].body);
    expect(JSON.parse(localStorage.getItem('niyAnalyticsQueue') || '[]')).toEqual([]);
  });
});

describe('F496 review: the 30-second stop counts only pieces captured while the video plays with sound', () => {
  const silentFor = async (w, n) => { for (let i = 0; i < n && w.client.stop.mock.calls.length === 0; i++) await w.piece({ silent: true }); };

  it('a recorded video still paused when Start is pressed is not stopped; once it plays, 30 s of silence stops it', async () => {
    const w = world({ videoKind: 'recorded' });
    w.state.position = { positionS: 10, playerState: 2 };
    await w.begin();
    await silentFor(w, 8); // 40 s paused
    expect(w.client.stop).not.toHaveBeenCalled();
    w.state.position = { positionS: 10, playerState: 1 };
    let pieces = 0;
    while (w.client.stop.mock.calls.length === 0 && pieces < 12) { await w.piece({ silent: true }); pieces += 1; }
    expect(pieces * PIECE_MS).toBe(35000); // 30 s from the first piece captured while playing (at 5 s of playing)
    expect((await finish(w)).end_detail).toBe('no_sound');
  });

  it('a user who pauses for a moment at the start is not stopped by it', async () => {
    const w = world({ words: (p) => (p.seq >= 6 ? `words ${p.seq}` : '') });
    w.state.player = { playing: false, muted: false };
    await w.begin();
    await silentFor(w, 5);
    w.state.player = { playing: true, muted: false };
    await w.piece({ silent: false });
    for (let i = 0; i < 8; i++) await w.piece({ silent: false });
    expect(w.client.stop).not.toHaveBeenCalled();
  });

  it('a muted player (microphone route) is never stopped by it', async () => {
    const w = world();
    w.state.player = { playing: true, muted: true };
    await w.begin();
    await silentFor(w, 12);
    expect(w.client.stop).not.toHaveBeenCalled();
  });

  it('player state unknown (microphone route): never stopped by it', async () => {
    const w = world();
    w.state.player = null;
    await w.begin();
    await silentFor(w, 12);
    expect(w.client.stop).not.toHaveBeenCalled();
  });

  it.each([
    ['paused', { paused: true }], ['muted', { muted: true }], ['at volume 0', { volume: 0 }],
  ])('stream route: a <video> %s is never stopped by it', async (_n, over) => {
    const w = world({ route: 'element', platform: 'android' });
    Object.assign(w.media.el, over);
    await w.begin();
    w.controller.mediaChanged();
    await silentFor(w, 12);
    expect(w.client.stop).not.toHaveBeenCalled();
  });

  it('playing and silent still stops at 30 s, on both routes', async () => {
    for (const route of ['microphone', 'element']) {
      vi.clearAllTimers();
      const w = world({ route });
      await w.begin();
      let pieces = 0;
      while (w.client.stop.mock.calls.length === 0 && pieces < 12) { await w.piece({ silent: true }); pieces += 1; }
      expect([route, pieces * PIECE_MS]).toEqual([route, 35000]);
    }
  });

  it('one audible piece cancels it', async () => {
    const w = world();
    await w.begin();
    await w.piece({ silent: true });
    expect(w.views.at(-1).capture.audible).toBe(false); // the panel words the 30-second stop
    await w.piece({ silent: false });
    expect(w.views.at(-1).capture.audible).toBe(true); // and the 90-second rule from here
    await silentFor(w, 8);
    expect(w.client.stop).not.toHaveBeenCalled();
  });
});

// F554: the round trip. The event the real controller posts is stored whole by the real server route (its key-by-key
// check passes); the same event with one typed value in diag is stored without diag, and with a typed key beside the
// props it is refused.
describe('F554: the diag the page sends is what the server accepts', () => {
  async function serve(body) {
    const inserts = [];
    const admin = { rpc: async () => ({ data: true, error: null }), from: () => ({ insert: async (row) => { inserts.push(row); return { data: null, error: null }; } }) };
    const req = { method: 'POST', url: '/api/analytics/event', headers: { host: 'localhost' }, body };
    const res = { setHeader() {}, end: vi.fn() };
    await handleAnalyticsApi(req, res, () => {}, { adminClient: () => admin, clientForToken: () => ({}) });
    return { status: res.statusCode, inserts };
  }
  it.each([
    ['microphone', 'ios', async (w) => { for (let i = 0; i < 3; i++) await w.piece({ silent: false }); await w.controller.stop(); }],
    ['element', 'android', async (w) => { for (let i = 0; i < 7 && w.client.stop.mock.calls.length === 0; i++) await w.piece({ silent: true }); }],
    ['microphone', 'desktop', async () => { await vi.advanceTimersByTimeAsync(21000); }],
  ])('%s on %s', async (route, platform, act) => {
    const w = world({ route, platform, words: (p) => `words ${p.seq}` });
    await w.begin();
    await act(w);
    await finish(w);
    const [event] = events();
    expect(Object.keys(event.body.props).sort()).toEqual(['diag', 'outcome', 'platform', 'route']);
    expect(Object.keys(event.body.props.diag)).toHaveLength(17);
    const stored = await serve(event.body);
    expect(stored.status).toBe(200);
    expect(stored.inserts[0].props).toEqual(event.body.props);
    const typed = await serve({ ...event.body, props: { ...event.body.props, diag: { ...event.body.props.diag, path: 'typed by a client' } } });
    expect(typed.status).toBe(200);
    expect(typed.inserts[0].props).toEqual(core(event.body.props));
    const extra = await serve({ ...event.body, props: { ...event.body.props, note: 'typed by a client' } });
    expect(extra.status).toBe(400);
    expect(extra.inserts).toHaveLength(0);
  });
});
