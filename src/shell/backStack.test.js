// F512: the Back stack against a model of a browser's session history (entries, an index, asynchronous traversal,
// capture listeners on window before the others, stopImmediatePropagation). The app's routers are stood for by a plain
// popstate listener added before the stack's, as App.jsx and TerminalShell add theirs.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness } from './hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const { createBackStack, useBackClose } = await import('./backStack.js');
const { historySetup: setup, fakeHistoryWindow, addRouter } = await import('./fakeHistory.js');
import { readFileSync } from 'node:fs';

describe('the Back stack', () => {
  let t;
  beforeEach(() => { t = setup(createBackStack); });

  it('pushes one entry on open, at the same address, with a marker and the base state kept', () => {
    t.win.history.replaceState({ nterDeskBack: true }, '', t.win.location.href);
    t.stack.open(() => {});
    expect(t.win.entries).toHaveLength(2);
    expect(t.win.location.href).toBe('https://x.test/app#/livetv');
    expect(t.win.history.state.nterDeskBack).toBe(true);
    expect(t.win.history.state.nterBack).toBeTruthy();
  });

  it('Back closes the overlay, stays on the page, and the routers do not hear it', () => {
    const onBack = vi.fn();
    t.stack.open(onBack);
    t.win.history.back();
    t.tick();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(t.win.index).toBe(0);
    expect(t.win.unloaded).toBe(false);
    expect(t.win.routerPops).toBe(0);
  });

  it('two nested overlays take two Backs, the topmost first', () => {
    const calls = [];
    t.stack.open(() => calls.push('drawer'));
    t.stack.open(() => calls.push('sheet'));
    expect(t.win.entries).toHaveLength(3);
    t.win.history.back(); t.tick();
    expect(calls).toEqual(['sheet']);
    t.win.history.back(); t.tick();
    expect(calls).toEqual(['sheet', 'drawer']);
    expect(t.win.index).toBe(0);
  });

  it('a close by its own UI gives its entry back once: net history unchanged, nothing else closed', () => {
    const lower = vi.fn();
    t.stack.open(lower);
    const h = t.stack.open(() => { throw new Error('must not be called'); });
    t.stack.release(h);
    t.tick();
    expect(t.win.index).toBe(1);
    expect(lower).not.toHaveBeenCalled();
    expect(t.win.routerPops).toBe(0);
    t.stack.release(h); // a second release is a no-op
    t.tick();
    expect(t.win.index).toBe(1);
  });

  it('does not go back when a navigation came on top of the closing overlay; Back from there steps over the stale entry', () => {
    const h = t.stack.open(() => {});
    t.stack.release(h);
    t.win.navigate('https://x.test/app#/credits'); // the pick opened another page before the close was flushed
    t.tick();
    expect(t.win.location.href).toBe('https://x.test/app#/credits');
    t.win.history.back(); t.tick();
    expect(t.win.index).toBe(0); // one Back: credits -> (stale entry, stepped over) -> the page
    expect(t.win.location.href).toBe('https://x.test/app#/livetv');
  });

  it('Forward after Back reopens nothing', () => {
    const onBack = vi.fn();
    t.stack.open(onBack);
    t.win.history.back(); t.tick();
    t.win.history.forward(); t.tick();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(t.stack.depth()).toBe(0);
    expect(t.win.routerPops).toBe(0);
  });

  it('closing a lower overlay while an upper one is open waits, then both entries go in one step', () => {
    const lower = t.stack.open(() => {});
    const upper = t.stack.open(() => {});
    t.stack.release(lower);
    t.tick();
    expect(t.win.index).toBe(2);
    t.stack.release(upper);
    t.tick();
    expect(t.win.index).toBe(0);
  });

  it('an open right after a UI close waits for that Back, so the new entry is not the one taken', () => {
    const first = t.stack.open(() => {});
    t.stack.release(first);
    t.microtasks(); // the close's history.go(-1) is queued, not yet run
    const second = vi.fn();
    t.stack.open(second);
    expect(t.win.entries).toHaveLength(2); // not pushed yet
    t.tick();
    expect(t.win.entries).toHaveLength(2);
    expect(t.win.index).toBe(1);
    t.win.history.back(); t.tick();
    expect(second).toHaveBeenCalledTimes(1);
    expect(t.win.index).toBe(0);
  });

  it('a released handle is revived within the same tick (strict mode): no history movement', () => {
    const h = t.stack.open(() => {});
    t.stack.release(h);
    expect(t.stack.revive(h)).toBe(true);
    t.tick();
    expect(t.win.entries).toHaveLength(2);
    expect(t.win.index).toBe(1);
    expect(t.stack.depth()).toBe(1);
  });

  it('a dispatched popstate (no move between entries) is left to the routers', () => {
    const onBack = vi.fn();
    t.stack.open(onBack);
    t.win.dispatch('popstate');
    expect(onBack).not.toHaveBeenCalled();
    expect(t.win.routerPops).toBe(1);
  });

  it('a Back that leaves for another address is the routers business', () => {
    t.win.navigate('https://x.test/app#/home');
    t.win.history.back(); t.tick();
    expect(t.win.routerPops).toBe(1);
  });
});

describe('listener order', () => {
  it('a stack that starts listening after the routers cannot keep a Back from them (why App.jsx creates it first)', () => {
    const win = fakeHistoryWindow();
    addRouter(win);
    const stack = createBackStack(win, { schedule: () => {}, setTimer: () => {} });
    stack.open(() => {});
    win.history.back(); win.settle();
    expect(win.routerPops).toBe(1);
  });
  it('App.jsx creates the page stack when it is first evaluated, before any effect adds a router', () => {
    const src = readFileSync(new URL('../App.jsx', import.meta.url), 'utf8');
    const call = src.search(/^pageBackStack\(\);$/m);
    expect(call).toBeGreaterThan(0);
    expect(call).toBeLessThan(src.indexOf('export default function App'));
  });
});

describe('useBackClose', () => {
  const mount = (stack, props) => harness.render(({ open, onBack }) => { useBackClose(open, onBack, stack); return null; }, props);
  beforeEach(() => { harness.reset(); harness.refFactory = null; });

  it('pushes nothing while closed, and nothing without a stack (desktop gate false, or no window)', () => {
    const t = setup(createBackStack);
    mount(t.stack, { open: false, onBack() {} });
    expect(t.win.entries).toHaveLength(1);
    harness.reset();
    expect(() => mount(null, { open: true, onBack() {} })).not.toThrow();
  });

  it('opens one entry, Back calls the latest onBack, and the close that follows moves nothing', () => {
    const t = setup(createBackStack);
    const first = vi.fn();
    const latest = vi.fn();
    mount(t.stack, { open: true, onBack: first });
    mount(t.stack, { open: true, onBack: latest });
    expect(t.win.entries).toHaveLength(2);
    t.win.history.back(); t.tick();
    expect(latest).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    mount(t.stack, { open: false, onBack: latest });
    t.tick();
    expect(t.win.index).toBe(0);
    expect(t.win.entries).toHaveLength(2); // the forward entry is the one Back left; it reopens nothing
  });

  it('a UI close gives the entry back', () => {
    const t = setup(createBackStack);
    mount(t.stack, { open: true, onBack() {} });
    mount(t.stack, { open: false, onBack() {} });
    t.tick();
    expect(t.win.index).toBe(0);
  });

  it('unmounting while open gives the entry back', () => {
    const t = setup(createBackStack);
    mount(t.stack, { open: true, onBack() {} });
    harness.unmount();
    t.tick();
    expect(t.win.index).toBe(0);
  });

  it('strict mode (cleanup and effect again in one commit) keeps the one entry', () => {
    const t = setup(createBackStack);
    mount(t.stack, { open: true, onBack() {} });
    harness.unmount();
    harness.i = 0;
    const s = harness.slots;
    // the effect runs again with the same refs, as React's strict-mode remount does
    for (const slot of s) if (slot && 'deps' in slot) slot.deps = undefined;
    mount(t.stack, { open: true, onBack() {} });
    t.tick();
    expect(t.win.entries).toHaveLength(2);
    expect(t.win.index).toBe(1);
  });
});
