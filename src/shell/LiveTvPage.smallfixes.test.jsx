// Small Live TV page fixes: the archive "Watch on YouTube" address, the Follow button's accessible name, and the
// YouTube window of a YouTube-only channel (cleared on opening, and when the user closes the window).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from './hookHarness.js';

const h = vi.hoisted(() => ({ channels: [], archive: [], fcView: null, popup: null }));

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/liveTvClient.js', () => {
  const never = () => new Promise(() => {});
  return {
    fetchLiveTvChannels: async () => ({ ok: true, channels: h.channels, categories: ['NEWS'] }),
    fetchLiveTvVideos: never, fetchLiveTvSchedule: never,
    fetchLiveTvArchive: async () => ({ ok: true, items: h.archive }),
  };
});
vi.mock('./factcheck/useFactCheck.js', () => ({
  useFactCheck: () => ({ view: h.fcView, actions: { choose() {}, cancel() {}, confirm() {}, stop() {}, retry() {}, dismiss() {} } }),
}));
vi.mock('./factcheck/PastSessions.jsx', () => ({ PastSessions: () => null }));
vi.mock('./liveTv/useYoutubePlayer.js', () => ({
  useYoutubePlayer: () => ({ iframeRef: { current: null }, requestMute() {}, getPositionS: () => 0, getPosition: () => null, seekS: () => true }),
}));
const { default: LiveTvPage } = await import('./LiveTvPage.jsx');
const { ChannelCard } = await import('./liveTv/ChannelCard.jsx');

const CURATED = 'abcdefghijk';
const channels = () => [
  { id: 'dd-news', name: 'DD News', category: 'NEWS', status: 'recent', lang: 'Hindi', hasArchive: true, defaultVideoId: CURATED, embedUrl: `https://www.youtube-nocookie.com/embed/${CURATED}?autoplay=1&mute=1&playsinline=1`, channelUrl: 'https://www.youtube.com/@ddnews' },
  { id: 'zee-news', name: 'Zee News', category: 'NEWS', status: 'live', lang: 'Hindi', playsOnYouTubeOnly: true, liveVideoId: 'zzzzzzzzzz1', channelUrl: 'https://www.youtube.com/@ZeeNews' },
];
const idle = { status: 'idle', claims: [], transcript: [] };
const viewWith = (session = {}) => ({ flag: { available: true, creditsPerMinute: 5, userId: 'u1' }, flagKnown: true, supported: true, ready: true, session: { ...idle, ...session }, rechecks: {}, announcement: '' });

const flush = async () => { for (let i = 0; i < 14; i += 1) await Promise.resolve(); };
const render = (open = true) => harness.render(LiveTvPage, { open, onClose() {} });
const find = (out, pred) => [...elements(out)].find(pred);
const text = (node) => (node == null || typeof node === 'boolean' ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node === 'object' ? text(node.props?.children) : String(node));
const button = (out, label) => find(out, (e) => e.type === 'button' && text(e).includes(label));

async function mount() {
  render(); await flush(); render(); await flush();
  vi.advanceTimersByTime(2600); await flush();
  return render();
}
async function pickZee() {
  find(render(), (e) => e.type === ChannelCard).props.onSelectChannel({ id: 'zee-news' });
  render(); await flush();
  return render();
}

beforeEach(() => {
  harness.reset();
  vi.useFakeTimers();
  Object.assign(h, { channels: channels(), archive: [], fcView: null, popup: { closed: false, opener: 'x' } });
  vi.stubGlobal('window', { open: vi.fn(() => h.popup), dispatchEvent: () => true });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); harness.unmount(); });

describe('the archive "Watch on YouTube" link', () => {
  it('points at the watch page of the archived video (not the bare watch address)', async () => {
    h.archive = [{ id: 'a1', title: 'Evening bulletin', date: '2026-11-01', summary: 's', duration: '10:00', segment: 'News', videoUrl: 'https://www.youtube-nocookie.com/embed/AAAAAAAAAAA?autoplay=1&mute=1' }];
    await mount();
    find(render(), (e) => e.props?.id === 'ltv-tab-archive').props.onClick();
    button(render(), 'Play Segment').props.onClick();
    const frame = find(render(), (e) => e.type === 'iframe');
    frame.props.onError();
    const link = find(render(), (e) => e.type === 'a' && text(e).includes('Watch on YouTube'));
    expect(link.props.href).toBe('https://www.youtube.com/watch?v=AAAAAAAAAAA');
  });
});

describe('the Follow button', () => {
  it('has an accessible name that starts with its visible words', async () => {
    await mount();
    const follow = button(render(), 'Follow');
    expect(follow.props['aria-label']).toBe('Follow DD News');
    follow.props.onClick();
    const following = button(render(), 'Following');
    expect(following.props['aria-label']).toBe('Following DD News');
  });
});

describe('the YouTube window of a YouTube-only channel', () => {
  const opened = async () => {
    await mount();
    await pickZee();
    button(render(), 'Watch on YouTube and fact-check').props.onClick();
    return render();
  };

  it('goes back to the button when the user closes the window (looked at every second)', async () => {
    const out = await opened();
    expect(text(out)).toContain('is playing in its own window');
    h.popup.closed = true;
    vi.advanceTimersByTime(1100);
    const after = render();
    expect(text(after)).not.toContain('is playing in its own window');
    expect(button(after, 'Watch on YouTube and fact-check')).toBeDefined();
  });

  it('does not forget the window while a session is running on it, even when it looks closed', async () => {
    h.fcView = viewWith({ status: 'running' });
    await opened();
    h.popup.closed = true;
    vi.advanceTimersByTime(3000);
    expect(text(render())).toContain('is playing in its own window');
  });

  it('is forgotten when Live TV is opened again with no session running', async () => {
    await opened();
    render(false);
    const again = render(true);
    expect(text(again)).not.toContain('is playing in its own window');
    expect(button(again, 'Watch on YouTube and fact-check')).toBeDefined();
  });

  it('is kept when Live TV is opened again while a session is still running on it', async () => {
    h.fcView = viewWith({ status: 'running' });
    await opened();
    render(false);
    expect(text(render(true))).toContain('is playing in its own window');
  });
});
