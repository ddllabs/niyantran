// F543 (a): the catalogue search's module-details dialog (V6Dialog, drawn from DeskLandingFrame) had a 36px Close
// (.dialog-x, the icon button's phone size) and source chips about 29px tall (7px padding around 11px text). On a phone
// (768px and below) both are 44px hit areas. Close keeps its 36px look with an ::after that reaches 44px (nothing sits
// beside it); a chip has neighbours 7px away, so it is 44px tall itself rather than overlap them. From 769px nothing
// changes. Node has no layout engine, so the stylesheet is read; sizes are measured in a browser.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../desks/landing/deskLandingV6.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const raw = readFileSync(new URL('../desks/landing/deskLandingV6.css', import.meta.url), 'utf8');
const at = raw.indexOf('/* ===== F543 (a)');
const end = raw.indexOf('/* ===== end F543 (a) ===== */');
const block = at < 0 ? '' : raw.slice(at, end).replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (sel) => {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`${esc}\\s*\\{([^}]*)\\}`).exec(block);
  expect(m, sel).toBeTruthy();
  return m[1];
};

describe('module-details dialog targets on a phone (F543 a)', () => {
  it('has its anchored block, phone media query only', () => {
    expect(at).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(at);
    expect(block.trim().startsWith('@media(max-width:768px)')).toBe(true);
    expect(block.match(/@media/g)).toHaveLength(1);
  });
  it('Close has a 44px hit area', () => {
    expect(rule('.desk-v6.desk-v6 .dialog-x::after')).toMatch(/inset:\s*-4px/);
    expect(rule('.desk-v6.desk-v6 .dialog-x')).toMatch(/width:\s*36px/);
  });
  it('source chips are 44px tall', () => {
    expect(rule('.desk-v6.desk-v6 .source-links a')).toMatch(/min-height:\s*var\(--btn-height\)/);
  });
  it('nothing outside the block is touched for 769px and up', () => {
    expect(css.replace(block.replace(/\/\*[\s\S]*?\*\//g, ''), '')).not.toContain('.dialog-x::after');
  });
});
