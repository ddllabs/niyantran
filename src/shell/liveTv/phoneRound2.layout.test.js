// 2026-12-03, phone Live TV round 2 (the developer's eight approved items, phones only). Node has no layout engine,
// so these read the stylesheets as text, as the other *.layout.test.js files do; the sizes, counts and coverings are
// measured in a browser (the task's Playwright check). Desktop (from 769px) must not change: every new rule is inside
// a phone query, or hides a phone-only element.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const page = read('../liveTv.css');
const bar = read('./channelBar.css');
const fc = read('../factcheck/factCheck.css');
const pageJsx = readFileSync(new URL('../LiveTvPage.jsx', import.meta.url), 'utf8');

const blocks = (source, query) => {
  const out = [];
  let from = 0;
  for (;;) {
    const at = source.indexOf(`@media ${query} {`, from);
    if (at < 0) return out.join('\n');
    let depth = 0;
    for (let i = source.indexOf('{', at); i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      if (source[i] === '}' && (depth -= 1) === 0) { out.push(source.slice(at, i + 1)); from = i + 1; break; }
    }
  }
};
// Every rule of the source outside any @media block.
const outside = (source) => {
  let out = ''; let depth = 0; let inMedia = false; let start = 0;
  for (let i = 0; i < source.length; i += 1) {
    if (!inMedia && source.startsWith('@media', i)) { out += source.slice(start, i); inMedia = true; depth = 0; }
    if (inMedia) {
      if (source[i] === '{') depth += 1;
      if (source[i] === '}' && (depth -= 1) === 0) { inMedia = false; start = i + 1; }
    }
  }
  return out + (inMedia ? '' : source.slice(start));
};
const decls = (source, selector) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...source.matchAll(new RegExp(`(?:^|[}\\s,{])${esc}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join(';');
};
const last = (body, prop) => {
  const all = [...body.matchAll(new RegExp(`(?:^|[;\\s{])${prop}\\s*:\\s*([^;]+)`, 'g'))];
  return all.length ? all[all.length - 1][1].trim() : '';
};

const PHONE = '(max-width: 768px)';
const PORTRAIT = '(max-width: 768px) and (orientation: portrait)';
const LANDSCAPE = '(orientation: landscape) and (max-height: 500px) and (pointer: coarse)';

describe('1: compact channel chips in the switching row', () => {
  const phone = blocks(bar, PHONE);
  const tile = decls(phone, '.ltv-channelbar .ltv-strip-wrap .ltv-channel-chip');
  it('stack the logo (or tag) over a short name, one 44px tap at least', () => {
    expect(last(tile, 'flex-direction')).toBe('column');
    expect(last(tile, 'min-width')).toBe('44px');
    expect(last(tile, 'min-height')).toBe('var(--btn-height)');
  });
  it('show the short name at the caption size, never cut with an ellipsis', () => {
    const s = decls(phone, '.ltv-channelbar .ltv-strip-wrap .ltv-chip-short');
    expect(last(s, 'display')).toBe('block');
    expect(last(s, 'font-size')).toBe('var(--fs-caption)');
    expect(s).not.toMatch(/text-overflow/);
  });
  it('keep the full name and status for screen readers only (visually hidden, not display: none)', () => {
    const t = decls(phone, '.ltv-channelbar .ltv-strip-wrap .ltv-chip-text');
    expect(last(t, 'position')).toBe('absolute');
    expect(t).toMatch(/clip:\s*rect\(0 0 0 0\)/);
    expect(t).not.toMatch(/display:\s*none/);
  });
  it('mark a live channel with a ring in the live colour', () => {
    expect(last(decls(phone, ".ltv-channelbar .ltv-strip-wrap .ltv-channel-chip[data-status='live'] .ltv-chip-tag"), 'box-shadow')).toMatch(/var\(--ltv-live\)/);
  });
  it('the short name is hidden everywhere but the phone strip (desktop unchanged)', () => {
    expect(last(decls(outside(bar), '.ltv-chip-short'), 'display')).toBe('none');
  });
});

describe('2: Fact-check on a portrait phone is only the held button until a check starts', () => {
  const portrait = blocks(fc, PORTRAIT);
  it('the idle card around the held button draws nothing else (head, intro, disclaimer)', () => {
    const hide = decls(portrait, '.fc-panel--idle:has(#fc-entry) > :not(.fc-idle-entry):not(.fc-linkslot)');
    expect(last(hide, 'display')).toBe('none');
    const box = decls(portrait, '.fc-panel--idle:has(#fc-entry)');
    expect(last(box, 'padding')).toBe('0');
    expect(last(box, 'border')).toBe('0');
    expect(last(box, 'background')).toBe('none');
  });
  it('the scroller ends above the held button, so nothing tappable is ever under it', () => {
    const r = decls(blocks(page, PORTRAIT), '.ltv-page:has(#fc-entry) .ltv-main');
    expect(last(r, 'margin-bottom')).toBe('calc(var(--btn-height, 44px) + 16px)');
    expect(r).not.toMatch(/padding-bottom/);
  });
  it('the empty panel column takes no gap', () => {
    expect(last(decls(blocks(page, PORTRAIT), '.ltv-panelcol:has(.fc-panel--idle #fc-entry)'), 'margin-top')).toBe('-12px');
  });
});

describe('3: a phone held sideways shows only the video', () => {
  const land = blocks(page, LANDSCAPE);
  const V = '.ltv-page:not([data-landpage])'; // until the viewer taps the way back to the page
  it('the video container covers the whole screen above the bars, letterboxed on black', () => {
    const v = decls(land, `${V} .ltv-video-container`);
    expect(last(v, 'position')).toBe('fixed');
    expect(last(v, 'inset')).toBe('0');
    expect(Number(last(v, 'z-index'))).toBeGreaterThan(900); // the bottom nav
    expect(Number(last(v, 'z-index'))).toBeLessThan(950); // the sheets and the Stop question stay above it
    expect(last(v, 'aspect-ratio')).toBe('auto');
    expect(last(v, 'visibility')).toBe('visible');
  });
  it('the rest of the page is hidden (not only covered), the sheets and the Stop question excepted', () => {
    expect(last(decls(land, V), 'visibility')).toBe('hidden');
    expect(last(decls(land, '.ltv-sheet, .pst-sheet, .ltv-stopask-scrim'), 'visibility')).toBe('visible');
  });
  it('the stage is not pinned and makes no stacking context that would trap the video', () => {
    const s = decls(land, `${V} .ltv-player-stage`);
    expect(last(s, 'position')).toBe('static');
    expect(last(s, 'z-index')).toBe('auto');
  });
  // 2026-12-03: the pill and the strip are never drawn in a YouTube player's container (LiveTvPage.overlays.test.jsx),
  // so the rule that hid them there is gone; the strip under the video is part of the hidden page and nothing here
  // makes it visible again.
  it('nothing of ours lies over a YouTube player there (the row under it goes; the strip under it stays hidden)', () => {
    expect(last(decls(land, `${V} .ltv-ytbar`), 'display')).toBe('none');
    expect(land).not.toMatch(/ltv-claimstrip-live--under[^{]*\{[^}]*visibility:\s*visible/);
    expect(land).not.toMatch(/\.ltv-video-frame\s*~/);
  });
  it('a visible way back to the page, in a strip left of the picture (never over it), a 44px tap', () => {
    const v = decls(land, `${V} .ltv-video-container`);
    expect(last(v, 'padding')).toMatch(/calc\(56px \+ env\(safe-area-inset-left, 0px\)\)$/);
    const x = decls(land, `${V} .ltv-landexit`);
    expect(last(x, 'display')).toBe('inline-flex');
    expect(last(x, 'position')).toBe('absolute');
    expect(last(x, 'width')).toBe('44px');
    expect(last(x, 'height')).toBe('44px');
    expect(last(x, 'left')).toBe('calc(6px + env(safe-area-inset-left, 0px))'); // 6 + 44 < 56: inside the strip
    expect(decls(outside(page), '.ltv-landexit')).toMatch(/^\s*display:\s*none;/); // the first rule: hidden from 769px and upright
    expect(pageJsx).toMatch(/\{land\.sideways && !land\.page \? \([^]*?<button type="button" className="ltv-landexit" aria-label="Show the whole page"[^>]*onClick=\{land\.showPage\}/);
    expect(pageJsx).toMatch(/data-landpage=\{land\.page \? 'page' : undefined\}/);
  });
  it('rotating never asks for fullscreen (a browser needs a tap for that)', () => {
    expect(pageJsx).not.toMatch(/orientation/i);
    expect(pageJsx).not.toMatch(/requestFullscreen/);
  });
});

describe('5: the stream error card on phones', () => {
  const phone = blocks(page, PHONE);
  it('is drawn in the app colours (tokens), not gold on navy', () => {
    const c = decls(phone, '.ltv-offline-card.ltv-errcard');
    expect(last(c, 'background')).toBe('var(--panel)');
    expect(last(c, 'color')).toBe('var(--fg)');
    expect(c).not.toMatch(/#f59e0b|rgba\(15, 23, 42/i);
    expect(last(decls(phone, '.ltv-errcard-text'), 'font-size')).toBe('var(--fs-body)');
  });
});

describe('6: now playing on phones', () => {
  const phone = blocks(page, PHONE);
  it('one meta line replaces the badge row and the old line', () => {
    expect(last(decls(phone, '.ltv-nowplaying .ltv-np-badges, .ltv-nowplaying .ltv-np-line'), 'display')).toBe('none');
    expect(last(decls(phone, '.ltv-nowplaying .ltv-np-meta'), 'display')).toBe('flex');
    expect(last(decls(outside(page), '.ltv-np-meta'), 'display')).toBe('none');
  });
  it('Open desk is a compact text button with a 44px hit area', () => {
    const d = decls(phone, '.ltv-nowplaying .ltv-action-btn.ltv-np-desk');
    expect(last(d, 'background')).toBe('transparent');
    expect(last(d, 'color')).toBe('var(--accent)');
    expect(last(d, 'min-height')).toBe('var(--btn-height)');
    expect(last(d, 'flex')).not.toMatch(/^1/);
  });
});

describe('7: phone gutter and running text', () => {
  const phone = blocks(page, PHONE);
  it('the page body uses --gutter-phone at both sides', () => {
    const m = decls(phone, '.ltv-main');
    expect(last(m, 'padding-left')).toBe('var(--gutter-phone)');
    expect(last(m, 'padding-right')).toBe('var(--gutter-phone)');
  });
  it('running text takes the body size', () => {
    const sel = '.ltv-offline-card p, .ltv-empty-msg, .ltv-loading-spinner, .ltv-strip-loading, .ltv-pop-note, .ltv-follow-note, .ltv-refused-note, .ltv-stopped-note, .ltv-np-note, .ltv-video-card-content h4, .pst .pst-note, .ltv-find-input';
    expect(last(decls(phone, sel), 'font-size')).toBe('var(--fs-body)');
  });
});
