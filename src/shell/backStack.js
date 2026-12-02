/**
 * F512: Back closes the topmost sheet or overlay on phones (docs/specs/2026-12-02-mobile-interaction-fixes.md).
 * The contract is in docs/design.md (phone section, "The Back stack").
 *
 * An open overlay owns one history entry: the same address (the hash is never changed), with a marker in its state.
 * Back moves off that entry; the popstate is caught here and stopped (stopImmediatePropagation) before the app's
 * routers and the page-view counter hear it, and the overlays whose entries were left are closed, topmost first.
 * Listeners on window run in the order they were added (headless Chrome, measured: a capture listener added later
 * does NOT run first), so the page's stack must start listening before any router: App.jsx calls pageBackStack() when
 * it is first evaluated, before any effect. Closed by its own UI (X, scrim, Escape, a pick), an
 * overlay gives its entry back with history.go(-n), but only while that entry is still the current one: if the close
 * came with a navigation (a pick that opens another page), the entry stays behind as a stale one, and Back from the
 * new page steps over it. Forward onto an entry never reopens anything.
 */
import { useEffect, useRef } from 'react';

const KEY = 'nterBack';
// Our own Back (history.go) normally arrives at once; this only unblocks opens if it never does.
const SETTLE_MS = 400;

const markerOf = (state) => {
  const m = state && typeof state === 'object' ? state[KEY] : null;
  return m && typeof m === 'object' && typeof m.id === 'string' && Number.isFinite(m.n) ? m : null;
};
const sameMarker = (a, b) => (a === null && b === null) || (a !== null && b !== null && a.id === b.id && a.n === b.n);

/**
 * The stack for one window. `open(onBack)` returns a handle; `release(handle)` says its overlay closed by itself;
 * `revive(handle)` takes a just-released handle back (React strict mode runs an effect's cleanup and the effect again
 * in one commit: the entry is kept, nothing moves in history).
 */
export function createBackStack(win, { schedule = (fn) => queueMicrotask(fn), setTimer = (fn, ms) => setTimeout(fn, ms) } = {}) {
  const id = Math.random().toString(36).slice(2, 10);
  let seq = 0;
  let entries = []; // { n, onBack, live }, bottom first; each has one history entry
  let queued = []; // handles opened while our own Back was in flight: pushed when it lands
  let inflight = 0;
  let flushPlanned = false;
  let listening = false;
  let lastHref = '';
  let lastMarker = null;

  const href = () => win.location.href;
  const observe = () => { lastHref = href(); lastMarker = markerOf(win.history.state); };
  const posOf = (m) => (m && m.id === id ? m.n : -1); // a marker of another page load sits below everything of ours
  const isLive = (m) => Boolean(m && m.id === id && entries.some((e) => e.n === m.n));

  function push(handle) {
    const base = win.history.state;
    handle.n = ++seq;
    win.history.pushState({ ...(base && typeof base === 'object' ? base : {}), [KEY]: { id, n: handle.n } }, '', href());
    entries.push(handle);
    observe();
  }

  function settle() {
    if (inflight > 0) inflight -= 1;
    if (inflight === 0) { const next = queued; queued = []; next.forEach((h) => { if (h.live) push(h); }); }
  }

  // Entries closed by their own UI leave history from the top down, so a closed one under an open one waits.
  function flush() {
    flushPlanned = false;
    let k = entries.length;
    while (k > 0 && !entries[k - 1].live) k -= 1;
    const gone = entries.slice(k);
    if (!gone.length) return;
    entries = entries.slice(0, k);
    const current = markerOf(win.history.state);
    if (current && current.id === id && current.n === gone[gone.length - 1].n && href() === lastHref) {
      inflight += 1;
      setTimer(() => { if (inflight > 0) settle(); }, SETTLE_MS);
      win.history.go(-gone.length);
    } else {
      observe(); // something navigated on top: the entries stay as stale ones
    }
  }
  const planFlush = () => { if (!flushPlanned) { flushPlanned = true; schedule(flush); } };

  function onPop(event) {
    const now = markerOf(win.history.state);
    const nowHref = href();
    if (nowHref !== lastHref) {
      // Another address: the routers' business. A marker of ours that is no longer open, reached from another address,
      // was reached by Back from a page opened on top of it (its lower neighbour has its own address): step over it.
      observe();
      if (now && !isLive(now)) win.history.back();
      return;
    }
    if (sameMarker(now, lastMarker)) return; // not a move between entries (a dispatched popstate): not ours
    event.stopImmediatePropagation?.();
    observe();
    if (inflight > 0) { settle(); return; }
    const pos = posOf(now);
    const left = entries.filter((e) => e.n > pos);
    entries = entries.filter((e) => e.n <= pos);
    for (let i = left.length - 1; i >= 0; i -= 1) { left[i].popped = true; if (left[i].live) left[i].onBack(); }
    planFlush(); // a closed entry that was under the ones just left is now on top
  }

  function listen() {
    if (listening) return;
    listening = true;
    observe();
    win.addEventListener('popstate', onPop);
  }

  return {
    /** Starts listening for popstate (idempotent). Must happen before the routers add theirs. */
    listen,
    open(onBack) {
      listen();
      const handle = { n: 0, onBack, live: true, popped: false };
      if (inflight > 0) queued.push(handle); else push(handle);
      return handle;
    },
    release(handle) {
      if (!handle || !handle.live) return;
      handle.live = false;
      if (handle.popped) return;
      if (queued.includes(handle)) { queued = queued.filter((h) => h !== handle); return; }
      if (entries.includes(handle)) planFlush();
    },
    revive(handle) {
      if (!handle || handle.live || handle.popped || !(entries.includes(handle) || queued.includes(handle))) return false;
      handle.live = true;
      return true;
    },
    /** How many overlays hold an entry now (tests, and anything that must know whether one is open). */
    depth: () => entries.filter((e) => e.live).length + queued.filter((h) => h.live).length,
  };
}

const stacks = new WeakMap();
/** The page's one stack, listening from its creation; null where there is no window with history (server rendering, node tests). */
export function pageBackStack() {
  if (typeof window === 'undefined' || typeof window.history?.pushState !== 'function' || typeof window.addEventListener !== 'function') return null;
  if (!stacks.has(window)) {
    const stack = createBackStack(window);
    stack.listen();
    stacks.set(window, stack);
  }
  return stacks.get(window);
}

/** The shell's phone width (mobileNav.css, TerminalShell, usePhoneLayout). */
export const PHONE_QUERY = '(max-width: 768px)';
/** Whether the window matches a phone query now; false without a window, so desktop behaviour is the default. */
export function phoneNow(query = PHONE_QUERY) {
  try { return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches === true; } catch { return false; }
}

/**
 * While `open` is true the overlay holds one history entry; Back calls `onBack` (which should close it). Pass `open`
 * already gated on the phone condition: false pushes nothing. `stack` is for tests.
 */
export function useBackClose(open, onBack, stack = undefined) {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const handleRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const s = stack === undefined ? pageBackStack() : stack;
    if (!s) return undefined;
    if (!s.revive(handleRef.current)) handleRef.current = s.open(() => onBackRef.current?.());
    const handle = handleRef.current;
    return () => s.release(handle);
  }, [open, stack]);
}
