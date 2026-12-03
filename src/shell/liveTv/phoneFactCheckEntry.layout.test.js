// F542: at 360 by 740 the Fact-check start button (#fc-entry) sat under the bottom nav at first paint: the button is the
// last thing of a page whose scroller is only as tall as the window between the bars, and on a small phone the channel
// selector, the pinned video, now-playing and the panel's intro come first (measured: 44px target spanning y 716-760
// while the nav starts at 684 at 360x740; worse at 360x640 and 320x568). The fix is layout: in portrait the start
// button is held above the bottom bar (fixed, at --ltv-bottom plus a gap) and the scroller keeps room below its content
// for it. Node has no layout engine, so these read the stylesheets; the positions are measured in a browser.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const fc = strip(read('../factcheck/factCheck.css'));
const live = strip(read('../liveTv.css'));
// Every block of one media query, joined (F549 added a second portrait block to factCheck.css).
const blocks = (src, query) => {
  const out = [];
  for (let at = src.indexOf(`@media ${query} {`); at > -1; at = src.indexOf(`@media ${query} {`, at + 1)) {
    let depth = 0;
    for (let i = src.indexOf('{', at); i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      if (src[i] === '}' && (depth -= 1) === 0) { out.push(src.slice(at, i + 1)); break; }
    }
  }
  return out;
};
const media = (src, query) => {
  const found = blocks(src, query);
  expect(found.length, query).toBeGreaterThan(0);
  return found.join('\n');
};
const outsideOf = (src, query) => blocks(src, query).reduce((rest, b) => rest.replace(b, ''), src);
const rule = (src, selector) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|[\\s,{}])${esc}\\s*\\{([^}]*)\\}`).exec(src);
  expect(m, selector).toBeTruthy();
  return m[1];
};

describe('the Fact-check start button stays above the bottom bar on a portrait phone (F542)', () => {
  const q = '(max-width: 768px) and (orientation: portrait)';
  it('is held above the bottom bar, full width between the gutters, still 44px tall', () => {
    const r = rule(media(fc, q), '.fc-idle-entry .fc-entry');
    expect(r).toMatch(/position:\s*fixed/);
    expect(r).toMatch(/bottom:\s*calc\(var\(--ltv-bottom, 56px\) \+ 8px\)/);
    expect(r).toMatch(/left:\s*var\(--gutter-phone, 16px\)/);
    expect(r).toMatch(/right:\s*var\(--gutter-phone, 16px\)/);
    expect(r).toMatch(/min-height:\s*var\(--btn-height, 44px\)/);
    expect(r).toMatch(/z-index:\s*4;/); // under the pinned stage (5), the sheets and the bars
  });
  // 2026-12-03 round 2 (2): the room is now a margin under the scroller, not padding inside it, so nothing of the page
  // can rest under the held button (the padding left Follow/Open Desk under it at 320x568 until the page was scrolled).
  it('the scroller ends above the held button', () => {
    const r = rule(media(live, q), '.ltv-page:has(#fc-entry) .ltv-main');
    expect(r).toMatch(/margin-bottom:\s*calc\(var\(--btn-height, 44px\) \+ 16px\)/);
    expect(r).not.toMatch(/padding-bottom/);
  });
  it('desktop and landscape phones keep the button in the panel', () => {
    const outside = outsideOf(fc, q);
    expect(outside).not.toMatch(/\.fc-entry[^{]*\{[^}]*position:\s*fixed/);
    expect(media(live, q)).toContain('.ltv-page:has(#fc-entry) .ltv-main');
    expect(outsideOf(live, q)).not.toContain('#fc-entry');
  });
});
