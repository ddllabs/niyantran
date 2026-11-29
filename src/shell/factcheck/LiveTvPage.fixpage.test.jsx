// F426/F427 review fixes on the page: seeking follows the session's own video, the YouTube window's words and
// button follow what the user did, and leaving the channel (Return to Live Feed, Back) ends external mode.
// Page behaviour with real effects (hookHarness.js); the page's children are not rendered, the returned elements are read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from '../hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const seen = { args: [], view: null, player: null };
vi.mock('../../lib/liveTvClient.js', () => {
  const never = () => new Promise(() => {});
  const channels = [
    { id: 'dd-news', name: 'DD News', category: 'NEWS', status: 'live', lang: 'Hindi', hasArchive: true, embedUrl: 'https://www.youtube-nocookie.com/embed/abcdefghijk' },
    { id: 'zee-news', name: 'Zee News', category: 'NEWS', status: 'live', lang: 'Hindi', hasArchive: true, playsOnYouTubeOnly: true, liveVideoId: 'zzzzzzzzzz1', channelUrl: 'https://www.youtube.com/@ZeeNews' },
  ];
  return {
    fetchLiveTvChannels: async () => ({ ok: true, channels, categories: ['NEWS'] }),
    fetchLiveTvArchive: async () => ({ ok: true, items: [{ id: 'arch1', title: 'Evening bulletin', date: '2026-11-01', summary: 's', tags: [] }] }),
    fetchLiveTvSchedule: never, fetchLiveTvVideos: never,
  };
});
vi.mock('./useFactCheck.js', () => ({
  useFactCheck: (args) => { seen.args.push(args); return { view: seen.view, actions: { choose() {}, cancel() {}, confirm() {}, stop() {}, retry() {}, dismiss() {} } }; },
}));
vi.mock('./PastSessions.jsx', () => ({ PastSessions: () => null }));
vi.mock('../liveTv/useYoutubePlayer.js', () => ({
  useYoutubePlayer: (_a, opts) => {
    seen.player = opts;
    return { iframeRef: { current: null }, requestMute() {}, getPositionS: () => 0, getPosition: () => null, seekS: () => true };
  },
}));
const { default: LiveTvPage } = await import('../LiveTvPage.jsx');
const { ChannelCard } = await import('../liveTv/ChannelCard.jsx');
const { FactCheckPanel } = await import('./FactCheckPanel.jsx');

const A = 'dQw4w9WgXcQ';
const B = 'abcdefghijk';
const idle = { status: 'idle', sessionId: null, videoId: null, transcript: [], claims: [], error: null };
const settle = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
const find = (out, pred) => [...elements(out)].find(pred);
const text = (node) => (Array.isArray(node) ? node.map(text).join('') : node && typeof node === 'object' ? text(node.props?.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '');
const buttons = (out, label) => [...elements(out)].filter((e) => e.type === 'button' && text(e).includes(label));
const render = () => harness.render(LiveTvPage, { open: true, onClose() {} });
const panel = () => find(render(), (e) => e.type === FactCheckPanel).props;
const last = () => seen.args.at(-1);
const setSession = (over) => { seen.view = { ...seen.view, session: { ...idle, ...over } }; };
let open;

async function pick(id) {
  find(render(), (e) => e.type === ChannelCard).props.onSelectChannel({ id });
  render();
  await settle();
  return render();
}
function paste(value) {
  find(render(), (e) => e.type === 'input' && e.props.id === 'ltv-paste-input').props.onChange({ target: { value } });
  find(render(), (e) => e.type === 'form' && /ltv-paste/.test(e.props.className || '')).props.onSubmit({ preventDefault() {} });
  return render();
}
const openWindow = async () => buttons(await pick('zee-news'), 'Watch on YouTube and fact-check')[0].props.onClick();

beforeEach(async () => {
  harness.reset(); seen.args = []; seen.player = null;
  seen.view = { flag: { available: true, creditsPerMinute: 500, userId: 'u1' }, supported: true, ready: true, session: idle, announcement: '', balance: 10000 };
  open = vi.fn(() => ({ opener: 'x', closed: false }));
  vi.stubGlobal('window', { open, dispatchEvent: () => true }); // the event methods: an auth callback left over from another file may fire here
  render();
  await settle();
});
afterEach(() => { vi.unstubAllGlobals(); harness.unmount(); });

describe('canSeek follows the session, not only the video on screen', () => {
  it('is true for a recorded video in the page with its own session, false with no session', async () => {
    paste(A);
    seen.player.onInfo({ title: 'Debate', durationS: 300, isLive: false });
    expect(panel().canSeek).toBe(false); // no session yet
    setSession({ status: 'running', videoId: A });
    expect(panel().canSeek).toBe(true);
  });

  it('turns false when another video is played while the ended session of the first is still shown', async () => {
    paste(A);
    seen.player.onInfo({ title: 'Debate', durationS: 300, isLive: false });
    setSession({ status: 'ended', videoId: A });
    expect(panel().canSeek).toBe(true);
    paste(B);
    seen.player.onInfo({ title: 'Other', durationS: 200, isLive: false });
    expect(panel().canSeek).toBe(false);
  });
});

describe('the YouTube window words', () => {
  it('tells the panel it is external and never muted (the page player is not the one heard)', async () => {
    expect(panel().external).toBe(false);
    await openWindow();
    const p = panel();
    expect(p.external).toBe(true);
    expect(p.isMuted).toBe(false);
  });

  it('offers the button again once the session is over, and says nothing about a window still playing', async () => {
    await openWindow();
    let out = render();
    expect(text(out)).toContain('is playing in its own window');
    expect(buttons(out, 'Open the YouTube window again')).toHaveLength(1);
    setSession({ status: 'running', videoId: 'zzzzzzzzzz1' });
    out = render();
    expect(buttons(out, 'Open the YouTube window again')).toHaveLength(0);
    expect(buttons(out, 'Watch on YouTube and fact-check')).toHaveLength(0);
    setSession({ status: 'ended', videoId: 'zzzzzzzzzz1' });
    out = render();
    expect(buttons(out, 'Open the YouTube window again')).toHaveLength(1);
    expect(text(out)).not.toContain('is playing in its own window');
    buttons(out, 'Open the YouTube window again')[0].props.onClick();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('a window already closed when window.open returns counts as blocked', async () => {
    open.mockReturnValue({ opener: 'x', closed: true });
    await openWindow();
    expect(text(render())).toContain('Your browser blocked the window');
    expect(last().start.external).toBe(false);
  });
});

describe('leaving the channel ends external mode', () => {
  it('Return to Live Feed after an archive broadcast does not bring the window back', async () => {
    await openWindow();
    render();
    expect(last().start.external).toBe(true);
    // the archive tab, then one broadcast
    find(render(), (e) => e.props?.role === 'tab' && text(e).includes('Archive')).props.onClick();
    buttons(render(), 'Play Segment')[0].props.onClick();
    render();
    expect(last().start.external).toBe(false);
    buttons(render(), 'Return to Live Feed')[0].props.onClick();
    const out = render();
    expect(last().start.external).toBe(false);
    expect(buttons(out, 'Watch on YouTube and fact-check')).toHaveLength(1);
    expect(text(out)).not.toContain('is playing in its own window');
  });

  it('Back to channels from a pasted video does not bring it back', async () => {
    await openWindow();
    paste(A);
    buttons(render(), 'Back to channels')[0].props.onClick();
    const out = render();
    expect(last().start.external).toBe(false);
    expect(text(out)).not.toContain('is playing in its own window');
  });
});
