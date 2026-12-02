// F512: a model of a browser's session history for node tests (vitest runs without a DOM here): entries and an index,
// traversals that run when the test says (as the browser runs them after the script returns), popstate and hashchange
// (a fragment navigation fires both, popstate first),
// listeners on window in the order they were added, capture or not (as headless Chrome ran them, measured for F512), and
// stopImmediatePropagation. addRouter() adds a plain popstate listener that stands for the app's routers (App.jsx,
// TerminalShell) and counts what they hear; the app adds them after the Back stack starts listening (App.jsx).
export function fakeHistoryWindow(url = 'https://x.test/app#/livetv') {
  const list = [{ url, state: null }];
  let index = 0;
  let traversals = [];
  const listeners = [];
  const w = {
    unloaded: false,
    routerPops: 0,
    addEventListener(type, fn, capture = false) { listeners.push({ type, fn, capture: Boolean(capture) }); },
    removeEventListener(type, fn) { const i = listeners.findIndex((l) => l.type === type && l.fn === fn); if (i >= 0) listeners.splice(i, 1); },
    dispatch(type) {
      let stopped = false;
      const event = { type, stopImmediatePropagation() { stopped = true; } };
      const order = listeners.filter((l) => l.type === type);
      for (const l of order) { if (stopped) break; l.fn(event); }
    },
    location: { get href() { return list[index].url; } },
    history: {
      get state() { return list[index].state; },
      get length() { return list.length; },
      pushState(state, _t, next) { list.splice(index + 1); list.push({ url: next ?? list[index].url, state }); index = list.length - 1; },
      replaceState(state, _t, next) { list[index] = { url: next ?? list[index].url, state }; },
      back() { traversals.push(-1); },
      forward() { traversals.push(1); },
      go(n) { traversals.push(n); },
    },
    /** Runs the queued traversals, as the browser does after the script returns. */
    settle() {
      for (let guard = 0; traversals.length && guard < 20; guard += 1) {
        const [n] = traversals.splice(0, 1);
        const to = index + n;
        if (to < 0) { w.unloaded = true; continue; }
        if (to >= list.length) continue;
        const hashMoved = list[to].url !== list[index].url;
        index = to;
        w.dispatch('popstate');
        if (hashMoved) w.dispatch('hashchange');
      }
    },
    // A fragment navigation (location.hash = ...): a new entry, then popstate and hashchange, as Chrome fires them.
    navigate(next) { list.splice(index + 1); list.push({ url: next, state: null }); index = list.length - 1; w.dispatch('popstate'); w.dispatch('hashchange'); },
    /** A reload: the same entries and position (history.state survives), a new document with no listeners. */
    reload() { listeners.splice(0); traversals = []; },
    get index() { return index; },
    get entries() { return list; },
  };
  // Every media query answers `phone` (a phone-width window), so the surfaces' phone gates can be turned off.
  w.phone = true;
  w.matchMedia = () => ({ get matches() { return w.phone; }, addEventListener() {}, removeEventListener() {} });
  return w;
}

// Microtasks are run by hand so each step is explicit.
export function historySetup(createBackStack, url) {
  const win = fakeHistoryWindow(url);
  const tasks = [];
  const stack = createBackStack(win, { schedule: (fn) => tasks.push(fn), setTimer: () => {} });
  stack.listen();
  addRouter(win);
  const microtasks = () => { while (tasks.length) tasks.shift()(); };
  const tick = () => { microtasks(); win.settle(); microtasks(); };
  return { win, stack, tick, microtasks };
}


/** The app's routers, added after the stack listens (as App.jsx orders it). */
export function addRouter(win) { win.addEventListener('popstate', () => { win.routerPops += 1; }); }
