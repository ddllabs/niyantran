// F512: the Back stack against a model of a browser's session history (entries, an index, asynchronous traversal,
// capture listeners on window before the others, stopImmediatePropagation). The app's routers are stood for by a plain
// popstate listener added before the stack's, as App.jsx and TerminalShell add theirs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness } from './hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const { createBackStack, useBackClose, pageBackStack, resetPageBackStackForTests } = await import('./backStack.js');
const { historySetup: setup, fakeHistoryWindow, addRouter } = await import('./fakeHistory.js');
afterEach(() => { resetPageBackStackForTests(); });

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
    expect(t.win.routerPops).toBe(2); // the navigation's own popstate, then the Back
  });
});

describe('the review cases (F512 fix round)', () => {
  let t;
  beforeEach(() => { t = setup(createBackStack); });

  it('1. releases that are not adjacent in history: only the top one is given back, the lower one is stepped over later', () => {
    // a running fact-check's guard G at Live TV; Ask AI writes the desk address D and closes Live TV; the chat M opens at D
    const g = t.stack.open(() => {});
    t.win.navigate('https://x.test/app#/desk/home');
    const m = t.stack.open(() => {}); // the chat's effect ran before Live TV's cleanup released G
    t.stack.release(g);
    t.tick();
    t.stack.release(m); // the chat's X
    t.tick();
    expect(t.win.location.href).toBe('https://x.test/app#/desk/home'); // not back on Live TV
    t.win.history.back(); t.tick(); // the next Back goes to Live TV's own entry, over the stale guard entry
    expect(t.win.location.href).toBe('https://x.test/app#/livetv');
    expect(t.win.index).toBe(0);
  });

  it('2. an open that races a step-over waits for it, so the reopened overlay is not closed', () => {
    const t2 = setup(createBackStack, 'https://x.test/app#/desk/home');
    const m1 = t2.stack.open(() => {});
    t2.win.navigate('https://x.test/app#/livetv');
    t2.stack.release(m1); // Live TV took the chat away: M1 stays behind as a stale entry
    t2.tick();
    const reopened = vi.fn();
    // the routers close Live TV on this Back and the chat opens again at once, in the same task
    t2.win.addEventListener('popstate', () => { if (t2.win.location.href.endsWith('#/desk/home') && t2.stack.depth() === 0) t2.stack.open(reopened); });
    t2.win.history.back(); t2.tick();
    expect(reopened).not.toHaveBeenCalled();
    expect(t2.stack.depth()).toBe(1);
    expect(t2.win.history.state?.nterBack).toBeTruthy(); // the chat's entry is the current one
  });

  it('3a. after a reload with an overlay open, the stale entry is stepped over: the next Back is not a dead press', () => {
    t.stack.open(() => {});
    t.win.reload();
    const fresh = createBackStack(t.win, { schedule: (fn) => fn(), setTimer: () => {} });
    fresh.listen();
    addRouter(t.win);
    t.win.settle();
    expect(t.win.index).toBe(0);
    t.win.history.back(); t.win.settle();
    expect(t.win.unloaded).toBe(true); // Back leaves, as on any page with nothing open
  });

  it('3b. Forward onto a closed overlay\'s entry, then Back: not a dead press', () => {
    t.stack.open(() => {});
    t.win.history.back(); t.tick();
    t.win.history.forward(); t.tick();
    expect(t.win.index).toBe(0); // stepped over again
    t.win.history.back(); t.tick();
    expect(t.win.unloaded).toBe(true);
  });

  it('3c. two stale entries in a row cost one Back, not one dead press each', () => {
    const a = t.stack.open(() => {});
    const b = t.stack.open(() => {});
    t.win.navigate('https://x.test/app#/credits');
    t.stack.release(a); t.stack.release(b);
    t.tick();
    t.win.history.back(); t.tick();
    expect(t.win.location.href).toBe('https://x.test/app#/livetv');
    expect(t.win.index).toBe(0);
  });
});

describe('a close and an open in one commit', () => {
  it('the closed overlay\'s entry goes first, then the new one is pushed: one entry, no closed one left under it', () => {
    const t = setup(createBackStack);
    const x = t.stack.open(() => {});
    t.stack.release(x);
    const y = vi.fn();
    t.stack.open(y);
    t.tick();
    expect(t.win.index).toBe(1);
    t.win.history.back(); t.tick();
    expect(y).toHaveBeenCalledTimes(1);
    expect(t.win.index).toBe(0);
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
  // That App.jsx creates the page stack when it is first evaluated is src/App.backStack.test.jsx (behavioural).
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

describe('a window without full history, and disposal (tests share one process: nothing may outlive its test)', () => {
  afterEach(() => { delete globalThis.window; });
  const timers = () => {
    const live = new Map();
    let next = 0;
    return { live, setTimer: (fn, ms) => { next += 1; live.set(next, { fn, ms }); return next; }, clearTimer: (id) => { live.delete(id); } };
  };
  const partialWindow = (history) => {
    const w = fakeHistoryWindow();
    w.history = { get state() { return history.state; }, pushState(state) { history.state = state; } };
    return w;
  };

  it('with no history.go, a UI close neither throws nor arms a timer: there is nothing to travel with', () => {
    const tm = timers();
    const tasks = [];
    const win = partialWindow({ state: null });
    const stack = createBackStack(win, { schedule: (fn) => tasks.push(fn), ...tm });
    const h = stack.open(() => {});
    stack.release(h);
    expect(() => { while (tasks.length) tasks.shift()(); }).not.toThrow();
    expect(stack.depth()).toBe(0);
    expect(tm.live.size).toBe(0);
  });

  it('with no history.go, a stale marker at start (a reload on an overlay\'s entry) is not stepped over and arms nothing', () => {
    const tm = timers();
    const win = partialWindow({ state: { nterBack: { id: 'earlier', n: 1 } } });
    const stack = createBackStack(win, { schedule: (fn) => fn(), ...tm });
    expect(() => stack.listen()).not.toThrow();
    expect(tm.live.size).toBe(0);
  });

  it('without pushState, open pushes nothing and does not throw', () => {
    const win = fakeHistoryWindow();
    win.history = { state: null, go() {} };
    const stack = createBackStack(win, { schedule: (fn) => fn(), setTimer: () => {} });
    expect(() => stack.release(stack.open(() => {}))).not.toThrow();
    expect(stack.depth()).toBe(0);
  });

  it('dispose cancels the settle timer, stops listening, and makes later calls no-ops', () => {
    const tm = timers();
    const tasks = [];
    const win = fakeHistoryWindow();
    const stack = createBackStack(win, { schedule: (fn) => tasks.push(fn), ...tm });
    addRouter(win);
    const h = stack.open(() => {});
    stack.release(h);
    while (tasks.length) tasks.shift()();
    expect(tm.live.size).toBe(1); // our own Back is in flight
    stack.dispose();
    expect(tm.live.size).toBe(0);
    win.settle(); // the traversal lands after disposal: the stack does not hear it, the routers do
    expect(win.routerPops).toBe(1);
    expect(() => stack.release(stack.open(() => {}))).not.toThrow();
    expect(win.entries).toHaveLength(2); // nothing pushed after disposal
  });

  it('a settle timer that fires after disposal does nothing', () => {
    const tm = timers();
    const tasks = [];
    const win = fakeHistoryWindow();
    const stack = createBackStack(win, { schedule: (fn) => tasks.push(fn), setTimer: tm.setTimer, clearTimer: () => {} });
    stack.release(stack.open(() => {}));
    while (tasks.length) tasks.shift()();
    const [{ fn }] = [...tm.live.values()];
    stack.dispose();
    win.history.replaceState({ nterBack: { id: 'stale', n: 9 } }, '', win.location.href); // a live stack would step over it
    fn();
    win.settle(); // only the release's own Back runs; a second one would leave the page
    expect(win.index).toBe(0);
    expect(win.unloaded).toBe(false);
  });

  it('resetPageBackStackForTests disposes the page stack: it stops listening and the next call makes a fresh one', () => {
    const win = fakeHistoryWindow();
    globalThis.window = win;
    const first = pageBackStack();
    first.open(() => {});
    const removed = vi.spyOn(win, 'removeEventListener');
    resetPageBackStackForTests();
    expect(removed).toHaveBeenCalledWith('popstate', expect.any(Function));
    const routerBefore = win.routerPops;
    addRouter(win);
    win.history.back(); win.settle();
    expect(win.routerPops).toBe(routerBefore + 1); // the disposed stack no longer stops the popstate
    const second = pageBackStack();
    expect(second).not.toBe(first);
    expect(second.depth()).toBe(0);
  });
});
