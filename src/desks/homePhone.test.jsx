// F535 (DSN-24, LNK-15): signed-in Home on phones. The moving quote strip paused only on hover, which a touch screen does
// not have, so it has a button; and "Economics desk" opened the NSE/BSE market module, so the label now says what opens.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ setters: {}, index: 0 }));
vi.mock('react', async (original) => ({ ...await original(),
  useState: (init) => { const i = h.index++; h.setters[i] ??= vi.fn(); return [typeof init === 'function' ? init() : init, h.setters[i]]; },
  useEffect: () => {}, useMemo: (fn) => fn(), useRef: (v) => ({ current: v }), useCallback: (fn) => fn,
}));
vi.mock('../lib/supabaseClient.js', () => ({ supabase: null }));
import HomeDesk from './HomeDesk.jsx';

const nodes = (tree) => { if (!tree || typeof tree !== 'object') return []; if (Array.isArray(tree)) return tree.flatMap(nodes); return [tree, ...nodes(tree.props?.children)]; };
const textOf = (node) => (typeof node === 'string' ? node : Array.isArray(node) ? node.map(textOf).join('') : node?.props ? textOf(node.props.children) : '');
const render = () => { h.index = 0; h.setters = {}; return nodes(HomeDesk({ onOpen: vi.fn() })); };
beforeEach(() => { h.index = 0; });

describe('the Home quote strip on a touch screen (DSN-24)', () => {
  it('has a button that pauses and resumes it, and the track carries the paused class', () => {
    const all = render();
    const pause = all.find((n) => n.type === 'button' && n.props.className === 'nh-strip-pause');
    expect(pause).toBeDefined();
    expect(pause.props['aria-pressed']).toBe(false);
    expect(pause.props['aria-label']).toMatch(/^Pause/);
    pause.props.onClick();
    const toggle = Object.values(h.setters).map((s) => s.mock.calls[0]?.[0]).find((a) => typeof a === 'function');
    expect(toggle(false)).toBe(true);
    expect(toggle(true)).toBe(false);
    expect(all.find((n) => /nh-strip-track/.test(n.props?.className || '')).props.className).not.toMatch(/is-paused/);
  });
});

describe('the link beside the Home markets box (LNK-15)', () => {
  it('names the market feed it opens, not the Economics desk', () => {
    const onOpen = vi.fn();
    h.index = 0; h.setters = {};
    const link = nodes(HomeDesk({ onOpen })).filter((n) => n.type === 'button' && n.props.className === 'nh-link' && /feed|desk/i.test(textOf(n)))[0];
    expect(textOf(link)).toMatch(/NSE\/BSE market feed/);
    expect(textOf(link)).not.toMatch(/Economics desk/);
    link.props.onClick();
    expect(onOpen).toHaveBeenCalledWith({ tab: 'economics', feature: 'NSE/BSE Delayed Market Feed' });
  });
});
