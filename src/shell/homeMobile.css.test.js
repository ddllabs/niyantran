// F479: on phones the home page is one stacked column; no ad banner and no three-tab strip that hid half of it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const media = (source, query) => {
  const out = [];
  let at = source.indexOf(`@media ${query} {`);
  while (at > -1) {
    let depth = 0;
    for (let i = source.indexOf('{', at); i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      if (source[i] === '}' && (depth -= 1) === 0) { out.push(source.slice(at, i + 1)); at = i; break; }
    }
    at = source.indexOf(`@media ${query} {`, at + 1);
  }
  return out.join('\n');
};

describe('home page on phones', () => {
  const phone = media(css, '(max-width: 768px)');
  it('hides the sponsored banner and the mobile tab strip', () => {
    expect(phone).toMatch(/\.nh-ads\s*\{\s*display:\s*none/);
    expect(phone).toMatch(/\.home-mobile-tabs\s*\{\s*display:\s*none/);
    expect(phone).not.toMatch(/\.home-mobile-tabs\s*\{[^}]*display:\s*flex/);
  });
  it('keeps no rule that hides a part of the page by tab', () => {
    expect(css).not.toContain('.nh[data-mob-tab');
  });
});
