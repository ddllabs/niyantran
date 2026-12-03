// F450: the file manager's sheet against the site's look (index.css tokens, the header, the phone's bars).
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./fileManager.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const media = [...css.matchAll(/@media[^{]*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)];
const topLevel = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');

/** The declarations of every rule in `sheet` whose selector list names `selector` exactly. */
function decls(selector, sheet = topLevel) {
  return [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, sel]) => sel.split(',').map((s) => s.trim()).includes(selector))
    .map(([, , body]) => body)
    .join('\n');
}
const phone = media.filter(([whole]) => /max-width:\s*768px/.test(whole)).map(([, body]) => body).join('\n');
const zIndex = (body) => Number(body.match(/z-index:\s*(\d+)/)?.[1] || 0);

describe('F450 — the file manager is a page under the site header', () => {
  it('takes the shell grid work area, and the desk underneath is kept out of sight', () => {
    const page = decls('.files-workbench-overlay');
    expect(page).toMatch(/grid-area:\s*work/);
    expect(page).not.toMatch(/position:\s*fixed/);
    expect(decls('.terminal:has(> .files-workbench-overlay) > .workspace')).toMatch(/display:\s*none/);
  });

  it('lays its dialogs and drawer over the site header (200), the phone header (500) and bottom bar (900)', () => {
    expect(zIndex(decls('.fm-modal-backdrop'))).toBeGreaterThan(900);
    expect(zIndex(decls('.fm-drawer-overlay'))).toBeGreaterThan(900);
  });

  it('keeps the upload queue above the phone bottom bar, and steps aside for the phone AI chat', () => {
    expect(decls('.fm-upload-queue-panel', phone)).toMatch(/bottom:\s*calc\(56px/);
    expect(decls('.terminal.ai-open > .files-workbench-overlay', phone)).toMatch(/display:\s*none/);
  });
});

describe('F450 — dialogs have a surface', () => {
  it('styles the .fm-modal panel the indexing pop-up, Move and the folder dialogs use, with site tokens', () => {
    const panel = decls('.fm-modal');
    expect(panel).toMatch(/background:\s*var\(--panel/);
    expect(panel).toMatch(/border:\s*1px solid var\(--line/);
    expect(panel).toMatch(/border-radius:/);
    expect(decls('.fm-modal-actions')).toMatch(/gap:/);
    expect(decls('.fm-input')).toMatch(/border:/);
  });
});

describe('F450 — every class the upload queue draws with has a rule', () => {
  const jsx = readFileSync(new URL('./UploadQueuePanel.jsx', import.meta.url), 'utf8');
  const used = [...new Set([...jsx.matchAll(/\bfm-(?:queue|upload)-[a-z-]+/g)].map(([c]) => c))];

  it.each(used)('.%s', (cls) => {
    expect(css).toMatch(new RegExp(`\\.${cls}(?![a-z-])`));
  });

  it('uses site tokens only (no --panel-head, which index.css does not define)', () => {
    expect(css).not.toMatch(/--panel-head/);
  });
});

describe('F450 — buttons and spinners follow the site', () => {
  it('darkens primary buttons with the --accent-hover token, not a fixed navy that breaks the dark theme', () => {
    expect(decls('.fm-btn-primary:hover:not(:disabled)')).toMatch(/var\(--accent-hover/);
    expect(decls('.fm-btn-upload-here:hover:not(:disabled)')).toMatch(/var\(--accent-hover/);
    expect(css).not.toMatch(/#012580/);
  });

  it('turns the spinners the components mark with .animate-spin', () => {
    expect(decls('.fm-shell .animate-spin')).toMatch(/animation:\s*spin/);
  });
});

// F513: a class the markup draws with and no rule styles is a defect nobody sees until a phone shows it. The grid card's
// footer had no rule, so the size and the date ran together ("181.5 KB2d ago"). Every fm- class any component in this
// folder uses must have a rule.
describe('F513 — every class the file manager components use has a rule', () => {
  const sources = readdirSync(new URL('.', import.meta.url)).filter((f) => f.endsWith('.jsx') && !f.includes('.test.'));
  const used = [...new Set(sources.flatMap((f) => {
    const jsx = readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
    return [...jsx.matchAll(/(?<![\w$-])(fm-[a-z][a-z0-9-]*[a-z0-9])/g)].map(([, c]) => c);
  }))].sort();

  it('finds the components\' classes (the scan itself is not empty)', () => {
    expect(used).toContain('fm-grid-card-footer');
    expect(used.length).toBeGreaterThan(40);
  });

  it.each(used)('.%s', (cls) => {
    expect(css).toMatch(new RegExp(`\\.${cls}(?![a-z0-9-])`));
  });

  it('shows the size and the date apart: the footer is a row with a gap', () => {
    const footer = decls('.fm-grid-card-footer');
    expect(footer).toMatch(/display:\s*flex/);
    expect(footer).toMatch(/justify-content:\s*space-between/);
    expect(footer).toMatch(/gap:\s*\d+px/);
  });
});

// F541: the bar was F513's card of wrapping buttons; at 360 px with one file ticked it was 162 px tall and covered the
// whole list. It is now one row of icon buttons, edge to edge on top of the bottom nav.
describe('F513, F541 — the selection bar on a phone', () => {
  const bar = decls('.fm-bulk-bar', phone);

  it('is fixed on top of the bottom bar and the safe area, across the window, in one row that never wraps', () => {
    expect(bar).toMatch(/position:\s*fixed/);
    expect(bar).toMatch(/flex-wrap:\s*nowrap/);
    expect(bar).not.toMatch(/flex-wrap:\s*wrap/);
    expect(bar).toMatch(/max-width:\s*none/);
    expect(bar).toMatch(/transform:\s*none/);
    expect(bar).toMatch(/bottom:\s*calc\(56px \+ var\(--sab, 0px\)/);
    expect(bar).toMatch(/left:/);
    expect(bar).toMatch(/right:/);
    expect(bar).toMatch(/max-height:\s*56px/);
  });

  it('keeps its buttons 44 px and above the upload queue (100), below the bottom bar (900)', () => {
    expect(decls('.fm-bulk-bar > button', phone)).toMatch(/min-height:\s*var\(--btn-height\)/);
    expect(decls('.fm-bulk-bar > button', phone)).toMatch(/min-width:\s*var\(--btn-height\)/);
    expect(zIndex(bar)).toBeGreaterThan(zIndex(decls('.fm-upload-queue-panel')));
    expect(zIndex(bar)).toBeLessThan(900);
  });

  it('puts Clear selection first, then the count, then the actions', () => {
    expect(decls('.fm-bulk-bar > button[aria-label="Clear selection"]', phone)).toMatch(/order:\s*-1/);
    expect(decls('.fm-bulk-bar .fm-bulk-count', phone)).toMatch(/flex:\s*1 1 auto/);
  });
});

describe('F513 — the item menu and the controls on a phone', () => {
  const touch = media.filter(([whole]) => /pointer:\s*coarse/.test(whole)).map(([, body]) => body).join('\n');

  it('clamps the menu into the free area, above the bottom bar and the safe area, over the selection bar', () => {
    const menu = decls('.fm-context-menu', phone);
    expect(menu).toMatch(/position:\s*fixed/);
    expect(menu).toMatch(/bottom:\s*calc\(56px \+ var\(--sab, 0px\)/);
    expect(menu).toMatch(/max-height:/);
    expect(zIndex(menu)).toBeGreaterThan(zIndex(decls('.fm-bulk-bar', phone)));
    expect(zIndex(decls('.fm-menu-scrim', phone))).toBeGreaterThan(zIndex(decls('.fm-bulk-bar', phone)));
    expect(zIndex(decls('.fm-menu-scrim', phone))).toBeLessThan(zIndex(menu));
  });

  it('hides the list/grid toggle where the list is always the grid', () => {
    expect(decls('.fm-view-toggle', phone)).toMatch(/display:\s*none/);
  });

  it('gives the menu button, the menu items and the view buttons 44 px on phones and touch screens', () => {
    expect(decls('.fm-grid-card-head .fm-btn-icon', touch)).toMatch(/min-height:\s*44px/);
    expect(decls('.fm-grid-card-head .fm-btn-icon', touch)).toMatch(/min-width:\s*44px/);
    expect(decls('.fm-context-menu .fm-nav-btn', touch)).toMatch(/min-height:\s*44px/);
    expect(decls('.fm-view-btn', touch)).toMatch(/min-height:\s*44px/);
    expect(decls('.fm-check-hit')).toMatch(/width:\s*44px/);
    expect(decls('.fm-check-hit')).toMatch(/height:\s*44px/);
  });

  it('keeps the desktop menu a popover under its button', () => {
    expect(decls('.fm-context-menu')).toMatch(/position:\s*absolute/);
  });
});
