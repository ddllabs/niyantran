// F519 (NAV-1, NAV-3): the persona chooser and the Live TV channel picker sheet are full-screen overlays on phones, so
// they must lie above the phone header and the bottom nav, or their first and last controls are under those bars.
// A stylesheet check, because the z-index stack is CSS; the taps themselves are measured in a browser.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PHONE_QUERY } from '../ai/usePhoneLayout.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const nav = read('./mobileNav.css');
const onboarding = read('./onboarding.css');
const channelBar = read('./liveTv/channelBar.css');
const factCheck = read('./factcheck/factCheck.css');

// Every @media block whose query is exactly `query`, joined (each up to its matching close brace).
const media = (source, query) => {
  let out = '';
  for (let at = source.indexOf(`@media ${query} {`); at > -1; at = source.indexOf(`@media ${query} {`, at + 1)) {
    let depth = 0;
    for (let i = source.indexOf('{', at); i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      if (source[i] === '}' && (depth -= 1) === 0) { out += source.slice(at, i + 1); break; }
    }
  }
  return out;
};
// The declarations of every rule whose selector list is exactly `selector` (at the start of its line), in order.
const rules = (source, selector) => {
  const text = `\n${source}`;
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const all = [...text.matchAll(new RegExp(`\\n[ \\t]*${escaped} \\{`, 'g'))].map((m) => text.slice(m.index, text.indexOf('}', m.index)));
  expect(all.length, selector).toBeGreaterThan(0);
  return all;
};
const rule = (source, selector) => rules(source, selector).at(-1);
// The z-index that wins for `selector`: the last of its rules that sets one.
const z = (source, selector) => Number(rules(source, selector).filter((r) => /z-index:/.test(r)).at(-1)?.match(/z-index:\s*(\d+)/)?.[1]);

const phoneNav = media(nav, PHONE_QUERY);
const header = z(phoneNav, '.nter-mobile-header');
const bottomNav = z(phoneNav, '.mobile-bottom-nav');
const drawer = z(phoneNav, '.terminal > .desk-rail.open');

describe('phone overlay stack', () => {
  it('reads the bars from mobileNav.css', () => {
    expect(header).toBe(500);
    expect(bottomNav).toBe(900);
    expect(drawer).toBe(940);
  });

  it('puts the persona chooser above the header, the bottom nav and the drawer on compact screens only', () => {
    const phone = media(onboarding, PHONE_QUERY);
    const chooser = rule(phone, '.persona-chooser');
    expect(z(phone, '.persona-chooser')).toBeGreaterThan(Math.max(header, bottomNav, drawer));
    // Its height is the screen, padding included, and its last control clears the home indicator.
    expect(chooser).toMatch(/box-sizing:\s*border-box/);
    expect(chooser).toMatch(/min-height:\s*100vh;[\s\S]*min-height:\s*100dvh/);
    expect(chooser).toMatch(/padding-bottom:\s*calc\([^;]*var\(--sab/);
    // Desktop keeps its stacking as before.
    expect(z(onboarding.replace(media(onboarding, PHONE_QUERY), ''), '.persona-chooser')).toBe(90);
  });

  it('gives the persona chooser a 44 px Close on compact screens and none on desktop', () => {
    expect(rule(onboarding.replace(media(onboarding, PHONE_QUERY), ''), '.persona-close')).toMatch(/display:\s*none/);
    const close = rule(media(onboarding, PHONE_QUERY), '.persona-close');
    expect(close).toMatch(/display:\s*(grid|flex|inline-flex)/);
    expect(close).toMatch(/min-width:\s*44px/);
    expect(close).toMatch(/min-height:\s*44px/);
  });

  it('puts the Live TV channel picker sheet above the header and the bottom nav', () => {
    const phone = media(channelBar, '(max-width: 768px)');
    const sheet = rule(phone, '.ltv-sheet');
    expect(z(phone, '.ltv-sheet')).toBeGreaterThan(Math.max(header, bottomNav, drawer));
    expect(sheet).toMatch(/padding-top:\s*calc\([^;]*var\(--sat/);
    expect(sheet).toMatch(/padding-bottom:\s*calc\([^;]*var\(--sab/);
    const close = rule(phone, '.ltv-sheet-head .ltv-arrow, .ltv-sheet-head .ltv-action-btn');
    expect(close).toMatch(/min-width:\s*44px/);
    expect(close).toMatch(/min-height:\s*44px/);
  });

  it('leaves the fact-check sheet where F500 put it (between the header and the nav)', () => {
    expect(z(factCheck, '.fc-choose--sheet')).toBe(600);
  });
});
