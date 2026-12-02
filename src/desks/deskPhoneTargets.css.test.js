// F520 (NAV-12, NAV-13): phone layout of the desk table and the desk landing controls. Phones are 768 px and below.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const index = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const landing = readFileSync(new URL('./landing/deskLandingV6.css', import.meta.url), 'utf8');
const phoneCss = (source) => {
  const out = [];
  const re = /@media\s*\(max-width:\s*768px\)\s*\{/g;
  let m;
  while ((m = re.exec(source))) {
    let depth = 0;
    for (let i = m.index + m[0].length - 1; i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      if (source[i] === '}' && (depth -= 1) === 0) { out.push(source.slice(m.index, i + 1)); re.lastIndex = i; break; }
    }
  }
  return out.join('\n');
};
const rule = (css, selector) => {
  const found = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) if (m[1].split(',').some((s) => s.trim() === selector)) found.push(m[2]);
  return found.join(';');
};

describe('desk table on phones (NAV-12)', () => {
  const phone = phoneCss(index);
  it('lets the name cell wrap so the Record only badge drops below the name instead of squeezing it', () => {
    expect(rule(phone, '.feed-table td:first-child .name-cell')).toMatch(/flex-wrap:\s*wrap/);
  });
  it('gives the name a readable minimum width and keeps the two-line ellipsis', () => {
    const name = rule(phone, '.feed-table td:first-child .name-cell > a');
    expect(name).toMatch(/min-width:\s*6em/);
    expect(name).toMatch(/flex:\s*1 1 6em/);
    expect(rule(index, '.feed-table td:first-child .name-cell a')).toMatch(/-webkit-line-clamp:\s*2/);
  });
});

describe('table sort headers on phones (NAV-13)', () => {
  const phone = phoneCss(index);
  it('stretches each sort button\'s hit area over its whole 44 px header cell', () => {
    expect(rule(phone, '.feed-table thead th')).toMatch(/height:\s*44px/);
    const hit = rule(phone, '.feed-table thead th button::after');
    expect(hit).toMatch(/position:\s*absolute/);
    expect(hit).toMatch(/inset:\s*0/);
  });
});

describe('desk landing controls on phones (NAV-13)', () => {
  const phone = phoneCss(landing);
  it('makes the All and With sources chips 44 px tall and wide', () => {
    const chip = rule(phone, '.desk-v6.desk-v6 .segmented button');
    expect(chip).toMatch(/min-height:\s*44px/);
    expect(chip).toMatch(/min-width:\s*44px/);
  });
  it('makes Back to sector 44 px wide', () => {
    expect(rule(phone, '.desk-v6.desk-v6 .sector-footer .sector-back-action')).toMatch(/min-width:\s*44px/);
  });
  it('keeps text at 11 px or more in what it sets', () => {
    expect(phone).not.toBe('');
    for (const sizes of phone.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) expect(Number(sizes[1])).toBeGreaterThanOrEqual(11);
  });
});
