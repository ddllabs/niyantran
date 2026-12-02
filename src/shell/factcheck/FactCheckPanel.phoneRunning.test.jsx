// F500 T4: the running, ended and error panel on phones. The layout is CSS, so the stylesheet block "F500 T4"
// (factCheck.css) is read as text (node has no layout engine; sizes are measured in a browser, see the plan's result
// section). The markup tests prove the verdict glyph and its label are both drawn, so colour is never the only signal.
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { FactCheckPanel } from './FactCheckPanel.jsx';

const css = readFileSync(new URL('./factCheck.css', import.meta.url), 'utf8');
const START = '/* ===== F500 T4:';
const END = '/* ===== end F500 T4 ===== */';
const block = css.slice(css.indexOf(START), css.indexOf(END));
const code = block.replace(/\/\*[\s\S]*?\*\//g, '');

// The body of every top-level @media block in the T4 block, keyed by its query.
const medias = (source) => {
  const found = [];
  for (let at = source.indexOf('@media'); at !== -1; at = source.indexOf('@media', at + 1)) {
    const open = source.indexOf('{', at);
    let depth = 0;
    let close = open;
    for (; close < source.length; close += 1) {
      if (source[close] === '{') depth += 1;
      if (source[close] === '}' && (depth -= 1) === 0) break;
    }
    found.push({ query: source.slice(at + 6, open).trim(), body: source.slice(open + 1, close) });
    at = close;
  }
  return found;
};
// The declarations of the first rule in `scope` whose selector is exactly `selector`.
const rule = (scope, selector) => {
  const at = scope.search(new RegExp(`(^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{`));
  expect(at, selector).toBeGreaterThan(-1);
  const open = scope.indexOf('{', at);
  return scope.slice(open + 1, scope.indexOf('}', open));
};
const px = (decls, prop) => Number(decls.match(new RegExp(`(?:^|[;\\s])${prop}:\\s*(\\d+(?:\\.\\d+)?)px`))?.[1]);

const phoneMedia = medias(code).find((m) => m.query === '(max-width: 768px)');
const phone = phoneMedia?.body ?? '';

describe('F500 T4 the stylesheet block', () => {
  it('exists between its two anchor comments', () => {
    expect(css).toContain(START);
    expect(css).toContain(END);
    expect(block.length).toBeGreaterThan(START.length + 500);
  });
  it('applies to phones only: every rule sits inside a media query of 768px or less', () => {
    const outside = medias(code).reduce((rest, m) => rest.replace(`@media ${m.query} {${m.body}}`, ''), code).trim();
    expect(outside).toBe('');
    for (const m of medias(code)) expect(m.query).toMatch(/^\(max-width: (768|359)px\)$/);
    expect(phoneMedia, 'the 768px block').toBeDefined();
  });
  it('gives every button of the panel, the tabs and the tap-sized links a 44px tap area', () => {
    expect(px(rule(phone, '.fc-panel .fc-btn'), 'min-height')).toBeGreaterThanOrEqual(44);
    expect(px(rule(phone, '.fc-panel .fc-head .fc-toprow .fc-tab'), 'min-height')).toBeGreaterThanOrEqual(44);
    const icon = rule(phone, '.fc-panel .fc-head--live .fc-toprow .fc-iconbtn');
    expect(px(icon, 'width')).toBeGreaterThanOrEqual(44);
    expect(px(icon, 'min-width')).toBeGreaterThanOrEqual(44);
    for (const sel of ['.fc-panel .fc-sources-toggle', '.fc-panel .fc-tsearch-input', '.fc-panel .fc-sources--pills a', '.fc-panel .fc-by.fc-when .fc-see-btn, .fc-panel .fc-by.fc-when .fc-time-btn']) {
      expect(px(rule(phone, sel), 'min-height'), sel).toBeGreaterThanOrEqual(44);
    }
    expect(rule(phone, '.fc-panel .fc-see-btn, .fc-panel .fc-time-btn, .fc-panel .fc-line-mark')).toMatch(/min-height:\s*44px/);
    expect(px(rule(phone, '.fc-panel .fc-tiles-clear'), 'min-height')).toBeGreaterThanOrEqual(44);
  });
  it('uses no font size under 11px, and the scale is body 14, claim 16, secondary 12 to 13', () => {
    const sizes = [...code.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(20);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(11);
    expect(px(rule(phone, '.fc-panel'), 'font-size')).toBe(14);
    expect(px(rule(phone, '.fc-panel .fc-claim'), 'font-size')).toBe(16);
    expect(px(rule(phone, '.fc-panel .fc-disclaimer'), 'font-size')).toBe(12);
    expect(px(rule(phone, '.fc-panel .fc-tile-label'), 'font-size')).toBeGreaterThanOrEqual(12);
  });
  it('puts the time at the left with Stop and the link button at the right, and the tabs on a line of their own, without CSS order', () => {
    expect(code).not.toMatch(/(^|[;{\s])order:/);
    const tabs = rule(phone, '.fc-panel .fc-head--live .fc-toprow > [role="tablist"]');
    expect(tabs).toMatch(/flex:\s*1 0 100%/);
    expect(tabs).toMatch(/margin-left:\s*0/);
    expect(rule(phone, '.fc-panel .fc-head--live .fc-toprow')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule(phone, '.fc-panel .fc-head--live .fc-toprow .fc-clock')).toMatch(/flex:\s*1 1 0/); // the free space: pushes Stop and the link to the right
    expect(rule(phone, '.fc-panel .fc-head .fc-toprow .fc-tab')).toMatch(/border-bottom-width:\s*3px/);
  });
  it('sets the microphone label 10px under the tabs (6px head gap plus 4px), in the head', () => {
    expect(rule(phone, '.fc-panel .fc-head--live')).toMatch(/gap:\s*6px/);
    expect(rule(phone, '.fc-panel .fc-head--live > .fc-mic-label')).toMatch(/margin-top:\s*4px/);
  });
  it('lays the tally tiles in one sideways-scrolling row of equal tiles, 112px wide and at least 72px tall', () => {
    const row = rule(phone, '.fc-panel .fc-tiles');
    expect(row).toMatch(/display:\s*flex/);
    expect(row).toMatch(/overflow-x:\s*auto/);
    expect(row).not.toMatch(/flex-wrap:\s*wrap/);
    const tile = rule(phone, '.fc-panel .fc-tile');
    expect(tile).toMatch(/flex:\s*0 0 112px/);
    expect(px(tile, 'width')).toBe(112);
    expect(px(tile, 'min-height')).toBeGreaterThanOrEqual(72);
    expect(px(rule(phone, '.fc-panel .fc-tile-glyph'), 'width')).toBeGreaterThanOrEqual(20);
  });
  it('never hides a verdict glyph or label, and never drops a size to zero', () => {
    expect(code).not.toMatch(/(fc-glyph|fc-tile-glyph|fc-tile-label|fc-badge|fc-sum-glyph|fc-sum-label)[^{]*\{[^}]*(display:\s*none|visibility:\s*hidden|font-size:\s*0\b)/);
  });
  it('leaves the existing reduced-motion rule for the pulsing dots in place (the block adds no motion)', () => {
    expect(code).not.toMatch(/animation|transition/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^}]*\.fc-status--on \.fc-dot[^}]*animation:\s*none/);
  });
  it('takes its colours from the app tokens (no hex colours), so light and dark both follow', () => {
    expect(code).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

const noop = () => {};
const claim = (id, verdict = 'supported') => ({
  id, quote: 'q', claim_en: `Claim ${id}`, kind: 'claim', status: 'checked', verdict, reason: `Reason ${id}`, sources: [], checked_at: null,
});
const view = (session = {}) => ({
  flag: { available: true, creditsPerMinute: 500, userId: 'u' }, supported: true, ready: true, announcement: '', balance: 5000,
  session: {
    status: 'running', sessionId: 's', minutesBought: 5, creditsPerMinute: 500, creditsHeld: 2500, secondsLeft: 200,
    transcript: [{ seq: 0, text: 'hello', startMs: 0 }], claims: [claim('a'), claim('b', 'contradicted'), claim('c', 'opinion')],
    silentFor: 0, skippedPieces: 0, droppedTurns: 0, budgetReached: false, final: null, endReason: null, error: null, ...session,
  },
});
const render = (v) => renderToStaticMarkup(
  <FactCheckPanel view={v} persistent isMuted={false} onUnmute={noop} onConfirm={noop} onCancel={noop} onStop={noop} onRetry={noop} onDismiss={noop} onChoose={noop} />,
);
const views = {
  running: view(),
  ended: view({ status: 'ended', endReason: 'time', final: { minutes_used: 1, credits_charged: 500, balance: 4500 } }),
  error: view({ status: 'error', error: { source: 'start', reason: 'capture_failed' } }),
};

describe('F500 T4 the markup the block styles (running, ended, error)', () => {
  for (const [name, v] of Object.entries(views)) {
    it(`${name}: every verdict chip and every tally tile draws its glyph AND its label`, () => {
      const full = render(v);
      const html = full.slice(full.indexOf('id="fc-panel-claims"'), full.indexOf('id="fc-panel-transcript"')); // the Claims tab
      const chips = html.match(/<span class="fc-badge fc-badge--[a-z_]+"><span class="fc-glyph"[^>]*>[^<]*<\/span>[^<]*<\/span>/g) ?? [];
      expect(chips).toHaveLength(3);
      for (const chip of chips) {
        expect(chip).toMatch(/<span class="fc-glyph" aria-hidden="true">[^<]+<\/span>/);
        expect(chip.replace(/<[^>]*>/g, '').trim().length).toBeGreaterThan(2); // the glyph and a label of words
      }
      const tiles = html.match(/<button[^>]*class="fc-tile fc-tile--[a-z_]+"[^>]*>.*?<\/button>/g) ?? [];
      expect(tiles).toHaveLength(5);
      for (const tile of tiles) {
        expect(tile).toMatch(/<span class="fc-tile-glyph" aria-hidden="true">[^<]+<\/span>/);
        expect(tile).toMatch(/<span class="fc-tile-label">[A-Za-z ]+<\/span>/);
        expect(tile).toMatch(/<span class="fc-tile-count">\d+<\/span>/);
      }
    });
    it(`${name}: the tabs sit in .fc-toprow inside the .fc-head the block styles`, () => {
      const html = render(v);
      expect(html).toMatch(/<header class="fc-head fc-head--(live|stack)">/);
      expect(html).toMatch(/<div class="fc-toprow"><div class="fc-tabs" role="tablist"/);
    });
  }
  it('running and ended use the live head (the status-row rules); the error view keeps the stacked head, styled by the tab rules only', () => {
    expect(render(views.running)).toMatch(/fc-head--live/);
    expect(render(views.ended)).toMatch(/fc-head--live/);
    expect(render(views.error)).toMatch(/fc-head--stack/);
  });
  it('running: the status row carries the dot, the time, Stop and the paste-link button', () => {
    const html = render(views.running);
    expect(html).toMatch(/class="fc-livedot fc-status--on"/);
    expect(html).toMatch(/class="fc-clock">[^<]+<\/span>/);
    expect(html).toMatch(/data-fc="stop"/);
    expect(html).toMatch(/class="[^"]*fc-iconbtn[^"]*" data-fc="link"/);
  });
  it('running: Now hearing keeps its line and its Full transcript button', () => {
    expect(render(views.running)).toMatch(/data-fc="now-hearing".*Now hearing:.*data-fc="full-transcript"/);
  });
});
