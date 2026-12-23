// F519 (NAV-9): the bottom nav marks where the user is, one item at a time, on every page.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import MobileBottomNav from './MobileBottomNav.jsx';

const LABELS = ['Home', 'Browse desks', 'Search', 'Account'];
// The labels of the items drawn active (class and aria-current agree), and the Ask AI button's pressed state.
const state = (props) => {
  const html = renderToStaticMarkup(<MobileBottomNav {...props} />);
  const buttons = html.match(/<button[^>]*>/g);
  const active = [];
  for (const label of LABELS) {
    const tag = buttons.find((b) => b.includes(`aria-label="${label}"`));
    const cls = / active"/.test(tag);
    expect(tag.includes('aria-current="page"'), `${label} aria-current matches its class`).toBe(cls);
    if (cls) active.push(label);
  }
  const fab = buttons.find((b) => b.includes('aria-label="Ask AI"'));
  return { active, ai: /mob-nav-fab active/.test(fab), pressed: fab.match(/aria-pressed="(\w+)"/)?.[1] };
};

describe('MobileBottomNav active item', () => {
  it('marks Home on the home page', () => {
    expect(state({ activeTab: 'home' }).active).toEqual(['Home']);
  });

  it('marks Desks on a desk or module page', () => {
    expect(state({ activeTab: 'national' }).active).toEqual(['Browse desks']);
    expect(state({ activeTab: 'global' }).active).toEqual(['Browse desks']);
  });

  it('marks Desks while the drawer is open, over any page', () => {
    expect(state({ activeTab: 'home', desksOpen: true }).active).toEqual(['Browse desks']);
    expect(state({ activeTab: 'home', liveTvOpen: true, desksOpen: true }).active).toEqual(['Browse desks']);
    expect(state({ activeTab: 'national', filesOpen: true, desksOpen: true }).active).toEqual(['Browse desks']);
  });

  it('marks Account while Files, the account sheet, or the account page is open', () => {
    expect(state({ activeTab: 'national', filesOpen: true }).active).toEqual(['Account']);
    expect(state({ activeTab: 'national', accountOpen: true }).active).toEqual(['Account']);
    expect(state({ activeTab: 'home', filesOpen: true, accountOpen: true }).active).toEqual(['Account']);
  });

  it('marks Ask AI (pressed) and nothing else while the chat is open', () => {
    const s = state({ activeTab: 'national', aiOpen: true, desksOpen: false });
    expect(s).toEqual({ active: [], ai: true, pressed: 'true' });
    expect(state({ activeTab: 'national' }).pressed).toBe('false');
  });

  it('marks nothing on Live TV (F484), with the drawer closed', () => {
    expect(state({ activeTab: 'home', liveTvOpen: true })).toEqual({ active: [], ai: false, pressed: 'false' });
    expect(state({ activeTab: 'national', liveTvOpen: true }).active).toEqual([]);
  });

  it('never marks more than one item', () => {
    for (const activeTab of ['home', 'national']) {
      for (let bits = 0; bits < 32; bits += 1) {
        const [aiOpen, filesOpen, accountOpen, liveTvOpen, desksOpen] = [1, 2, 4, 8, 16].map((b) => Boolean(bits & b));
        const s = state({ activeTab, aiOpen, filesOpen, accountOpen, liveTvOpen, desksOpen });
        expect(s.active.length + (s.ai ? 1 : 0)).toBeLessThanOrEqual(1);
      }
    }
  });
});
