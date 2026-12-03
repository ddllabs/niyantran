// F500 T3: on a phone (up to 768px wide; 600px before F527 (1)) the start screen ("Choose a length") is a bottom sheet under the pinned video,
// and a dialog only there. The markup is the same element tree as on a wider window, with the same words; only the
// sheet's class and its dialog attributes are added. Where the query does not match nothing changes (the F491 pins).
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { FactCheckPanel } from './FactCheckPanel.jsx';
import { MIC_FIXED_TEXT, OPEN_ENDED_LABEL } from './factCheckText.js';

const PHONE = '(max-width: 768px)';
const noop = () => {};
const base = (status, extra = {}) => ({
  flag: { available: true, creditsPerMinute: 500, userId: 'u', sharing: null }, supported: true, ready: true, announcement: '', balance: 5000, captureFailures: 0,
  session: {
    status, sessionId: null, minutesBought: 0, creditsPerMinute: null, creditsHeld: null, secondsLeft: 0,
    transcript: [], claims: [], silentFor: 0, skippedPieces: 0, droppedTurns: 0, budgetReached: false, final: null, endReason: null, error: null,
  },
  ...extra,
});
const cap = (route) => ({ capture: { route, lastCapture: null, external: false, capable: true } });
const render = (v, props = {}) => renderToStaticMarkup(
  <FactCheckPanel view={v} persistent isMuted={false} onUnmute={noop} onConfirm={noop} onCancel={noop} onStop={noop} onRetry={noop} onDismiss={noop} onChoose={noop} channelName="DD News" {...props} />,
);
const withQuery = (matches) => {
  globalThis.window = { matchMedia: (q) => ({ matches: matches && q === PHONE, addEventListener: noop, removeEventListener: noop }) };
};
afterEach(() => { delete globalThis.window; });

// The phone-only additions, removed again: what is left must be the wide window's markup byte for byte.
const SHEET_ATTRS = ' role="dialog" aria-modal="true" aria-label="Choose a length" tabindex="-1"';
const unsheet = (html) => html.replace(' fc-choose--sheet', '').replace(SHEET_ATTRS, '');
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

const CASES = [
  ['desktop Chromium', base('choosing')],
  ['stream route', base('choosing', cap('element'))],
  ['microphone route', base('choosing', cap('microphone'))],
];

describe('phone: the start screen is a dialog', () => {
  for (const [name, v] of CASES) {
    for (const isMuted of [false, true]) {
      it(`${name}${isMuted ? ', muted' : ''}: a named modal dialog with the sheet class`, () => {
        withQuery(true);
        const html = render(v, { isMuted });
        expect(html).toContain(`<div class="fc-choose fc-choose--sheet"${SHEET_ATTRS}>`);
        expect(html.match(/role="dialog"/g)).toHaveLength(1);
      });
      it(`${name}${isMuted ? ', muted' : ''}: same elements and words as on a wider window`, () => {
        withQuery(false);
        const wide = render(v, { isMuted });
        withQuery(true);
        const phone = render(v, { isMuted });
        expect(phone).not.toBe(wide);
        expect(unsheet(phone)).toBe(wide);
      });
    }
  }
  it('the microphone route still hides "Until I stop"; the stream route shows it', () => {
    withQuery(true);
    const mic = render(base('choosing', cap('microphone')));
    expect(text(mic)).toContain(MIC_FIXED_TEXT);
    expect(mic).not.toContain('data-open-ended');
    expect(text(render(base('choosing', cap('element'))))).toContain(OPEN_ENDED_LABEL);
  });
  it('Start and Cancel are the last block of the dialog (its footer), in that order', () => {
    withQuery(true);
    const html = render(base('choosing', cap('element')));
    const dialog = html.slice(html.indexOf('role="dialog"'));
    const actions = dialog.slice(dialog.lastIndexOf('<div class="fc-actions">'));
    expect(actions).toMatch(/^<div class="fc-actions"><button[^>]*data-fc="confirm"[^>]*>Start [^<]*<\/button><button[^>]*data-fc="cancel"[^>]*>Cancel<\/button><\/div><\/div>/);
  });
});

describe('not a phone: nothing changes', () => {
  it('no dialog, no sheet class, without a window and with the query not matching', () => {
    for (const setup of [() => delete globalThis.window, () => withQuery(false)]) {
      setup();
      const html = render(base('choosing', cap('microphone')), { isMuted: true });
      expect(html).not.toContain('role="dialog"');
      expect(html).not.toContain('fc-choose--sheet');
      expect(html).toContain('<div class="fc-choose">');
    }
  });
  it('the idle card is the same markup on a phone (CSS alone makes it full width)', () => {
    withQuery(false);
    const wide = render(base('idle'));
    withQuery(true);
    expect(render(base('idle'))).toBe(wide);
  });
});

// The T3 block of factCheck.css: the sheet's geometry, the pinned footer, the grid and the sizes.
const css = readFileSync(new URL('./factCheck.css', import.meta.url), 'utf8');
const block = css.slice(css.indexOf('/* ===== F500 T3:'), css.indexOf('/* ===== end F500 T3 ===== */'));
const rule = (sel) => {
  const at = block.indexOf(`${sel} {`);
  return at < 0 ? '' : block.slice(at, block.indexOf('}', at));
};

describe('the sheet styles (factCheck.css, F500 T3 block)', () => {
  it('apply only up to 768px wide', () => {
    expect(block).toMatch(/@media \(max-width: 768px\) \{/);
    expect(block.match(/\.fc-choose--sheet/g)?.length).toBeGreaterThan(3);
    expect(css.slice(0, css.indexOf('/* ===== F500 T3:'))).not.toContain('fc-choose--sheet');
  });
  it('the sheet starts under the pinned video and scrolls inside itself', () => {
    const r = rule('.fc-choose--sheet');
    expect(r).toMatch(/position: fixed;/);
    expect(r).toContain('top: calc(var(--ltv-top, 56px) + var(--ltv-stage-h, calc(100vw * 9 / 16)));');
    expect(r).toMatch(/overflow-y: auto;/);
  });
  it('Start and Cancel are pinned at the bottom of the sheet', () => {
    // .fc-choose .fc-actions is sticky at the bottom of its scroller (the sheet); the sheet keeps it so.
    expect(css).toMatch(/\.fc-choose \.fc-actions, \.fc-waiting \.fc-actions \{\s*position: sticky; bottom: 0;/);
    const r = rule('.fc-choose--sheet .fc-actions');
    expect(r).toMatch(/position: sticky;/);
    expect(r).toMatch(/bottom: 0;/);
    expect(r).toMatch(/margin-top: auto;/);
  });
  it('lengths in three columns; tap areas at least 44px; no text under 11px', () => {
    expect(rule('.fc-choose--sheet .fc-options')).toContain('grid-template-columns: repeat(3, minmax(0, 1fr));');
    expect(rule('.fc-choose--sheet .fc-option')).toMatch(/min-height: 44px;/);
    expect(rule('.fc-choose--sheet .fc-btn')).toMatch(/min-height: 44px;/);
    expect(rule('.fc-idle-entry .fc-entry')).toMatch(/min-height: 44px;/);
    expect(rule('.fc-idle-entry .fc-entry')).toMatch(/width: 100%;/);
    for (const [, px] of block.matchAll(/font-size: (\d+(?:\.\d+)?)px/g)) expect(Number(px)).toBeGreaterThanOrEqual(11);
  });
});

// F500 (requested by T4, style-only): on a phone the running controls and the ended tag come before the tabs in the DOM
// (keyboard order = the phone's visual order), and the microphone label sits in the head after that row.
describe('phone: running and ended head', () => {
  const sess = (status, extra = {}) => ({
    ...base(status, { capture: { route: 'microphone', lastCapture: 'microphone', external: false, capable: true } }),
    session: { ...base(status).session, status, sessionId: 's', minutesBought: 1, creditsPerMinute: 500, creditsHeld: 500, secondsLeft: 50, endReason: 'user', ...extra },
  });
  const toprow = (html) => html.slice(html.indexOf('<div class="fc-toprow">'), html.indexOf('</header>'));
  const head = (html) => html.slice(html.indexOf('<header'), html.indexOf('</header>'));
  const order = (html, ...marks) => marks.map((m) => toprow(html).indexOf(m));
  for (const status of ['running', 'ended']) {
    it(`${status}: controls before the tabs on a phone, after them otherwise`, () => {
      const mark = status === 'running' ? 'data-fc="stop"' : 'class="fc-ended-tag"';
      withQuery(true);
      const [c, t] = order(render(sess(status)), mark, 'role="tablist"');
      expect(c).toBeGreaterThan(-1);
      expect(c).toBeLessThan(t);
      withQuery(false);
      const [c2, t2] = order(render(sess(status)), mark, 'role="tablist"');
      expect(t2).toBeGreaterThan(-1);
      expect(t2).toBeLessThan(c2);
    });
    it(`${status}: the microphone label is in the head after the row on a phone, in the body otherwise, once`, () => {
      withQuery(true);
      const phone = render(sess(status));
      expect(phone.match(/data-fc="mic-label"/g)).toHaveLength(1);
      const h = head(phone);
      expect(h.indexOf('data-fc="mic-label"')).toBeGreaterThan(h.indexOf('<div class="fc-toprow">'));
      expect(toprow(phone)).toContain('</div><p class="fc-note fc-mic-label"');
      withQuery(false);
      const wide = render(sess(status));
      expect(wide.match(/data-fc="mic-label"/g)).toHaveLength(1);
      expect(head(wide)).not.toContain('data-fc="mic-label"');
    });
  }
  it('no label anywhere for a session not heard through the microphone', () => {
    withQuery(true);
    const v = sess('running');
    expect(render({ ...v, capture: { ...v.capture, route: 'element', lastCapture: 'element' } })).not.toContain('data-fc="mic-label"');
  });
});

// The cascade, not only the text: which `gap` the idle card (.fc-panel.fc-panel--idle) gets at a given width, from
// every rule in factCheck.css that applies to it (selectors made only of its own classes), by specificity then order.
function cascadeFor(source, classes, prop, width) {
  const src = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = []; const stack = []; let buf = '';
  for (const ch of src) {
    if (ch === '{') { stack.push(buf.trim()); buf = ''; } else if (ch === '}') {
      const prelude = stack.pop();
      if (prelude !== undefined && !prelude.startsWith('@')) rules.push({ selector: prelude, body: buf, at: [...stack] });
      buf = '';
    } else buf += ch;
  }
  const feature = (f) => {
    const max = f.match(/max-width:\s*(\d+)px/); if (max) return width <= Number(max[1]);
    const min = f.match(/min-width:\s*(\d+)px/); if (min) return width >= Number(min[1]);
    return /prefers-reduced-motion:\s*no-preference|container-type/.test(f);
  };
  const applies = (at) => at.every((p) => {
    if (p.startsWith('@keyframes')) return false;
    if (!p.startsWith('@media') && !p.startsWith('@supports')) return false; // a nested style rule: not a plain match
    return p.replace(/^@\w+/, '').split(',').some((part) => (part.match(/\([^)]*\)/g) || []).every(feature));
  });
  let best = null;
  rules.forEach((r, order) => {
    if (!applies(r.at)) return;
    const decl = r.body.match(new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]+)`));
    if (!decl) return;
    for (const sel of r.selector.split(',').map((x) => x.trim())) {
      const own = /^(\.[\w-]+)+$/.test(sel) && sel.slice(1).split('.').every((c) => classes.includes(c));
      if (!own) continue;
      const spec = sel.split('.').length - 1;
      if (!best || spec > best.spec || (spec === best.spec && order > best.order)) best = { spec, order, value: decl[1].trim(), sel };
    }
  });
  return best;
}

describe('the idle card on a phone keeps its 8px gaps (the cascade with the T4 block loaded)', () => {
  it('8px at 390 and 360 wide, not the running panel’s 12px', () => {
    for (const w of [390, 360]) expect(cascadeFor(css, ['fc-panel', 'fc-panel--idle'], 'gap', w)?.value).toBe('8px');
  });
  it('the running panel still gets 12px on a phone, and wider than 600px the idle card keeps the old 10px', () => {
    expect(cascadeFor(css, ['fc-panel'], 'gap', 390)?.value).toBe('12px');
    expect(cascadeFor(css, ['fc-panel', 'fc-panel--idle'], 'gap', 800)?.value).toBe('10px');
  });
});

describe('room for a short page, and the microphone check text (F500 T3 block)', () => {
  it('while the sheet is open the scroller gets one screen less the stage below its content', () => {
    const r = rule('.ltv-page[data-sheet-open] .ltv-main');
    expect(r).toContain('padding-bottom: calc(100dvh - var(--ltv-top, 56px) - var(--ltv-bottom, 56px) - var(--ltv-stage-h, calc(100vw * 9 / 16)));');
    expect(r).toContain('padding-bottom: calc(100vh - '); // the fallback before it, for browsers without dvh
  });
  it('the hidden microphone check’s raw text is 11px on a phone (10px elsewhere, as before)', () => {
    expect(rule('.fc-mic-check-text pre')).toMatch(/font-size: 11px;/);
  });
});
