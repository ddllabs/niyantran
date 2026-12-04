// F425: Sansad TV plays from the official NIC stream in a <video>; channels that play only on YouTube show a card.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from './hookHarness.js';

const h = vi.hoisted(() => ({
  channels: [], videoCalls: [], channelReads: 0, fcArgs: null, fcView: null, fcTabSharing: undefined,
  hlsActive: null, hlsOpts: null, ytOpts: null,
  hlsPlayer: null, ytMute: null, autoRetry: null,
}));

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/liveTvClient.js', () => {
  const never = () => new Promise(() => {});
  return {
    fetchLiveTvChannels: async () => { h.channelReads += 1; return { ok: true, channels: h.channels, categories: ['NEWS'] }; },
    fetchLiveTvVideos: (id) => { h.videoCalls.push(id); return Promise.resolve({ ok: true, dataOrigin: 'youtube-api', status: 'recent', liveVideo: null, recentVideos: [] }); },
    fetchLiveTvSchedule: never, fetchLiveTvArchive: never,
  };
});
vi.mock('./factcheck/useFactCheck.js', () => ({
  useFactCheck: (args) => { h.fcArgs = args; return { view: h.fcView, actions: {}, ...(h.fcTabSharing === undefined ? {} : { tabSharing: h.fcTabSharing }) }; },
}));
vi.mock('./liveTv/useYoutubePlayer.js', () => ({
  useYoutubePlayer: (active, opts) => { h.ytOpts = opts; return { iframeRef: { current: null }, requestMute: h.ytMute, seekS: () => false, getPositionS: () => null, getPosition: () => null }; },
}));
vi.mock('./liveTv/useHlsPlayer.js', () => ({
  useHlsPlayer: (active, opts) => { h.hlsActive = active; h.hlsOpts = opts; return h.hlsPlayer; },
  useHlsAutoRetry: (down, retry) => { h.autoRetry = { down, retry }; },
}));
const { default: LiveTvPage } = await import('./LiveTvPage.jsx');
const { ChannelCard } = await import('./liveTv/ChannelCard.jsx');
const { HlsControls } = await import('./liveTv/HlsControls.jsx');
const { channelSubline } = await import('./liveTv/channelView.js');

const CURATED = 'abcdefghijk';
const embed = (id) => `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=1&playsinline=1`;
const hlsChannel = (over = {}) => ({
  id: 'sansad-tv', name: 'Sansad TV 1 · Lok Sabha', category: 'POLITICS', lang: 'Hindi', status: 'live',
  source: 'hls', hlsUrl: 'https://playhls.media.nic.in/hls/live/lstv/lstv.m3u8', streamId: 'nic-lstv',
  sourceCredit: 'Sansad TV via NIC webcast', sourceUrl: 'https://webcast.gov.in/', channelUrl: 'https://www.youtube.com/@sansadtv', ...over,
});
const ytChannel = (over = {}) => ({ id: 'dd-news', name: 'DD News', category: 'NEWS', status: 'recent', lang: 'Hindi', defaultVideoId: CURATED, embedUrl: embed(CURATED), ...over });

const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const render = () => harness.render(LiveTvPage, { open: true, onClose() {} });
const all = (out) => [...elements(out)];
const byType = (out, type) => all(out).find((e) => e.type === type);
const textOf = (n) => (Array.isArray(n) ? n.map(textOf).join('') : n && typeof n === 'object' ? textOf(n.props?.children) : typeof n === 'string' || typeof n === 'number' ? String(n) : '');
const button = (out, label) => all(out).find((e) => e.type === 'button' && (e.props.title === label || textOf(e) === label));
const link = (out, label) => all(out).find((e) => e.type === 'a' && textOf(e).includes(label));
const card = (out) => all(out).find((e) => e.type === ChannelCard);
async function open(channels, first) {
  h.channels = channels;
  render();
  await flush();
  const out = render();
  if (first) { card(out).props.onSelectChannel(channels.find((c) => c.id === first)); return render(); }
  return out;
}

beforeEach(() => {
  harness.reset();
  delete globalThis.window;
  h.videoCalls = []; h.channelReads = 0; h.fcView = null; h.fcTabSharing = undefined; h.fcArgs = null; h.hlsActive = null; h.hlsOpts = null; h.ytOpts = null;
  h.ytMute = vi.fn();
  h.hlsPlayer = { mediaRef: { current: null }, requestMute: vi.fn(), seekS: () => false, getPositionS: () => 7, getPosition: () => ({ positionS: 7, playerState: 1 }) };
});
afterEach(() => { vi.restoreAllMocks(); });

describe('an HLS channel (Sansad TV)', () => {
  it('gives the <video> and its overlay bar different keys (siblings with one key make React keep the wrong element)', async () => {
    const out = await open([hlsChannel()]);
    const video = byType(out, 'video');
    const bar = all(out).find((e) => e.props?.player === h.hlsPlayer && e.props?.containerRef);
    expect(video).toBeTruthy();
    expect(bar).toBeTruthy();
    expect(bar.key).not.toBe(video.key);
  });

  it('renders a <video>, no iframe, and makes no YouTube lookup for it', async () => {
    const out = await open([hlsChannel()]);
    expect(byType(out, 'video')).toBeTruthy();
    expect(byType(out, 'iframe')).toBeUndefined();
    expect(byType(out, 'video').props.muted).toBe(true);
    expect(byType(out, 'video').props.playsInline).toBe(true);
    expect(h.videoCalls).not.toContain('sansad-tv');
    expect(h.hlsActive).toBe(true);
    expect(h.hlsOpts.src).toBe('https://playhls.media.nic.in/hls/live/lstv/lstv.m3u8');
  });

  it('fact-checks as a live session on the stream id; nothing to re-analyse', async () => {
    await open([hlsChannel()]);
    expect(h.fcArgs.target).toBe('sansad-tv|live|nic-lstv');
    expect(h.fcArgs.start.videoId).toBe('nic-lstv');
    expect(h.fcArgs.start.videoKind).toBe('live');
    expect(h.fcArgs.getPosition()).toBeNull();
    expect(h.fcArgs.seek(30)).toBe(false);
  });

  it('F491: hands fact-check the <video>\'s ref while the stream is up; no crossOrigin where tab sharing works', async () => {
    const out = await open([hlsChannel()]);
    expect(h.fcArgs.mediaRef).toBe(h.hlsPlayer.mediaRef);
    expect(byType(out, 'video').props.crossOrigin).toBeUndefined();
  });
  it('F554: hands fact-check the stream player\'s audio fragment tap while the stream is up', async () => {
    const tap = { id: 1 };
    h.hlsPlayer.getAudioTap = () => tap;
    await open([hlsChannel()]);
    expect(h.fcArgs.audioTap()).toBe(tap);
  });
  // F493: the element route is possible exactly where tab sharing is not supported; no switch is involved.
  it('F493: the <video> asks for CORS where tab sharing is not supported', async () => {
    h.fcTabSharing = false;
    const out = await open([hlsChannel()]);
    expect(byType(out, 'video').props.crossOrigin).toBe('anonymous');
  });
  it('F493: desktop Chromium (tab sharing) keeps the <video> as it was', async () => {
    h.fcTabSharing = true;
    h.fcView = { flag: { available: true }, session: { status: 'idle' }, mediaDiag: { path: 'x' } };
    const out = await open([hlsChannel()]);
    expect(byType(out, 'video').props.crossOrigin).toBeUndefined();
  });
  it('F491: no <video> ref for fact-check when the stream has no address', async () => {
    await open([hlsChannel({ hlsUrl: undefined })]);
    expect(h.fcArgs.mediaRef).toBeNull();
  });

  it('Mute and Unmute drive the video, not the YouTube player', async () => {
    let out = await open([hlsChannel()]);
    byType(out, HlsControls).props.onToggleMute();
    out = render();
    expect(h.hlsPlayer.requestMute).toHaveBeenCalledWith(false);
    expect(h.ytMute).not.toHaveBeenCalled();
    // the player reports the change (also what the native controls would do)
    h.hlsOpts.onMutedChange(false);
    out = render();
    expect(byType(out, HlsControls).props.muted).toBe(false);
    expect(byType(out, 'video').props.muted).toBe(false);
  });

  it('has no Pause, Play, Mute or Fullscreen page buttons: the controls are over the video (HlsControls), Reload Feed stays', async () => {
    const out = await open([hlsChannel()]);
    for (const l of ['Pause Playback', 'Play Stream', 'Unmute Player', 'Mute Player', 'Fullscreen']) expect(button(out, l)).toBeUndefined();
    expect(button(out, 'Reload Live Feed')).toBeTruthy();
    const bar = byType(out, HlsControls);
    expect(bar).toBeTruthy();
    expect(bar.props.player).toBe(h.hlsPlayer);
    expect(bar.props.muted).toBe(true);
    // it is a child of the video container (what goes fullscreen), after the video
    const container = all(out).find((e) => e.props?.className === 'ltv-video-container');
    expect(all(container).includes(bar)).toBe(true);
  });

  it('the bar mutes and unmutes through the page (video, state and the next mount stay in step)', async () => {
    let out = await open([hlsChannel()]);
    byType(out, HlsControls).props.onToggleMute();
    expect(h.hlsPlayer.requestMute).toHaveBeenCalledWith(false);
    out = render();
    expect(byType(out, HlsControls).props.muted).toBe(false);
    expect(byType(out, 'video').props.muted).toBe(false);
  });

  it('pausing is the video\'s own pause: the <video> stays mounted, the stream stays attached, no "Playback Paused" card', async () => {
    const out = await open([hlsChannel()]);
    // nothing on the page can set the page into the old paused state any more
    expect(byType(out, 'video')).toBeTruthy();
    expect(h.hlsActive).toBe(true);
    expect(textOf(out)).not.toContain('Playback Paused');
    expect(byType(out, 'video').props.tabIndex).toBe(0); // so the player shortcuts can be reached from the picture
  });

  it('an HLS channel ignores a pause left over from a YouTube channel: it plays, with its bar', async () => {
    let out = await open([ytChannel(), hlsChannel()], 'dd-news');
    button(out, 'Pause Playback').props.onClick();
    out = render();
    card(out).props.onSelectChannel(h.channels.find((c) => c.id === 'sansad-tv'));
    out = render();
    expect(byType(out, 'video')).toBeTruthy();
    expect(byType(out, HlsControls)).toBeTruthy();
    expect(h.hlsActive).toBe(true);
    expect(textOf(out)).not.toContain('Playback Paused');
  });

  it('a YouTube channel keeps its page buttons and gets no bar', async () => {
    const out = await open([ytChannel()], 'dd-news');
    for (const l of ['Pause Playback', 'Unmute Player', 'Fullscreen']) expect(button(out, l)).toBeTruthy();
    expect(byType(out, HlsControls)).toBeUndefined();
  });

  it('no bar over the stream-down card; the card is retried every 30 s while shown (useHlsAutoRetry is given reloadHls)', async () => {
    let out = await open([hlsChannel()]);
    expect(h.autoRetry.down).toBe(false);
    h.hlsOpts.onError('hls-fatal');
    out = render();
    expect(byType(out, HlsControls)).toBeUndefined();
    expect(h.autoRetry.down).toBe(true);
    const reads = h.channelReads;
    h.autoRetry.retry();
    out = render();
    expect(byType(out, 'video')).toBeTruthy();
    expect(h.autoRetry.down).toBe(false);
    await flush();
    expect(h.channelReads).toBeGreaterThan(reads); // the list is read again, as Try again does
  });

  it('shows the source credit with a link to the source, opening in a new tab', async () => {
    const out = await open([hlsChannel()]);
    const a = link(out, 'Sansad TV via NIC webcast');
    expect(a.props.href).toBe('https://webcast.gov.in/');
    expect(a.props.target).toBe('_blank');
    expect(a.props.rel).toContain('noopener');
    expect(textOf(all(out).find((e) => e.props?.className === 'ltv-np-credit'))).toBe('Source: Sansad TV via NIC webcast');
  });

  it('a channel the server lists as offline still tries the stream: a video, an attached player, a quiet OFFLINE badge until it plays', async () => {
    let out = await open([hlsChannel({ status: 'offline' })]);
    expect(byType(out, 'video')).toBeTruthy();
    expect(h.hlsActive).toBe(true);
    expect(textOf(out)).not.toContain("isn't streaming right now");
    const badge = () => all(out).find((e) => e.props?.className === 'ltv-offline-badge');
    expect(badge()).toBeTruthy();
    h.hlsOpts.onPlaying(); // the stream played after all
    out = render();
    expect(badge()).toBeUndefined();
    expect(byType(out, 'video')).toBeTruthy();
  });

  it('after a player failure on a channel listed offline, the card says it is not streaming, and Try again attaches again even though the list still says offline', async () => {
    let out = await open([hlsChannel({ status: 'offline' })]);
    h.hlsOpts.onError('hls-fatal');
    out = render();
    expect(textOf(out)).toContain("Sansad TV 1 · Lok Sabha isn't streaming right now");
    expect(link(out, 'Watch on YouTube').props.href).toBe('https://www.youtube.com/@sansadtv');
    expect(byType(out, 'video')).toBeUndefined();
    expect(h.hlsActive).toBe(false);
    button(out, 'Try again').props.onClick();
    await flush();
    out = render();
    expect(byType(out, 'video')).toBeTruthy();
    expect(h.hlsActive).toBe(true);
  });

  it('a channel with no stream address shows the offline card and attaches nothing', async () => {
    const out = await open([hlsChannel({ hlsUrl: undefined })]);
    expect(textOf(out)).toContain("isn't streaming right now");
    expect(byType(out, 'video')).toBeUndefined();
    expect(h.hlsActive).toBe(false);
  });

  it('the stream is attached only while Live TV is open: closing detaches it, reopening attaches it with the <video>\'s key', async () => {
    let out = await open([hlsChannel()]);
    expect(h.hlsActive).toBe(true);
    const key = h.hlsOpts.mountKey;
    expect(key).toBe(byType(out, 'video').key);
    out = harness.render(LiveTvPage, { open: false, onClose() {} });
    expect(out).toBeNull();
    expect(h.hlsActive).toBe(false);
    out = render();
    expect(h.hlsActive).toBe(true);
    expect(byType(out, 'video')).toBeTruthy();
  });

  it('Reload Feed changes the key the player attaches under, with the <video>\'s key', async () => {
    let out = await open([hlsChannel()]);
    const before = h.hlsOpts.mountKey;
    button(out, 'Reload Live Feed').props.onClick();
    await flush();
    out = render();
    expect(h.hlsOpts.mountKey).not.toBe(before);
    expect(h.hlsOpts.mountKey).toBe(byType(out, 'video').key);
  });

  it('a stream failure during a running fact-check shows the "stopped playing" notice; a healthy stream does not', async () => {
    let out = await open([hlsChannel()]);
    h.fcView = { session: { status: 'running' } }; // the session starts on the stream that is playing
    out = render();
    expect(textOf(out)).not.toContain('This video stopped playing here');
    h.hlsOpts.onError('hls-fatal');
    out = render();
    expect(textOf(out)).toContain('This video stopped playing here. End the fact-check to get unused minutes back.');
  });

  it('the stopped-playing notice is not shown for a failed stream when no session is running', async () => {
    await open([hlsChannel()]);
    h.hlsOpts.onError('hls-fatal');
    expect(textOf(render())).not.toContain('This video stopped playing here');
  });

  it('a fatal player error shows "The stream isn\'t answering"; Reload Feed tries again and reads the list again', async () => {
    let out = await open([hlsChannel()]);
    const reads = h.channelReads;
    h.hlsOpts.onError('hls-fatal');
    out = render();
    expect(textOf(out)).toContain("The stream isn't answering");
    expect(link(out, 'Watch on YouTube').props.href).toBe('https://www.youtube.com/@sansadtv');
    expect(byType(out, 'video')).toBeUndefined();
    button(out, 'Reload Live Feed').props.onClick();
    await flush();
    out = render();
    expect(byType(out, 'video')).toBeTruthy();
    expect(h.channelReads).toBe(reads + 1);
  });

  it('a pasted link while an HLS channel is selected plays as YouTube: iframe, no video, the stream is detached', async () => {
    let out = await open([hlsChannel()]);
    all(out).find((e) => e.props?.id === 'ltv-paste-input').props.onChange({ target: { value: 'https://youtu.be/abcdefghijk' } });
    out = render();
    all(out).find((e) => e.type === 'form').props.onSubmit({ preventDefault() {} });
    out = render();
    expect(byType(out, 'iframe').props.src).toContain('/embed/abcdefghijk');
    expect(byType(out, 'video')).toBeUndefined();
    expect(h.hlsActive).toBe(false);
    expect(h.fcArgs.start.videoId).toBe('abcdefghijk');
  });
});

describe('channels that play only on YouTube', () => {
  const only = (over = {}) => ytChannel({ id: 'wion', name: 'WION', playsOnYouTubeOnly: true, channelUrl: 'https://www.youtube.com/@WION', ...over });

  it('mounts no iframe and shows the card with the channel link and no fact-check target', async () => {
    const out = await open([only()]);
    expect(byType(out, 'iframe')).toBeUndefined();
    expect(byType(out, 'video')).toBeUndefined();
    expect(textOf(out)).toContain('WION plays only on YouTube');
    expect(link(out, 'Watch on YouTube').props.href).toBe('https://www.youtube.com/@WION');
    expect(h.fcArgs.target).toBeNull();
    expect(button(out, 'Pause Playback')).toBeUndefined();
  });

  it('points at the live video when the page knows it', async () => {
    const out = await open([only({ liveVideoId: 'zzzzzzzzzzz' })]);
    expect(link(out, 'Watch on YouTube').props.href).toBe('https://www.youtube.com/watch?v=zzzzzzzzzzz');
  });

  it('is marked "On YouTube" in the list instead of LIVE, even when the server says live', async () => {
    const out = await open([only({ status: 'live' }), ytChannel({ id: 'dd', name: 'DD', status: 'live' })]);
    const visible = card(out).props.visible;
    expect(channelSubline(visible.find((c) => c.id === 'wion'))).toBe('On YouTube · Hindi');
    expect(channelSubline(visible.find((c) => c.id === 'dd'))).toContain('LIVE');
  });
});

describe('a runtime refusal', () => {
  it('marks the channel "On YouTube" in the list for the rest of the page, even after Reload', async () => {
    let out = await open([ytChannel({ status: 'live' }), ytChannel({ id: 'other', name: 'Other', status: 'live' })]);
    expect(byType(out, 'iframe')).toBeTruthy();
    expect(channelSubline(card(out).props.visible.find((c) => c.id === 'dd-news'))).not.toContain('On YouTube');
    h.ytOpts.onError(150);
    out = render();
    const visible = card(out).props.visible;
    expect(channelSubline(visible.find((c) => c.id === 'dd-news'))).toContain('On YouTube');
    expect(channelSubline(visible.find((c) => c.id === 'other'))).toContain('LIVE');
    button(out, 'Reload Live Feed').props.onClick();
    out = render();
    expect(channelSubline(card(out).props.visible.find((c) => c.id === 'dd-news'))).toContain('On YouTube');
  });
});

describe('the YouTube path is unchanged', () => {
  it('an ordinary channel renders the iframe, asks for its lookup, and fact-checks on the embed id', async () => {
    const out = await open([ytChannel()]);
    expect(byType(out, 'iframe').props.src).toContain(`/embed/${CURATED}`);
    expect(byType(out, 'video')).toBeUndefined();
    expect(h.videoCalls).toContain('dd-news');
    expect(h.hlsActive).toBe(false);
    expect(h.fcArgs.target).toBe(`dd-news|live|${CURATED}`);
    expect(h.fcArgs.mediaRef).toBeNull(); // F491: no element to read
    expect(link(out, 'Source:')).toBeUndefined();
  });
});
