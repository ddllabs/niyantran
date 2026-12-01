// F495: the hook hands the controller the page's newest player state for the hidden microphone check.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness } from '../hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const made = vi.hoisted(() => ({ options: [] }));
vi.mock('./factCheckController.js', async (importOriginal) => ({
  ...(await importOriginal()),
  createFactCheckController: vi.fn((opts) => {
    made.options.push(opts);
    return { load: vi.fn(async () => {}), close: vi.fn(async () => {}), setTarget: vi.fn(), setVideo: vi.fn(), mediaChanged: vi.fn() };
  }),
}));
vi.mock('../../lib/userStore.js', () => ({ sessionUser: () => null }));
const { useFactCheck } = await import('./useFactCheck.js');

const props = (extra = {}) => ({ open: true, target: 't', start: { videoId: 'v', videoKind: 'live' }, getPosition: null, ...extra });
beforeEach(() => { harness.reset(); made.options.length = 0; });

describe('the player for the microphone check', () => {
  it('is read through a holder, so the newest render counts', () => {
    const setMuted = vi.fn();
    harness.render(useFactCheck, props({ player: { muted: true, playing: true, setMuted } }));
    const [opts] = made.options;
    expect(opts.player()).toEqual({ muted: true, playing: true, setMuted });
    harness.render(useFactCheck, props({ player: { muted: false, playing: false, setMuted } }));
    expect(made.options).toHaveLength(1);
    expect(opts.player()).toEqual({ muted: false, playing: false, setMuted });
  });
  it('is null when the page passes none', () => {
    harness.render(useFactCheck, props());
    expect(made.options[0].player()).toBeNull();
  });
});
