// Close-out re-audit (2026-12-02): two items left after the fix groups. The search footer ("Every module, one
// search.") rendered at 10 px on phones, and the marketing brand line "BY NTER.PRO" measured 4.27:1, under 4.5:1.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('re-audit leftovers', () => {
  it('the search footer text is at least the 11 px caption on phones', () => {
    const css = read('../shell/deskCatalogueSearch.css');
    const phone = css.slice(css.indexOf('@media (max-width:768px)'));
    expect(phone).toMatch(/\.catalogue-footer\{[^}]*font-size:var\(--fs-caption\)/);
  });
  it('the brand line uses the marketing muted ink (5.1:1), not #837689 (4.27:1)', () => {
    const css = read('../marketing/marketing.css');
    const at = css.indexOf('.mkt-brand small {');
    const rule = css.slice(at, css.indexOf('}', at));
    expect(rule).toMatch(/color:\s*var\(--mkt-muted\)/);
  });
});
