// F479: Account did nothing on phones (the profile popover lives in the hidden desktop top bar), so nobody could log out.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const fake = vi.hoisted(() => ({ effects: [] }));
vi.mock('react', async (original) => ({ ...(await original()), useEffect: (effect) => { fake.effects.push(effect); }, useRef: (value) => ({ current: value }) }));
import MobileAccountSheet, { holdSheetFocus } from './MobileAccountSheet.jsx';

afterEach(() => { fake.effects = []; vi.unstubAllGlobals(); });

const find = (node, test, all = []) => {
  if (!node || typeof node !== 'object') return all;
  if (test(node)) all.push(node);
  for (const child of [node.props?.children].flat(Infinity)) find(child, test, all);
  return all;
};
const handlers = () => ({ onClose: vi.fn(), onCredits: vi.fn(), onFiles: vi.fn(), onChangePlan: vi.fn(), onChangePersona: vi.fn(), onLogout: vi.fn() });
const user = { name: 'Asha Rao', email: 'asha@example.com' };

describe('MobileAccountSheet', () => {
  it('is a modal dialog named Account with the name, email and plan', () => {
    const out = renderToStaticMarkup(<MobileAccountSheet user={user} planLabel="PRO" lang="en" {...handlers()} />);
    expect(out).toContain('role="dialog"');
    expect(out).toContain('aria-modal="true"');
    expect(out).toContain('aria-label="Account"');
    expect(out).toContain('Asha Rao');
    expect(out).toContain('asha@example.com');
    expect(out).toContain('PRO');
    expect(out).toContain('class="mob-account-scrim"');
  });

  // F511 (SHELL-1): the top bar's tools come first, then the five account actions, Log out last.
  it('has the phone tools and the five actions, Log out last and distinct', () => {
    const tree = MobileAccountSheet({ user, lang: 'en', ...handlers() });
    const labels = find(tree, (n) => n.type === 'button' && n.props['data-action']).map((n) => n.props['data-action']);
    expect(labels).toEqual(['search', 'refresh', 'lang', 'theme', 'credits', 'files', 'plan', 'persona', 'logout']);
    expect(renderToStaticMarkup(tree)).toMatch(/class="[^"]*mob-account-logout[^"]*"[^>]*data-action="logout"/);
  });

  it('each action closes the sheet first, then calls its own handler', () => {
    const h = handlers();
    const order = [];
    h.onClose.mockImplementation(() => order.push('close'));
    const tree = MobileAccountSheet({ user, lang: 'en', ...h });
    const press = (action) => find(tree, (n) => n.props?.['data-action'] === action)[0].props.onClick();
    for (const [action, handler] of [['credits', 'onCredits'], ['files', 'onFiles'], ['plan', 'onChangePlan'], ['persona', 'onChangePersona'], ['logout', 'onLogout']]) {
      h[handler].mockImplementation(() => order.push(action));
      press(action);
      expect(h[handler]).toHaveBeenCalledOnce();
    }
    expect(order).toEqual(['close', 'credits', 'close', 'files', 'close', 'plan', 'close', 'persona', 'close', 'logout']);
  });

  it('the scrim closes the sheet', () => {
    const h = handlers();
    const tree = MobileAccountSheet({ user, lang: 'en', ...h });
    find(tree, (n) => n.props?.className === 'mob-account-scrim')[0].props.onClick();
    expect(h.onClose).toHaveBeenCalledOnce();
  });

  it('Escape closes the sheet, and the listener is removed afterwards', () => {
    const h = handlers();
    const listeners = {};
    vi.stubGlobal('document', { addEventListener: (t, fn) => { listeners[t] = fn; }, removeEventListener: (t, fn) => { if (listeners[t] === fn) delete listeners[t]; } });
    MobileAccountSheet({ user, lang: 'en', ...h });
    const cleanup = fake.effects.at(-1)();
    listeners.keydown({ key: 'a' });
    expect(h.onClose).not.toHaveBeenCalled();
    listeners.keydown({ key: 'Escape' });
    expect(h.onClose).toHaveBeenCalledOnce();
    cleanup();
    expect(listeners.keydown).toBeUndefined();
  });

  it('speaks Hindi', () => {
    const out = renderToStaticMarkup(<MobileAccountSheet user={user} lang="hi" {...handlers()} />);
    expect(out).toContain('aria-label="खाता"');
    expect(out).toContain('लॉग आउट');
  });
});

// F511 (SHELL-1): Search, Refresh, Language and Theme, each a named control.
describe('the phone tools in the sheet', () => {
  const press = (tree, action) => find(tree, (n) => n.props?.['data-action'] === action)[0].props.onClick();
  it('names each control', () => {
    const out = renderToStaticMarkup(<MobileAccountSheet user={user} lang="en" theme="light" refreshLabel="Refresh feed" {...handlers()} />);
    expect(out).toMatch(/data-action="search"[^>]*aria-label="Search desks, modules and records"|aria-label="Search desks, modules and records"[^>]*data-action="search"/);
    expect(out).toMatch(/aria-label="Refresh feed"/);
    expect(out).toContain('Switch to हिन्दी');
    expect(out).toMatch(/data-action="theme" aria-pressed="false"/);
    expect(renderToStaticMarkup(<MobileAccountSheet user={user} lang="en" theme="dark" {...handlers()} />)).toMatch(/data-action="theme" aria-pressed="true"/);
    expect(renderToStaticMarkup(<MobileAccountSheet user={user} lang="hi" {...handlers()} />)).toContain('English में बदलें');
  });
  it('Search and Refresh close the sheet first; Language and Theme switch in place', () => {
    const h = { ...handlers(), onSearch: vi.fn(), onRefresh: vi.fn(), onToggleLang: vi.fn(), onToggleTheme: vi.fn() };
    const order = [];
    h.onClose.mockImplementation(() => order.push('close'));
    h.onSearch.mockImplementation(() => order.push('search'));
    h.onRefresh.mockImplementation(() => order.push('refresh'));
    const tree = MobileAccountSheet({ user, lang: 'en', ...h });
    press(tree, 'search'); press(tree, 'refresh');
    expect(order).toEqual(['close', 'search', 'close', 'refresh']);
    press(tree, 'lang'); press(tree, 'theme');
    expect(h.onToggleLang).toHaveBeenCalledOnce();
    expect(h.onToggleTheme).toHaveBeenCalledOnce();
    expect(h.onClose).toHaveBeenCalledTimes(2);
  });
});

// F511 (SHELL-4): focus moves in, Tab stays in, the page behind is inert, and focus returns to Account.
describe('holdSheetFocus', () => {
  const el = (name, extra = {}) => ({ name, inert: false, isConnected: true, focus: vi.fn(function () { doc.activeElement = this; }), matches: () => false, ...extra });
  let doc;
  const setup = () => {
    const listeners = {};
    doc = { activeElement: null, addEventListener: (t, fn) => { listeners[t] = fn; }, removeEventListener: (t, fn) => { if (listeners[t] === fn) delete listeners[t]; }, listeners };
    const account = el('account');
    doc.activeElement = account;
    const first = el('first');
    const last = el('last');
    const sheet = el('sheet', { ownerDocument: doc, querySelectorAll: () => [first, last], contains: (n) => n === first || n === last });
    const header = el('header');
    const workspace = el('workspace');
    const nav = el('nav', { matches: (sel) => sel.includes('.mobile-bottom-nav') });
    const scrim = el('scrim', { matches: (sel) => sel.includes('.mob-account-scrim') });
    const already = el('already', { inert: true });
    sheet.parentElement = { children: [header, workspace, already, scrim, sheet, nav] };
    return { account, first, last, sheet, header, workspace, nav, scrim, already };
  };

  it('focuses the first control and makes the page behind inert, but not the scrim or the bottom nav', () => {
    const p = setup();
    holdSheetFocus(p.sheet, { returnTo: () => p.account });
    expect(doc.activeElement).toBe(p.first);
    expect(p.header.inert).toBe(true);
    expect(p.workspace.inert).toBe(true);
    expect(p.scrim.inert).toBe(false);
    expect(p.nav.inert).toBe(false);
    expect(p.sheet.inert).toBe(false);
  });

  it('keeps Tab and Shift+Tab inside the sheet', () => {
    const p = setup();
    holdSheetFocus(p.sheet, { returnTo: () => p.account });
    const tab = (shiftKey) => { const e = { key: 'Tab', shiftKey, preventDefault: vi.fn() }; doc.listeners.keydown(e); return e; };
    p.last.focus();
    expect(tab(false).preventDefault).toHaveBeenCalled();
    expect(doc.activeElement).toBe(p.first);
    expect(tab(true).preventDefault).toHaveBeenCalled();
    expect(doc.activeElement).toBe(p.last);
    doc.activeElement = p.header; // focus somehow outside: Tab brings it back in
    tab(false);
    expect(doc.activeElement).toBe(p.first);
  });

  it('on close the page is live again (what was inert before stays so) and focus returns to Account', () => {
    const p = setup();
    const release = holdSheetFocus(p.sheet, { returnTo: () => p.account });
    release();
    expect(p.header.inert).toBe(false);
    expect(p.workspace.inert).toBe(false);
    expect(p.already.inert).toBe(true);
    expect(doc.activeElement).toBe(p.account);
    expect(doc.listeners.keydown).toBeUndefined();
  });

  it('the component holds focus with the Account button it is handed', () => {
    const ref = { current: { focus() {} } };
    MobileAccountSheet({ user, lang: 'en', returnFocusRef: ref, ...handlers() });
    expect(fake.effects).toHaveLength(3); // F512: the Back entry, the focus hold, Escape
  });
});

describe('the sheet in the shell and the stylesheet', () => {
  const shell = readFileSync(new URL('./TerminalShell.jsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('./mobileNav.css', import.meta.url), 'utf8');
  it('is rendered by the shell only while the profile is open, with the desktop popover\'s handlers', () => {
    expect(shell).toMatch(/\{profileOpen && phoneLayout \? \(\s*<MobileAccountSheet/); // review fix 1: phones only
    for (const handler of ["goAccount('credits')", 'setPlanPickerOpen(true)', 'setPersonaOpen(true)', 'onLogout={doLogout}']) expect(shell).toContain(handler);
  });
  it('is hidden at desktop widths and sits above the bottom nav', () => {
    expect(css).toMatch(/\.mob-account-sheet,\s*\.mob-account-scrim\s*\{\s*display:\s*none;/);
    const phone = css.slice(css.indexOf('@media (max-width: 768px)', css.indexOf('.mob-account-scrim')));
    expect(phone).toMatch(/\.mob-account-sheet\s*\{[^}]*bottom:\s*calc\(56px \+ var\(--sab, 0px\)\)/);
    expect(phone).toMatch(/\.mob-account-sheet\s*\{[^}]*z-index:\s*9[1-9]\d/);
  });
});
