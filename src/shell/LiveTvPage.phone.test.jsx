// F500 T2: the phone layout's markup. The page renders the same elements at every width; what differs is which of
// them CSS shows (liveTv/phoneControls.layout.test.js reads the stylesheet). Two things are decided in script, from
// the 768px query: where the paste field lives, and which lower tab opens first. Real page, hook harness.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from './hookHarness.js';

const h = vi.hoisted(() => ({
  channels: [], lists: [], videos: [], channelReads: 0, fcView: null, ytMute: null, hlsPlayer: null, ro: null, observed: [],
}));

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/liveTvClient.js', () => {
  const never = () => new Promise(() => {});
  return {
    fetchLiveTvChannels: async () => { h.channelReads += 1; return { ok: true, channels: h.channels, lists: h.lists, categories: ['NEWS'] }; },
    fetchLiveTvVideos: () => Promise.resolve({ ok: true, dataOrigin: 'youtube-api', status: 'recent', liveVideo: null, recentVideos: h.videos }),
    fetchLiveTvSchedule: never, fetchLiveTvArchive: never,
  };
});
vi.mock('./factcheck/useFactCheck.js', () => ({
  useFactCheck: () => ({ view: h.fcView, actions: { confirm() {}, choose() {} } }),
}));
vi.mock('./liveTv/useYoutubePlayer.js', () => ({
  useYoutubePlayer: () => ({ iframeRef: { current: null }, requestMute: h.ytMute, seekS: () => false, getPositionS: () => null, getPosition: () => null }),
}));
vi.mock('./liveTv/useHlsPlayer.js', () => ({
  useHlsPlayer: () => h.hlsPlayer,
  useHlsAutoRetry: () => {},
}));
const { default: LiveTvPage } = await import('./LiveTvPage.jsx');
const { ChannelBar } = await import('./liveTv/ChannelBar.jsx');
const { HlsControls } = await import('./liveTv/HlsControls.jsx');
const { FactCheckPanel } = await import('./factcheck/FactCheckPanel.jsx');

const CURATED = 'abcdefghijk';
const embed = (id) => `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=1&playsinline=1`;
const ytChannel = (over = {}) => ({ id: 'dd-news', name: 'DD News', category: 'NEWS', status: 'recent', lang: 'Hindi', lists: ['top-hi'], deskId: 'national', defaultVideoId: CURATED, embedUrl: embed(CURATED), ...over });
const hlsChannel = (over = {}) => ({
  id: 'sansad-tv', name: 'Sansad TV 1', category: 'POLITICS', lang: 'Hindi', status: 'live', lists: ['top-hi'], source: 'hls',
  hlsUrl: 'https://playhls.media.nic.in/hls/live/lstv/lstv.m3u8', streamId: 'nic-lstv', ...over,
});
const LISTS = [{ id: 'top-hi', name: 'Top · Hindi news', short: 'Hindi', kind: 'top' }];
const idle = { flag: { available: true }, rechecks: {}, session: { status: 'idle', claims: [], transcript: [] } };
const running = { flag: { available: true }, rechecks: {}, session: { status: 'running', claims: [], transcript: [], silentFor: 0 } };

const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const render = () => harness.render(LiveTvPage, { open: true, onClose() {} });
const all = (out) => [...elements(out)];
const find = (out, pred) => all(out).find(pred);
const cls = (e) => e.props?.className || '';
const hasClass = (e, name) => cls(e).split(/\s+/).includes(name);
const byClass = (out, name) => find(out, (e) => hasClass(e, name));
const textOf = (n) => (Array.isArray(n) ? n.map(textOf).join('') : n && typeof n === 'object' ? textOf(n.props?.children) : typeof n === 'string' || typeof n === 'number' ? String(n) : '');
const within = (root, pred) => [...elements(root)].filter(pred);
const buttonsIn = (root) => within(root, (e) => e.type === 'button');
const stage = (out) => byClass(out, 'ltv-player-stage');
const ytbar = (out) => byClass(out, 'ltv-ytbar');
async function open(channels, { phone = false, view = idle, videos = [], lists = LISTS } = {}) {
  if (phone) globalThis.window = { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }), location: { origin: 'https://example.test' } };
  else delete globalThis.window;
  h.channels = channels; h.fcView = view; h.videos = videos; h.lists = lists;
  render(); await flush(); render(); await flush();
  return render();
}

beforeEach(() => {
  harness.reset();
  harness.refFactory = null;
  delete globalThis.window;
  h.channelReads = 0; h.observed = []; h.ro = null;
  h.ytMute = vi.fn();
  h.hlsPlayer = { mediaRef: { current: null }, requestMute: vi.fn(), seekS: () => false, getPositionS: () => 7, getPosition: () => ({ positionS: 7, playerState: 1 }) };
});
afterEach(() => { delete globalThis.window; delete globalThis.ResizeObserver; vi.restoreAllMocks(); });

describe('the YouTube player row (.ltv-ytbar)', () => {
  it('is inside the stage, right after the video container, so the pinned stage carries it', async () => {
    const out = await open([ytChannel()]);
    const kids = [stage(out).props.children].flat().filter(Boolean);
    const at = kids.findIndex((k) => hasClass(k, 'ltv-video-container'));
    expect(at).toBeGreaterThan(-1);
    expect(hasClass(kids[at + 1], 'ltv-ytbar')).toBe(true);
  });
  it('holds Unmute, Reload feed and Fullscreen, each with a name, and no Pause of ours', async () => {
    // Fix round A: Fullscreen is drawn only where the player box has a fullscreen API, so this box has one.
    harness.refFactory = () => ({ focus() {}, requestFullscreen() {} });
    const out = await open([ytChannel()]);
    const names = buttonsIn(ytbar(out)).map((b) => b.props['aria-label'] || textOf(b).trim());
    expect(names).toEqual(['Unmute', 'Reload feed', 'Fullscreen']);
    for (const b of buttonsIn(ytbar(out))) { expect(b.props.type).toBe('button'); expect(b.props.title).toBeTruthy(); }
    expect(textOf(ytbar(out))).not.toMatch(/\b(pause|play)\b/i);
    expect(buttonsIn(ytbar(out)).some((b) => /\b(pause|play)\b/i.test(`${b.props.title} ${b.props['aria-label']}`))).toBe(false);
  });
  it('Unmute goes through the page mute path (the player bridge), and the button then offers Mute', async () => {
    let out = await open([ytChannel()]);
    const unmute = buttonsIn(ytbar(out))[0];
    expect(hasClass(unmute, 'is-muted')).toBe(true);
    unmute.props.onClick();
    expect(h.ytMute).toHaveBeenCalledWith(false);
    out = render();
    expect(hasClass(buttonsIn(ytbar(out))[0], 'is-muted')).toBe(false);
    expect(textOf(buttonsIn(ytbar(out))[0]).trim()).toBe('Mute');
  });
  it('Reload feed remounts the player, as the old Reload Feed button does', async () => {
    const out = await open([ytChannel()]);
    const key = (o) => find(o, (e) => e.type === 'iframe').key;
    const before = key(out);
    buttonsIn(ytbar(out))[1].props.onClick();
    expect(key(render())).not.toBe(before);
  });
  it('Fullscreen fullscreens the page\'s player box (the same handler as the old button)', async () => {
    const requestFullscreen = vi.fn(() => Promise.resolve());
    globalThis.document = { fullscreenElement: null };
    harness.refFactory = () => ({ focus() {}, requestFullscreen });
    try {
      const out = await open([ytChannel()]);
      buttonsIn(ytbar(out))[2].props.onClick();
      expect(requestFullscreen).toHaveBeenCalledTimes(1);
    } finally { delete globalThis.document; }
  });
  it('shows the fact-check status chip only while a session runs, with the pill\'s words', async () => {
    expect(byClass(ytbar(await open([ytChannel()])), 'ltv-ytbar-chip')).toBeUndefined();
    harness.reset();
    const out = await open([ytChannel()], { view: running });
    const chip = byClass(ytbar(out), 'ltv-ytbar-chip');
    expect(textOf(chip)).toContain('Muted · not hearing');
    expect(hasClass(chip, 'ltv-ytbar-chip--quiet')).toBe(true);
  });
  it('is not drawn for a stream or for a card', async () => {
    expect(ytbar(await open([hlsChannel()]))).toBeUndefined();
    harness.reset();
    expect(ytbar(await open([ytChannel({ playsOnYouTubeOnly: true })]))).toBeUndefined();
    harness.reset();
    expect(ytbar(await open([ytChannel({ embedUrl: '', defaultVideoId: '' })]))).toBeUndefined();
  });
  it('keeps the old Pause, Mute, Fullscreen and Reload Feed buttons in the markup (CSS hides them on phones only), marked as replaced', async () => {
    const out = await open([ytChannel()]);
    const row = byClass(out, 'ltv-player-controls');
    const old = buttonsIn(row);
    expect(old.map((b) => b.props.title)).toEqual(expect.arrayContaining(['Pause Playback', 'Unmute Player', 'Fullscreen', 'Reload Live Feed']));
    for (const t of ['Pause Playback', 'Unmute Player', 'Fullscreen', 'Reload Live Feed']) expect(hasClass(old.find((b) => b.props.title === t), 'ltv-act--replaced'), t).toBe(true);
  });
});

describe('the stream player (HLS)', () => {
  it('gives its bar a Reload feed handler that attaches the stream again and reads the list again', async () => {
    const out = await open([hlsChannel()]);
    const bar = find(out, (e) => e.type === HlsControls);
    expect(typeof bar.props.onReload).toBe('function');
    const reads = h.channelReads;
    bar.props.onReload();
    render(); await flush();
    expect(h.channelReads).toBeGreaterThan(reads);
  });
  it('marks the page\'s own Reload Feed as replaced on phones, and keeps it in the markup', async () => {
    const out = await open([hlsChannel()]);
    const reload = buttonsIn(byClass(out, 'ltv-player-controls')).find((b) => b.props.title === 'Reload Live Feed');
    expect(hasClass(reload, 'ltv-act--replaced')).toBe(true);
  });
  it('keeps Reload Feed as a normal chip while the stream-down card shows (nothing else to reload with)', async () => {
    const out = await open([hlsChannel({ hlsUrl: undefined })]);
    const reload = buttonsIn(byClass(out, 'ltv-player-controls')).find((b) => b.props.title === 'Reload Live Feed');
    expect(reload).toBeTruthy();
    expect(hasClass(reload, 'ltv-act--replaced')).toBe(false);
  });
});

describe('the contextual chips and Follow (nothing is lost)', () => {
  it('Open Desk stays in the controls row, Follow is one button with its words inside a span and a star beside it', async () => {
    const out = await open([ytChannel()]);
    const row = byClass(out, 'ltv-player-controls');
    const desk = buttonsIn(row).find((b) => textOf(b).includes('Open Desk'));
    expect(desk).toBeTruthy();
    const follow = buttonsIn(row).filter((b) => hasClass(b, 'ltv-follow-btn'));
    expect(follow).toHaveLength(1);
    expect(follow[0].props['aria-pressed']).toBe(false);
    expect(follow[0].props['aria-label']).toBe('Follow DD News');
    expect(byClass(follow[0], 'ltv-follow-label')).toBeTruthy();
    expect(textOf(byClass(follow[0], 'ltv-follow-label'))).toBe('Follow');
    const star = byClass(follow[0], 'ltv-follow-star');
    expect(star.type).toBe('svg');
    expect(star.props['aria-hidden']).toBe('true');
  });
  it('Follow reads Following and is pressed once followed', async () => {
    const out = await open([ytChannel()]);
    buttonsIn(out).find((b) => hasClass(b, 'ltv-follow-btn')).props.onClick();
    const follow = buttonsIn(render()).find((b) => hasClass(b, 'ltv-follow-btn'));
    expect(follow.props['aria-pressed']).toBe(true);
    expect(textOf(follow)).toBe('Following');
  });
  it('Return to Live Feed, Back to channels and Watch on YouTube are still there for a recording and a pasted link', async () => {
    const out = await open([ytChannel()]);
    const view = find(out, (e) => e.type === ChannelBar);
    expect(view).toBeTruthy();
    // a pasted link
    const input = find(out, (e) => e.type === 'input' && e.props.id === 'ltv-paste-input') || find(render(), (e) => e.type === 'input' && e.props.id === 'ltv-paste-input');
    input.props.onChange({ target: { value: 'dQw4w9WgXcQ' } });
    find(render(), (e) => e.type === 'form' && /ltv-paste/.test(cls(e))).props.onSubmit({ preventDefault() {} });
    const linked = render();
    const row = byClass(linked, 'ltv-player-controls');
    expect(buttonsIn(row).some((b) => textOf(b).includes('Back to channels'))).toBe(true);
    expect(within(row, (e) => e.type === 'a').some((a) => textOf(a).includes('Watch on YouTube'))).toBe(true);
  });
  it('a card with no video keeps Reload Feed as a normal chip and none of the replaced buttons', async () => {
    const out = await open([ytChannel({ playsOnYouTubeOnly: true })]);
    const titles = buttonsIn(byClass(out, 'ltv-player-controls')).map((b) => b.props.title);
    expect(titles).toContain('Reload Live Feed');
    expect(titles).not.toContain('Pause Playback');
    const reload = buttonsIn(byClass(out, 'ltv-player-controls')).find((b) => b.props.title === 'Reload Live Feed');
    expect(hasClass(reload, 'ltv-act--replaced')).toBe(false);
  });
});

describe('the paste field on a phone', () => {
  it('is closed by default, and the bar\'s Paste a link button opens it; the field is rendered once, inside the bar, under the buttons', async () => {
    let out = await open([ytChannel()], { phone: true });
    const bar = find(out, (e) => e.type === ChannelBar);
    expect(bar.props.pasteOpen).toBe(false);
    expect(typeof bar.props.onTogglePaste).toBe('function');
    expect(bar.props.pasteSlot.type).toBe('form');
    expect(hasClass(bar.props.pasteSlot, 'is-open')).toBe(false);
    expect(all(out).filter((e) => e.type === 'input' && e.props.id === 'ltv-paste-input')).toHaveLength(0); // the bar renders it, not the page tree
    bar.props.onTogglePaste();
    out = render();
    expect(find(out, (e) => e.type === ChannelBar).props.pasteOpen).toBe(true);
    expect(hasClass(find(out, (e) => e.type === ChannelBar).props.pasteSlot, 'is-open')).toBe(true);
  });
  it('leaves the fact-check panel without a paste field while idle (one field, one place)', async () => {
    const out = await open([ytChannel()], { phone: true });
    expect(find(out, (e) => e.type === FactCheckPanel).props.linkForm).toBeNull();
    expect(byClass(out, 'ltv-linkbar')).toBeUndefined();
  });
  it('hands the field back to the panel while a session runs (its paste button toggles it there)', async () => {
    const out = await open([ytChannel()], { phone: true, view: running });
    const panel = find(out, (e) => e.type === FactCheckPanel);
    expect(panel.props.linkForm.type).toBe('form');
    expect(find(out, (e) => e.type === ChannelBar).props.pasteSlot).toBeNull();
  });
  it('is not moved at wider widths: the panel keeps the field and the bar gets no slot', async () => {
    const out = await open([ytChannel()], { phone: false });
    expect(find(out, (e) => e.type === FactCheckPanel).props.linkForm.type).toBe('form');
    expect(find(out, (e) => e.type === ChannelBar).props.pasteSlot).toBeNull();
  });
});

describe('the first lower tab', () => {
  const selected = (out) => within(out, (e) => e.props?.role === 'tab' && e.props['aria-selected'] === true).map((e) => e.props.id);
  it('opens on My sessions on a phone when Channel Videos is empty', async () => {
    expect(selected(await open([ytChannel()], { phone: true, videos: [] }))).toEqual(['ltv-tab-sessions']);
  });
  it('stays on Channel Videos when there are videos, and at wider widths', async () => {
    expect(selected(await open([ytChannel()], { phone: true, videos: [{ id: 'v1', videoId: 'v1', title: 'x' }] }))).toEqual(['ltv-tab-videos']);
    harness.reset();
    expect(selected(await open([ytChannel()], { phone: false, videos: [] }))).toEqual(['ltv-tab-videos']);
  });
  it('lets the user\'s own choice stand', async () => {
    let out = await open([ytChannel()], { phone: true, videos: [] });
    within(out, (e) => e.props?.role === 'tab').find((t) => t.props.id === 'ltv-tab-videos').props.onClick();
    out = render();
    expect(selected(out)).toEqual(['ltv-tab-videos']);
  });
  it('does not offer My sessions when fact-check is off, so it stays on Channel Videos', async () => {
    expect(selected(await open([ytChannel()], { phone: true, videos: [], view: { flag: { available: false }, rechecks: {}, session: { status: 'idle', claims: [], transcript: [] } } }))).toEqual(['ltv-tab-videos']);
  });
});

// Fix round A: the YouTube row's Fullscreen button uses the stream bar's own test (HlsControls fullscreenKind), so
// where the player box has no fullscreen API (iPhone Safari) there is no dead button.
describe('the YouTube row on a browser without fullscreen', () => {
  it('draws no Fullscreen button when the player box has no fullscreen API', async () => {
    harness.refFactory = () => ({ focus() {} });
    const names = buttonsIn(ytbar(await open([ytChannel()]))).map((b) => b.props['aria-label'] || textOf(b).trim());
    expect(names).toEqual(['Unmute', 'Reload feed']);
  });
  it('draws it when the box has only the webkit-prefixed API', async () => {
    harness.refFactory = () => ({ focus() {}, webkitRequestFullscreen() {} });
    const names = buttonsIn(ytbar(await open([ytChannel()]))).map((b) => b.props['aria-label'] || textOf(b).trim());
    expect(names).toEqual(['Unmute', 'Reload feed', 'Fullscreen']);
  });
});

describe('--ltv-stage-h', () => {
  const fakeStage = (height) => {
    const props = {};
    const pageEl = { style: { setProperty: (n, v) => { props[n] = v; }, removeProperty: (n) => { delete props[n]; } } };
    return { props, el: { closest: (sel) => (sel === '.ltv-page' ? pageEl : null), getBoundingClientRect: () => ({ height }), focus() {} } };
  };
  beforeEach(() => {
    globalThis.ResizeObserver = class { constructor(cb) { this.cb = cb; h.ro = this; } observe(el) { h.observed.push(el); } disconnect() { h.observed = []; } };
  });
  it('writes the stage\'s height on the page when the stage is attached, and again when it resizes', async () => {
    const out = await open([ytChannel()], { phone: true });
    const { props, el } = fakeStage(303.4);
    stage(out).props.ref(el);
    render();
    expect(props['--ltv-stage-h']).toBe('304px');
    expect(h.observed).toEqual([el]);
    el.getBoundingClientRect = () => ({ height: 259 });
    h.ro.cb();
    expect(props['--ltv-stage-h']).toBe('259px');
  });
  it('removes it and stops observing when the stage goes away', async () => {
    const out = await open([ytChannel()], { phone: true });
    const { props, el } = fakeStage(250);
    stage(out).props.ref(el);
    render();
    stage(render()).props.ref(null);
    render();
    expect(props['--ltv-stage-h']).toBeUndefined();
    expect(h.observed).toEqual([]);
  });
  it('still writes it once where there is no ResizeObserver', async () => {
    delete globalThis.ResizeObserver;
    const out = await open([ytChannel()], { phone: true });
    const { props, el } = fakeStage(210);
    stage(out).props.ref(el);
    render();
    expect(props['--ltv-stage-h']).toBe('210px');
  });
  // Fix round A: only the phone rules read it, so from 769px nothing is measured or written (no new work on desktop).
  it('writes nothing and observes nothing from 769px', async () => {
    const out = await open([ytChannel()]);
    const { props, el } = fakeStage(303);
    stage(out).props.ref(el);
    render();
    expect(props['--ltv-stage-h']).toBeUndefined();
    expect(h.observed).toEqual([]);
  });
});

// 2026-12-03 (phone feedback, item 1): the row is right-aligned and compact. Unmute keeps its word while muted (so it
// is easy to find); unmuted, Mute is an icon whose word is kept for screen readers only. The status chip comes first,
// at the left, so the buttons end the row at the right in the keyboard order too.
describe('the compact YouTube row', () => {
  it('shows the word Unmute while muted and keeps Mute as a screen-reader word once unmuted', async () => {
    let out = await open([ytChannel()]);
    const label = (b) => within(b, (e) => hasClass(e, 'ltv-ytbar-label'))[0];
    let mute = buttonsIn(ytbar(out))[0];
    expect(textOf(label(mute))).toBe('Unmute');
    expect(hasClass(label(mute), 'ltv-sr-only')).toBe(false);
    mute.props.onClick();
    out = render();
    mute = buttonsIn(ytbar(out))[0];
    expect(textOf(label(mute))).toBe('Mute');
    expect(hasClass(label(mute), 'ltv-sr-only')).toBe(true);
  });
  it('puts the fact-check status chip before the buttons', async () => {
    const out = await open([ytChannel()], { view: running });
    const kids = [ytbar(out).props.children].flat().filter(Boolean);
    expect(hasClass(kids[0], 'ltv-ytbar-chip')).toBe(true);
    expect(kids.slice(1).every((k) => k.type === 'button')).toBe(true);
  });
});
