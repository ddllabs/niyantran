// F450: the file manager's sheet against the site's look (index.css tokens, the header, the phone's bars).
import { readFileSync } from 'node:fs';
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
