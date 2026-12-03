// F534: guards for the marketing, sign-in and legal phone fixes (DSN-1, 9, 10, 18, 20, 21, 22, 23). Each states the
// rule the browser check measured, so a rule that is removed or undone fails here.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
const css = read('./marketing.css');
const block = css.slice(css.indexOf('F534: begin'), css.indexOf('F534: end'));
const flat = (s) => s.replace(/\s+/g, ' ');

describe('DSN-1 sign-up globe', () => {
  it('hides the orbit labels and the pause button at 850 px and below, and keeps the Earth inside its box', () => {
    expect(flat(block)).toMatch(/@media \(max-width: 850px\) \{ \.mkt-signup-illustration \.data-orbit-labels, \.mkt-signup-illustration \.data-globe-pause \{ display: none; \}/);
    expect(flat(block)).toMatch(/\.mkt-signup-illustration\.mkt-globe-slot > \.nter-globe-scene \{ width: 100%; \}/);
  });
  // 2026-12-03 (client): the sign-up page shows the Live TV video, not the globe; on phones it comes after the form.
  it('no longer renders the globe on sign-up; the video follows the form on phones', () => {
    expect(read('./SignupPage.jsx')).not.toMatch(/<DataGlobe\b/);
    expect(read('./SignupPage.jsx')).toMatch(/mkt-signup-video-below/);
  });
});

describe('DSN-9 Google button', () => {
  it('resets the native button border, padding and background', () => {
    const rule = css.match(/\.mkt-google-shell \{([^}]*)\}/)[1];
    expect(rule).toMatch(/border: 0;/);
    expect(rule).toMatch(/padding: 0;/);
    expect(rule).toMatch(/background: transparent;/);
  });
});

describe('DSN-10 persona grid', () => {
  it('is two columns up to 768 px and one up to 480 px, with 44 px buttons', () => {
    expect(flat(block)).toMatch(/@media \(max-width: 768px\) \{ \.mkt-persona-grid \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/);
    expect(flat(block)).toMatch(/@media \(max-width: 480px\) \{ \.mkt-persona-grid \{ grid-template-columns: minmax\(0, 1fr\); \}/);
    expect(flat(block)).toMatch(/\.mkt-persona-card > button \{ min-height: var\(--btn-height\);/);
  });
});

describe('DSN-18 walkthrough card', () => {
  it('stacks the play button and the chips in the flow at 480 px and below', () => {
    const phone = flat(block.slice(block.indexOf('DSN-18'), block.indexOf('DSN-10')));
    expect(phone).toMatch(/\.mkt-walk-video-face \{ position: relative; height: auto; display: flex; flex-direction: column;/);
    expect(phone).toMatch(/\.mkt-walk-video-play, \.mkt-walk-video-face:hover \.mkt-walk-video-play \{ position: relative;/);
    expect(phone).toMatch(/\.mkt-walk-video-tip \{ position: relative;/);
  });
});

describe('DSN-20 contrast', () => {
  it('no longer sets red text on the solid red fill, or the light green on its tint', () => {
    expect(read('./nterLatestRail.css')).not.toMatch(/\.nter-live-badge \{[^}]*background: var\(--crit\);/);
    expect(read('./nterLatestRail.css')).toMatch(/\.nter-live-badge \{[^}]*color: #8f0f1a;/);
    expect(read('./carousel.css')).toMatch(/\.mkt-slide-status \{[^}]*color: color-mix\(in srgb, var\(--live\) 45%, var\(--fg\)\);/);
  });
  it('hides the decorative persona numerals from assistive technology', () => {
    expect(read('./HomePage.jsx')).toMatch(/className="mkt-persona-num" aria-hidden="true"/);
  });
});

describe('DSN-21 type and touch sizes', () => {
  it('raises the chrome text to the 11 px token on a phone', () => {
    const rule = flat(block.slice(block.indexOf('.mkt-brand { min-height')));
    for (const sel of ['.mkt-brand small', '.mkt-walk-video-tags', '.nd-coverage-heading', '.nd-persona-choice-copy small', '.mkt-persona-card li', '.nd-persona-hint']) {
      if (sel === '.nd-persona-choice-copy small') continue; // 11 px in homeHero.css
      expect(rule, sel).toContain(sel);
    }
    expect(rule).toMatch(/\.mkt-brand small \{ font-size: var\(--fs-caption\)/);
    expect(read('./homeHero.css')).toMatch(/\.nd-eyebrow \{ font-size: var\(--fs-caption\)/);
    expect(css).not.toMatch(/\.mkt-walk-video-tags \{[^}]*font-size: 8px/);
  });
  it('gives footer links, the brand, social icons and pricing buttons a 44 px hit area', () => {
    const rule = flat(block);
    expect(rule).toMatch(/\.mkt-brand \{ min-height: var\(--btn-height\); \}/);
    expect(rule).toMatch(/\.mkt-footer li button, \.mkt-footer li a, [^{]*\{ display: inline-flex; align-items: center; min-height: var\(--btn-height\); \}/);
    expect(rule).toMatch(/\.mkt-soc a \{ width: var\(--btn-height\); height: var\(--btn-height\); \}/);
    expect(rule).toMatch(/\.mkt-pr-btn, \.mkt-slide-cta \{ min-height: var\(--btn-height\); \}/);
    expect(rule).toMatch(/\.data-globe-pause::after \{ content: ""; position: absolute; inset: -6px;/);
    expect(read('./homeHero.css')).toMatch(/\.nd-btn \{ min-height: var\(--btn-height\);/);
  });
});

describe('DSN-22 legal contents', () => {
  it('is a collapsible vertical list with 44 px rows at 600 px and below, not a sideways strip', () => {
    const phone = flat(block.slice(block.indexOf('DSN-22')));
    expect(phone).toMatch(/@media \(max-width: 600px\) \{[^@]*\.pp-toc ol \{ display: block;/);
    expect(phone).toMatch(/\.pp-toc button \{ display: grid; [^}]*min-height: var\(--btn-height\); white-space: normal;/);
    expect(phone).toMatch(/\.pp-toc-summary \{ display: flex; [^}]*min-height: var\(--btn-height\);/);
  });
  it('wraps the list in a details element', () => {
    expect(read('./LegalDocPage.jsx')).toMatch(/<details className="pp-toc-details"/);
  });
});

describe('DSN-23 pricing', () => {
  it('hides the hover hint where there is no hover, and shows the comparison as cards at 600 px and below', () => {
    expect(read('./PricingPage.jsx')).toContain('className="mkt-pr-compare-hint"');
    expect(flat(block)).toMatch(/@media \(hover: none\) \{ \.mkt-pr-compare-hint \{ display: none; \} \}/);
    const phone = flat(block.slice(block.indexOf('DSN-23')));
    expect(phone).toMatch(/\.mkt-pr-table, \.mkt-pr-table tbody \{ display: block; min-width: 0; \}/);
    expect(phone).toMatch(/\.mkt-pr-table tbody tr \{ display: block;/);
    expect(phone).toMatch(/\.mkt-pr-table td::before \{ content: attr\(data-plan\);/);
    expect(read('./PricingPage.jsx')).toContain('data-plan={plans[i]?.name}');
  });
});

describe('one brand blue', () => {
  it('has no raw #012ea1 or #293fa5 left in the marketing styles and pages', () => {
    for (const f of ['marketing.css', 'homeHero.css', 'carousel.css', 'nterLatestRail.css', 'nterGlobe.css', 'HomePage.jsx', 'PricingPage.jsx', 'LoginPage.jsx', 'SignupPage.jsx', 'ForgotPasswordPage.jsx', 'ResetPasswordPage.jsx', 'nterGlobe.js']) {
      expect(read(`./${f}`).replace(/\/\*[\s\S]*?\*\//g, ''), f).not.toMatch(/#012ea1|#293fa5/i);
    }
  });
});

describe('DSN-1 globe starts still on a phone', () => {
  it('startsStill is true only at or under the given width', async () => {
    const { startsStill } = await import('./DataGlobe.jsx');
    const at = (matches) => { globalThis.window = { matchMedia: (q) => ({ matches: matches && /850/.test(q) }) }; };
    at(true); expect(startsStill(850)).toBe(true);
    at(false); expect(startsStill(850)).toBe(false);
    expect(startsStill(undefined)).toBe(false);
    delete globalThis.window;
    expect(startsStill(850)).toBe(false);
  });
});

// Close-out CSS review: links inside running text (sign-up's Terms and Privacy, the policy pages) had an absolutely
// positioned ::after reaching 14 px above and below. When "Terms of Service" wrapped, Privacy Policy's area covered
// the first line of Terms, so a tap on "Terms of" opened the privacy policy. Inline links in sentences are excepted
// from the 44 px target size (WCAG 2.5.8), so they keep their own text box and nothing overlaps.
describe('links inside sentences', () => {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  it('have no enlarged touch area that can cover a neighbouring link', () => {
    for (const sel of ['.mkt-signup-legal a::after', '.pp-sec p a::after', '.pp-sec li a::after', '.pp-note a::after']) {
      expect(plain.includes(sel), sel).toBe(false);
    }
  });
});
