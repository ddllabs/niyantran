// F500 T2: the phone rules of the selector row, now playing and the player controls. CSS is read as text (the sizes
// are measured in a browser by the plan's acceptance checks); these pin the rules that keep desktop untouched and
// the phone controls reachable. Everything T2 adds to liveTv.css sits between its two anchor comments.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const page = readFileSync(new URL('../liveTv.css', import.meta.url), 'utf8');
const bar = readFileSync(new URL('./channelBar.css', import.meta.url), 'utf8');
const paste = readFileSync(new URL('./pasteLink.css', import.meta.url), 'utf8');

const START = '/* ===== F500 T2';
const END = '/* ===== end F500 T2';
const block = page.slice(page.indexOf(START), page.indexOf(END));
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const media = (source, query) => {
  const at = source.indexOf(`@media ${query} {`);
  if (at < 0) return '';
  let depth = 0;
  for (let i = source.indexOf('{', at); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}' && (depth -= 1) === 0) return source.slice(at, i + 1);
  }
  return '';
};
const rule = (source, selector) => {
  const at = source.indexOf(`${selector} {`);
  if (at < 0) return '';
  return source.slice(at, source.indexOf('}', at));
};
const phone = strip(media(block, '(max-width: 768px)'));
const base = strip(block.replace(media(block, '(max-width: 768px)'), ''));

describe('the T2 block', () => {
  it('exists and sits at the end of the sheet', () => {
    expect(block.length).toBeGreaterThan(200);
    expect(page.indexOf(END)).toBeGreaterThan(page.indexOf(START));
  });
  it('shows the phone-only elements nowhere outside the 768px query', () => {
    for (const sel of ['.ltv-ytbar', '.ltv-hlsbar-reload', '.ltv-follow-star']) {
      expect(rule(base, sel), sel).toMatch(/display:\s*none/);
      expect(rule(phone, sel), sel).not.toMatch(/display:\s*none/);
    }
  });
  it('hides the replaced old buttons only under 769px', () => {
    expect(rule(phone, '.ltv-act--replaced')).toMatch(/display:\s*none/);
    expect(base).not.toMatch(/\.ltv-act--replaced\s*\{[^}]*display:\s*none/);
  });
  // 2026-12-03: each button stays a 44px hit area and draws a 36px face (::before, 4px in), which carries the colours
  // (phoneCompactRow.layout.test.js).
  it('makes the YouTube row a flex row of 44px controls, in the page\'s own colours (tokens, not fixed values)', () => {
    expect(rule(phone, '.ltv-ytbar')).toMatch(/display:\s*flex/);
    for (const sel of ['.ltv-ytbar-btn']) {
      expect(rule(phone, sel)).toMatch(/min-height:\s*44px/);
      expect(rule(phone, sel)).toMatch(/min-width:\s*44px/);
    }
    expect(rule(phone, '.ltv-ytbar-btn.is-muted::before')).toMatch(/background:\s*var\(--accent\)/);
    // The row is never laid over the video; only a button's own face (::before, inside the button) is positioned.
    expect(phone).not.toMatch(/\.ltv-ytbar(?![^{]*::before)[^{]*\{[^}]*position:\s*(absolute|fixed)/);
  });
  // 2026-12-03 (YouTube embedded-player policy): the pill and the strip are no longer drawn in a YouTube player's
  // container at all (LiveTvPage.overlays.test.jsx pins the markup), so no rule places them next to the YouTube frame,
  // hides them there or shows them again in fullscreen. On phones the row's chip is the status (the desktop chip
  // beside the page's buttons is hidden) and the strip follows the row, in the page's flow.
  it('keeps nothing of ours over a YouTube picture: no rule positions the pill or the strip by the YouTube frame', () => {
    expect(strip(page)).not.toMatch(/\.ltv-video-frame\s*~\s*\.ltv-(fcpill|claimstrip)/);
    expect(rule(phone, '.ltv-np-fcstatus')).toMatch(/display:\s*none/);
    expect(rule(phone, '.ltv-claimstrip-live--under')).not.toMatch(/position:\s*(absolute|fixed)/);
  });
  it('never shows the pill or the strip again over a fullscreen YouTube player (standard and webkit)', () => {
    expect(strip(page)).not.toMatch(/:(-webkit-)?full-?screen[^{]*\.ltv-video-frame/);
    expect(strip(page)).not.toMatch(/:(-webkit-)?full-?screen[^{]*ltv-claimstrip-live--under/);
  });
  it('lets Follow be a star at the right of the title, and chips wrap under it', () => {
    expect(rule(phone, '.ltv-nowplaying .ltv-player-controls')).toMatch(/display:\s*contents/);
    expect(rule(phone, '.ltv-nowplaying .ltv-follow-btn')).toMatch(/position:\s*absolute/);
    expect(rule(phone, '.ltv-nowplaying .ltv-follow-btn')).toMatch(/min-width:\s*44px/);
    expect(rule(phone, '.ltv-nowplaying .ltv-follow-btn')).toMatch(/min-height:\s*44px/);
    expect(rule(phone, '.ltv-follow-label')).toMatch(/clip:\s*rect\(0 0 0 0\)/);
    expect(rule(phone, ".ltv-follow-btn[aria-pressed='true'] .ltv-follow-star")).toMatch(/fill:\s*currentColor/);
  });
  it('puts the name on one line and the detail on one line', () => {
    expect(rule(phone, '.ltv-nowplaying .ltv-program-info h3')).toMatch(/white-space:\s*nowrap/);
    expect(rule(phone, '.ltv-nowplaying .ltv-program-info h3')).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule(phone, '.ltv-nowplaying .ltv-np-line')).toMatch(/white-space:\s*nowrap/);
  });
  it('gives every chip a 44px tap height and never lets one stretch to half the row', () => {
    expect(rule(phone, '.ltv-nowplaying .ltv-action-btn')).toMatch(/min-height:\s*44px/);
    expect(rule(phone, '.ltv-nowplaying .ltv-action-btn')).toMatch(/flex:\s*0 0 auto/);
  });
  it('uses no text under 11px and nothing that is sticky or fixed', () => {
    for (const m of block.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(11);
    expect(strip(block)).not.toMatch(/position:\s*(sticky|fixed)/);
  });
  it('honours reduced motion by animating nothing of its own (the status dot\'s pulse is stopped by the page\'s existing rule)', () => {
    expect(strip(block)).not.toMatch(/transition|animation:(?!\s*none)|@keyframes/);
    expect(page).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*\.ltv-fcpill-dot \{ animation: none; \}/);
  });
});

describe('the selector row (channelBar.css)', () => {
  const small = media(bar, '(max-width: 768px)');
  it('shows the two icon buttons only up to 768px, 44px square', () => {
    expect(rule(bar, '.ltv-channelbar .ltv-sheet-open')).toMatch(/display:\s*none/);
    expect(rule(bar, '.ltv-channelbar .ltv-paste-open')).toMatch(/display:\s*none/);
    for (const sel of ['.ltv-channelbar .ltv-sheet-open', '.ltv-channelbar .ltv-paste-open']) {
      expect(rule(small, sel), sel).toMatch(/display:\s*inline-flex/);
      expect(rule(small, sel), sel).toMatch(/min-width:\s*44px/);
      expect(rule(small, sel), sel).toMatch(/min-height:\s*44px/);
    }
  });
  // 2026-12-03: one switching row: the list chip, the strip and Paste a link share a line (the row's tabs move into the
  // Channels sheet); the paste field keeps a line of its own.
  it('keeps the list chip, the strip and Paste a link on one line, the field on its own line', () => {
    expect(rule(small, '.ltv-channelbar .ltv-row-head')).toMatch(/display:\s*none/);
    expect(rule(small, '.ltv-channelbar .ltv-strip-wrap')).toMatch(/flex:\s*1 1 0/);
    expect(rule(small, '.ltv-channelbar .ltv-paste')).toMatch(/flex:\s*1 0 100%/);
  });
  it('closes the paste field inside the bar by default, and takes its own toggle away there', () => {
    expect(rule(small, '.ltv-channelbar .ltv-paste:not(.is-open)')).toMatch(/display:\s*none/);
    expect(rule(small, '.ltv-channelbar .ltv-paste .ltv-paste-toggle')).toMatch(/display:\s*none/);
  });
  it('gives the three segments a 44px tap height', () => {
    expect(rule(small, '.ltv-channelbar .ltv-toptab')).toMatch(/min-height:\s*44px/);
  });
});

describe('the paste field (pasteLink.css)', () => {
  it('has 44px controls on phones', () => {
    const small = media(paste, '(max-width: 768px)');
    expect(rule(small, '.ltv-paste-input')).toMatch(/min-height:\s*44px/);
    expect(rule(small, '.ltv-paste-submit')).toMatch(/min-height:\s*44px/);
  });
});
