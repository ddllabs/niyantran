// Close-out review (A4, desktop unchanged): the Home ticker's "as of" label moved from an inline style (0.65rem,
// regular, 4 px gap) to the class nh-q-asof, which was styled only on phones, so from 769 px it took the price's
// 13 px semibold. The desktop look is kept by a rule above the phone width.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('the Home ticker as-of label on desktop', () => {
  it('keeps its small regular look from 769 px', () => {
    const at = css.indexOf('@media (min-width: 769px) {\n  .nh-q .nh-q-asof');
    expect(at).toBeGreaterThan(-1);
    const rule = css.slice(at, css.indexOf('}', at));
    expect(rule).toMatch(/font-size:\s*0\.65rem/);
    expect(rule).toMatch(/font-weight:\s*400/);
    expect(rule).toMatch(/margin-left:\s*4px/);
  });
});
