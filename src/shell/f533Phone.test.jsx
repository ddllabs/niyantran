// F533 (docs/plans/2026-12-02-mobile-closeout.md): the shell's phone fixes that live in markup and stylesheets. Node has
// no layout engine, so the markup is rendered to a string and the rules are read with postcss; the browser check of the
// same items is in the task's evidence report. Every phone rule is inside @media (max-width: 768px) (or the coarse
// pointer, for the search's Close), so nothing changes from 769 px up.
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import DeskRail, { RailClose, RailLiveTv } from './DeskRail.jsx';
import PersonaChooser from './PersonaChooser.jsx';
import { TABS } from '../desks/catalog.js';

const sheet = (file) => postcss.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const PHONE = /max-width:\s*768px/;
/** The declarations of `selector` in a rule inside a phone media query (the last one wins, as in the cascade). */
function phoneDecl(css, selector, prop) {
  let value;
  css.walkRules((r) => {
    if (r.selector.replace(/\s+/g, ' ') !== selector || r.parent?.type !== 'atrule' || !PHONE.test(r.parent.params)) return;
    r.walkDecls(prop, (d) => { value = d.value; });
  });
  return value;
}
function baseDecl(css, selector, prop) {
  let value;
  css.walkRules((r) => {
    if (r.selector.replace(/\s+/g, ' ') !== selector || r.parent?.type !== 'root') return;
    r.walkDecls(prop, (d) => { value = d.value; });
  });
  return value;
}
describe('F527 (3): the collapsed record panel sits above the bottom nav on phones', () => {
  const nav = sheet('./mobileNav.css');
  it('the workspace ends at the nav while the panel is collapsed, and the tabs are 44 px targets', () => {
    // Integration: the terminal itself now ends at the nav (terminalNavGap.test.js), so the workspace needs no padding of its own.
    expect(phoneDecl(nav, '.terminal', 'box-sizing')).toBe('border-box');
    expect(phoneDecl(nav, '.workspace.panel-collapsed', 'padding-bottom')).toBeUndefined();
    expect(phoneDecl(nav, '.side-panel.is-collapsed .side-panel-handle button', 'min-height')).toBe('var(--btn-height)');
  });
});

describe('DSN-8 / F527 (4): one close control on the phone record sheet', () => {
  it('the record\'s own 30 px Close is hidden in the sheet; the tab bar\'s X stays', () => {
    const nav = sheet('./mobileNav.css');
    expect(phoneDecl(nav, '.side-panel.is-sheet :is(.rp-close, .rd-close)', 'display')).toBe('none');
  });
});

describe('DSN-8 / LNK-18: the record sheet\'s type and links (index.css, F533 block)', () => {
  const css = sheet('../index.css');
  const labels = '.side-panel.is-sheet :is(.rd-sec-label, .rd-sec-label small, .rd-prov-k, .rdf-key, .rd-ai-sub span, .row-detail-meta .tag, .rp-tile-l, .rp-viz-head, .rp-card-hd)';
  it('the brief\'s byline and the section labels are the caption size (11 px), not 8.33 to 10.5 px', () => {
    expect(phoneDecl(css, labels, 'font-size')).toBe('var(--fs-caption)');
  });
  it('"Why it matters" and "Watch for" use the app\'s text colours', () => {
    expect(phoneDecl(css, '.side-panel.is-sheet .rd-ai-sub', 'color')).toBe('var(--text)');
    expect(phoneDecl(css, '.side-panel.is-sheet .rd-ai-sub span', 'color')).toBe('var(--muted)');
  });
  it('source links are 44 px targets', () => {
    expect(phoneDecl(css, '.side-panel.is-sheet .rp-links a', 'min-height')).toBe('var(--btn-height)');
  });
});

describe('DSN-13: the phone drawer has a Close and one row grid', () => {
  const SOME = TABS.filter((desk) => ['home', 'national'].includes(desk.id));
  const html = (props) => renderToStaticMarkup(<DeskRail tab="national" lang="en" tabs={SOME} onDesk={() => {}} onOpenChange={() => {}} onLiveTv={() => {}} {...props} />);

  it('open, its first row is a Close that closes it; closed (the desktop column), there is none', () => {
    const open = html({ open: true });
    expect(open.indexOf('class="desk-rail-close"')).toBeGreaterThan(-1);
    expect(open.indexOf('class="desk-rail-close"')).toBeLessThan(open.indexOf('<ul'));
    expect(open).toMatch(/class="desk-rail-close" aria-label="Close menu"/);
    expect(html({ open: false })).not.toContain('desk-rail-close');
    const onClose = vi.fn();
    RailClose({ lang: 'en', onClose }).props.onClick();
    expect(onClose).toHaveBeenCalledOnce();
    expect(renderToStaticMarkup(<RailClose lang="hi" onClose={() => {}} />)).toContain('aria-label="मेनू बंद करें"');
  });

  it('Live TV\'s dot sits in the desks\' icon tile, so the names line up', () => {
    expect(renderToStaticMarkup(<RailLiveTv lang="en" onPick={() => {}} />)).toMatch(/<span class="desk-rail-icon" aria-hidden="true"><span class="live-dot"><\/span><\/span><span class="desk-rail-name">Live TV<\/span>/);
  });

  it('the Close row shows on phones only, 44 px tall; the Live TV row has no padding of its own', () => {
    const rail = sheet('./deskRail.css');
    expect(baseDecl(rail, '.desk-rail-close', 'display')).toBe('none');
    expect(phoneDecl(rail, '.desk-rail.open .desk-rail-close', 'display')).toBe('flex');
    expect(phoneDecl(rail, '.desk-rail.open .desk-rail-close', 'min-height')).toBe('var(--btn-height)');
    const nav = sheet('./mobileNav.css');
    expect(phoneDecl(nav, '.desk-rail .desk-rail-livetv', 'padding')).toBe('8px 0 0');
    expect(phoneDecl(nav, '.desk-rail .desk-rail-livetv .live-dot', 'margin')).toBe('0');
  });
});

describe('DSN-26: catalogue search on phones and touch screens', () => {
  const css = sheet('./deskCatalogueSearch.css');
  const touch = (selector, prop) => {
    let value;
    css.walkRules((r) => { if (r.selector === selector && r.parent?.type === 'atrule' && /max-width:\s*768px/.test(r.parent.params) && /pointer:\s*coarse/.test(r.parent.params)) r.walkDecls(prop, (d) => { value = d.value; }); });
    return value;
  };
  it('the microphone is a 44 px target', () => {
    expect(touch('.catalogue-field .dictation-button', 'width')).toBe('var(--btn-height)');
    expect(touch('.catalogue-field .dictation-button', 'height')).toBe('var(--btn-height)');
  });
  it('Close reads Close, not Esc, on touch; Esc stays for the desktop', () => {
    expect(baseDecl(css, '.catalogue-close-word', 'display')).toBe('none');
    expect(touch('.catalogue-close-key', 'display')).toBe('none');
    expect(touch('.catalogue-close-word', 'display')).toBe('inline');
    const code = readFileSync(new URL('./DeskCatalogueSearch.jsx', import.meta.url), 'utf8');
    expect(code).toContain('aria-label="Close search" onClick={() => setOpen(false)}><span className="catalogue-close-key" aria-hidden="true">Esc</span><span className="catalogue-close-word" aria-hidden="true">Close</span></button>');
  });
});

describe('DSN-25: the persona chooser on phones', () => {
  const css = sheet('./onboarding.css');
  it('marks the current step; the others show their number only, so the steps fit one line', () => {
    const html = renderToStaticMarkup(<PersonaChooser onCancel={() => {}} onDone={() => {}} />);
    expect(html).toMatch(/<span class="step-badge active current" aria-current="step"><span class="step-num">1\.<\/span><span class="step-name"> Persona<\/span><\/span>/);
    expect(html).toMatch(/<span class="step-badge "><span class="step-num">2\.<\/span><span class="step-name"> Jurisdiction<\/span><\/span>/);
    expect(phoneDecl(css, '.persona-chooser .step-badge:not(.current) .step-name', 'display')).toBe('none');
  });
  // index.css carries a second copy of the base rules (min-height 118 px) and loads after this file, so the phone rules
  // are scoped to the chooser to outrank both copies whatever the order.
  it('cards are as tall as their text, by a rule that outranks the 118 and 150 px base rules', () => {
    expect(phoneDecl(css, '.persona-chooser .persona-card', 'min-height')).toBe('0');
    expect(phoneDecl(css, '.persona-chooser .persona-chooser-card', 'padding')).toBe('var(--gutter-phone)');
  });
});
