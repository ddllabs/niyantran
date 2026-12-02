// F520 (NAV-11): on a phone the desk category menu stays inside the screen. The placement used a fixed
// 240 px width, but the menu is up to 294 px wide, so a chip near the right edge pushed it off the screen.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { menuPlacement } from './DeskNav.jsx';

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const phoneCss = (source) => {
  const out = [];
  let at = source.indexOf('@media (max-width: 768px) {');
  while (at > -1) {
    let depth = 0;
    for (let i = source.indexOf('{', at); i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      if (source[i] === '}' && (depth -= 1) === 0) { out.push(source.slice(at, i + 1)); at = i; break; }
    }
    at = source.indexOf('@media (max-width: 768px) {', at + 1);
  }
  return out.join('\n');
};

describe('desk category menu placement', () => {
  const base = { anchorLeft: 300, anchorBottom: 90, viewportWidth: 375 };

  it('on a phone keeps the menu\'s real width inside the screen with an 8 px margin', () => {
    const { left } = menuPlacement({ ...base, menuWidth: 294, phone: true });
    expect(left + 294).toBeLessThanOrEqual(375 - 8);
    expect(left).toBe(375 - 294 - 8);
  });

  it('on a phone never starts left of the margin, even for a menu wider than the screen', () => {
    expect(menuPlacement({ ...base, anchorLeft: 0, menuWidth: 400, phone: true }).left).toBe(8);
  });

  it('on a phone follows its chip when there is room', () => {
    expect(menuPlacement({ ...base, anchorLeft: 40, menuWidth: 254, phone: true }).left).toBe(40);
  });

  it('keeps the desktop placement: a fixed 240 px width and a 12 px margin', () => {
    expect(menuPlacement({ anchorLeft: 1200, anchorBottom: 90, viewportWidth: 1280, menuWidth: 294, phone: false })).toEqual({ top: 92, left: 1280 - 240 - 12 });
    expect(menuPlacement({ anchorLeft: 3, anchorBottom: 40, viewportWidth: 1280, menuWidth: 254, phone: false })).toEqual({ top: 42, left: 12 });
  });

  it('falls back to the fixed width when the menu has not been measured', () => {
    expect(menuPlacement({ ...base, menuWidth: 0, phone: true }).left).toBe(375 - 240 - 8);
  });
});

describe('desk category menu on phones (stylesheet)', () => {
  const phone = phoneCss(css);
  it('gives each item a 44 px tap height', () => {
    expect(phone).toMatch(/\.drop-menu\.portal button\s*\{[^}]*min-height:\s*44px/);
  });
  it('caps the menu to the screen width', () => {
    expect(phone).toMatch(/\.drop-menu\.portal\s*\{[^}]*max-width:\s*min\(280px,\s*calc\(100vw - 16px\)\)/);
    expect(phone).toMatch(/\.drop-menu\.portal\s*\{[^}]*width:\s*max-content/);
  });
});
