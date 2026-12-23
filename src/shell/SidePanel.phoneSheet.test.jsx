// F521 (NAV-2): on a phone the open Desk or Record view is a sheet above the page and its bars, not a block stacked
// under an 88-row table. Node has no DOM: the markup is rendered with the phone layout stubbed, the Back wiring runs in
// the hook harness against fakeHistory.js, the focus and inert rules run on a small fake tree, and the sheet's layer
// order and tap size are read from the stylesheet.
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ phone: false }));
vi.mock('../ai/usePhoneLayout.js', async (orig) => ({ ...(await orig()), default: () => fake.phone }));
vi.mock('../ai/AiPanel.jsx', () => ({ default: () => <div data-ai-panel="" /> }));
vi.mock('./RailContent.jsx', () => ({ default: (p) => <div data-rail={p.view} />, railClasses: () => 'right-rail' }));
const { default: SidePanel, escapeOwnerOpen, holdSheet, sheetShown } = await import('./SidePanel.jsx');

const panel = (state, extra = {}) => ({
  state: { open: true, collapsed: false, mounted: ['record'], active: 'record', ...state }, act: () => {}, seed: null, consumeSeed: () => {},
  expanded: false, userExpanded: false, setUserExpanded: () => {}, citation: { open: false }, setCitation: () => {}, citationExpanded: false, ...extra,
});
const render = (state, props = {}) => renderToStaticMarkup(<SidePanel panel={panel(state)} hasRail feed={{ feature: 'Open Fronts' }} selected={{ id: 1 }} lang="en" {...props} />);
const aside = (html) => /<aside[^>]*>/.exec(html)[0];
afterEach(() => { fake.phone = false; });

describe('NAV-2: the record panel on a phone', () => {
  it('is a modal sheet while Record is open, with a Close button', () => {
    fake.phone = true;
    const html = render({});
    expect(aside(html)).toMatch(/class="side-panel is-sheet"/);
    expect(aside(html)).toMatch(/role="dialog"/);
    expect(aside(html)).toMatch(/aria-modal="true"/);
    expect(html).toMatch(/class="side-panel-collapse"[^>]*aria-label="Close"/);
  });

  it('the Desk view opened from the slim bar is the same sheet; AI and the collapsed bar are not', () => {
    fake.phone = true;
    expect(aside(render({ active: 'desk', mounted: ['desk'] }))).toMatch(/is-sheet/);
    expect(aside(render({ active: 'ai', mounted: ['ai'] }))).not.toMatch(/is-sheet|role=/);
    expect(aside(render({ open: false, collapsed: true }))).not.toMatch(/is-sheet|role=/);
    expect(aside(render({ active: 'ai', mounted: ['ai'] }, { hasRail: false }))).not.toMatch(/is-sheet/);
  });

  it('wider than a phone the panel is unchanged: docked, no dialog role, Collapse', () => {
    const html = render({});
    expect(aside(html)).toBe('<aside class="side-panel" aria-label="Side panel">');
    expect(html).toMatch(/class="side-panel-collapse"[^>]*aria-label="Collapse the panel"/);
    expect(sheetShown({ phone: false, hasRail: true, open: true, collapsed: false, active: 'record' })).toBe(false);
  });

  it('gives the docked contextual chat the same return action as the phone header', () => {
    const html = render({ active: 'ai', mounted: ['ai'], billReturn: 'search' }, { researchBackLabel: 'Back to search' });
    expect(html).toMatch(/class="side-panel-collapse is-bill-back"[^>]*aria-label="Back to search"/);
    expect(html).not.toContain('Collapse the panel');
  });

  it('the sheet takes Escape itself: being a dialog does not make it a popup that owns the key', () => {
    const sheet = { contains: (el) => el === sheet };
    const doc = { querySelectorAll: () => [sheet] };
    expect(escapeOwnerOpen(doc, sheet)).toBe(false);
  });
});

describe('F525: the phone sheet', () => {
  it('(3) has no Expand: it already fills the screen; the docked panel keeps it', () => {
    fake.phone = true;
    expect(render({})).not.toMatch(/side-panel-expand/);
    fake.phone = false;
    expect(render({})).toMatch(/class="side-panel-expand"/);
  });

  it('(1) is not a sheet while a page covers the workspace (Live TV, the credits page)', () => {
    fake.phone = true;
    expect(sheetShown({ phone: true, hasRail: true, open: true, collapsed: false, active: 'record', covered: true })).toBe(false);
    expect(aside(render({}, { covered: true }))).not.toMatch(/is-sheet|role=/);
    expect(aside(render({}, { covered: false }))).toMatch(/is-sheet/);
  });

  it('(2) tells the shell when it opens and closes, so the workspace class does not need :has()', async () => {
    vi.resetModules();
    const { harness } = await import('./hookHarness.js');
    vi.doMock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
    globalThis.window = { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} };
    globalThis.document = { activeElement: null, body: {}, addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };
    try {
      fake.phone = true;
      harness.reset();
      const { default: Panel } = await import('./SidePanel.jsx');
      const reports = [];
      const props = { panel: panel({}), hasRail: true, feed: { feature: 'Open Fronts' }, selected: { id: 1 }, lang: 'en', onSheetChange: (v) => reports.push(v) };
      harness.render(Panel, props);
      expect(reports).toEqual([true]);
      harness.render(Panel, { ...props, covered: true });
      expect(reports).toEqual([true, false]);
      harness.unmount();
      expect(reports.at(-1)).toBe(false);
    } finally {
      vi.doUnmock('react');
      vi.resetModules();
      delete globalThis.window; delete globalThis.document;
    }
  });
});

describe('NAV-2: focus and the page behind the sheet', () => {
  // A minimal element: children, parent, inert, focus.
  const el = (name, parent = null) => {
    const n = { name, parentElement: parent, children: [], inert: false, isConnected: true, focused: 0, focus() { doc.activeElement = n; n.focused += 1; } };
    if (parent) parent.children.push(n);
    return n;
  };
  let doc;
  const tree = () => {
    doc = { activeElement: null, documentElement: { style: { overflow: '' } } };
    const body = el('body'); doc.body = body;
    const root = el('root', body); const header = el('header', root); const ws = el('workspace', root); const nav = el('nav', root);
    const main = el('main', ws); const row = el('row', main); const sheet = el('sheet', ws); const close = el('close', sheet);
    sheet.ownerDocument = doc; sheet.querySelector = (s) => (s === '.side-panel-collapse' ? close : null);
    const portal = el('portal', body);
    return { body, root, header, ws, nav, main, row, sheet, close, portal };
  };

  it('moves focus to Close, makes everything else inert and stops the page scrolling; closing restores all and refocuses the row', () => {
    const t = tree();
    t.row.focus();
    const release = holdSheet(t.sheet);
    expect(doc.activeElement).toBe(t.close);
    expect([t.header, t.nav, t.main, t.portal].every((n) => n.inert)).toBe(true);
    expect([t.sheet, t.ws, t.root, t.close].some((n) => n.inert)).toBe(false);
    expect(doc.documentElement.style.overflow).toBe('hidden');
    release({ refocus: true });
    expect([t.header, t.nav, t.main, t.portal].some((n) => n.inert)).toBe(false);
    expect(doc.documentElement.style.overflow).toBe('');
    expect(doc.activeElement).toBe(t.row);
  });

  it('leaves alone what was inert already, and does not refocus the row when the chat takes over', () => {
    const t = tree();
    t.nav.inert = true;
    t.row.focus();
    const release = holdSheet(t.sheet);
    release({ refocus: false });
    expect(t.nav.inert).toBe(true);
    expect(doc.activeElement).toBe(t.close);
  });
});

describe('NAV-2: Android Back closes the sheet (F512 helper)', () => {
  it('holds a history entry on a phone and collapses the panel on Back; nothing on a desktop', async () => {
    vi.resetModules();
    const { harness } = await import('./hookHarness.js');
    vi.doMock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
    const { fakeHistoryWindow, addRouter } = await import('./fakeHistory.js');
    const resets = []; // each run imports its own backStack.js (modules are reset between runs)
    const run = async (phone) => {
      harness.reset();
      const win = fakeHistoryWindow('https://x.test/app#/global/open-fronts');
      globalThis.window = win;
      globalThis.document = { activeElement: null, body: {}, addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };
      const { pageBackStack, resetPageBackStackForTests } = await import('./backStack.js');
      resets.push(resetPageBackStackForTests);
      pageBackStack();
      addRouter(win);
      fake.phone = phone;
      const { default: Panel } = await import('./SidePanel.jsx');
      const acts = [];
      harness.render(Panel, { panel: panel({}, { act: (a) => acts.push(a) }), hasRail: true, feed: { feature: 'Open Fronts' }, selected: { id: 1 }, lang: 'en' });
      return { win, acts };
    };
    try {
      const phone = await run(true);
      expect(phone.win.entries).toHaveLength(2);
      phone.win.history.back(); phone.win.settle();
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(phone.acts).toEqual([{ type: 'collapse' }]);
      expect(phone.win.routerPops).toBe(0);
      harness.unmount();
      vi.resetModules();
      const desk = await run(false);
      expect(desk.win.entries).toHaveLength(1);
      harness.unmount();
    } finally {
      resets.forEach((reset) => reset());
      vi.doUnmock('react');
      vi.resetModules();
      delete globalThis.window; delete globalThis.document;
    }
  });
});

describe('NAV-2: the sheet in the phone stylesheet', () => {
  const css = postcss.parse(readFileSync(new URL('./mobileNav.css', import.meta.url), 'utf8'));
  const phoneRule = (selector) => {
    let found = null;
    css.walkRules((r) => { if (r.selector === selector && r.parent?.type === 'atrule' && /max-width:\s*768px/.test(r.parent.params)) found = r; });
    return found;
  };
  const decls = (rule, prop) => (rule ? rule.nodes.filter((d) => d.prop === prop).map((d) => d.value) : []);

  it('is fixed over the whole screen, above the header (500) and the bottom nav (900), below the drawer (939)', () => {
    const sheet = phoneRule('.side-panel.is-sheet');
    expect(decls(sheet, 'position')).toEqual(['fixed']);
    const z = Number(decls(sheet, 'z-index')[0]);
    expect(z).toBeGreaterThan(900);
    expect(z).toBeLessThan(939);
    // 100vh first as the fallback, 100dvh last so it wins where supported.
    expect(decls(sheet, 'height').map((v) => /100(d?)vh/.exec(v)?.[0])).toEqual(['100vh', '100dvh']);
    expect(decls(sheet, 'padding-top').join()).toMatch(/--sat/);
    expect(decls(sheet, 'padding-bottom').join()).toMatch(/--sab/);
    // The workspace is its own stacking context (index.css, z-index: 0); while the sheet is open it gives that up.
    expect(decls(phoneRule('.workspace:has(> .side-panel.is-sheet)'), 'z-index')).toEqual(['auto']);
  });

  it('F525 (2): the workspace class the shell sets does what the :has() rule does, without :has()', () => {
    expect(decls(phoneRule('.workspace.has-record-sheet'), 'z-index')).toEqual(['auto']);
  });

  it('its Close is a 44 by 44 px target', () => {
    const close = phoneRule('.side-panel.is-sheet .side-panel-actions .side-panel-collapse');
    expect(decls(close, 'width')).toEqual(['44px']);
    expect(decls(close, 'height')).toEqual(['44px']);
  });
});
