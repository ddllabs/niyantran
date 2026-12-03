// F545 follow-up (2026-12-03): Home's rises (#15803d) and falls (#b91c1c) are light-theme colours; on the dark theme's
// backgrounds they read at about 2:1. The dark theme gives them lighter tones that pass 4.5:1.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (sel) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].split(',').map((x) => x.trim()).includes(sel)).map((m) => m[2]).join(';');
const hex = (s) => (s.match(/color:\s*(#[0-9a-f]{6})/i) || [])[1];
function lum(h) {
  const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

describe('Home rises and falls on the dark theme', () => {
  for (const [sel, label] of [['.theme-dark .nh-q .up', 'ticker rise'], ['.theme-dark .nh-q .dn', 'ticker fall'],
    ['.theme-dark .nh-moves .up', 'markets rise'], ['.theme-dark .nh-moves .dn', 'markets fall']]) {
    it(`${label} reads at 4.5:1 or more on the dark page and panel`, () => {
      const c = hex(rule(sel));
      expect(c, `${sel} sets a colour`).toBeTruthy();
      expect(contrast(c, '#11121b')).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c, '#2a252b')).toBeGreaterThanOrEqual(4.5);
    });
  }
});
