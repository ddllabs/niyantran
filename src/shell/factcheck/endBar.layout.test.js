// F549 (2026-12-03): the claim card's Contradicted label reads (white on the deep red, not near-black on --crit: 3.7:1),
// the card's tools are icons with 44px tap areas on a phone, and the ended bar is held above the bottom nav on a
// portrait phone with the page's scroller ending above it, as the start button is (F542). Node has no layout engine,
// so these read the stylesheets; the sizes are measured in a browser.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const fc = strip(read('./factCheck.css'));
const live = strip(read('../liveTv.css'));
const index = strip(read('../../index.css'));
const blocks = (src, query) => {
  const out = [];
  for (let at = src.indexOf(`@media ${query} {`); at > -1; at = src.indexOf(`@media ${query} {`, at + 1)) {
    let depth = 0;
    for (let i = src.indexOf('{', at); i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      if (src[i] === '}' && (depth -= 1) === 0) { out.push(src.slice(at, i + 1)); break; }
    }
  }
  return out.join('\n');
};
// The LAST top-level rule for exactly this selector list (later rules win at equal specificity).
const lastRule = (src, selector) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const all = [...src.matchAll(new RegExp(`(?:^|[}{])\\s*${esc}\\s*\\{([^}]*)\\}`, 'g'))];
  expect(all.length, selector).toBeGreaterThan(0);
  return all.at(-1)[1];
};
const decl = (body, prop) => new RegExp(`(?:^|;|\\s)${prop}:\\s*([^;]+)`).exec(body)?.[1].trim();
const lum = (raw) => {
  const hex = /^#[0-9a-f]{3}$/i.test(raw) ? `#${[...raw.slice(1)].map((c) => c + c).join('')}` : raw;
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const token = (src, scope, name) => new RegExp(`${scope.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{[^}]*${name}:\\s*(#[0-9a-fA-F]{6})`).exec(src)?.[1];

describe('the Contradicted label (light theme)', () => {
  it('is white on the deep red, at least 4.5:1', () => {
    const r = lastRule(fc, '.fc-card--contradicted .fc-badge');
    const bg = decl(r, 'background');
    const fg = decl(r, 'color');
    const resolve = (v) => (v === 'var(--fc-bad)' ? token(fc, '.fc-panel', '--fc-bad') : v === 'var(--crit)' ? token(index, ':root', '--crit') : v === 'var(--fg)' || v === undefined ? token(index, ':root', '--fg') : v);
    expect(ratio(resolve(fg), resolve(bg))).toBeGreaterThanOrEqual(4.5);
  });
});

// F549 follow-up (2026-12-03): every box or chip of text on red reads in the light theme: the fact-check error, the AI
// panel's error message, the pressed Contradicted tile and the Contradicted label in the strip under a YouTube video.
describe('text on red (light theme), at least 4.5:1', () => {
  const css = { fc, live, index };
  const resolve = (v) => {
    const m = /^var\((--[\w-]+)\)$/.exec(v ?? 'var(--fg)');
    if (!m) return v;
    return token(fc, '.fc-panel', m[1]) ?? token(live, '.ltv-claimstrip-live--under', m[1]) ?? token(index, ':root', m[1]);
  };
  const cases = [
    ['fact-check error', 'fc', '.fc-error', 'background', null],
    ['AI panel error message', 'index', '.ai-msg.err', 'background', null],
    ['pressed Contradicted tile', 'fc', '.fc-tile--contradicted', '--vbg', null],
    ['Contradicted in the strip under the video', 'live', '.ltv-claimstrip-live--under .ltv-claimstrip .fc-badge--contradicted', 'background', 'color'],
  ];
  for (const [name, file, selector, bgProp, fgProp] of cases) {
    it(name, () => {
      const r = lastRule(css[file], selector);
      const bg = resolve(decl(r, bgProp));
      const fg = resolve(fgProp ? decl(r, fgProp) : undefined);
      expect(bg, `${selector} ${bgProp}`).toMatch(/^#[0-9a-f]{3,6}$/i);
      expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5);
    });
  }
});

describe('the claim card tools', () => {
  it('are 44px tap areas on a phone', () => {
    const phone = blocks(fc, '(max-width: 768px)');
    const r = lastRule(phone, '.fc-panel .fc-toolbtn');
    expect(decl(r, 'width')).toBe('44px');
    expect(decl(r, 'height')).toBe('44px');
  });
});

describe('the ended bar on a portrait phone', () => {
  const q = '(max-width: 768px) and (orientation: portrait)';
  it('is held above the bottom bar, full width between the gutters, under the pinned stage', () => {
    const r = lastRule(blocks(fc, q), '.ltv-page .fc-endbar');
    expect(r).toMatch(/position:\s*fixed/);
    expect(r).toMatch(/bottom:\s*calc\(var\(--ltv-bottom, 56px\) \+ 8px\)/);
    expect(r).toMatch(/left:\s*var\(--gutter-phone, 16px\)/);
    expect(r).toMatch(/right:\s*var\(--gutter-phone, 16px\)/);
    expect(r).toMatch(/z-index:\s*4;/);
  });
  it('the page scroller ends above it', () => {
    expect(lastRule(blocks(live, q), '.ltv-page:has(.fc-endbar) .ltv-main')).toMatch(/margin-bottom:\s*calc\(var\(--btn-height, 44px\) \+ 16px\)/);
  });
  it('is held only on a portrait phone', () => {
    let rest = fc;
    for (const b of blocks(fc, q).split('\n@media')) rest = rest.replace(b, '');
    expect(rest).not.toMatch(/\.fc-endbar[^{]*\{[^}]*position:\s*fixed/);
  });
});
