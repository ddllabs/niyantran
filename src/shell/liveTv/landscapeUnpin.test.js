// Close-out CSS review: with the Live TV phone layout extended to 768 px (F527 (1)), a phone held sideways (667x375,
// 740x360) got the pinned video in a page about 260 px tall; the stage (about 370 px) covered the whole scroller and
// the fact-check panel could never be seen. In landscape the stage is not pinned and scrolls away with the page, as it
// did above 600 px before; a portrait phone keeps the pinned video. Landscape layout itself is F516.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../liveTv.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const block = (query) => {
  const at = css.indexOf(`@media ${query} {`);
  if (at < 0) return '';
  let depth = 0;
  for (let i = css.indexOf('{', at); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}' && (depth -= 1) === 0) return css.slice(at, i + 1);
  }
  return '';
};

describe('Live TV on a phone held sideways', () => {
  const landscape = block('(max-width: 768px) and (orientation: landscape)');
  it('does not pin the video stage', () => {
    expect(landscape).toMatch(/\.ltv-player-stage\s*\{[^}]*position:\s*static/);
  });
  it('does not reserve the stage height when scrolling a control into view', () => {
    expect(landscape).toMatch(/\.ltv-main\s*\{[^}]*scroll-padding-top:\s*0/);
  });
  it('comes after the pinning rules, so it wins', () => {
    expect(css.indexOf('@media (max-width: 768px) and (orientation: landscape) {')).toBeGreaterThan(css.indexOf('position: sticky; top: calc(-1 * var(--ltv-main-pt))'));
  });
});
