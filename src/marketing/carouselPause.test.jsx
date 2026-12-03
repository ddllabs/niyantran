// F534 (F516 carousel part): the carousel advances every 6 s. Hover and keyboard focus paused it, which a phone never
// gives (a touch also leaves a hover that never ends), so it has a visible pause control; a touch is not a hover.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({ states: [], index: 0, effects: [] }));
vi.mock('react', async (original) => ({
  ...await original(),
  useState(initial) {
    const index = hooks.index++;
    if (!(index in hooks.states)) hooks.states[index] = typeof initial === 'function' ? initial() : initial;
    return [hooks.states[index], (value) => { hooks.states[index] = typeof value === 'function' ? value(hooks.states[index]) : value; }];
  },
  useRef: (value) => ({ current: value }),
  useMemo: (fn) => fn(),
  useEffect: (fn) => { hooks.effects.push(fn); },
}));
import SegmentCarousel from './SegmentCarousel.jsx';

function nodes(tree, predicate) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap((child) => nodes(child, predicate));
  return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
}
const render = () => { hooks.index = 0; hooks.effects = []; return SegmentCarousel({}); };
const pauseButton = (tree) => nodes(tree, (n) => n.props?.className === 'mkt-carousel-pause')[0];

beforeEach(() => { hooks.states = []; vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());

describe('carousel pause control', () => {
  it('is in the controls, unpressed, with a name that says what it does', () => {
    const button = pauseButton(render());
    expect(button).toBeTruthy();
    expect(button.props['aria-pressed']).toBe(false);
  });
  it('stops the auto-advance when pressed, and resumes when pressed again', () => {
    let tree = render();
    pauseButton(tree).props.onClick();
    tree = render();
    expect(pauseButton(tree).props['aria-pressed']).toBe(true);
    const stop = hooks.effects.at(-1)();
    vi.advanceTimersByTime(20000);
    expect(hooks.states[1]).toBe(0);
    stop?.();
    pauseButton(tree).props.onClick();
    render();
    const run = hooks.effects.at(-1)();
    vi.advanceTimersByTime(6000);
    expect(hooks.states[1]).toBe(1);
    run?.();
  });
  it('a touch does not pause it as a hover would, a mouse does', () => {
    let tree = render();
    tree.props.onPointerEnter({ pointerType: 'touch' });
    expect(hooks.states[2]).toBe(false);
    tree.props.onPointerEnter({ pointerType: 'mouse' });
    expect(hooks.states[2]).toBe(true);
    tree = render();
    tree.props.onPointerLeave({ pointerType: 'touch' });
    expect(hooks.states[2]).toBe(true);
    tree.props.onPointerLeave({ pointerType: 'mouse' });
    expect(hooks.states[2]).toBe(false);
  });
});

describe('carousel touch sizes (CSS)', () => {
  const css = readFileSync(new URL('./marketing.css', import.meta.url), 'utf8');
  const block = css.slice(css.indexOf('F534: begin'), css.indexOf('F534: end'));
  it('shows the pause control wherever there is no hover, and on phones', () => {
    expect(block).toMatch(/\.mkt-carousel-pause \{ display: none; \}/);
    expect(block).toMatch(/@media \(hover: none\), \(max-width: 768px\) \{\s*\.mkt-carousel-pause \{\s*display: inline-flex;/);
  });
  it('gives each dot a 36 by 44 px touch area (8 of 44 px do not fit a 360 px row) around its 8 px dot, and the arrows 44 px', () => {
    expect(block).toMatch(/\.mkt-carousel-dot,\s*\.mkt-carousel-dot\.active \{[^}]*width: 36px;[^}]*height: var\(--btn-height\);/);
    expect(block).toMatch(/\.mkt-carousel-dot::before \{[^}]*width: 8px;[^}]*height: 8px;/);
    expect(block).toMatch(/\.mkt-carousel-arrow \{ width: var\(--btn-height\); height: var\(--btn-height\); \}/);
  });
  it('gives the chips a 36 px look and a 44 px touch area', () => {
    expect(block).toMatch(/\.mkt-carousel-nav-btn \{[^}]*min-height: var\(--chip-height\);/);
    expect(block).toMatch(/\.mkt-carousel-nav-btn::after \{ content: ""; position: absolute; inset: -4px 0; \}/);
  });
});
