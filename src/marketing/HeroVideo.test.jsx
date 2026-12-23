// The marketing hero video (2026-12-03): replaces the globe on the sign-up and sign-in pages (home and pricing keep it). It autoplays
// muted and loops, with the Live TV control bar (play, unmute, fullscreen; no LIVE), pinned while muted so Unmute can
// be found. The file loads only when the video scrolls into view, and a visitor who asks for reduced motion or less
// data gets the still frame and Play instead of autoplay.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { elements, harness } from '../shell/hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('./media/hero-video.mp4', () => ({ default: '/assets/hero-video.mp4' }));
vi.mock('./media/hero-video-poster.webp', () => ({ default: '/assets/hero-video-poster.webp' }));
const { default: HeroVideo } = await import('./HeroVideo.jsx');
const { HlsControls } = await import('../shell/liveTv/HlsControls.jsx');

let video, box, observers, media;
const find = (tree, pred) => [...elements(tree)].find(pred);
const render = (props = {}) => harness.render(HeroVideo, props);
const videoEl = (tree) => find(tree, (e) => e.type === 'video');
const bar = (tree) => find(tree, (e) => e.type === HlsControls);

function install({ reduce = false, saveData = false } = {}) {
  video = { muted: false, defaultMuted: false, paused: true, play: vi.fn(function () { this.paused = false; return Promise.resolve(); }), pause: vi.fn(function () { this.paused = true; }), load: vi.fn() };
  box = { nodeType: 1 };
  const queue = [box, video];
  harness.refFactory = () => queue.shift() ?? null;
  observers = [];
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb) { this.cb = cb; this.observe = vi.fn(); this.disconnect = vi.fn(); observers.push(this); }
  });
  media = (q) => ({ matches: reduce && q === '(prefers-reduced-motion: reduce)' });
  vi.stubGlobal('window', { matchMedia: media });
  vi.stubGlobal('navigator', { connection: { saveData } });
}
const show = (visible) => { observers[0].cb([{ isIntersecting: visible, intersectionRatio: visible ? 1 : 0 }]); };

beforeEach(() => { harness.reset(); install(); });
afterEach(() => { harness.unmount?.(); harness.refFactory = null; vi.unstubAllGlobals(); });

describe('the hero video', () => {
  it('is a muted, looping, inline video with the still frame and no file until it is in view', () => {
    const tree = render();
    const v = videoEl(tree);
    expect(v.props.muted).toBe(true);
    expect(v.props.loop).toBe(true);
    expect(v.props.playsInline).toBe(true);
    expect(v.props.preload).toBe('none');
    expect(v.props.poster).toBe('/assets/hero-video-poster.webp');
    expect(v.props.src).toBeUndefined();
    expect(video.muted).toBe(true);
  });

  it('attaches the source before starting muted playback and pauses offscreen', () => {
    render();
    show(true);
    expect(video.play).not.toHaveBeenCalled();
    const tree = render();
    expect(videoEl(tree).props.src).toBe('/assets/hero-video.mp4');
    expect(video.muted).toBe(true);
    expect(video.play).toHaveBeenCalled();
    show(false);
    expect(videoEl(render()).props.src).toBe('/assets/hero-video.mp4');
    expect(video.pause).toHaveBeenCalled();
  });

  it('uses the Live TV control bar without LIVE, pinned while muted', () => {
    const tree = render();
    const b = bar(tree);
    expect(b).toBeTruthy();
    expect(b.props.live).toBe(false);
    expect(b.props.muted).toBe(true);
    expect(b.props.pinned).toBe(true);
    expect(b.props.player.mediaRef.current).toBe(video);
    expect(b.props.containerRef.current).toBe(box);
  });

  it('unmutes from the bar and plays if it was paused; the bar is no longer pinned', () => {
    let tree = render();
    show(true);
    tree = render();
    video.paused = true;
    bar(tree).props.onToggleMute();
    tree = render();
    expect(video.muted).toBe(false);
    expect(video.play).toHaveBeenCalled();
    expect(bar(tree).props.muted).toBe(false);
    expect(bar(tree).props.pinned).toBe(false);
  });

  it('does not autoplay for a visitor who asks for reduced motion: still frame and Play', () => {
    harness.reset(); install({ reduce: true });
    render();
    show(true);
    const tree = render();
    expect(videoEl(tree).props.src).toBe('/assets/hero-video.mp4');
    expect(video.play).not.toHaveBeenCalled();
  });

  it('does not autoplay with the browser data saver on', () => {
    harness.reset(); install({ saveData: true });
    render();
    show(true);
    render();
    expect(video.play).not.toHaveBeenCalled();
  });
});

// Browser check (2026-12-03): on a phone the sign-up page is a flex column in which the card has `order: 1
// !important` (marketing.css), so the video copy meant for after the form came before it and pushed the first field
// to 1,832 px on a 360 by 640 screen. The compact context also kept the 90 px column the globe had.
import { readFileSync } from 'node:fs';
describe('the sign-up video on phones', () => {
  const css = readFileSync(new URL('./heroVideo.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const phone = css.slice(css.indexOf('@media (max-width: 850px)'));
  it('comes after the form', () => {
    expect(phone).toMatch(/\.mkt-login-globe \.mkt-signup-video-below \{[^}]*order: 3/);
  });
  it('gives the compact context one column now that the globe is gone', () => {
    expect(phone).toMatch(/\.mkt-signup \.mkt-signup-context \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  });
});
