// F503 (LTV-2): turning a phone crosses the 768px phone query (600px before F527 (1)) while a session runs. The panel's running controls and tabs
// must be the same DOM nodes on both sides (reordered, not remounted), and a focused Stop button or tab keeps focus.
// Assertions compare nodes as booleans: printing a fake node (it carries React's fibers) on a failure would never end.
// Real react-dom over a small fake DOM (the suite runs in node). The fake DOM applies the browser's focus fix-up: a
// focused node that is removed or moved loses focus to the body, as Chrome does.
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
const { FactCheckPanel } = await import('./FactCheckPanel.jsx');

const PHONE = '(max-width: 768px)';
let doc; let mq; let listeners; let root; let container;

function makeDoc() {
  const d = { nodeType: 9, nodeName: '#document', activeElement: null };
  const detach = (c) => {
    const p = c.parentNode;
    if (!p) return;
    if (d.activeElement && c.contains(d.activeElement)) d.activeElement = d.body; // the focus fix-up
    p.childNodes = p.childNodes.filter((x) => x !== c);
    c.parentNode = null;
  };
  const node = (type, name) => {
    const n = {
      nodeType: type, nodeName: name, tagName: type === 1 ? name : undefined, namespaceURI: 'http://www.w3.org/1999/xhtml',
      childNodes: [], parentNode: null, ownerDocument: d, attrs: {},
      style: { setProperty() {}, removeProperty() {} },
      get firstChild() { return n.childNodes[0] ?? null; },
      get lastChild() { return n.childNodes[n.childNodes.length - 1] ?? null; },
      get nextSibling() { const p = n.parentNode; return p ? p.childNodes[p.childNodes.indexOf(n) + 1] ?? null : null; },
      appendChild(c) { detach(c); c.parentNode = n; n.childNodes.push(c); return c; },
      insertBefore(c, b) {
        detach(c);
        c.parentNode = n;
        const i = n.childNodes.indexOf(b);
        if (i < 0) n.childNodes.push(c); else n.childNodes.splice(i, 0, c);
        return c;
      },
      removeChild(c) { detach(c); return c; },
      contains(x) { for (let y = x; y; y = y.parentNode) if (y === n) return true; return false; },
      setAttribute(k, v) { n.attrs[k] = String(v); }, removeAttribute(k) { delete n.attrs[k]; },
      getAttribute(k) { return k in n.attrs ? n.attrs[k] : null; }, hasAttribute(k) { return k in n.attrs; },
      addEventListener() {}, removeEventListener() {},
      focus() { d.activeElement = n; }, blur() { if (d.activeElement === n) d.activeElement = d.body; },
      querySelector() { return null; }, querySelectorAll() { return []; }, closest() { return null; }, matches() { return false; },
      getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; }, scrollIntoView() {},
      get textContent() { return n.childNodes.map((c) => (c.nodeType === 3 ? c.data : c.textContent)).join(''); },
      set textContent(v) { for (const c of [...n.childNodes]) detach(c); if (v !== '' && v != null) n.appendChild(d.createTextNode(String(v))); },
    };
    return n;
  };
  d.createElement = (t) => node(1, t.toUpperCase());
  d.createElementNS = (ns, t) => { const e = node(1, t); e.namespaceURI = ns; return e; };
  d.createTextNode = (t) => {
    const x = node(3, '#text');
    x.data = String(t);
    Object.defineProperty(x, 'nodeValue', { get: () => x.data, set: (v) => { x.data = v; } });
    return x;
  };
  d.documentElement = d.createElement('html');
  d.body = d.createElement('body');
  d.documentElement.appendChild(d.body);
  d.activeElement = d.body;
  d.getElementById = () => null;
  d.addEventListener = () => {}; d.removeEventListener = () => {};
  return d;
}

const all = (n) => [n, ...n.childNodes.flatMap(all)];
const stop = () => all(container).find((n) => n.attrs['data-fc'] === 'stop');
const activeTab = () => all(container).find((n) => n.attrs.role === 'tab' && n.attrs['aria-selected'] === 'true');

const noop = () => {};
const view = {
  flag: { available: true, creditsPerMinute: 500, userId: 'u' }, supported: true, ready: true, announcement: '', balance: 5000,
  capture: { route: 'microphone' }, // a phone: no tab sharing, heard through the microphone (the label moves on phones)
  session: {
    status: 'running', sessionId: 's', minutesBought: 5, creditsPerMinute: 500, creditsHeld: 2500, secondsLeft: 200, capture: 'microphone',
    transcript: [{ seq: 0, text: 'hello', startMs: 0 }], claims: [], silentFor: 0, skippedPieces: 0, droppedTurns: 0,
    budgetReached: false, final: null, endReason: null, error: null,
  },
};

async function mount(phone) {
  mq.matches = phone;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(container);
  await act(async () => {
    root.render(createElement(FactCheckPanel, {
      view, persistent: true, isMuted: false, onUnmute: noop, onConfirm: noop, onCancel: noop, onStop: noop, onRetry: noop, onDismiss: noop, onChoose: noop,
    }));
  });
}
async function turn(phone) {
  mq.matches = phone;
  await act(async () => { for (const f of [...listeners]) f({ matches: phone }); });
}

beforeEach(() => {
  doc = makeDoc();
  listeners = [];
  mq = {
    matches: false,
    addEventListener: (_n, f) => listeners.push(f), removeEventListener: (_n, f) => { listeners = listeners.filter((x) => x !== f); },
  };
  const win = Object.assign(new EventTarget(), {
    document: doc, HTMLIFrameElement: class {},
    matchMedia: (q) => (q === PHONE ? mq : { matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  doc.defaultView = win;
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = doc.createElement('div');
  doc.body.appendChild(container);
});
afterEach(async () => {
  if (root) await act(async () => { root.unmount(); });
  root = null;
  await new Promise((r) => { setTimeout(r, 5); }); // the panel's unmount looks at focus on a timer
  vi.unstubAllGlobals();
});

describe('F503 turning a phone while a session runs (the 768px query flips)', () => {
  for (const [from, to] of [[true, false], [false, true]]) {
    const name = (p) => (p ? 'phone' : 'wider');
    it(`${name(from)} to ${name(to)}: Stop is the same node and keeps focus`, async () => {
      await mount(from);
      const before = stop();
      expect(Boolean(before)).toBe(true);
      before.focus();
      await turn(to);
      expect(stop() === before, 'Stop is the same node').toBe(true);
      expect(doc.activeElement === before, 'focus stayed').toBe(true);
      await turn(from);
      expect(stop() === before, 'Stop is the same node').toBe(true);
      expect(doc.activeElement === before, 'focus stayed').toBe(true);
    });
    it(`${name(from)} to ${name(to)}: the active tab is the same node and keeps focus`, async () => {
      await mount(from);
      const before = activeTab();
      expect(Boolean(before)).toBe(true);
      before.focus();
      await turn(to);
      expect(activeTab() === before, 'the active tab is the same node').toBe(true);
      expect(doc.activeElement === before, 'focus stayed').toBe(true);
      await turn(from);
      expect(activeTab() === before, 'the active tab is the same node').toBe(true);
      expect(doc.activeElement === before, 'focus stayed').toBe(true);
    });
  }
  it('keeps the keyboard order equal to the visual order on each side: running controls first on a phone, tabs first wider', async () => {
    await mount(true);
    // Document order of the two (the keyboard order): 'stop' or 'tab' as each is met.
    const order = () => all(container).map((n) => (n === stop() ? 'stop' : n === activeTab() ? 'tab' : null)).filter(Boolean);
    expect(order()).toEqual(['stop', 'tab']);
    await turn(false);
    expect(order()).toEqual(['tab', 'stop']);
  });
  it('leaves focus alone when it was not in the row at the turn', async () => {
    await mount(true);
    const was = doc.activeElement; // the heading: the panel focuses it when a session opens
    expect(was === stop() || was === activeTab()).toBe(false);
    await turn(false);
    expect(doc.activeElement === was, 'focus where it was').toBe(true);
    doc.body.focus?.(); doc.activeElement = doc.body;
    await turn(true);
    expect(doc.activeElement === doc.body, 'focus left on the body').toBe(true);
  });
});
