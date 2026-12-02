// F536 / F527 (1): Live TV uses its phone layout up to 768px, the width at which the shell's phone bars start
// (developer decision 2026-12-02, BP-4). Between 601 and 768px the shell shows its top and bottom bars, so the video
// must be pinned and the Fact-check button must not sit under the bottom nav. The CSS and the script must name the
// same width: the script reads the shell's PHONE_QUERY (src/shell/backStack.js) and the stylesheets repeat its number.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PHONE_QUERY } from '../backStack.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const CSS = {
  'liveTv.css': strip(read('../liveTv.css')),
  'channelBar.css': strip(read('./channelBar.css')),
  'pasteLink.css': strip(read('./pasteLink.css')),
  'factCheck.css': strip(read('../factcheck/factCheck.css')),
};
const JS = {
  'LiveTvPage.jsx': strip(read('../LiveTvPage.jsx')),
  'ChannelBar.jsx': strip(read('./ChannelBar.jsx')),
  'FactCheckPanel.jsx': strip(read('../factcheck/FactCheckPanel.jsx')),
};
const WIDTH = Number(/max-width:\s*(\d+)px/.exec(PHONE_QUERY)[1]);

describe('Live TV phone threshold (F527 (1))', () => {
  it('the shell phone query is 768px', () => {
    expect(PHONE_QUERY).toBe('(max-width: 768px)');
    expect(WIDTH).toBe(768);
  });

  it.each(Object.entries(CSS))('%s has no 600px or 601px phone breakpoint', (_name, css) => {
    expect(css).not.toMatch(/max-width:\s*600px/);
    expect(css).not.toMatch(/min-width:\s*601px/);
  });

  it.each(['liveTv.css', 'channelBar.css', 'pasteLink.css', 'factCheck.css'])('%s phone rules use the shell width', (name) => {
    expect(CSS[name]).toMatch(new RegExp(`@media[^{]*\\(max-width:\\s*${WIDTH}px\\)`));
  });

  it('the stylesheet that shows desktop-only controls starts at the width after the phone width', () => {
    expect(CSS['channelBar.css']).toMatch(new RegExp(`@media \\(min-width:\\s*${WIDTH + 1}px\\)`));
  });

  it('the pinned page block is under the shell width', () => {
    const raw = read('../liveTv.css');
    const start = raw.indexOf('/* ===== F500 T1:');
    const block = strip(raw.slice(start, raw.indexOf('/* ===== end F500 T1 ===== */')));
    const at = block.indexOf('.ltv-page {');
    expect(block.slice(block.lastIndexOf('@media', at), at)).toContain(`(max-width: ${WIDTH}px)`);
  });

  it.each(Object.entries(JS))('%s reads the shell phone query and holds no 600px query of its own', (_name, src) => {
    expect(src).not.toMatch(/max-width:\s*600px/);
    expect(src).toMatch(/PHONE_QUERY/);
    expect(src).toMatch(/from '(\.\.\/)+backStack\.js'|from '\.\.\/backStack\.js'|from '\.\/backStack\.js'/);
  });
});
