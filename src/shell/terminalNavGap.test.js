// Integration of the 2026-12-02 close-out: on phones .terminal is height: 100% with a bottom padding for the bottom
// nav, but as a content-box the padding added to the height (895 px on an 839 px screen, measured), so the bottom
// 56 px of every workspace page sat under the nav and could not be scrolled into view. The padding now counts inside
// the height, so the workspace ends at the nav's top edge.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./mobileNav.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const phoneBlocks = (condition = "") => {
  const out = [];
  const re = /@media\s*\(max-width:\s*768px\)(?:\s*,[^{}]+)?\s*\{/g;
  let m;
  while ((m = re.exec(css))) {
    let depth = 0;
    for (let i = m.index + m[0].length - 1; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      if (css[i] === '}' && (depth -= 1) === 0) {
        if (m[0].includes(condition)) out.push(css.slice(m.index, i + 1));
        re.lastIndex = i;
        break;
      }
    }
  }
  return out.join('\n');
};
const rules = (source, selector) => [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter((m) => m[1].split(',').some((s) => s.trim() === selector)).map((m) => m[2]).join(';');

describe('the phone terminal ends at the bottom nav', () => {
  const terminal = rules(phoneBlocks(), '.terminal');
  it('pads for the nav inside its own height', () => {
    expect(terminal).toMatch(/padding-bottom:\s*calc\(56px \+ var\(--sab, 0px\)\)/);
    expect(terminal).toMatch(/box-sizing:\s*border-box/);
  });
  it('does not pad the collapsed record panel a second time', () => {
    expect(rules(css, '.workspace.panel-collapsed')).not.toMatch(/padding-bottom/);
  });
});

it('shows the compact navigation and a single record surface on short landscape phones', () => {
  const landscape = phoneBlocks('(max-width: 960px) and (max-height: 500px)');
  expect(rules(landscape, '.mobile-bottom-nav')).toMatch(/display:\s*flex/);
  expect(rules(landscape, '.side-panel.is-sheet')).toMatch(/position:\s*fixed/);
  expect(rules(landscape, '.workspace.has-record-sheet')).toMatch(/grid-template-rows:\s*minmax\(0, 1fr\)/);
});
