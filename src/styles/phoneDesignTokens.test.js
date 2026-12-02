// F537 (docs/specs/2026-12-02-mobile-closeout.md): one phone type scale, one button set, one gutter and one brand
// blue, defined once on :root, plus the anchored blocks the four fix groups write into.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const index = read('../index.css');
const marketing = read('../marketing/marketing.css');
const mobileNav = read('../shell/mobileNav.css');
const deskV6 = read('../desks/landing/deskLandingV6.css');
const block = (css, selector) => {
  const at = css.indexOf(`${selector} {`) >= 0 ? css.indexOf(`${selector} {`) : css.indexOf(`${selector}{`);
  return at < 0 ? '' : css.slice(at, css.indexOf('}', at));
};
const prop = (body, name) => (body.match(new RegExp(`${name}\\s*:\\s*([^;]+);`)) || [])[1]?.trim();

describe('phone design tokens on :root', () => {
  const root = block(index, ':root');
  it('defines the approved type scale', () => {
    expect([11, 12, 14, 16, 20, 28].map(String)).toEqual(
      ['caption', 'meta', 'body', 'lead', 'title', 'display'].map((k) => prop(root, `--fs-${k}`)?.replace('px', '')));
  });
  it('defines the button set sizes, the gutter and the touch target', () => {
    expect(prop(root, '--btn-height')).toBe('var(--touch-target-min)');
    expect(prop(root, '--gutter-phone')).toBe('16px');
    expect(prop(root, '--brand-blue')).toBe('var(--sb-royal-blue)');
    expect(prop(root, '--sb-royal-blue')).toBe('#123db5');
  });
  it('starts the mono stack with the loaded JetBrains Mono', () => {
    expect(prop(root, '--font-mono')).toMatch(/^"JetBrains Mono",/);
  });
  it('gives dark theme a readable colour on the accent', () => {
    expect(prop(block(index, ':root'), '--on-accent')).toBe('#ffffff');
    expect(prop(block(index, '.theme-dark'), '--on-accent')).toBe('var(--bg)');
  });
});

describe('one brand blue', () => {
  it('points the marketing, home hero and desk-v6 blues at it', () => {
    expect(prop(block(marketing, '.mkt'), '--mkt-blue')).toBe('var(--brand-blue)');
    expect(marketing).toMatch(/--nd-blue:\s*var\(--brand-blue\);/);
    expect(deskV6).toMatch(/--blue:var\(--brand-blue\)/);
  });
  // Close-out CSS review: the desk front pages still drew their primary button in #012ea1 (raw, and a later --blue).
  it('leaves no raw old marketing blue on the desk front pages', () => {
    expect(deskV6).not.toMatch(/#012ea1/i);
  });
});

describe('the shared button classes', () => {
  for (const variant of ['primary', 'secondary', 'text', 'icon', 'chip', 'danger']) {
    it(`defines .ui-btn--${variant}`, () => { expect(index).toContain(`.ui-btn--${variant}`); });
  }
  it('gives every button at least the touch target height', () => {
    expect(prop(block(index, '.ui-btn'), 'min-height')).toBe('var(--btn-height)');
  });
});

describe('anchored blocks for the fix groups', () => {
  const anchors = (css, id) => [`/* ==== ${id}: begin ==== */`, `/* ==== ${id}: end ==== */`].every((a) => css.includes(a));
  it('has one pair per group in each shared stylesheet', () => {
    for (const id of ['F533', 'F535', 'F536']) expect(anchors(index, id)).toBe(true);
    expect(anchors(marketing, 'F534')).toBe(true);
    expect(anchors(mobileNav, 'F533')).toBe(true);
  });
});
