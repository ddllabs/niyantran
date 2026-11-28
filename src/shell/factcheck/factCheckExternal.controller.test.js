// F426: a channel that plays only on YouTube plays in its own window; the controller then asks the capture for
// another tab and offers no position, no seek and no shared "Checked parts".
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { createFactCheckController } from './factCheckController.js';

const ON = { available: true, creditsPerMinute: 500, sharing: { unlockCreditsPerMinute: 100 }, userId: 'u1' };

function setup() {
  const handlers = {};
  const session = { stop: vi.fn(async () => {}), reset: vi.fn(), choose: vi.fn(), cancelChoice: vi.fn(), start: vi.fn(async () => {}), getState: () => ({ status: 'idle' }) };
  const createSession = vi.fn((h) => { Object.assign(handlers, h); return session; });
  const startCapture = vi.fn(async () => ({ stop() {} }));
  const getPosition = vi.fn(() => ({ positionS: 12, playerState: 1 }));
  const seek = vi.fn(() => true);
  const client = { videoView: vi.fn(async () => ({ ok: true, unlock_credits_per_minute: 100, stretches: [] })) };
  const credits = { available: () => 1000, refresh: async () => {}, subscribe: () => () => {} };
  const controller = createFactCheckController({
    createSession, readFlag: async () => ON, supported: () => true, credits, client, startCapture, getPosition, seek, onChange: () => {},
  });
  return { controller, createSession, startCapture, getPosition, seek, client, session };
}
const OPTS = { onPiece() {}, onEnded() {}, onError() {} };
const ensure = async (t) => { await t.controller.load(); t.controller.choose(); return t.createSession.mock.calls[0][0]; };

describe('capture in external mode', () => {
  it('normal mode passes the capture options through unchanged (no external key)', async () => {
    const t = setup();
    t.controller.setVideo({ videoId: 'abcdefghijk', videoKind: 'live' });
    const h = await ensure(t);
    await h.capture(OPTS);
    expect(t.startCapture).toHaveBeenCalledWith(OPTS);
    expect(Object.keys(t.startCapture.mock.calls[0][0])).not.toContain('external');
  });

  it('external mode adds external: true, read when the capture starts', async () => {
    const t = setup();
    t.controller.setVideo({ videoId: 'abcdefghijk', videoKind: 'live' });
    const h = await ensure(t);
    t.controller.setVideo({ videoId: 'abcdefghijk', videoKind: 'live', external: true });
    await h.capture(OPTS);
    expect(t.startCapture).toHaveBeenCalledWith({ ...OPTS, external: true });
    t.controller.setVideo({ videoId: 'abcdefghijk', videoKind: 'live', external: false });
    await h.capture(OPTS);
    expect(t.startCapture).toHaveBeenLastCalledWith(OPTS);
  });
});

describe('no position and no seek in external mode', () => {
  it('the session position getter returns null even for a recorded kind', async () => {
    const t = setup();
    t.controller.setVideo({ videoId: 'abcdefghijk', videoKind: 'recorded', external: true });
    const h = await ensure(t);
    expect(h.getPosition()).toBeNull();
    expect(t.getPosition).not.toHaveBeenCalled();
    t.controller.setVideo({ videoId: 'abcdefghijk', videoKind: 'recorded' });
    expect(h.getPosition()).toEqual({ positionS: 12, playerState: 1 });
  });

  it('shared parts are not looked up, so no re-analysis can move a player', async () => {
    const t = setup();
    await t.controller.load();
    t.controller.setVideo({ videoId: 'abcdefghijk', videoKind: 'recorded', external: true });
    t.controller.setTarget('c|live|abcdefghijk');
    t.controller.choose();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.client.videoView).not.toHaveBeenCalled();
    expect(t.controller.reanalyze('s1')).toBe(false);
    expect(t.seek).not.toHaveBeenCalled();
  });
});
