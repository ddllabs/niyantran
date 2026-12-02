// F537: nothing new under 11 px (docs/specs/2026-12-02-mobile-closeout.md, decision 2). The close-out groups
// overrode the old small sizes on phones rather than rewriting every desktop rule, so a hard floor on declared sizes
// would fail today. This ratchet pins the count of declared font sizes under 11 px per stylesheet to the baseline in
// smallTextBaseline.json: a new one fails here; removing one fails too, until the baseline is lowered to match, so the
// number only ever goes down. New rules use var(--fs-*) from src/index.css.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const baseline = JSON.parse(readFileSync(new URL('./smallTextBaseline.json', import.meta.url), 'utf8'));

function cssFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return name.endsWith('.css') ? [path] : [];
  });
}

/** Declared font sizes under 11 px: `font-size: 9px` and the size in a `font:` shorthand such as `600 10px/1.2 ...`. */
export function smallSizes(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const sizes = [];
  for (const m of text.matchAll(/font-size\s*:\s*([\d.]+)px/g)) sizes.push(Number(m[1]));
  for (const m of text.matchAll(/(?:^|[;{\s])font\s*:\s*([^;}]+)/g)) {
    const px = m[1].match(/(?:^|\s)([\d.]+)px(?:\s*\/|\s)/);
    if (px) sizes.push(Number(px[1]));
  }
  return sizes.filter((n) => n < 11);
}

const counts = Object.fromEntries(cssFiles(SRC)
  .map((path) => [relative(ROOT, path).split('\\').join('/'), smallSizes(readFileSync(path, 'utf8')).length])
  .filter(([, n]) => n > 0));

describe('declared text under 11 px only goes down', () => {
  it('reads both forms of a font size', () => {
    expect(smallSizes('.a{font-size:9px}.b{font:600 10px/1.2 var(--font-ui)}.c{font-size:var(--fs-caption)}.d{font:700 14px Inter}')).toEqual([9, 10]);
  });
  for (const [file, n] of Object.entries(counts)) {
    it(`${file} has no more than its baseline`, () => { expect(n).toBeLessThanOrEqual(baseline[file] ?? 0); });
  }
  it('the baseline is current (lower it when sizes are removed)', () => {
    for (const [file, n] of Object.entries(baseline)) expect(counts[file] ?? 0, file).toBe(n);
  });
});
