// Close-out integration (2026-12-02): two controls reported by the fix groups as outside their scopes. The desk rail
// toggle stayed 36 px tall beside 44 px module tabs (F535), and the first-run tour's Skip, Back and Next were 33 px
// over Files and Live TV (F536).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./mobileNav.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const phone = () => {
  const out = [];
  const re = /@media\s*\(max-width:\s*768px\)\s*\{/g;
  let m;
  while ((m = re.exec(css))) {
    let depth = 0;
    for (let i = m.index + m[0].length - 1; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      if (css[i] === '}' && (depth -= 1) === 0) { out.push(css.slice(m.index, i + 1)); re.lastIndex = i; break; }
    }
  }
  return out.join('\n');
};
const decl = (selector, prop) => {
  let value;
  for (const m of phone().matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1].split(',').some((s) => s.trim().replace(/\s+/g, ' ') === selector)) continue;
    const d = m[2].match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`));
    if (d) value = d[1].trim();
  }
  return value;
};

describe('phone targets fixed at integration', () => {
  it('the desk rail toggle is as tall as the module tabs', () => {
    expect(decl('.with-desk-rail > .desktabs > .desk-rail-toggle', 'height')).toBe('var(--btn-height)');
  });
  // Close-out CSS review: the 44 px tabs and toggle sat in a 36 px grid row (overflow hidden), so they were clipped and
  // the active tab's underline vanished. The phone row is as tall as the buttons, in both terminal layouts.
  it('the module-tab row is as tall as its buttons', () => {
    expect(decl('.terminal', 'grid-template-rows')).toBe('auto var(--btn-height) minmax(0, 1fr)');
    expect(decl('.terminal.terminal.with-module-navigation.with-desk-rail', 'grid-template-rows')).toBe('auto var(--btn-height) minmax(0, 1fr)');
  });
  it('reads height, not min-height, for height', () => {
    expect(decl('.niy-tour-actions button', 'height')).toBeUndefined();
  });
  it('the first-run tour buttons are 44 px targets', () => {
    expect(decl('.niy-tour-actions button', 'min-height')).toBe('var(--btn-height)');
  });
});
