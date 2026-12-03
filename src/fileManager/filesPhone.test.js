// F536 (DSN-12, F527 (4)): Files on phones. Node has no layout engine, so the stylesheet's own phone rules are read; the
// measured sizes at 360px are in the task report. Every control is a 44px tap area, text is 11px or more, and the
// upload entry point is the toolbar's (the round button is gone: filesPhone and DriveBrowser.phone.test.jsx).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const raw = readFileSync(new URL('./fileManager.css', import.meta.url), 'utf8');
const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
const START = raw.indexOf('/* ─── F536 (DSN-12');
// F541: the F536 block is found by its own heading (the F541 block follows it), not as the sheet's last block.
const END = raw.indexOf('/* ─── F541');
const block = START < 0 ? '' : raw.slice(START, END > START ? END : undefined).replace(/\/\*[\s\S]*?\*\//g, '');
const decl = (selector) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|[\\s,{}])${esc}\\s*\\{([^}]*)\\}`).exec(block);
  expect(m, selector).toBeTruthy();
  return m[1];
};
const hit = (d) => /min-height:\s*(var\(--btn-height\)|44px)/.test(d);

describe('Files on phones (F536)', () => {
  it('has its phone block', () => {
    expect(START).toBeGreaterThan(-1);
    expect(block).toMatch(/\.fm-btn-back/);
  });
  it('Back to the terminal, the search, the tabs, the three filters and the toolbar buttons are 44px', () => {
    expect(hit(decl('.fm-btn-back'))).toBe(true);
    expect(decl('.fm-global-search')).toMatch(/height:\s*var\(--btn-height\)/);
    expect(hit(decl('.fm-tab-btn'))).toBe(true);
    expect(hit(decl('.fm-select'))).toBe(true);
    expect(hit(decl('.fm-btn, .fm-btn-toolbar, .fm-btn-upload-here, .fm-btn-reset-filters'))).toBe(true);
  });
  it('the search input fills its 44px box instead of a 20px line', () => {
    expect(decl('.fm-global-search-input')).toMatch(/height:\s*100%/);
  });
  it('the subtitle wraps instead of being cut', () => {
    expect(decl('.fm-header-desc')).toMatch(/white-space:\s*normal/);
  });
  it('the FREE badge and the Enterprise tag are 11px or more, and the badge has readable ink', () => {
    expect(decl('.fm-tabs-quota .storage-plan-badge')).toMatch(/font-size:\s*var\(--fs-caption\)/);
    expect(decl('.fm-tabs-quota .storage-plan-badge')).toMatch(/color:\s*var\(--fg\)/);
    expect(decl('.fm-tab-tag')).toMatch(/font-size:\s*var\(--fs-caption\)/);
  });
  it('the "Not searchable" pill is a chip: 36px drawn, a 44px hit area', () => {
    expect(decl('button.fm-pill')).toMatch(/min-height:\s*var\(--chip-height\)/);
    expect(decl('button.fm-pill::after')).toMatch(/inset:\s*-4px 0/);
  });
  it('a plain checkbox (a narrow window with a mouse) is 22px, as the touch one is', () => {
    expect(decl('.fm-grid-card input[type="checkbox"], .fm-table input[type="checkbox"]')).toMatch(/width:\s*22px/);
    expect(css).toMatch(/\.fm-check-hit input \{[^}]*width:\s*22px/);
  });
  it('the round upload button has no style left', () => {
    expect(css).not.toContain('.fm-mob-fab');
  });
});
