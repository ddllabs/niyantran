// 2026-12-03 (phone Live TV feedback, items 1 to 4). The stylesheets are read as text; the heights, hit areas and
// clipping are measured in a browser (the task's Playwright check). These pin the rules that make them so:
//  1. the YouTube row under the video: right-aligned 44px buttons, each drawing a 36px face (::before, 4px in);
//  2. one switching row on phones: the list chip (opens the Channels sheet), the strip, Paste a link at the end;
//  3. no selected list tab or tile ring cut off by a scrolling box;
//  4. the channel logo: a round image over the tag, the tag round while the logo is there.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const page = readFileSync(new URL('../liveTv.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const bar = readFileSync(new URL('./channelBar.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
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
// Every declaration block for exactly this selector, joined (a later block wins, so read the last value).
const decls = (source, selector) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...source.matchAll(new RegExp(`(?:^|[}\\s,])${esc}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join(';');
};
const last = (body, prop) => {
  const all = [...body.matchAll(new RegExp(`(?:^|[;\\s{])${prop}\\s*:\\s*([^;]+)`, 'g'))];
  return all.length ? all[all.length - 1][1].trim() : '';
};
const px = (v) => Number(String(v).match(/-?\d+(\.\d+)?/)?.[0]);

const phonePage = blocks(page, '(max-width: 768px)');
const phoneBar = blocks(bar, '(max-width: 768px)');

describe('1: the YouTube row under the video (phones)', () => {
  it('sits at the right', () => {
    expect(last(decls(phonePage, '.ltv-ytbar'), 'justify-content')).toBe('flex-end');
  });
  // A pseudo-element outside a <button> is not hit-tested in Chromium (measured: a click 3px outside a 36px button with
  // an ::after at inset -4px missed it), so the button is the 44px hit area and ::before draws a 36px face inside it.
  it('makes each button a 44px hit area with a 36px face (::before, 4px in), and lets neighbouring areas touch, not overlap', () => {
    const btn = decls(phonePage, '.ltv-ytbar-btn');
    expect(px(last(btn, 'min-height'))).toBe(44);
    expect(px(last(btn, 'min-width'))).toBe(44);
    expect(last(btn, 'position')).toBe('relative');
    expect(last(btn, 'background')).toBe('transparent');
    const face = decls(phonePage, '.ltv-ytbar-btn::before');
    expect(last(face, 'content')).toMatch(/^(''|"")$/);
    expect(last(face, 'position')).toBe('absolute');
    expect(px(last(face, 'inset'))).toBe(4);
    expect(last(face, 'background')).toBe('var(--panel)');
    expect(px(last(decls(phonePage, '.ltv-ytbar'), 'gap'))).toBe(0);
  });
  it('is shorter than before (6px + 44px): the buttons reach 4px into the stage\'s bottom padding', () => {
    expect(px(last(decls(phonePage, '.ltv-ytbar'), 'padding-top'))).toBe(0);
    expect(px(last(decls(phonePage, '.ltv-ytbar-btn'), 'margin-bottom'))).toBe(-4);
  });
  // YouTube's embedded-player policy: nothing of ours over the player. The row starts at the video's bottom edge and
  // nothing in it is pulled up or laid over.
  it('keeps everything off the YouTube player', () => {
    expect(phonePage).not.toMatch(/\.ltv-ytbar[^{]*\{[^}]*(margin-top|top):\s*-/);
    expect(phonePage).not.toMatch(/\.ltv-ytbar(?![^{]*::before)[^{]*\{[^}]*position:\s*(absolute|fixed)/);
  });
});

describe('2: one switching row on phones (channelBar.css)', () => {
  it('moves the list tabs into the Channels sheet: the row has no tab group of its own', () => {
    expect(last(decls(phoneBar, '.ltv-channelbar .ltv-row-head'), 'display')).toBe('none');
  });
  it('puts the strip on the same line as the list chip and Paste a link: it shares the line and gives way', () => {
    const wrap = decls(phoneBar, '.ltv-channelbar .ltv-strip-wrap');
    expect(last(wrap, 'flex')).toBe('1 1 0');
    expect(last(wrap, 'min-width')).toBe('0');
  });
  it('makes the list chip a 44px control that never shrinks', () => {
    const chip = decls(phoneBar, '.ltv-channelbar .ltv-sheet-open');
    expect(last(chip, 'display')).toBe('inline-flex');
    expect(px(last(chip, 'min-height'))).toBe(44);
    expect(last(chip, 'flex')).toBe('none');
  });
  it('makes the strip tiles 44px tall (a 32px tag) on phones', () => {
    expect(last(decls(phoneBar, '.ltv-channelbar .ltv-channel-chip'), 'min-height')).toBe('var(--btn-height)');
    const tag = decls(phoneBar, '.ltv-channelbar .ltv-chip-tag');
    expect(px(last(tag, 'width'))).toBe(32);
    expect(px(last(tag, 'height'))).toBe(32);
  });
});

describe('3: nothing selected is cut off', () => {
  it('a scrolling tab group keeps room above and below the selected tab\'s 1px ring', () => {
    const tabs = decls(phoneBar, '.ltv-channelbar .ltv-toptabs');
    expect(last(tabs, 'overflow-x')).toBe('auto');
    const pad = last(tabs, 'padding').split(/\s+/).map(px);
    expect(pad[0]).toBeGreaterThanOrEqual(2); // top (and bottom: one or two values)
    expect(pad.length === 1 || pad[pad.length === 4 ? 2 : 0] >= 2).toBe(true);
  });
  it('the Channels sheet\'s scrolling body keeps room around the selected tile\'s 2px ring', () => {
    expect(px(last(decls(phoneBar, '.ltv-sheet-body'), 'padding'))).toBeGreaterThanOrEqual(3);
  });
  it('the strip snaps its first tile inside its padding, so the 2px ring of the selected tile shows', () => {
    expect(px(last(decls(phoneBar, '.ltv-channelbar .ltv-strip'), 'scroll-padding-inline'))).toBeGreaterThanOrEqual(3);
  });
});

describe('4: the channel logo', () => {
  it('is a round image filling the tag; the tag is round while it has one', () => {
    for (const sel of ['.ltv-chip-logo', '.ltv-np-logo']) {
      const img = decls(page, sel);
      expect(last(img, 'border-radius'), sel).toBe('50%');
      expect(last(img, 'position'), sel).toBe('absolute');
      expect(last(img, 'object-fit'), sel).toBe('cover');
    }
    // !important: the tag's own sizes (the 1081px strip, phones) set a square radius with a stronger selector.
    expect(last(decls(page, '.ltv-chip-tag.has-logo'), 'border-radius')).toBe('50% !important');
    expect(last(decls(page, '.ltv-np-tile.has-logo'), 'border-radius')).toBe('50% !important');
    expect(last(decls(page, '.ltv-chip-tag'), 'position')).toBe('relative');
    expect(last(decls(page, '.ltv-np-tile'), 'position')).toBe('relative');
  });
});

// F551 (2026-12-03, the developer's screenshot): opened from the list chip, the Channels sheet showed a sliver under
// "TOP CHANNELS" that looked like a layer behind the list. The body is a scrolling flex column; the list tabs scroll
// sideways (so their minimum height is 0) and a long list shrank them to a few pixels.
describe('F551: the Channels sheet keeps its list tabs', () => {
  it('no row of the scrolling sheet body shrinks', () => {
    expect(last(decls(phoneBar, '.ltv-sheet-body'), 'overflow-y')).toBe('auto');
    expect(last(decls(phoneBar, '.ltv-sheet-body > *'), 'flex-shrink')).toBe('0');
  });
});
