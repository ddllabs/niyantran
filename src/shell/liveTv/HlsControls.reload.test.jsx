// F503 (LTV-3): the stream bar's Reload feed when the page has armed it (a fact-check runs on a phone route). The bar
// draws the reason in words and as the button's name, and stays shown while armed; unarmed it is exactly as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from '../hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const { HlsControls, HIDE_MS, RELOAD_ARMED_TEXT } = await import('./HlsControls.jsx');

const emitter = (extra = {}) => ({ ...extra, addEventListener() {}, removeEventListener() {} });
let onReload;
const render = (over = {}) => harness.render(HlsControls, {
  player: { mediaRef: { current: emitter({ paused: false, volume: 1 }) }, goLive() {}, behindLiveS: () => 2 },
  containerRef: { current: emitter({ requestFullscreen() {} }) }, muted: false, onToggleMute() {}, label: 'Sansad TV',
  doc: emitter({ fullscreenElement: null }), onReload, ...over,
});
const find = (out, pred) => [...elements(out)].find(pred);
const reload = (out) => find(out, (e) => e.type === 'button' && /ltv-hlsbar-reload/.test(e.props.className));
const textOf = (n) => (Array.isArray(n) ? n.map(textOf).join('') : n && typeof n === 'object' ? textOf(n.props?.children) : typeof n === 'string' ? n : '');

beforeEach(() => { harness.reset(); vi.useFakeTimers(); onReload = vi.fn(); });
afterEach(() => { harness.unmount(); vi.useRealTimers(); });

describe('F503 the stream bar\'s Reload feed', () => {
  it('unarmed: named Reload feed, no words, one press calls the page once', () => {
    const b = reload(render());
    expect(b.props['aria-label']).toBe('Reload feed');
    expect(b.props.className).toBe('ltv-hlsbar-btn ltv-hlsbar-reload');
    expect(textOf(b)).toBe('');
    b.props.onClick();
    expect(onReload).toHaveBeenCalledTimes(1);
  });
  it('armed: the reason is its name and its visible words, and the press still goes to the page (which decides)', () => {
    const b = reload(render({ reloadArmed: true }));
    expect(b.props['aria-label']).toBe(RELOAD_ARMED_TEXT);
    expect(b.props['data-armed']).toBe('true');
    expect(textOf(b)).toBe(RELOAD_ARMED_TEXT);
    b.props.onClick();
    expect(onReload).toHaveBeenCalledTimes(1);
  });
  it('armed: the bar does not fade out from under the second tap', () => {
    render({ reloadArmed: true });
    vi.advanceTimersByTime(HIDE_MS + 1);
    const bar = find(render({ reloadArmed: true }), (e) => e.props?.role === 'group');
    expect(bar.props['data-visible']).toBe('true');
  });
});
