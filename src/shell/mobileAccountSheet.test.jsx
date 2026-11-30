// F479: Account did nothing on phones (the profile popover lives in the hidden desktop top bar), so nobody could log out.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const fake = vi.hoisted(() => ({ effects: [] }));
vi.mock('react', async (original) => ({ ...(await original()), useEffect: (effect) => { fake.effects.push(effect); } }));
import MobileAccountSheet from './MobileAccountSheet.jsx';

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

  it('has the five actions, Log out last and distinct', () => {
    const tree = MobileAccountSheet({ user, lang: 'en', ...handlers() });
    const labels = find(tree, (n) => n.type === 'button' && n.props['data-action']).map((n) => n.props['data-action']);
    expect(labels).toEqual(['credits', 'files', 'plan', 'persona', 'logout']);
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

describe('the sheet in the shell and the stylesheet', () => {
  const shell = readFileSync(new URL('./TerminalShell.jsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('./mobileNav.css', import.meta.url), 'utf8');
  it('is rendered by the shell only while the profile is open, with the desktop popover\'s handlers', () => {
    expect(shell).toMatch(/\{profileOpen \? \(\s*<MobileAccountSheet/);
    for (const handler of ["goAccount('credits')", 'setPlanPickerOpen(true)', 'setPersonaOpen(true)', 'onLogout={doLogout}']) expect(shell).toContain(handler);
  });
  it('is hidden at desktop widths and sits above the bottom nav', () => {
    expect(css).toMatch(/\.mob-account-sheet,\s*\.mob-account-scrim\s*\{\s*display:\s*none;/);
    const phone = css.slice(css.indexOf('@media (max-width: 768px)', css.indexOf('.mob-account-scrim')));
    expect(phone).toMatch(/\.mob-account-sheet\s*\{[^}]*bottom:\s*calc\(56px \+ var\(--sab, 0px\)\)/);
    expect(phone).toMatch(/\.mob-account-sheet\s*\{[^}]*z-index:\s*9[1-9]\d/);
  });
});
