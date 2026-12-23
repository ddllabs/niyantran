// F511: shell and navigation on phones. Behaviour of the drawer's dismiss rules and the chat's keep zones in node
// (fake elements), and the stylesheet rules whose rendered effect was measured in Chrome at 320 to 1100 px.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { harness } from './hookHarness.js';
import { PHONE_QUERY } from '../ai/usePhoneLayout.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const { default: DeskRail } = await import('./DeskRail.jsx');
const { chatKeepZones, closeSourceSheet } = await import('./SidePanel.jsx');
const { attachOutsideClose, isOutsideTarget } = await import('../ai/citationOverlayModel.js');

afterEach(() => { harness.unmount(); harness.reset(); harness.refFactory = null; });

/** An element that answers `closest` for a few simple selectors (class, [attr="v"]). */
const node = (classes = [], attrs = {}, parent = null) => ({
  classes, attrs, parent, isConnected: true,
  contains(other) { for (let at = other; at; at = at.parent) if (at === this) return true; return false; },
  closest(selector) {
    const tests = selector.split(',').map((s) => s.trim());
    for (let at = this; at; at = at.parent) {
      if (tests.some((t) => (t.startsWith('.') && at.classes.includes(t.slice(1))) || (/^\[([\w-]+)\]$/.test(t) && t.slice(1, -1) in at.attrs) || (/^\[([\w-]+)="([^"]*)"\]$/.test(t) && at.attrs[t.match(/^\[([\w-]+)="([^"]*)"\]$/)[1]] === t.match(/^\[([\w-]+)="([^"]*)"\]$/)[2]))) return at;
    }
    return null;
  },
});

describe('SHELL-7: the drawer leaves its own controls to close it', () => {
  const openRail = () => {
    const listeners = {};
    const doc = { activeElement: null, addEventListener: (t, fn) => { listeners[t] = fn; }, removeEventListener() {}, querySelector: () => null };
    const nav = { ownerDocument: doc, querySelector: () => ({ focus() {} }), contains: () => false, addEventListener: (t, fn) => { listeners[`nav:${t}`] = fn; }, removeEventListener() {} };
    harness.refFactory = () => nav;
    const onOpenChange = vi.fn();
    harness.render(DeskRail, { tab: 'national', lang: 'en', tabs: [], onDesk() {}, open: true, onOpenChange });
    return { listeners, onOpenChange };
  };

  it('a press on the phone menu button or Desks (they control the drawer) does not close it first, so their click can', () => {
    const { listeners, onOpenChange } = openRail();
    const hamburger = node(['nter-mob-hamburger'], { 'aria-controls': 'desk-rail' });
    listeners.mousedown({ target: hamburger });
    listeners['nav:focusout']({ relatedTarget: hamburger });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('a press anywhere else still closes it', () => {
    const { listeners, onOpenChange } = openRail();
    listeners.mousedown({ target: node(['main-col']) });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('SHELL-5: the drawer and its scrim are not "outside" the chat', () => {
  const body = node(['body']);
  const aside = node(['side-panel'], {}, body);
  const rail = node(['desk-rail'], {}, body);
  const entry = node([], {}, rail);
  const scrim = node(['desk-rail-scrim'], {}, body);
  const desk = node(['main-col'], {}, body);
  const docAt = (phone) => ({
    defaultView: { matchMedia: (q) => ({ matches: phone && q === PHONE_QUERY }) },
    querySelector: (s) => ({ '.desk-rail.open': rail, '.desk-rail': rail, '.desk-rail-scrim': scrim })[s] || null,
  });
  const doc = docAt(true);

  it('a tap on a drawer entry or on the scrim keeps the chat; a tap on the desk does not', () => {
    const keepZones = chatKeepZones(doc, aside);
    expect(isOutsideTarget(entry, { keepZones })).toBe(false);
    expect(isOutsideTarget(scrim, { keepZones })).toBe(false);
    expect(isOutsideTarget(desk, { keepZones })).toBe(true);
  });
});

describe('review fixes 2 and 3: portalled history, and the rail on a desktop', () => {
  const body = node(['body']);
  const aside = node(['side-panel'], {}, body);
  const rail = node(['desk-rail'], {}, body);
  const entry = node([], {}, rail);
  const portal = node([], { 'data-panel-portal': '' }, body);
  const historyRow = node([], {}, portal);
  const historyScrim = node(['ai-v2-history-scrim'], { 'data-panel-portal': '' }, body);
  const docAt = (phone) => ({
    defaultView: { matchMedia: (q) => ({ matches: phone && q === PHONE_QUERY }) },
    querySelector: (s) => ({ '.desk-rail.open': rail, '.desk-rail': rail })[s] || null,
  });

  it('a tap on a portalled history row or its scrim (data-panel-portal) is not outside the chat', () => {
    const keepZones = chatKeepZones(docAt(true), aside);
    expect(isOutsideTarget(historyRow, { keepZones })).toBe(false);
    expect(isOutsideTarget(historyScrim, { keepZones })).toBe(false);
  });

  it('...and the whole outside-close sequence on a history row does not dismiss the chat', () => {
    const listeners = {};
    const doc = { ...docAt(true), addEventListener: (t, fn) => { listeners[t] = fn; }, removeEventListener() {} };
    const onOutside = vi.fn();
    attachOutsideClose(doc, { zones: () => chatKeepZones(doc, aside), onOutside });
    for (const type of ['pointerdown', 'pointerup', 'click']) listeners[type]({ target: historyRow, button: 0 });
    expect(onOutside).not.toHaveBeenCalled();
  });

  it('on a desktop the always-present rail is not a keep zone: a click on a desk still dismisses the chat, as on main', () => {
    const keepZones = chatKeepZones(docAt(false), aside);
    expect(isOutsideTarget(entry, { keepZones })).toBe(true);
    expect(isOutsideTarget(entry, { keepZones: chatKeepZones(docAt(true), aside) })).toBe(false);
  });
});

describe('SHELL-7: a tap on the source sheet\'s dim closes the source, as its Back does', () => {
  it('presses the viewer\'s own Back', () => {
    const back = { click: vi.fn() };
    closeSourceSheet({ querySelector: (s) => (s === '.ai-work-back' ? back : null) });
    expect(back.click).toHaveBeenCalledOnce();
    expect(() => closeSourceSheet(null)).not.toThrow();
  });
  it('the shell draws the dim outside the overlay (whose chat is inert) while a source is open', () => {
    const src = readFileSync(new URL('./SidePanel.jsx', import.meta.url), 'utf8');
    expect(src).toMatch(/<\/PanelOverlay>\s*\{\/\*[^]*?\*\/\}\s*\{citationExpanded \? <div className="cov-dim"[^>]*onClick=\{\(\) => closeSourceSheet\(viewerSlot\)\}/);
  });
});

// The rendered effect of these rules was measured in Chrome (harness outside the repo); these keep them in place.
const css = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
const phoneBlocks = (text) => [...text.matchAll(/@media \(max-width: 768px\)(?:\s*,[^{}]+)? \{([^]*?)\n\}/g)].map((m) => m[1]).join('\n');

describe('the phone stylesheet', () => {
  const nav = css('./mobileNav.css');
  it('SHELL-3: the chat height has the 100vh fallback first and 100dvh last', () => {
    const rule = nav.match(/\.terminal\.ai-open \.workspace\.ai-open,[^{]*\{([^}]*)\}/)[1];
    const heights = [...rule.matchAll(/height:\s*calc\((100d?vh)/g)].map((m) => m[1]);
    expect(heights).toEqual(['100vh', '100dvh']);
  });
  it('BP-2: a hidden workspace stays hidden with the chat open', () => {
    expect(phoneBlocks(nav)).toMatch(/\.terminal\.ai-open > \.workspace\.ai-open\[hidden\][^{]*\{\s*display:\s*none !important;/);
  });
  it('SHELL-2: the drawer and scrim are above the header (500) and end at the bottom nav plus the safe area', () => {
    const phone = phoneBlocks(nav);
    const z = (sel) => Number(phone.match(new RegExp(`${sel.replace(/[.>]/g, (c) => `\\${c}`)} \\{[^}]*z-index:\\s*(\\d+)`))[1]);
    expect(z('.terminal > .desk-rail.open')).toBeGreaterThan(500);
    expect(z('.terminal > .desk-rail-scrim')).toBeGreaterThan(500);
    expect(z('.terminal > .desk-rail.open')).toBeGreaterThan(z('.terminal > .desk-rail-scrim'));
    expect(phone).toMatch(/\.terminal > \.desk-rail\.open \{[^}]*bottom:\s*calc\(56px \+ var\(--sab, 0px\)\)/);
    expect(phone).toMatch(/\.terminal > \.desk-rail-scrim \{[^}]*bottom:\s*calc\(56px \+ var\(--sab, 0px\)\)/);
  });
  it('SHELL-1: the catalogue dialog is drawn while open although the top bar is hidden on phones', () => {
    expect(phoneBlocks(nav)).toMatch(/\.terminal \.topbar:has\(\.catalogue-dialog\[open\]\) \{[^}]*display:\s*block !important;[^}]*visibility:\s*hidden;/);
    expect(phoneBlocks(nav)).toMatch(/\.catalogue-dialog\[open\] \{\s*visibility:\s*visible;/);
  });
  it('SHELL-7: the source sheet clears the safe area and its dim is an element, not a box-shadow', () => {
    const overlay = phoneBlocks(css('./panel-overlay.css'));
    expect(overlay).not.toMatch(/100vmax/);
    expect(overlay).toMatch(/\.cov-viewer \{[^}]*padding-bottom:\s*var\(--sab, 0px\)/);
    expect(overlay).toMatch(/\.cov-dim \{[^}]*position:\s*fixed;[^}]*z-index:\s*99;/);
  });
  it('BP-3: from 769 px the utilities share the brand\'s row and the search gives way', () => {
    const dir = css('./deskDirectory.css');
    const block = dir.slice(dir.indexOf('@media(min-width:769px)'));
    expect(block).toMatch(/\.shell-header-utilities \{ flex:1 1 0;/);
    expect(block).toMatch(/\.desk-catalogue-search \{ flex:0 1 auto;min-width:0; \}/);
    expect(block).toMatch(/\.catalogue-open \{ max-width:100%; \}/);
  });
});
