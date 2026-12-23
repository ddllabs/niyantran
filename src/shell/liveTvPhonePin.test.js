// F500 T1 (spec A2, A7): under 769px the Live TV page is as tall as the space between the shell's top bar and bottom
// bar and has one scroller, .ltv-main, in which the whole video stage is pinned. Before F500 the stage was sticky but
// nothing bounded the page's height, so .ltv-main grew to its content, never scrolled, the document scrolled instead
// and the video went with it. Node has no layout engine, so these read the stylesheets; the pin itself is measured in
// a browser (the plan's result section).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PHONE_QUERY } from '../ai/usePhoneLayout.js';

const page = readFileSync(new URL('./liveTv.css', import.meta.url), 'utf8');
const nav = readFileSync(new URL('./mobileNav.css', import.meta.url), 'utf8');
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

// The T1 anchored block at the end of liveTv.css.
const start = page.indexOf('/* ===== F500 T1:');
const end = page.indexOf('/* ===== end F500 T1 ===== */');
const block = page.slice(start, end);
// The text of the @media block whose query is exactly `query` inside `source` (up to its matching close).
const media = (source, query) => {
  const at = source.indexOf(`@media ${query} {`);
  expect(at, query).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = source.indexOf('{', at); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}' && (depth -= 1) === 0) return source.slice(at, i + 1);
  }
  return '';
};
const rule = (source, selector) => {
  const at = source.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return source.slice(at, source.indexOf('}', at));
};

describe('the phone page is bounded and pins the video (F500 T1)', () => {
  it('has its anchored block', () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
  });
  const phone = () => media(block, '(max-width: 768px)');

  it('defines the two bar heights other tasks read, with 56px fallbacks', () => {
    const r = rule(phone(), '.ltv-page');
    expect(r).toMatch(/--ltv-top:\s*var\(--nter-mob-header-h, 56px\)/);
    expect(r).toMatch(/--ltv-bottom:\s*var\(--nter-mob-nav-h, 56px\)/);
  });
  it('is exactly as tall as the window between the bars (dynamic viewport units, with a 100vh fallback)', () => {
    const r = rule(phone(), '.ltv-page');
    expect(r).toMatch(/height:\s*calc\(100vh - var\(--ltv-top\) - var\(--ltv-bottom\)\);\s*height:\s*calc\(100dvh - var\(--ltv-top\) - var\(--ltv-bottom\)\)/);
    expect(r).not.toMatch(/min-height:\s*(?!0)/);
  });
  it('scrolls in one place: .ltv-main, and nothing scrolls outside it', () => {
    expect(rule(page, '.ltv-main')).toMatch(/overflow-y:\s*auto/);
    expect(rule(page, '.ltv-main')).toMatch(/min-height:\s*0/);
    expect(rule(page, '\n.ltv-page')).toMatch(/overflow:\s*hidden/);
    expect(rule(phone(), '.ltv-main')).toMatch(/overscroll-behavior-y:\s*contain/);
  });
  // Fix round A: the scroll padding is the real stage's height (T2 writes --ltv-stage-h on phones: the video plus,
  // for a YouTube player, its row), so a focused control never lands under a tall stage. The fallback is the 16:9
  // video plus the stage's own 4px and 6px padding.
  it('keeps focused controls clear of the whole pinned stage, not only the video', () => {
    expect(rule(phone(), '.ltv-main')).toMatch(/scroll-padding-top:\s*calc\(var\(--ltv-stage-h, calc\(\(100vw - 24px\) \* 9 \/ 16 \+ 10px\)\) \+ 12px\)/);
    expect(rule(phone(), '.ltv-player-stage')).toMatch(/padding:\s*4px 0 6px/);
  });
  it('pins the whole stage at the top of the scroller, for any stage height', () => {
    const r = rule(phone(), '.ltv-player-stage');
    expect(r).toMatch(/position:\s*sticky/);
    // Sticky offsets count from inside the scroller's padding: minus the top padding puts it on the bar's edge.
    expect(r).toMatch(/top:\s*calc\(-1 \* var\(--ltv-main-pt\)\)/);
    expect(rule(phone(), '.ltv-main')).toMatch(/--ltv-main-pt:\s*8px;[^}]*padding:\s*var\(--ltv-main-pt\) /);
    expect(r).toMatch(/background:\s*var\(--bg\)/);
    expect(r).not.toMatch(/\bheight|max-height|overflow/);
  });
  it('lets the stage stick across the whole page: no box between it and the scroller ends before the lower tabs', () => {
    expect(rule(phone(), '.ltv-body, .ltv-split, .ltv-videocol')).toMatch(/display:\s*contents/);
  });
  it('changes nothing from 769px: every rule in the block is inside the phone query', () => {
    expect(code(block.replace(phone(), '')).trim()).toBe('');
    expect(code(page.replace(block, ''))).not.toMatch(/--ltv-top|--ltv-bottom/);
  });
  it('has no older phone rule left that makes the stage sticky', () => {
    expect(code(page.replace(block, ''))).not.toMatch(/position:\s*sticky/);
  });
});

describe('the shell exposes its phone bar heights (F500 T1)', () => {
  const phone = media(nav, PHONE_QUERY);
  it('names the top and bottom bar heights on the root and sizes the bars from them', () => {
    const root = rule(phone, ':root');
    expect(root).toMatch(/--nter-mob-header-h:\s*calc\(52px \+ var\(--sat, 0px\)\)/);
    expect(root).toMatch(/--nter-mob-nav-h:\s*calc\(56px \+ var\(--sab, 0px\)\)/);
    expect(nav).toMatch(/\.mobile-bottom-nav\s*\{[^}]*height:\s*var\(--nter-mob-nav-h\)/);
    expect(nav).toMatch(/\.nter-mobile-header\s*\{[^}]*height:\s*var\(--nter-mob-header-h\)/);
  });
  it('reports no bottom bar where the bar is hidden (the chat open full screen)', () => {
    expect(nav).toMatch(/\.terminal\.ai-open,\s*\.terminal\.mobile-ai-view\s*\{[^}]*--nter-mob-nav-h:\s*0px/);
  });
});
