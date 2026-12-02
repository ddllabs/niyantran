// DSN-11 (F533): the phone chat's question chips, message box and History delete meet the phone standard (44 px hit
// areas, nothing cut at the screen edge, text at 4.5:1 or better on app tokens). Read from the stylesheet with postcss;
// the measured result on a phone emulation is in the task's evidence report.
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const css = postcss.parse(readFileSync(new URL('./mobileChatJourney.css', import.meta.url), 'utf8'));
function decl(selector, prop, { phone = true } = {}) {
  let value;
  css.walkRules((r) => {
    const inPhone = r.parent?.type === 'atrule' && /max-width:\s*768px/.test(r.parent.params);
    if (r.selector === selector && inPhone === phone) r.walkDecls(prop, (d) => { value = d.value; });
  });
  return value;
}
const CHIPS = '.ai-shell.ai-shell-research.ai-shell-v2 .ai-v2-suggest';

describe('DSN-11: the phone chat', () => {
  it('the chips wrap inside the screen instead of running off its edge in one row', () => {
    expect(decl(CHIPS, 'flex-wrap')).toBe('wrap');
    expect(decl(`${CHIPS} button`, 'white-space')).toBe('normal');
    expect(decl(`${CHIPS} button`, 'max-width')).toBe('100%');
  });

  it('each chip is the shared chip: 36 px, with a 44 px hit area, at the meta size', () => {
    expect(decl(`${CHIPS} button`, 'min-height')).toBe('var(--chip-height)');
    expect(decl(`${CHIPS} button::after`, 'inset')).toBe('-4px 0');
    expect(decl(`${CHIPS} button`, 'font-size')).toBe('var(--fs-meta)');
  });

  it('the message box is 44 px tall', () => {
    expect(decl('.ai-shell.ai-shell-research.ai-shell-v2 .ai-v2-composer textarea', 'min-height')).toBe('var(--btn-height)');
  });

  it('the History list\'s delete x is the muted text colour, not #9ca3af', () => {
    expect(decl('.ai-v2-history-portal .ai-v2-history-del:not(:hover)', 'color', { phone: false })).toBe('var(--muted)');
  });
});
