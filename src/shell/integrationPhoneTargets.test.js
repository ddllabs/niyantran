// F535 and F536 kept 44 px controls reachable in the phone module strip and first-run tour.
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { PHONE_QUERY } from '../ai/usePhoneLayout.js';

const css = postcss.parse(readFileSync(new URL('./mobileNav.css', import.meta.url), 'utf8'));
const decl = (selector, prop) => {
  let value;
  css.walkAtRules('media', (media) => {
    if (media.params !== PHONE_QUERY) return;
    media.walkRules(selector, (rule) => rule.walkDecls(prop, (d) => { value = d.value; }));
  });
  return value;
};

describe('phone targets fixed at integration', () => {
  it('hides the module-strip desk toggle because the compact bottom bar has Desks', () => {
    expect(decl('.with-desk-rail > .desktabs > .desk-rail-toggle', 'display')).toBe('none');
    expect(decl('.mobile-bottom-nav', 'display')).toBe('flex');
  });
  it('makes the module-tab row as tall as its buttons', () => {
    expect(decl('.terminal.terminal.with-module-navigation.with-desk-rail', 'grid-template-rows')).toBe('auto var(--btn-height) minmax(0, 1fr)');
  });
  it('reads height, not min-height, for height', () => {
    expect(decl('.niy-tour-actions button', 'height')).toBeUndefined();
  });
  it('the first-run tour buttons are 44 px targets', () => {
    expect(decl('.niy-tour-actions button', 'min-height')).toBe('var(--btn-height)');
  });
});
