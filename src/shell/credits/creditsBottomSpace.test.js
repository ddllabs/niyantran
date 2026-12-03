// Close-out CSS review: the credits page padded 76 px plus the safe area at its bottom so its end cleared the bottom
// nav. The phone terminal now ends at the nav itself (mobileNav.css), so that left about 76 px of blank space above it
// and counted the iOS safe area twice. On phones the page ends 20 px above the nav.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./creditsPage.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('the credits page bottom on phones', () => {
  it('does not pad for the bottom nav a second time', () => {
    const at = css.lastIndexOf('.cp-page { padding-left: var(--gutter-phone)');
    expect(at).toBeGreaterThan(-1);
    const rule = css.slice(at, css.indexOf('}', at));
    expect(rule).toMatch(/padding-bottom:\s*20px/);
  });
});
