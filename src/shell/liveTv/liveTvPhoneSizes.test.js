// F536 (DSN-16): Live TV on phones. The lower tabs, "Show more", the channel list's search box and category pills are
// 44px tap areas; running text takes the body size; the primary buttons use the app's blue (theme-aware, with its own
// ink); the LIVE FEED badge reads at 4.5:1. Node has no layout engine, so the stylesheets' own rules are read.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const live = read('../liveTv.css');
const bar = strip(read('./channelBar.css'));
const panel = read('../factcheck/factCheck.css');
const index = read('../../index.css');
const block = (src, from, to) => { const a = src.indexOf(from); return a < 0 ? '' : strip(src.slice(a, src.indexOf(to, a))); };
const f536 = block(live, '/* ===== F536:', '/* ===== end F536 ===== */');
const rule = (src, selector) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|[\\s,{}])${esc}\\s*\\{([^}]*)\\}`).exec(src);
  expect(m, selector).toBeTruthy();
  return m[1];
};

describe('44px tap areas', () => {
  it('the page: tabs, Show more (an action button), pills, chips and credit links', () => {
    expect(f536).toMatch(/@media \(max-width: 768px\)/);
    const d = rule(f536, '.ltv-action-btn, .ltv-category-pill, .ltv-tab-btn, .ltv-channel-chip,\n  .ltv-toptab, .ltv-find-input, .ltv-pop-close, .ltv-np-credit a, .ltv-refused-note a');
    expect(d).toMatch(/min-height:\s*var\(--btn-height\)/);
  });
  it('the channel list: search box, pills and close button', () => {
    const phone = bar.slice(bar.lastIndexOf('@media (max-width: 768px) {'));
    expect(rule(phone, '.ltv-toptab, .ltv-find-input, .ltv-pop-close, .ltv-sheet .ltv-category-pill')).toMatch(/min-height:\s*var\(--btn-height\)/);
  });
});

describe('the app blue, not a private one', () => {
  const primary = rule(strip(live), '.ltv-action-btn.primary');
  it('primary buttons use --accent with --on-accent ink', () => {
    expect(primary).toMatch(/background:\s*var\(--accent\)/);
    expect(primary).toMatch(/border-color:\s*var\(--accent\)/);
    expect(primary).toMatch(/color:\s*var\(--on-accent\)/);
    expect(strip(live)).not.toMatch(/#2563eb|#3b82f6/i);
  });
  it('the shared tokens exist in both themes', () => {
    expect(index).toMatch(/--on-accent:/);
    expect(index).toMatch(/--accent-hover:/);
  });
});

describe('the LIVE FEED badge', () => {
  const lin = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  it('reads at 4.5:1 or more on its tint, over the lightest and the darkest page background of the light theme', () => {
    const ink = hex(rule(strip(live), '.ltv-live-badge').match(/color:\s*(#[0-9a-f]{6})/i)[1]);
    for (const page of ['#ffffff', '#f8f5ef']) {
      const tint = hex(page).map((c, i) => Math.round(0.15 * [34, 197, 94][i] + 0.85 * c));
      expect(ratio(ink, tint), page).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('running text on phones', () => {
  const p = block(panel, '/* ===== F536:', '/* ===== end F536 ===== */');
  it('the status line, notices, microphone label and saved-session rows take the body size', () => {
    expect(p).toMatch(/@media \(max-width: 768px\)/);
    for (const sel of ['.fc-panel p.fc-status', '.fc-panel .fc-mic-label', '.fc-panel .fc-notice', '.pst']) expect(p).toContain(sel);
    expect(p).toMatch(/font-size:\s*var\(--fs-body\)/);
  });
});
