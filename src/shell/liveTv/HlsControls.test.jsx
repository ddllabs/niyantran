// The HLS overlay bar: a fake <video>, container and document, with the hook harness running the real effects.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from '../hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const { HlsControls, fullscreenKind, toggleFullscreen, HIDE_MS } = await import('./HlsControls.jsx');

function emitter(extra = {}) {
  const listeners = {};
  return {
    listeners, ...extra,
    addEventListener: (n, f) => { (listeners[n] ||= new Set()).add(f); },
    removeEventListener: (n, f) => { listeners[n]?.delete(f); },
    emit(n, ev = {}) { for (const f of [...(listeners[n] || [])]) f(ev); },
  };
}
const fakeVideo = (over = {}) => emitter({
  paused: false, volume: 1, muted: false,
  play: vi.fn(function () { this.paused = false; return Promise.resolve(); }),
  pause: vi.fn(function () { this.paused = true; }),
  ...over,
});
const fakeDoc = (over = {}) => emitter({ fullscreenElement: null, exitFullscreen: vi.fn(() => Promise.resolve()), ...over });

let video; let box; let doc; let player; let onToggleMute;
const props = (over = {}) => ({ player, containerRef: { current: box }, muted: false, onToggleMute, label: 'Sansad TV', doc, ...over });
const render = (over) => harness.render(HlsControls, props(over));
const find = (out, pred) => [...elements(out)].find(pred);
const btn = (out, label) => find(out, (e) => e.type === 'button' && e.props['aria-label'] === label);
const key = (k, target = { tagName: 'VIDEO' }) => { const e = { key: k, target, preventDefault: vi.fn() }; box.emit('keydown', e); return e; };

beforeEach(() => {
  harness.reset();
  video = fakeVideo();
  box = emitter({ requestFullscreen: vi.fn(() => Promise.resolve()) });
  doc = fakeDoc();
  onToggleMute = vi.fn();
  player = { mediaRef: { current: video }, goLive: vi.fn(() => true), behindLiveS: vi.fn(() => 2) };
});
afterEach(() => { harness.unmount(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('play and pause', () => {
  it('Pause calls video.pause() and the label turns to Play; Play calls video.play(); nothing is unmounted', () => {
    let out = render();
    video.emit('playing');
    out = render();
    btn(out, 'Pause').props.onClick();
    expect(video.pause).toHaveBeenCalledTimes(1);
    video.emit('pause');
    out = render();
    expect(btn(out, 'Pause')).toBeUndefined();
    btn(out, 'Play').props.onClick();
    expect(video.play).toHaveBeenCalledTimes(1);
    video.emit('play');
    expect(btn(render(), 'Pause')).toBeTruthy();
  });
  it('is a group named for the channel, and every control is a real button with a name', () => {
    const out = render();
    const group = find(out, (e) => e.props.role === 'group');
    expect(group.props['aria-label']).toBe('Sansad TV video controls');
    const buttons = [...elements(out)].filter((e) => e.type === 'button');
    expect(buttons.length).toBe(4);
    for (const b of buttons) { expect(b.props.type).toBe('button'); expect(b.props['aria-label']).toBeTruthy(); }
  });
});

describe('mute and volume', () => {
  it('the mute button goes through the page handler, and shows the page state', () => {
    let out = render({ muted: true });
    btn(out, 'Unmute').props.onClick();
    expect(onToggleMute).toHaveBeenCalledTimes(1);
    out = render({ muted: false });
    expect(btn(out, 'Mute')).toBeTruthy();
  });
  it('the slider sets the volume, shows 0 while muted, unmutes when raised and mutes at 0', () => {
    let out = render({ muted: true });
    const range = () => find(out, (e) => e.props.type === 'range');
    expect(range().props.value).toBe(0);
    range().props.onChange({ target: { value: '0.4' } });
    expect(video.volume).toBeCloseTo(0.4);
    expect(onToggleMute).toHaveBeenCalledTimes(1); // was muted
    onToggleMute.mockClear();
    out = render({ muted: false });
    range().props.onChange({ target: { value: '0.7' } });
    expect(onToggleMute).not.toHaveBeenCalled();
    range().props.onChange({ target: { value: '0' } });
    expect(onToggleMute).toHaveBeenCalledTimes(1);
  });
  it('follows the video\'s own volume changes', () => {
    render();
    video.volume = 0.3; video.emit('volumechange');
    expect(find(render(), (e) => e.props.type === 'range').props.value).toBe(0.3);
  });
});

describe('LIVE', () => {
  it('jumps to the live edge; reads as live near it and as "Jump to live" when behind', () => {
    let out = render();
    expect(btn(out, 'Live, at the live edge')).toBeTruthy();
    player.behindLiveS.mockReturnValue(90);
    video.emit('timeupdate');
    out = render();
    btn(out, 'Jump to live').props.onClick();
    expect(player.goLive).toHaveBeenCalled();
  });
});

describe('fullscreen', () => {
  it('toggles the container fullscreen and reflects fullscreenchange in aria-pressed (and the webkit event)', () => {
    let out = render();
    expect(btn(out, 'Fullscreen').props['aria-pressed']).toBe(false);
    btn(out, 'Fullscreen').props.onClick();
    expect(box.requestFullscreen).toHaveBeenCalled();
    doc.fullscreenElement = box; doc.emit('webkitfullscreenchange');
    expect(btn(render(), 'Fullscreen').props['aria-pressed']).toBe(true);
    btn(render(), 'Fullscreen').props.onClick();
    expect(doc.exitFullscreen).toHaveBeenCalled();
  });
  it('without requestFullscreen it uses webkitRequestFullscreen', () => {
    box = emitter({ webkitRequestFullscreen: vi.fn() });
    btn(render(), 'Fullscreen').props.onClick();
    expect(box.webkitRequestFullscreen).toHaveBeenCalled();
  });
  it('on iPhone (neither on the container) it asks the <video> itself, with no TypeError', () => {
    box = emitter(); video.webkitEnterFullscreen = vi.fn();
    expect(() => btn(render(), 'Fullscreen').props.onClick()).not.toThrow();
    expect(video.webkitEnterFullscreen).toHaveBeenCalled();
  });
  it('with no way at all, the button is not shown', () => {
    box = emitter();
    expect(btn(render(), 'Fullscreen')).toBeUndefined();
    expect(fullscreenKind(box, video)).toBeNull();
  });
  it('a refused request is swallowed', async () => {
    box.requestFullscreen = vi.fn(() => Promise.reject(new Error('no')));
    expect(() => toggleFullscreen({ container: box, video, doc })).not.toThrow();
    box.requestFullscreen = vi.fn(() => { throw new TypeError('x'); });
    expect(() => toggleFullscreen({ container: box, video, doc })).not.toThrow();
  });
});

describe('keyboard shortcuts', () => {
  it('K and Space play/pause, M mutes, F goes fullscreen, and the default is prevented', () => {
    render();
    expect(key('k').preventDefault).toHaveBeenCalled();
    expect(video.pause).toHaveBeenCalledTimes(1);
    key(' '); // now paused, so Space plays
    expect(video.play).toHaveBeenCalledTimes(1);
    key('m');
    expect(onToggleMute).toHaveBeenCalledTimes(1);
    key('F');
    expect(box.requestFullscreen).toHaveBeenCalledTimes(1);
  });
  it('leaves typing, modifiers and a button\'s own Space alone', () => {
    render();
    for (const k of ['k', 'm', 'f']) key(k, { tagName: 'INPUT', type: 'text' });
    key('k', { tagName: 'TEXTAREA' });
    key(' ', { tagName: 'BUTTON' });
    box.emit('keydown', { key: 'k', ctrlKey: true, target: { tagName: 'VIDEO' }, preventDefault() {} });
    box.emit('keydown', { key: 'x', target: { tagName: 'VIDEO' }, preventDefault() {} });
    expect(video.pause).not.toHaveBeenCalled();
    expect(onToggleMute).not.toHaveBeenCalled();
    key('m', { tagName: 'BUTTON' }); // other keys still work from a button
    expect(onToggleMute).toHaveBeenCalledTimes(1);
  });
  it('stops listening on unmount', () => {
    render();
    harness.unmount();
    expect(box.listeners.keydown.size).toBe(0);
    expect(doc.listeners.fullscreenchange.size).toBe(0);
    expect(video.listeners.pause.size).toBe(0);
  });
});

describe('auto-hide', () => {
  const visible = (out) => find(out, (e) => e.props.role === 'group').props['data-visible'];
  it('hides after 3 s without the pointer, shows again on movement, and stays while paused', () => {
    vi.useFakeTimers();
    let out = render();
    video.emit('playing');
    expect(visible(render())).toBe('true');
    vi.advanceTimersByTime(HIDE_MS - 1);
    expect(visible(render())).toBe('true');
    vi.advanceTimersByTime(1);
    expect(visible(render())).toBe('false');
    box.emit('pointermove', {});
    expect(visible(render())).toBe('true');
    vi.advanceTimersByTime(HIDE_MS - 1);
    box.emit('pointermove', {}); // restarts the wait
    vi.advanceTimersByTime(HIDE_MS - 1);
    expect(visible(render())).toBe('true');
    video.paused = true; video.emit('pause');
    vi.advanceTimersByTime(HIDE_MS * 3);
    out = render();
    expect(visible(out)).toBe('true');
  });
  it('a touch tap on the picture toggles the bar; a tap on a control or a mouse click does not', () => {
    vi.useFakeTimers();
    render(); video.emit('playing');
    box.emit('pointerup', { pointerType: 'touch', target: { closest: () => null } });
    expect(visible(render())).toBe('false');
    box.emit('pointerup', { pointerType: 'mouse', target: { closest: () => null } });
    expect(visible(render())).toBe('false');
    box.emit('pointerup', { pointerType: 'touch', target: { closest: () => ({}) } });
    expect(visible(render())).toBe('false');
    box.emit('pointerup', { pointerType: 'touch', target: { closest: () => null } });
    expect(visible(render())).toBe('true');
  });
  it('focus arriving in the container shows it, and the timer is cleared on unmount', () => {
    vi.useFakeTimers();
    render(); video.emit('playing');
    vi.advanceTimersByTime(HIDE_MS);
    box.emit('focusin', {});
    expect(visible(render())).toBe('true');
    harness.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

// F500 T2: a phone-only Reload feed button on the bar (CSS hides it from 769px, where the page's own Reload Feed
// button under the video stays). Same page handler; nothing is reloaded by the bar itself.
describe('Reload feed (phones)', () => {
  it('is drawn only when the page gives a handler, as a named icon button before Fullscreen', () => {
    expect(btn(render(), 'Reload feed')).toBeUndefined();
    const onReload = vi.fn();
    const out = render({ onReload });
    const b = btn(out, 'Reload feed');
    expect(b.props.title).toBe('Reload feed');
    expect(b.props.type).toBe('button');
    expect(b.props.className).toMatch(/ltv-hlsbar-reload/);
    b.props.onClick();
    expect(onReload).toHaveBeenCalledTimes(1);
    const buttons = [...elements(out)].filter((e) => e.type === 'button').map((e) => e.props['aria-label']);
    expect(buttons.indexOf('Reload feed')).toBeLessThan(buttons.indexOf('Fullscreen'));
  });
  it('is not a keyboard shortcut and does not swallow the other controls', () => {
    const onReload = vi.fn();
    let out = render({ onReload });
    video.emit('playing');
    out = render({ onReload });
    // Every other control is still drawn beside it.
    for (const label of ['Pause', 'Mute', 'Volume', 'Live, at the live edge', 'Fullscreen']) {
      expect(find(out, (e) => e.props?.['aria-label'] === label), label).toBeTruthy();
    }
    // No key reloads: not R, and not the bar's own keys, which still do their own jobs.
    for (const k of ['r', 'R', 'Enter', 'l', 'k', 'm', 'f']) key(k);
    expect(onReload).not.toHaveBeenCalled();
    expect(video.pause).toHaveBeenCalledTimes(1);
    expect(onToggleMute).toHaveBeenCalledTimes(1);
    expect(box.requestFullscreen).toHaveBeenCalledTimes(1);
  });
});

// Hero video (2026-12-03): the marketing pages reuse this bar for a looping, muted promo. A file has no live edge, so
// the bar can leave LIVE out; and the bar stays on screen while the video is muted, so Unmute can be found.
describe('reused for a plain video', () => {
  it('leaves out LIVE when the video has no live edge, and keeps every other control', () => {
    const out = render({ live: false });
    expect(find(out, (e) => e.props?.className?.includes?.('ltv-hlsbar-live'))).toBeUndefined();
    expect(find(out, (e) => ['Play', 'Pause'].includes(e.props?.['aria-label']))).toBeTruthy();
    for (const label of ['Mute', 'Volume', 'Fullscreen']) expect(find(out, (e) => e.props?.['aria-label'] === label), label).toBeTruthy();
  });
  it('stays visible while pinned, even after the hide delay while playing', () => {
    vi.useFakeTimers();
    let out = render({ pinned: true });
    video.emit('playing');
    out = render({ pinned: true });
    vi.advanceTimersByTime(HIDE_MS + 50);
    out = render({ pinned: true });
    expect(find(out, (e) => e.props?.role === 'group').props['data-visible']).toBe('true');
  });
  it('still hides after the delay when not pinned (Live TV unchanged)', () => {
    vi.useFakeTimers();
    let out = render();
    video.emit('playing');
    out = render();
    vi.advanceTimersByTime(HIDE_MS + 50);
    out = render();
    expect(find(out, (e) => e.props?.role === 'group').props['data-visible']).toBe('false');
  });
});
