// F545: the phone stylesheet of the signed-in Home, in its own block at the end of index.css. Phones are 768 px and
// below; from 769 px the block only hides the phone-only parts (the landing top and the phone news section), so the
// desktop Home is unchanged. The rendered result is measured in a browser (see the task report).
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const BEGIN = '/* ==== F545: begin ==== */';
const END = '/* ==== F545: end ==== */';
const own = indexCss.includes(BEGIN) ? indexCss.slice(indexCss.indexOf(BEGIN), indexCss.indexOf(END) + END.length) : '';
const norm = (s) => s.replace(/\s+/g, ' ').trim();
function rules(css) {
  const out = [];
  postcss.parse(css).walkRules((r) => {
    const decls = {};
    r.each((d) => { if (d.type === 'decl') decls[d.prop] = d.value; });
    out.push({ selectors: r.selectors.map(norm), decls, media: r.parent.type === 'atrule' ? norm(`${r.parent.name} ${r.parent.params}`) : '' });
  });
  return out;
}
const PHONE = /^media \(max-width: ?768px\)$/;
const phone = (selector) => Object.assign({}, ...rules(own).filter((r) => PHONE.test(r.media) && r.selectors.includes(selector)).map((r) => r.decls));
const top = (selector) => Object.assign({}, ...rules(own).filter((r) => !r.media && r.selectors.includes(selector)).map((r) => r.decls));

describe('the F545 block', () => {
  it('is the last thing in index.css', () => {
    expect(own).not.toBe('');
    expect(indexCss.trimEnd().endsWith(END)).toBe(true);
  });
  it('changes nothing from 769 px except hiding the phone-only parts', () => {
    // Every rule sits under a max-width query of 768 px or less, except the two that hide the phone-only parts.
    const phoneOnly = (media) => /^media \(max-width: ?(\d+)px\)$/.test(media) && Number(media.match(/(\d+)px/)[1]) <= 768;
    const desktop = rules(own).filter((r) => !phoneOnly(r.media));
    expect(desktop.flatMap((r) => r.selectors).sort()).toEqual(['.nh-launch', '.nh-phone-news']);
    for (const r of desktop) expect(r.decls).toEqual({ display: 'none' });
  });
  it('uses the type scale, weights 400 to 700, app colour tokens and the phone gutter', () => {
    for (const r of rules(own)) {
      if (r.decls['font-size']) expect(r.decls['font-size'], r.selectors.join()).toMatch(/^var\(--fs-(caption|meta|body|lead|title|display)\)$/);
      if (r.decls['font-weight']) expect(r.decls['font-weight'], r.selectors.join()).toMatch(/^var\(--fw-(regular|medium|semibold|bold)\)$/);
      for (const [prop, value] of Object.entries(r.decls)) expect(value, `${r.selectors.join()} ${prop}`).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    }
    expect(phone('.nh .nh-launch').padding).toMatch(/var\(--gutter-phone\)/);
  });
});

describe('outcome 1: the landing top on phones', () => {
  it('shows the greeting block and lays the desks out as a two-column grid of 44 px cards', () => {
    expect(top('.nh-launch').display).toBe('none');
    expect(phone('.nh .nh-launch').display).toBe('block');
    expect(phone('.nh .nh-launch-desks')).toMatchObject({ display: 'grid', 'grid-template-columns': 'repeat(2, minmax(0, 1fr))' });
    expect(phone('.nh .nh-desk-card')['min-height']).toBe('var(--btn-height)');
    expect(phone('.nh .nh-launch-title')['font-size']).toBe('var(--fs-display)');
  });
});

describe('outcome 2: the quote strip and its pause button', () => {
  it('makes the pause control a 44 px round icon button inside the strip, with no edge fade over it', () => {
    expect(phone('.nh .nh-strip-pause')).toMatchObject({ width: 'var(--btn-height)', height: 'var(--btn-height)', 'border-radius': 'var(--radius-full)' });
    expect(phone('.nh .nh-strip')['mask-image']).toBe('none');
    expect(phone('.nh .nh-strip')['-webkit-mask-image']).toBe('none');
  });
  it('keeps the quote labels at the caption size or larger', () => {
    expect(phone('.nh .nh-q b')['font-size']).toBe('var(--fs-caption)');
    expect(phone('.nh .nh-q .up')['font-size']).toBe('var(--fs-caption)');
  });
});

describe('outcome 3: one news section on phones', () => {
  it('hides the desktop news blocks and the publisher picks, and shows the phone section', () => {
    for (const s of ['.nh .nh-topics', '.nh .nh-hero', '.nh .nh-news', '.nh .nh-rail-latest-box']) expect(phone(s).display, s).toBe('none');
    expect(top('.nh-phone-news').display).toBe('none');
    expect(phone('.nh .nh-phone-news').display).toBe('block');
  });
  it('gives the cards, Retry and Show all a 44 px target', () => {
    expect(phone('.nh .nh-pn-card')['min-height']).toBe('var(--btn-height)');
    expect(phone('.nh .nh-pn-retry')['min-height']).toBe('var(--btn-height)');
    expect(phone('.nh .nh-pn-open')['min-height']).toBe('var(--btn-height)');
  });
});

describe('outcome 4: the watchlist as chips', () => {
  it('hides the full-width rail buttons on phones and gives each chip 44 px', () => {
    expect(phone('.nh .nh-rail-watchlist-box').display).toBe('none');
    expect(phone('.nh .nh-watch-chip')['min-height']).toBe('var(--btn-height)');
  });
});
