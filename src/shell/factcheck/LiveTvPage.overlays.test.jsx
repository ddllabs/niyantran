// F366: the page layout of the fact-check status pill and the newest-claim strip. The hook and the past-sessions
// section are replaced by recorders; their own behaviour is covered elsewhere. These pin where things are, not what
// they do.
// 2026-12-03 (YouTube embedded-player policy): nothing of ours may be displayed in front of any part of a YouTube
// embedded player. For a YouTube channel the pill and the strip are therefore drawn under the video (the strip in the
// stage, after the player's own row; the status beside the page's buttons under the video), never in the video
// container, which is also the fullscreen element. Our own stream (HLS, a <video> we draw) keeps both over the video.
// Real page with real effects (hookHarness.js), so a channel is loaded and the YouTube player or the stream is drawn.
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from '../hookHarness.js';

const h = vi.hoisted(() => ({ channels: [], view: null, hlsPlayer: null }));

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../../lib/liveTvClient.js', () => {
  const never = () => new Promise(() => {});
  return {
    fetchLiveTvChannels: async () => ({ ok: true, channels: h.channels, categories: ['NEWS'] }),
    fetchLiveTvVideos: () => Promise.resolve({ ok: true, dataOrigin: 'youtube-api', status: 'recent', liveVideo: null, recentVideos: [] }),
    fetchLiveTvSchedule: never, fetchLiveTvArchive: never,
  };
});
vi.mock('./useFactCheck.js', () => ({
  useFactCheck: () => ({ view: h.view, actions: { choose() {}, cancel() {}, confirm() {}, stop() {}, retry() {}, dismiss() {} } }),
}));
vi.mock('./PastSessions.jsx', () => ({
  PastSessions: (props) => (props.enabled ? <section className="pst" data-status={props.sessionStatus} /> : null),
}));
vi.mock('../liveTv/useYoutubePlayer.js', () => ({
  useYoutubePlayer: () => ({ iframeRef: { current: null }, requestMute() {}, seekS: () => false, getPositionS: () => 77, getPosition: () => null }),
}));
vi.mock('../liveTv/useHlsPlayer.js', () => ({
  useHlsPlayer: () => h.hlsPlayer,
  useHlsAutoRetry: () => {},
}));
const { default: LiveTvPage } = await import('../LiveTvPage.jsx');
const { LatestClaimStrip } = await import('./LatestClaimStrip.jsx');

const CURATED = 'abcdefghijk';
const ytChannel = { id: 'dd-news', name: 'DD News', category: 'NEWS', status: 'recent', lang: 'Hindi', defaultVideoId: CURATED, embedUrl: `https://www.youtube-nocookie.com/embed/${CURATED}?autoplay=1&mute=1&playsinline=1` };
const hlsChannel = {
  id: 'sansad-tv', name: 'Sansad TV 1', category: 'POLITICS', lang: 'Hindi', status: 'live', source: 'hls',
  hlsUrl: 'https://playhls.media.nic.in/hls/live/lstv/lstv.m3u8', streamId: 'nic-lstv',
};

const baseSession = {
  status: 'idle', sessionId: null, minutesBought: 0, creditsPerMinute: null, creditsHeld: null, secondsLeft: 0,
  transcript: [], claims: [], silentFor: 0, skippedPieces: 0, droppedTurns: 0, final: null, endReason: null, error: null,
};
const viewWith = (session = {}, available = true) => ({
  flag: { available, creditsPerMinute: 500, userId: available ? 'u1' : null }, supported: true, ready: true,
  session: { ...baseSession, ...session }, announcement: '', balance: 10000,
});
const claim = (id, verdict, status = 'checked') => ({ id, quote: 'q', claim_en: `Claim ${id}`, kind: 'claim', status, verdict, reason: 'r', sources: [], checked_at: null });
const running = (claims) => viewWith({ status: 'running', claims });

const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const render = () => harness.render(LiveTvPage, { open: true, onClose() {} });
async function open(channel, view) {
  h.channels = [channel]; h.view = view;
  render(); await flush(); render(); await flush();
  return render();
}
const all = (node) => [...elements(node)];
const cls = (e) => (typeof e?.props?.className === 'string' ? e.props.className : '');
const hasClass = (e, name) => cls(e).split(/\s+/).includes(name);
const byClass = (node, name) => all(node).find((e) => hasClass(e, name));
const textOf = (n) => (Array.isArray(n) ? n.map(textOf).join('') : n && typeof n === 'object' ? textOf(n.props?.children) : typeof n === 'string' || typeof n === 'number' ? String(n) : '');
const container = (out) => byClass(out, 'ltv-video-container');
const stage = (out) => byClass(out, 'ltv-player-stage');
const nowPlaying = (out) => byClass(out, 'ltv-nowplaying');
const pills = (node) => all(node).filter((e) => hasClass(e, 'ltv-fcpill'));
const strips = (node) => all(node).filter((e) => e.type === LatestClaimStrip);
// What a strip element draws (it has no hooks, so it renders as static markup).
const stripHtml = (el) => renderToStaticMarkup(<LatestClaimStrip {...el.props} />);

beforeEach(() => {
  harness.reset();
  delete globalThis.window;
  h.view = viewWith();
  h.hlsPlayer = { mediaRef: { current: null }, requestMute: vi.fn(), seekS: () => false, getPositionS: () => 7, getPosition: () => ({ positionS: 7, playerState: 1 }) };
});

describe('a YouTube channel: nothing of ours over the player', () => {
  it('draws the YouTube iframe and nothing of fact-check in its container (the fullscreen element too)', async () => {
    const out = await open(ytChannel, running([claim('1', 'supported'), claim('2', 'contradicted')]));
    const box = container(out);
    expect(all(box).some((e) => e.type === 'iframe')).toBe(true);
    expect(pills(box)).toHaveLength(0);
    expect(strips(box)).toHaveLength(0);
    expect(all(box).filter((e) => /ltv-claimstrip|ltv-fcpill|fcstatus/.test(cls(e)))).toHaveLength(0);
  });
  it('draws the newest-claim strip under the video: in the stage, after the video container, not over it', async () => {
    const out = await open(ytChannel, running([claim('1', 'supported'), claim('2', 'contradicted'), claim('3', null, 'pending')]));
    const kids = [stage(out).props.children].flat().filter(Boolean);
    const at = kids.findIndex((k) => hasClass(k, 'ltv-video-container'));
    const stripAt = kids.findIndex((k) => k.type === LatestClaimStrip);
    expect(at).toBeGreaterThan(-1);
    expect(stripAt).toBeGreaterThan(at);
    expect(strips(out)).toHaveLength(1);
    const html = stripHtml(kids[stripAt]);
    expect(html).toMatch(/class="ltv-claimstrip-live ltv-claimstrip-live--under"/);
    expect(html).toMatch(/class="ltv-claimstrip"/);
    expect(html).toContain('Claim 2');
    expect(html).not.toContain('Claim 3');
    expect(html).toMatch(/data-fc="see-why"/);
    expect(html).not.toMatch(/aria-live/);
  });
  it('shows the status beside the page\'s own buttons under the video (desktop), with the pill\'s words', async () => {
    const out = await open(ytChannel, running([claim('3', null, 'pending')]));
    const controls = byClass(nowPlaying(out), 'ltv-player-controls');
    const chip = byClass(controls, 'ltv-np-fcstatus');
    expect(chip).toBeTruthy();
    expect(textOf(chip)).toContain('Muted · not hearing'); // F424: the page starts muted, so the status is the quiet one
    expect(hasClass(chip, 'ltv-np-fcstatus--quiet')).toBe(true);
    expect(pills(out)).toHaveLength(0); // no on-video pill anywhere
  });
});

describe('our own stream (HLS): the pill and the strip stay over the video', () => {
  it('draws both inside the video container, beside the <video>, and none under it', async () => {
    const out = await open(hlsChannel, running([claim('1', 'supported'), claim('2', 'contradicted')]));
    const box = container(out);
    expect(all(box).some((e) => e.type === 'video')).toBe(true);
    expect(pills(box)).toHaveLength(1);
    expect(textOf(pills(box)[0])).toContain('Muted · not hearing');
    expect(strips(box)).toHaveLength(1);
    expect(strips(out)).toHaveLength(1);
    const html = stripHtml(strips(box)[0]);
    expect(html).toMatch(/class="ltv-claimstrip-live"/);
    expect(html).toContain('Claim 2');
    expect(byClass(out, 'ltv-np-fcstatus')).toBeUndefined();
  });
});

describe('when they are shown', () => {
  for (const [name, channel] of [['YouTube', ytChannel], ['HLS', hlsChannel]]) {
    it(`${name}: the status but no strip content until a claim has a verdict`, async () => {
      const out = await open(channel, running([claim('3', null, 'pending')]));
      expect(all(out).some((e) => hasClass(e, 'ltv-fcpill') || hasClass(e, 'ltv-np-fcstatus'))).toBe(true);
      expect(strips(out).map(stripHtml).join('')).not.toMatch(/class="ltv-claimstrip"/);
    });
    it(`${name}: neither when no session is running`, async () => {
      for (const status of ['idle', 'choosing', 'sharing', 'starting', 'ended', 'error']) {
        harness.reset();
        const out = await open(channel, viewWith({ status, claims: [claim('1', 'supported')] }));
        expect(all(out).filter((e) => /ltv-fcpill|ltv-np-fcstatus|ltv-ytbar-chip/.test(cls(e)))).toHaveLength(0);
        expect(strips(out)).toHaveLength(0);
      }
    });
    it(`${name}: neither when fact-check is not available`, async () => {
      const out = await open(channel, viewWith({ status: 'running', claims: [claim('1', 'supported')] }, false));
      expect(all(out).filter((e) => /ltv-fcpill|ltv-np-fcstatus/.test(cls(e)))).toHaveLength(0);
      expect(strips(out)).toHaveLength(0);
    });
    it(`${name}: no channel badge over the video (it would cover the player title bar)`, async () => {
      const out = await open(channel, running([claim('1', 'supported')]));
      expect(all(container(out)).filter((e) => /ltv-live-badge|ltv-recent-badge|ltv-offline-badge/.test(cls(e)))).toHaveLength(0);
    });
    it(`${name}: the strip uses the newest result of a re-checked claim`, async () => {
      const view = { ...running([claim('1', 'supported')]), flag: { available: true, creditsPerMinute: 500, recheckCredits: 40, userId: 'u1' }, rechecks: { 1: { phase: 'idle', results: [claim('1b', 'opinion')] } } };
      const out = await open(channel, view);
      expect(stripHtml(strips(out)[0])).toMatch(/fc-badge--opinion/);
    });
  }
});
