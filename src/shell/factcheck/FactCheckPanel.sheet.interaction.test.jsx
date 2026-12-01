// F500 T3: the phone sheet's dialog behaviour, run with real effects (hookHarness.js) over a small fake page: focus moves
// in on open, Tab stays inside, Escape cancels, the rest of the page is inert while it is open, and on close the page is
// restored and focus returns to the start button. Where the phone query does not match, none of it happens.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness } from '../hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
const { Choose, PanelBody } = await import('./FactCheckPanel.jsx');

const PHONE = '(max-width: 600px)';
const noop = () => {};

// A fake element tree: body > [root > [topbar, main > [stage, panel > [head, body > [intro, sheet]]], nav], portal(inert)].
let doc;
const el = (name, kids = []) => {
  const n = {
    name, inert: false, children: kids, parentElement: null, ownerDocument: null,
    focus: vi.fn(() => { doc.activeElement = n; }),
    contains: (x) => x === n || kids.some((k) => k.contains(x)),
  };
  kids.forEach((k) => { k.parentElement = n; });
  return n;
};
let page; let listeners;
function buildPage() {
  const first = el('option1'); const last = el('cancel');
  const sheet = el('sheet', [first, last]);
  sheet.querySelectorAll = () => [first, last];
  const intro = el('intro');
  const head = el('head');
  const fcBody = el('fc-body', [intro, sheet]);
  const panel = el('panel', [head, fcBody]);
  const stage = el('stage');
  const main = el('main', [stage, panel]);
  const topbar = el('topbar'); const nav = el('nav');
  const root = el('root', [topbar, main, nav]);
  const portal = el('portal'); portal.inert = true;
  const body = el('body', [root, portal]);
  const entry = el('fc-entry');
  doc = { body, activeElement: body, getElementById: (id) => (id === 'fc-entry' ? entry : null) };
  for (const n of [first, last, sheet, intro, head, fcBody, panel, stage, main, topbar, nav, root, portal, body, entry]) n.ownerDocument = doc;
  // The page's one scroller (.ltv-main) and the pinned stage, at the positions a test sets.
  main.rectTop = 56; stage.rectTop = 56;
  main.getBoundingClientRect = () => ({ top: main.rectTop });
  stage.getBoundingClientRect = () => ({ top: stage.rectTop });
  main.scrollBy = vi.fn();
  main.querySelector = (sel) => (sel === '.ltv-player-stage' ? stage : null);
  sheet.closest = (sel) => (sel === '.ltv-main' ? main : null);
  return { first, last, sheet, intro, head, fcBody, panel, stage, main, topbar, nav, root, portal, body, entry };
}
const inertNames = () => ['first', 'last', 'sheet', 'intro', 'head', 'fcBody', 'panel', 'stage', 'main', 'topbar', 'nav', 'root', 'portal']
  .filter((k) => page[k].inert);

function setQuery(matches, calm = false) {
  listeners = [];
  const mq = { matches, addEventListener: (_t, fn) => listeners.push(fn), removeEventListener: (_t, fn) => { listeners = listeners.filter((f) => f !== fn); } };
  globalThis.window = { matchMedia: (q) => (q === PHONE ? mq : { matches: calm && q === '(prefers-reduced-motion: reduce)' }) };
  return mq;
}

beforeEach(() => {
  harness.reset();
  page = buildPage();
  globalThis.document = doc;
  harness.refFactory = () => page.sheet; // the sheet is the only ref Choose reads without a re-analysis
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  harness.refFactory = null;
  delete globalThis.document; delete globalThis.window;
});

const view = { flag: { available: true, creditsPerMinute: 500 }, balance: 20000, capture: { route: 'element', lastCapture: null } };
const props = (extra = {}) => ({ view, isMuted: false, onUnmute: noop, onConfirm: noop, onCancel: noop, covered: null, onShowPart: noop, sharing: false, ...extra });

describe('on a phone', () => {
  it('is a named modal dialog that takes focus when it opens', () => {
    setQuery(true);
    const out = harness.render(Choose, props());
    expect(out.props.role).toBe('dialog');
    expect(out.props['aria-modal']).toBe('true');
    expect(out.props['aria-label']).toBe('Choose a length');
    expect(out.props.tabIndex).toBe(-1);
    expect(page.sheet.focus).toHaveBeenCalledTimes(1);
    expect(doc.activeElement).toBe(page.sheet);
  });
  it('keeps focus where a re-analysis put it inside the sheet', () => {
    setQuery(true);
    // The re-analysis intro is Choose's first ref (inside the sheet): its effect focuses it before the sheet's runs.
    let n = 0;
    harness.refFactory = () => { n += 1; return n === 1 ? { focus: () => { doc.activeElement = page.first; } } : page.sheet; };
    harness.render(Choose, props({ reanalysis: { stretchId: 's', minutes: 5, fromS: 10, seek: 'ok', token: 1 } }));
    expect(page.sheet.focus).not.toHaveBeenCalled();
  });
  it('makes the rest of the page inert, and only that', () => {
    setQuery(true);
    harness.render(Choose, props());
    expect(inertNames().sort()).toEqual(['head', 'intro', 'nav', 'portal', 'stage', 'topbar'].sort());
  });
  it('Escape cancels and goes no further; Tab stays inside', () => {
    setQuery(true);
    const onCancel = vi.fn();
    const out = harness.render(Choose, props({ onCancel }));
    const esc = { key: 'Escape', stopPropagation: vi.fn(), preventDefault: vi.fn() };
    out.props.onKeyDown(esc);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(esc.stopPropagation).toHaveBeenCalled();
    doc.activeElement = page.last;
    const tab = { key: 'Tab', shiftKey: false, preventDefault: vi.fn() };
    out.props.onKeyDown(tab);
    expect(tab.preventDefault).toHaveBeenCalled();
    expect(doc.activeElement).toBe(page.first);
    const back = { key: 'Tab', shiftKey: true, preventDefault: vi.fn() };
    out.props.onKeyDown(back);
    expect(doc.activeElement).toBe(page.last);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
  it('on close restores the page and returns focus to the start button', () => {
    setQuery(true);
    harness.render(Choose, props());
    harness.unmount();
    expect(inertNames()).toEqual(['portal']); // the one that was inert before stays inert
    doc.activeElement = doc.body; // the sheet left the page with focus in it
    vi.runAllTimers();
    expect(page.entry.focus).toHaveBeenCalledTimes(1);
  });
  it('on close leaves focus alone when the user has already moved it', () => {
    setQuery(true);
    harness.render(Choose, props());
    harness.unmount();
    doc.activeElement = page.topbar;
    vi.runAllTimers();
    expect(page.entry.focus).not.toHaveBeenCalled();
  });
  it('turning the phone wider closes the dialog behaviour and restores the page', () => {
    const mq = setQuery(true);
    harness.render(Choose, props());
    expect(inertNames().length).toBeGreaterThan(1);
    mq.matches = false;
    listeners.forEach((fn) => fn());
    const out = harness.render(Choose, props());
    expect(out.props.role).toBeUndefined();
    expect(inertNames()).toEqual(['portal']);
  });
});

describe('on a phone, the video is pinned when the sheet opens', () => {
  it('scrolls the page scroller down until the stage sits at its top edge (selector in view)', () => {
    setQuery(true);
    page.stage.rectTop = 164; // the selector (108px) is still above the stage
    harness.render(Choose, props());
    expect(page.main.scrollBy).toHaveBeenCalledTimes(1);
    expect(page.main.scrollBy).toHaveBeenCalledWith({ top: 108, behavior: 'smooth' });
  });
  it('jumps instead of a smooth scroll when the reader prefers reduced motion', () => {
    setQuery(true, true);
    page.stage.rectTop = 164;
    harness.render(Choose, props());
    expect(page.main.scrollBy).toHaveBeenCalledWith({ top: 108, behavior: 'auto' });
  });
  it('does not move when the stage is already pinned, and never scrolls up', () => {
    for (const top of [56, 50, 56.4]) {
      harness.reset(); page = buildPage(); globalThis.document = doc; harness.refFactory = () => page.sheet;
      setQuery(true);
      page.stage.rectTop = top;
      harness.render(Choose, props());
      expect(page.main.scrollBy).not.toHaveBeenCalled();
    }
  });
  it('does not scroll back on close, nor again on a re-render', () => {
    setQuery(true);
    page.stage.rectTop = 164;
    harness.render(Choose, props());
    harness.render(Choose, props());
    harness.unmount();
    vi.runAllTimers();
    expect(page.main.scrollBy).toHaveBeenCalledTimes(1);
  });
  it('not on a phone: no scroll', () => {
    setQuery(false);
    page.stage.rectTop = 164;
    harness.render(Choose, props());
    expect(page.main.scrollBy).not.toHaveBeenCalled();
  });
});

describe('not on a phone', () => {
  for (const [name, setup] of [['query not matching', () => setQuery(false)], ['no window', () => {}]]) {
    it(`${name}: no dialog, no focus move, nothing inert, no key handling`, () => {
      setup();
      const onCancel = vi.fn();
      const out = harness.render(Choose, props({ onCancel }));
      expect(out.props.role).toBeUndefined();
      expect(out.props.tabIndex).toBeUndefined();
      expect(out.props.onKeyDown).toBeUndefined();
      expect(out.props.className).toBe('fc-choose');
      expect(page.sheet.focus).not.toHaveBeenCalled();
      expect(inertNames()).toEqual(['portal']);
      harness.unmount();
      vi.runAllTimers();
      expect(page.entry.focus).not.toHaveBeenCalled();
    });
  }
});

describe('the panel around it', () => {
  const panelProps = (status) => ({
    view: { flag: { available: true, creditsPerMinute: 500 }, supported: true, ready: true, announcement: '', balance: 20000, rechecks: {},
      session: { status, transcript: [], claims: [], secondsLeft: 0, silentFor: 0, skippedPieces: 0, droppedTurns: 0, error: null } },
    isMuted: false, onUnmute: noop, onConfirm: noop, onCancel: noop, onStop: noop, onRetry: noop, onDismiss: noop,
  });
  const headingFocus = () => {
    const calls = [];
    harness.refFactory = () => ({ focus: () => calls.push('focus'), scrollIntoView: () => calls.push('scroll') });
    return calls;
  };
  it('on a phone the heading (behind the sheet) does not take focus when the start screen opens', () => {
    setQuery(true);
    const calls = headingFocus();
    harness.render(PanelBody, panelProps('choosing'));
    expect(calls).toEqual([]);
  });
  it('on a wider window the heading takes focus as before', () => {
    setQuery(false);
    const calls = headingFocus();
    harness.render(PanelBody, panelProps('choosing'));
    expect(calls).toEqual(['focus']);
  });
});
