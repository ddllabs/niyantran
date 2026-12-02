// The page load sequence: nothing on screen may claim something false or move once it is drawn.
//  1. while the channels load there is a neutral skeleton, never the "Stream Offline or Protected" card;
//  2. the 60px bar placeholder stands where the channel bar will be (no card-to-bar swap);
//  3. the layout does not regrid when the fact-check flag arrives (remembered answer, neutral placeholder);
//  5. DD News waits briefly for a live video, so one iframe loads in the common case.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from './hookHarness.js';

const h = vi.hoisted(() => ({ channels: [], lists: [], lookup: null, channelsGate: null, videoCalls: [], fcArgs: null, fcView: null, offerHint: undefined }));

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/liveTvClient.js', () => {
  const never = () => new Promise(() => {});
  return {
    fetchLiveTvChannels: () => (h.channelsGate || Promise.resolve({ ok: true, channels: h.channels, categories: ['NEWS'], lists: h.lists })),
    fetchLiveTvVideos: (id) => { h.videoCalls.push(id); return h.lookup(id); },
    fetchLiveTvSchedule: never, fetchLiveTvArchive: never,
  };
});
vi.mock('./factcheck/useFactCheck.js', () => ({
  useFactCheck: (args) => { h.fcArgs = args; return { view: h.fcView, offerHint: h.offerHint, actions: { confirm() {}, choose() {} } }; },
}));
vi.mock('./liveTv/useYoutubePlayer.js', () => ({
  useYoutubePlayer: () => ({ iframeRef: { current: null }, requestMute() {}, getPositionS: () => 0, getPosition: () => null, seekS: () => true }),
}));
const { default: LiveTvPage } = await import('./LiveTvPage.jsx');
const { ChannelBar } = await import('./liveTv/ChannelBar.jsx');
const { ChannelCard } = await import('./liveTv/ChannelCard.jsx');
const { ChannelBarSkeleton } = await import('./liveTv/ChannelBarSkeleton.jsx');
const { resetPageBackStackForTests } = await import('./backStack.js');

const LISTS = [{ id: 'top-hi', name: 'Top · Hindi news', short: 'Hindi', kind: 'top' }];
const CURATED = 'abcdefghijk';
const LIVE = 'zzzzzzzzzzz';
const embed = (id) => `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=1&playsinline=1`;
const dd = (over = {}) => ({ id: 'dd-news', name: 'DD News', short: 'DD', category: 'NEWS', lists: ['top-hi'], status: 'recent', lang: 'Hindi', defaultVideoId: CURATED, embedUrl: embed(CURATED), ...over });
const answer = (over = {}) => ({ ok: true, dataOrigin: 'youtube-api', liveVideo: { videoId: LIVE }, recentVideos: [], ...over });

const flush = async () => { for (let i = 0; i < 14; i += 1) await Promise.resolve(); };
const render = () => harness.render(LiveTvPage, { open: true, onClose() {} });
const find = (out, pred) => [...elements(out)].find(pred);
const text = (node) => (node == null || typeof node === 'boolean' ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node === 'object' ? text(node.props?.children) : String(node));
const cls = (e) => String(e.props?.className || '');
const frames = (out) => [...elements(out)].filter((e) => e.type === 'iframe');
const container = (out) => find(out, (e) => cls(e).split(' ').includes('ltv-video-container'));
const barwrap = (out) => find(out, (e) => cls(e).split(' ').includes('ltv-barwrap'));
const grid = (out) => find(out, (e) => cls(e).split(' ').includes('ltv-grid'));
const linkbar = (out) => find(out, (e) => cls(e).split(' ').includes('ltv-linkbar'));
const panelcol = (out) => find(out, (e) => cls(e).split(' ').includes('ltv-panelcol'));

beforeEach(() => {
  harness.reset();
  Object.assign(h, { channels: [dd()], lists: LISTS, lookup: async () => answer(), channelsGate: null, videoCalls: [], fcArgs: null, fcView: null, offerHint: undefined });
  delete globalThis.window;
});
afterEach(() => { resetPageBackStackForTests(); delete globalThis.window; vi.useRealTimers(); });

describe('while the channels load', () => {
  beforeEach(() => { h.channelsGate = new Promise(() => {}); });

  it('draws a neutral loading skeleton in the video box, not the offline card', async () => {
    render(); await flush();
    const out = render();
    expect(text(out)).not.toContain('Stream Offline or Protected');
    expect(find(out, (e) => cls(e) === 'ltv-offline-card')).toBeUndefined();
    const box = container(out);
    const skeleton = find(box, (e) => e !== box && cls(e).includes('ltv-video-skeleton'));
    expect(skeleton).toBeDefined();
    expect(skeleton.props.role).toBe('status');
    expect(text(skeleton)).toContain('Loading channels');
    expect(frames(out)).toHaveLength(0);
  });

  it('stands the real bar, blanked, where the bar will be: no channel card, no live bar', async () => {
    render(); await flush();
    const out = render();
    const wrap = barwrap(out);
    expect(cls(wrap)).toContain('has-bar');
    expect(find(wrap, (e) => e.type === ChannelBarSkeleton)).toBeDefined();
    expect(find(out, (e) => e.type === ChannelCard)).toBeUndefined();
    expect(find(out, (e) => e.type === ChannelBar)).toBeUndefined();
  });
});

describe('the rows under the video while the channels load', () => {
  beforeEach(() => { h.channelsGate = new Promise(() => {}); });
  it('holds the real row\'s structure, blank: same classes, so the same size at every width', async () => {
    render(); await flush();
    const row = find(render(), (e) => cls(e).split(' ').includes('ltv-nowplaying'));
    expect(row.props['data-pending']).toBe('true');
    expect(find(row, (e) => cls(e).includes('ltv-np-tile'))).toBeDefined();
    expect(find(row, (e) => e.type === 'h3')).toBeDefined(); // the focus target stays
    expect(find(row, (e) => cls(e).includes('ltv-np-badges'))).toBeDefined();
    expect(find(row, (e) => cls(e).includes('ltv-np-line'))).toBeDefined();
    const controls = find(row, (e) => cls(e).includes('ltv-player-controls'));
    expect(controls.props['aria-hidden']).toBe('true');
    const buttons = [...elements(controls)].filter((e) => e.type === 'button');
    expect(buttons.map((b) => text(b))).toEqual(['Follow', 'Pause', 'Unmute', 'Fullscreen', 'Reload Feed']);
    expect(buttons.every((b) => b.props.disabled && b.props.tabIndex === -1 && cls(b).includes('ltv-action-btn'))).toBe(true);
    expect(find(row, (e) => cls(e).includes('skel'))).toBeUndefined(); // no stand-in shapes of its own
  });
  it('announces only one status: "Loading channels"', async () => {
    render(); await flush();
    const statuses = [...elements(render())].filter((e) => e.props?.role === 'status');
    expect(statuses.map((e) => text(e))).toEqual(['Loading channels']);
  });
  it('does not say there are no videos before a channel is known, even when the lookup has answered', async () => {
    h.lookup = async () => answer({ liveVideo: null, recentVideos: [] });
    render(); await flush(); render(); await flush();
    const out = render();
    expect(text(out)).not.toContain('No recent videos');
    expect(find(out, (e) => cls(e).includes('ltv-videos-skel'))).toBeDefined();
  });
});

describe('after the channels arrive', () => {
  it('the now-playing row is the real one: tile, title, badge, line and the action buttons', async () => {
    render(); await flush();
    const out = render();
    const row = find(out, (e) => cls(e).split(' ').includes('ltv-nowplaying'));
    expect(row.props['data-pending']).toBeUndefined();
    expect(find(row, (e) => cls(e).includes('ltv-np-tile'))).toBeDefined();
    expect(find(row, (e) => cls(e).includes('ltv-np-badges'))).toBeDefined();
    expect(find(row, (e) => cls(e).includes('ltv-np-line'))).toBeDefined();
    for (const label of ['Pause', 'Unmute', 'Fullscreen', 'Reload Feed']) expect(find(row, (e) => e.type === 'button' && text(e).trim() === label), label).toBeDefined();
    expect(find(row, (e) => cls(e).includes('ltv-np-line-skel'))).toBeUndefined();
  });
  it('swaps the placeholder for the bar, and the skeleton for the video', async () => {
    render(); await flush();
    const out = render();
    expect(find(out, (e) => e.type === ChannelBar)).toBeDefined();
    expect(find(out, (e) => cls(e).includes('ltv-barskel'))).toBeUndefined();
    expect(find(out, (e) => cls(e).includes('ltv-video-skeleton'))).toBeUndefined();
  });

  it('shows the older card only when loading is over and the server sent no lists', async () => {
    h.lists = [];
    render(); await flush();
    const out = render();
    expect(find(out, (e) => e.type === ChannelCard)).toBeDefined();
    expect(cls(barwrap(out))).not.toContain('has-bar');
  });
});

describe('the layout when the fact-check flag is not yet known', () => {
  const view = (over) => ({ flag: { available: false }, flagKnown: false, session: { status: 'idle' }, rechecks: {}, ...over });

  it('with no remembered answer: no paste bar and no panel column, a neutral placeholder holds the row', async () => {
    h.fcView = view(); h.offerHint = null;
    render(); await flush();
    const out = render();
    expect(find(out, (e) => e.type === 'form' && cls(e).includes('ltv-paste'))).toBeUndefined();
    expect(cls(grid(out))).not.toContain('has-panel');
    const bar = linkbar(out);
    expect(bar).toBeDefined();
    expect(cls(bar)).toContain('ltv-linkbar--pending');
  });

  it('a remembered "offered" draws the two-column layout at once, with the panel column reserved', async () => {
    h.fcView = view(); h.offerHint = true;
    render(); await flush();
    const out = render();
    expect(cls(grid(out))).toContain('has-panel');
    expect(panelcol(out)).toBeDefined();
    expect(linkbar(out)).toBeUndefined();
  });

  it('a remembered "not offered" draws the single column with the paste bar at once', async () => {
    h.fcView = view(); h.offerHint = false;
    render(); await flush();
    const out = render();
    expect(cls(grid(out))).not.toContain('has-panel');
    expect(find(out, (e) => e.type === 'form' && cls(e).includes('ltv-paste'))).toBeDefined();
    expect(cls(linkbar(out))).not.toContain('pending');
  });

  it('the real answer wins: a remembered "offered" is dropped when the flag says no', async () => {
    h.fcView = view({ flagKnown: true, flag: { available: false } }); h.offerHint = true;
    render(); await flush();
    const out = render();
    expect(cls(grid(out))).not.toContain('has-panel');
    expect(find(out, (e) => e.type === 'form' && cls(e).includes('ltv-paste'))).toBeDefined();
  });

  it('the real answer wins: a remembered "not offered" is dropped when the flag says yes', async () => {
    h.fcView = view({ flagKnown: true, flag: { available: true, creditsPerMinute: 5 } }); h.offerHint = false;
    render(); await flush();
    const out = render();
    expect(cls(grid(out))).toContain('has-panel');
    expect(linkbar(out)).toBeUndefined();
  });
});

describe('DD News waits briefly for its live video (one iframe in the common case)', () => {
  const LATER = (ms) => () => new Promise((resolve) => setTimeout(() => resolve(answer()), ms));

  it('mounts the live video once when the lookup answers live in time: the curated one never mounts', async () => {
    vi.useFakeTimers();
    h.lookup = LATER(1000);
    render(); await flush();
    let out = render();
    expect(frames(out)).toHaveLength(0);
    expect(text(container(out))).toContain('Connecting to DD News');
    vi.advanceTimersByTime(1000); await flush();
    out = render();
    const mounted = frames(out);
    expect(mounted).toHaveLength(1);
    expect(mounted[0].props.src).toContain(`/embed/${LIVE}?`);
    // and nothing mounted the curated video in between
    vi.advanceTimersByTime(5000); await flush();
    expect(frames(render())[0].props.src).toContain(`/embed/${LIVE}?`);
  });

  it('mounts the curated video after 2.5 s when the lookup is still out, and switches to live when it arrives later', async () => {
    vi.useFakeTimers();
    h.lookup = LATER(6000);
    render(); await flush();
    let out = render();
    expect(frames(out)).toHaveLength(0);
    vi.advanceTimersByTime(2400); await flush();
    expect(frames(render())).toHaveLength(0);
    vi.advanceTimersByTime(200); await flush();
    out = render();
    expect(frames(out)).toHaveLength(1);
    expect(frames(out)[0].props.src).toContain(`/embed/${CURATED}?`);
    vi.advanceTimersByTime(4000); await flush();
    out = render();
    expect(frames(out)[0].props.src).toContain(`/embed/${LIVE}?`);
  });

  it('does not wait when the channel is already marked live', async () => {
    vi.useFakeTimers();
    h.channels = [dd({ status: 'live' })];
    h.lookup = LATER(6000);
    render(); await flush();
    const out = render();
    expect(frames(out)).toHaveLength(1);
    expect(frames(out)[0].props.src).toContain(`/embed/${CURATED}?`);
  });

  it('mounts the curated video at once when the lookup says nothing is live', async () => {
    vi.useFakeTimers();
    h.lookup = async () => answer({ liveVideo: null });
    render(); await flush();
    const out = render();
    expect(frames(out)).toHaveLength(1);
    expect(frames(out)[0].props.src).toContain(`/embed/${CURATED}?`);
  });
});
