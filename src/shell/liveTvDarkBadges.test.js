// The Live TV status badges (LIVE FEED, OFFLINE, ARCHIVE PLAYBACK, VIDEO PLAYBACK / YOUTUBE LINK) keep their
// light-theme text colours in dark theme unless overridden, and those fall to 2 to 3:1 on the tinted badge over
// the dark page. Node has no layout engine, so the ratios are computed here from the stylesheet's own colours.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./liveTv.css', import.meta.url), 'utf8');
const base = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const lin = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const blend = (fg, alpha, bg) => fg.map((v, i) => v * alpha + bg[i] * (1 - alpha));
const ruleBody = (selector, source = css) => {
  const at = source.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return source.slice(at, source.indexOf('}', at));
};
const darkPage = rgbOf(/\.theme-dark \{[^}]*--bg: (#[0-9a-f]{6})/i.exec(base)?.[1]);

describe('dark theme status badges', () => {
  it.each(['live', 'offline', 'archive', 'video-playback'])('the %s badge text reaches 4.5:1 on its tinted background', (kind) => {
    const name = kind === 'video-playback' ? 'ltv-video-playback-badge' : `ltv-${kind}-badge`;
    const tint = /background: rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(ruleBody(`.${name}`));
    const bg = blend([tint[1], tint[2], tint[3]].map(Number), Number(tint[4]), darkPage);
    const override = /color: (#[0-9a-f]{6})/i.exec(ruleBody(`.theme-dark .${name}`));
    expect(override, `no dark override for .${name}`).not.toBeNull();
    expect(ratio(rgbOf(override[1]), bg)).toBeGreaterThanOrEqual(4.5);
  });
});
