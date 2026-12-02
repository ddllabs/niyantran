// F512 (LTV-1): on a phone, Back during a running fact-check opens "Stop fact-check?" instead of leaving Live TV (which
// ends the session); Stop goes through the panel's own stop handler. On a desktop nothing is pushed. The history is the
// model in fakeHistory.js; the page is the real LiveTvPage with the fact-check hook and the player stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from './hookHarness.js';

const h = vi.hoisted(() => ({ channels: [], fcView: null, stop: null, phone: true }));

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('./backStack.js', async (importOriginal) => ({ ...(await importOriginal()), phoneNow: () => h.phone }));
vi.mock('../lib/liveTvClient.js', () => {
  const never = () => new Promise(() => {});
  return {
    fetchLiveTvChannels: async () => ({ ok: true, channels: h.channels, categories: ['NEWS'] }),
    fetchLiveTvVideos: never, fetchLiveTvSchedule: never, fetchLiveTvArchive: never,
  };
});
vi.mock('./factcheck/useFactCheck.js', () => ({
  useFactCheck: () => ({ view: h.fcView, actions: { confirm() {}, choose() {}, stop: h.stop } }),
}));
vi.mock('./liveTv/useYoutubePlayer.js', () => ({
  useYoutubePlayer: () => ({ iframeRef: { current: null }, requestMute() {}, getPositionS: () => 5, getPosition: () => ({ positionS: 5, playerState: 1 }), seekS: () => true }),
}));
const { default: LiveTvPage } = await import('./LiveTvPage.jsx');
const { fakeHistoryWindow, addRouter } = await import('./fakeHistory.js');
const { pageBackStack, resetPageBackStackForTests } = await import('./backStack.js');
const { StopFactCheckDialog } = await import('./liveTv/StopFactCheckGuard.jsx');

const channel = () => ({ id: 'dd-news', name: 'DD News', category: 'NEWS', status: 'recent', lang: 'Hindi', defaultVideoId: 'abcdefghijk', embedUrl: 'https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1&mute=1&playsinline=1' });
const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const render = () => harness.render(LiveTvPage, { open: true, onClose() {} });
const dialog = (out) => [...elements(out)].find((e) => e.type === StopFactCheckDialog);
const session = (status = 'running') => ({ flag: { available: true }, rechecks: {}, session: { status, claims: [], transcript: [], silentFor: 0 } });
async function open() { h.channels = [channel()]; render(); await flush(); return render(); }

// The page's own stack (pageBackStack) is made for this window; its flushes are microtasks, the traversals run here.
let t;
beforeEach(() => {
  harness.reset();
  const win = fakeHistoryWindow();
  t = { win, tick: () => { win.settle(); } };
  globalThis.window = win;
  pageBackStack(); // App.jsx creates it first, so it listens before the routers
  addRouter(win);
  Object.assign(h, { channels: [], fcView: session(), stop: vi.fn(), phone: true });
});
afterEach(() => { resetPageBackStackForTests(); delete globalThis.window; });

describe('Back during a running fact-check on a phone', () => {
  it('stays on Live TV and asks "Stop fact-check?" (the defect: it left the page and ended the session)', async () => {
    await open();
    t.win.history.back(); t.tick();
    expect(t.win.unloaded).toBe(false);
    expect(t.win.routerPops).toBe(0);
    expect(dialog(render())).toBeTruthy();
    expect(h.stop).not.toHaveBeenCalled();
  });

  it('Stop runs the panel\'s own stop handler, then leaves', async () => {
    await open();
    t.win.history.back(); t.tick();
    dialog(render()).props.onStop();
    expect(h.stop).toHaveBeenCalledTimes(1);
    h.fcView = session('ending');
    render();
    await flush();
    t.tick();
    expect(t.win.unloaded).toBe(true); // Live TV was the first entry: leaving is what Back would have done
  });

  it('Keep going closes the question and holds the entry again', async () => {
    await open();
    t.win.history.back(); t.tick();
    dialog(render()).props.onKeepGoing();
    const out = render();
    expect(dialog(out)).toBeUndefined();
    await flush(); t.tick(); await flush(); // the question's entry goes, then the guard's comes back
    expect(t.win.index).toBe(1);
    expect(t.win.history.state?.nterBack).toBeTruthy();
    expect(h.stop).not.toHaveBeenCalled();
  });

  it.each(['sharing', 'starting'])('6. also asks while a session is being started (%s)', async (status) => {
    h.fcView = session(status);
    await open();
    t.win.history.back(); t.tick();
    expect(t.win.unloaded).toBe(false);
    expect(dialog(render())).toBeTruthy();
  });

  it('pushes nothing on a desktop, or with no running session', async () => {
    h.phone = false;
    await open();
    expect(t.win.entries).toHaveLength(1);
    harness.reset();
    h.phone = true;
    h.fcView = session('ended');
    await open();
    expect(t.win.entries).toHaveLength(1);
  });
});
