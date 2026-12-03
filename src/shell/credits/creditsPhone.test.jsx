// F536 (DSN-14, LNK-20, DSN-15): the credits pages on phones. The four tabs share one row from 320px wide, and every
// control is a 44px tap area with text of 11px or more. Node has no layout engine, so the widths are checked as numbers
// (the labels' lengths) and the sizes as the stylesheet's own rules; the measured result is recorded in the task report.
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
const { default: CreditsPage } = await import('./CreditsPage.jsx');
const { ACCOUNT_SECTIONS } = await import('./accountRoute.js');

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const PAGE = read('./creditsPage.css');
const USAGE = read('../usage/creditsUsage.css');
const BILLING = read('./billingWorkspace.css');
// The text of the first top-level @media block whose query is `query` at or after `from`.
const media = (css, query, from = 0) => {
  const at = css.indexOf(`@media ${query} {`, from);
  if (at < 0) return '';
  let depth = 0;
  for (let i = css.indexOf('{', at); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}' && (depth -= 1) === 0) return css.slice(at, i + 1);
  }
  return '';
};
// Every block with that query, joined (a sheet may have several).
const phone = (css) => {
  const parts = [];
  for (let from = 0; ;) {
    const at = css.indexOf('@media (max-width: 768px) {', from);
    if (at < 0) break;
    const block = media(css, '(max-width: 768px)', at);
    parts.push(block);
    from = at + block.length;
  }
  return parts.join('\n'); // empty when the sheet has no phone block: the tests below then fail one by one
};
const decl = (block, selector) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|[\\s,{}])${esc}\\s*(?:,[^{]*)?\\{([^}]*)\\}`).exec(block);
  expect(m, selector).toBeTruthy();
  return m[1];
};
const hit = (decls) => /min-height:\s*(var\(--btn-height\)|44px)|height:\s*(var\(--btn-height\)|44px)/.test(decls);

describe('DSN-14 / LNK-20: the four tabs fit one row', () => {
  const html = renderToStaticMarkup(<CreditsPage section="credits" user={{ id: 'u1' }} ent={{ plan: 'free' }} />);
  const nav = html.slice(html.indexOf('<ul class="cp-menu-list">'), html.indexOf('</nav>'));

  it('the fourth tab has a short phone label and keeps its full name for assistive technology', () => {
    expect(nav).toMatch(/<a [^>]*aria-label="Plan and invoices"[^>]*>/);
    expect(nav).toMatch(/<span class="cp-menu-full">Plan and invoices<\/span><span class="cp-menu-short" aria-hidden="true">Plan<\/span>/);
    for (const s of ACCOUNT_SECTIONS) if (s.short) expect(s.label.toLowerCase()).toContain(s.short.toLowerCase()); // the visible word is in the name
  });
  it('the phone labels are short enough for 320px: about 8.5px a letter at 14px, 16px padding, 8px between', () => {
    const labels = ACCOUNT_SECTIONS.map((s) => s.short || s.label);
    const width = labels.reduce((sum, l) => sum + l.length * 8.5 + 16, 0);
    expect(width).toBeLessThanOrEqual(320 - 2 * 16);
  });
  it('the stylesheet swaps the labels on phones and pads the tabs by 8px', () => {
    expect(PAGE).toMatch(/\.cp-menu-short \{ display: none; \}/);
    const block = phone(PAGE);
    expect(decl(block, '.cp-menu-full')).toMatch(/display:\s*none/);
    expect(decl(block, '.cp-menu-short')).toMatch(/display:\s*inline/);
    expect(decl(block, '.cp-menu-item')).toMatch(/padding:\s*0 8px/);
  });
});

describe('DSN-15: credits controls on phones', () => {
  const usage = phone(USAGE);
  const page = phone(PAGE);
  const billing = phone(BILLING);
  it('Usage: segments, select, "Show as table", legend rows are 44px', () => {
    for (const sel of ['.cu-seg-ctl button, .cu-seg-small button', '.cu-select select', '.cu-disclose', '.cu-leg-row', '.cu-btn', '.cu-switch']) expect(hit(decl(usage, sel)), sel).toBe(true);
  });
  it('Activity: switches, Export, the expand button and chat-title links are 44px', () => {
    expect(decl(usage, '.cu-expand')).toMatch(/width:\s*var\(--btn-height\)/);
    expect(hit(decl(usage, '.cu-expand'))).toBe(true);
    expect(hit(decl(usage, '.cu-chat-open'))).toBe(true);
  });
  it('Overview: the "Full breakdown" link and answer rows are 44px', () => {
    expect(hit(decl(page, '.cp-link'))).toBe(true);
    expect(hit(decl(page, '.cp-row-link'))).toBe(true);
  });
  it('Billing: View invoice, Refresh, Details, the refund link are 44px', () => {
    expect(hit(decl(billing, '.billing-text-button'))).toBe(true);
    expect(hit(decl(billing, '.billing-secondary, .billing-modern .plan-up-pay'))).toBe(true);
    expect(hit(decl(billing, '.billing-transaction-details summary, .billing-disclosure summary, .billing-credit-sources summary, .plan-context-details summary'))).toBe(true);
    expect(hit(decl(billing, '.billing-policy-note a'))).toBe(true);
  });
  it('chart ticks, marks, invoice numbers and the "Popular" tag are 11px or more (tokens, never a raw size under 11)', () => {
    expect(decl(usage, '.cu-tick')).toMatch(/font-size:\s*var\(--fs-caption\)/);
    expect(decl(usage, '.cu-mark')).toMatch(/font-size:\s*var\(--fs-caption\)/);
    expect(decl(billing, '.billing-transaction-details dd, .billing-table small, .billing-modern .plan-up-plan em, .plan-context-tag')).toMatch(/font-size:\s*var\(--fs-caption\)/);
  });
  it('the credits page uses the phone gutter', () => {
    expect(decl(page, '.cp-page')).toMatch(/padding-left:\s*var\(--gutter-phone\)/);
  });
});
