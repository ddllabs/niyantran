import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// F514 OTHER-3 (2026-12-02): on a 360 by 640 phone the sign-up form began 1,459 px down. The compact
// 90 px globe block (850 px and below) was undone by two later rules: the page-wide
// `.mkt-signup-illustration{width:100%;max-width:clamp(...)}` and a second 850 px block that made the
// context a centred 300 px column. The measured first-field positions are in the plan's result section;
// this test only keeps the rules that produce them from being undone again.
const css = readFileSync(new URL('./marketing.css', import.meta.url), 'utf8');
const blocks = (query) => [...css.matchAll(new RegExp(`@media\\s*\\(max-width:\\s*${query}px\\)\\s*\\{`, 'g'))]
  .map((m) => { let depth = 1, i = m.index + m[0].length; const start = i; while (depth && i < css.length) { depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0; i++; } return { at: m.index, body: css.slice(start, i - 1) }; });
const compact = (body) => body.replace(/\s+/g, '');

it('no later 850 px rule turns the sign-up context back into a centred block', () => {
  for (const { body } of blocks(850)) expect(compact(body)).not.toMatch(/\.mkt-signup-context\{[^}]*display:block/);
});
it('the last rule for the sign-up globe box at 850 px and at 420 px keeps it compact', () => {
  const last = (query) => blocks(query).map((b) => ({ at: b.at, m: [...compact(b.body).matchAll(/\.mkt-signup-illustration\{([^}]*)\}/g)].pop() })).filter((b) => b.m).pop();
  expect(last(850).m[1]).toMatch(/(^|;)width:90px/);
  expect(last(850).m[1]).toMatch(/max-width:90px/);
  expect(last(420).m[1]).toMatch(/(^|;)width:64px/);
  expect(last(420).m[1]).toMatch(/max-width:64px/);
  const unscoped = css.indexOf('.mkt-signup-illustration{width:100%;max-width:clamp(');
  expect(unscoped).toBeGreaterThan(-1);
  expect(last(850).at).toBeGreaterThan(unscoped);
  expect(last(420).at).toBeGreaterThan(unscoped);
});
