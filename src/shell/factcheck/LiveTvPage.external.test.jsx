// F426: a channel that plays only on YouTube gets "Watch on YouTube and fact-check": a popup window opened in the
// click, the fact-check target in external mode, and the seek props for the panel. Page behaviour with real
// effects (hookHarness.js); the page's children are not rendered, the returned elements are read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from '../hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const seen = { args: [], seeks: [], view: null };
vi.mock('../../lib/liveTvClient.js', () => {
  const never = () => new Promise(() => {});
  const channels = [
    { id: 'dd-news', name: 'DD News', category: 'NEWS', status: 'live', lang: 'Hindi', embedUrl: 'https://www.youtube-nocookie.com/embed/abcdefghijk' },
    { id: 'zee-news', name: 'Zee News', category: 'NEWS', status: 'live', lang: 'Hindi', playsOnYouTubeOnly: true, liveVideoId: 'zzzzzzzzzz1', channelUrl: 'https://www.youtube.com/@ZeeNews' },
    { id: 'no-id', name: 'No Id News', category: 'NEWS', status: 'recent', lang: 'Hindi', playsOnYouTubeOnly: true, channelUrl: 'https://www.youtube.com/@NoId' },
  ];
  return { fetchLiveTvChannels: async () => ({ ok: true, channels, categories: ['NEWS'] }), fetchLiveTvSchedule: never, fetchLiveTvVideos: never, fetchLiveTvArchive: never };
});
vi.mock('./useFactCheck.js', () => ({
  useFactCheck: (args) => { seen.args.push(args); return { view: seen.view, actions: { choose() {}, cancel() {}, confirm() {}, stop() {}, retry() {}, dismiss() {} } }; },
}));
vi.mock('./PastSessions.jsx', () => ({ PastSessions: () => null }));
vi.mock('../liveTv/useYoutubePlayer.js', () => ({
  useYoutubePlayer: () => ({ iframeRef: { current: null }, requestMute() {}, getPositionS: () => 0, getPosition: () => null, seekS: (s) => { seen.seeks.push(s); return true; } }),
}));
const { default: LiveTvPage } = await import('../LiveTvPage.jsx');
const { ChannelCard } = await import('../liveTv/ChannelCard.jsx');
const { FactCheckPanel } = await import('./FactCheckPanel.jsx');

const session = { status: 'idle', sessionId: null, minutesBought: 0, creditsPerMinute: null, creditsHeld: null, secondsLeft: 0, transcript: [], claims: [], silentFor: 0, skippedPieces: 0, droppedTurns: 0, final: null, endReason: null, error: null };
const settle = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };
const find = (out, type) => [...elements(out)].find((e) => e.type === type);
const text = (node) => (Array.isArray(node) ? node.map(text).join('') : node && typeof node === 'object' ? text(node.props?.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '');
const buttons = (out, label) => [...elements(out)].filter((e) => e.type === 'button' && text(e).includes(label));
const last = () => seen.args.at(-1);
let open;
const render = () => harness.render(LiveTvPage, { open: true, onClose() {} });

async function pick(id) {
  let out = render();
  find(out, ChannelCard).props.onSelectChannel({ id });
  out = render();
  await settle();
  return render();
}

beforeEach(async () => {
  harness.reset(); seen.args = []; seen.seeks = [];
  seen.view = { flag: { available: true, creditsPerMinute: 500, userId: 'u1' }, supported: true, ready: true, session, announcement: '', balance: 10000 };
  open = vi.fn(() => ({ opener: 'x' }));
  vi.stubGlobal('window', { open, dispatchEvent: () => true }); // the event methods: an auth callback left over from another file may fire here
  render();
  await settle();
});
afterEach(() => { vi.unstubAllGlobals(); harness.unmount(); });

describe('the button', () => {
  it('is on a YouTube-only card with a known live id, and not on a channel that plays in the page', async () => {
    expect(buttons(render(), 'Watch on YouTube and fact-check')).toHaveLength(0);
    const out = await pick('zee-news');
    expect(buttons(out, 'Watch on YouTube and fact-check')).toHaveLength(1);
    expect(text(out)).toContain('Zee News plays only on YouTube');
  });

  it('is absent without a known id, and the plain link stays', async () => {
    const out = await pick('no-id');
    expect(text(out)).toContain('No Id News plays only on YouTube');
    expect(buttons(out, 'Watch on YouTube and fact-check')).toHaveLength(0);
    expect([...elements(out)].some((e) => e.type === 'a' && text(e).includes('Watch on YouTube'))).toBe(true);
  });
});

describe('a click', () => {
  it('opens the watch URL in a popup window and sets external mode, kind live, with the id', async () => {
    let out = await pick('zee-news');
    expect(last().target).toBeNull();
    buttons(out, 'Watch on YouTube and fact-check')[0].props.onClick();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('https://www.youtube.com/watch?v=zzzzzzzzzz1', 'niyantran-yt', 'popup,width=960,height=600,left=0,top=0');
    out = render();
    expect(last().target).toBe('zee-news|live|zzzzzzzzzz1');
    expect(last().start).toMatchObject({ videoId: 'zzzzzzzzzz1', videoKind: 'live', external: true });
    expect(find(out, FactCheckPanel).props.playable).toBe(true);
    expect(text(out)).toContain("Zee News is playing in its own window. Start the fact-check and, in the browser's prompt, choose that YouTube tab with 'Also share tab audio' on.");
  });

  it('cuts the popup off from this page', async () => {
    const popup = { opener: 'page' };
    open.mockReturnValue(popup);
    buttons(await pick('zee-news'), 'Watch on YouTube and fact-check')[0].props.onClick();
    expect(popup.opener).toBeNull();
  });

  it('says so when the browser blocked the window, keeps the plain link, and sets nothing', async () => {
    open.mockReturnValue(null);
    buttons(await pick('zee-news'), 'Watch on YouTube and fact-check')[0].props.onClick();
    const out = render();
    expect(text(out)).toContain('Your browser blocked the window');
    expect([...elements(out)].some((e) => e.type === 'a' && text(e).includes('Watch on YouTube'))).toBe(true);
    expect(last().start.external).toBe(false);
    expect(last().target).toBeNull();
  });

  it('changing channel clears external mode, and it is not back when the channel is picked again', async () => {
    buttons(await pick('zee-news'), 'Watch on YouTube and fact-check')[0].props.onClick();
    render();
    expect(last().start.external).toBe(true);
    await pick('dd-news');
    expect(last().start.external).toBe(false);
    const out = await pick('zee-news');
    expect(last().start.external).toBe(false);
    expect(buttons(out, 'Watch on YouTube and fact-check')).toHaveLength(1);
  });
});

describe('the seek props', () => {
  it('canSeek is false for a live channel playing in the page, for the YouTube window, and true only for a recorded video', async () => {
    let out = render();
    expect(find(out, FactCheckPanel).props.canSeek).toBe(false);
    buttons(await pick('zee-news'), 'Watch on YouTube and fact-check')[0].props.onClick();
    out = render();
    expect(find(out, FactCheckPanel).props.canSeek).toBe(false);
    expect(last().getPosition()).toBeNull();
    expect(last().seek(5)).toBe(false);
  });

  it('onSeekTo moves the page player', () => {
    find(render(), FactCheckPanel).props.onSeekTo(42);
    expect(seen.seeks).toEqual([42]);
  });
});
