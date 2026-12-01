// F511: the shell on phones, with REAL effects and state (hookHarness.js) over a fake browser.
// BP-2: the chat counts as open only while it can be seen (Live TV and the credits page hide the workspace).
// SHELL-1: the account sheet carries the top bar's Search, Refresh, Language and Theme, with the same state.
// SHELL-7: the header's menu button closes the drawer it opened.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from './fakeBrowser.js';
import { elements, harness } from './hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/userStore.js', () => ({ sessionUser: () => ({ id: 'u1', type: 'policy', active: true }), userTypeOf: () => ({ id: 'policy', startTab: 'national' }), clearSessionUser: vi.fn() }));
const panel = vi.hoisted(() => ({ aiOpen: false, act: null }));
vi.mock('./SidePanel.jsx', () => ({ default: () => null, useSidePanel: () => ({ collapsed: false, aiOpen: panel.aiOpen, act: panel.act }) }));
vi.mock('../desks/DeskView.jsx', () => ({ default: () => null }));
vi.mock('../desks/DeskLandingView.jsx', () => ({ default: () => null }));
vi.mock('../desks/HomeDesk.jsx', () => ({ default: () => null }));
vi.mock('./OnboardingTour.jsx', () => ({ default: () => null }));
vi.mock('./CommandSearch.jsx', () => ({ default: () => null }));
vi.mock('./LiveTvPage.jsx', () => ({ default: () => null }));
vi.mock('../lib/liveTvClient.js', () => ({ prefetchLiveTvChannels: vi.fn() }));
vi.mock('../lib/userPrefsSync.js', () => ({ startUserPrefsSync: vi.fn(), hydrateUserPrefs: vi.fn(async () => {}) }));
vi.mock('../lib/entitlementStore.js', async (importOriginal) => ({ ...(await importOriginal()), refreshEntitlement: vi.fn(), watchEntitlementTransitions: vi.fn(() => () => {}) }));
vi.mock('../lib/homeCache.js', () => ({ kickHomeRefreshIfDue: vi.fn() }));
vi.mock('../lib/siteHead.js', () => ({ setPageTitle: vi.fn() }));

const { default: TerminalShell } = await import('./TerminalShell.jsx');
const { default: MobileHeader } = await import('./MobileHeader.jsx');
const { default: MobileBottomNav } = await import('./MobileBottomNav.jsx');
const { default: MobileAccountSheet } = await import('./MobileAccountSheet.jsx');
const { default: DeskRail } = await import('./DeskRail.jsx');

let b;
let doc;
function install(hash) {
  b = fakeBrowser(hash);
  doc = fakeBrowser();
  doc.documentElement = { lang: 'en', setAttribute() {}, removeAttribute() {}, getAttribute: () => null };
  doc.querySelector = () => null;
  vi.stubGlobal('window', b);
  vi.stubGlobal('location', b.location);
  vi.stubGlobal('history', b.history);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem() {}, removeItem() {} });
}
const shell = () => harness.render(TerminalShell, { onLogout() {} });
const find = (tree, type) => [...elements(tree)].find((e) => e.type === type)?.props;
const root = (tree) => tree.props.className;
const pageOpen = (tree) => [...elements(tree)].find((e) => e.props && 'onNavigateDesk' in e.props)?.props.open;

beforeEach(() => { harness.reset(); panel.aiOpen = false; panel.act = vi.fn(); });
afterEach(() => { harness.unmount(); vi.unstubAllGlobals(); });

describe('BP-2: the chat is open only where it can be seen', () => {
  it('on a desk, an open chat marks the shell and the phone bars', () => {
    install('#/national');
    panel.aiOpen = true;
    const tree = shell();
    expect(root(tree)).toMatch(/\bai-open\b/);
    expect(find(tree, MobileHeader).aiOpen).toBe(true);
    expect(find(tree, MobileBottomNav).aiOpen).toBe(true);
  });

  it.each([['Live TV', '#/livetv'], ['the credits page', '#/account/credits']])('on %s, an open chat does not: the page is drawn, not the chat', (_name, hash) => {
    install(hash);
    panel.aiOpen = true;
    const tree = shell();
    expect(root(tree)).not.toMatch(/\bai-open\b/);
    expect(find(tree, MobileHeader).aiOpen).toBe(false);
    expect(find(tree, MobileBottomNav).aiOpen).toBe(false);
  });

  it('Ask AI on Live TV leaves Live TV for the desk and opens the chat (it does not dismiss a chat nobody sees)', () => {
    install('#/livetv');
    panel.aiOpen = true; // left open underneath
    let tree = shell();
    find(tree, MobileBottomNav).onOpenAi();
    expect(panel.act).toHaveBeenCalledWith({ type: 'ai-open' });
    expect(panel.act).not.toHaveBeenCalledWith({ type: 'dismiss-ai' });
    tree = shell();
    expect(pageOpen(tree)).toBe(false);
    expect(b.location.hash).not.toMatch(/livetv/);
    expect(root(tree)).toMatch(/\bai-open\b/);
  });

  it('Ask AI on the credits page leaves it for the desk and opens the chat', () => {
    install('#/account/credits');
    let tree = shell();
    find(tree, MobileBottomNav).onOpenAi();
    expect(panel.act).toHaveBeenCalledWith({ type: 'ai-open' });
    tree = shell();
    expect(root(tree)).not.toMatch(/with-credits-page/);
    expect(b.location.hash).not.toMatch(/account/);
  });

  it('Ask AI with the chat shown on a desk still dismisses it', () => {
    install('#/national');
    panel.aiOpen = true;
    find(shell(), MobileBottomNav).onOpenAi();
    expect(panel.act).toHaveBeenCalledWith({ type: 'dismiss-ai' });
  });
});

describe('SHELL-1: the account sheet carries the phone tools, with the desktop controls\' state', () => {
  const openSheet = () => {
    let tree = shell();
    find(tree, MobileBottomNav).onOpenAccount();
    tree = shell();
    return find(tree, MobileAccountSheet);
  };

  it('Language and Theme switch the same state the top bar does', () => {
    install('#/national');
    let sheet = openSheet();
    expect(sheet.lang).toBe('en');
    expect(sheet.theme).toBe('light');
    sheet.onToggleLang();
    sheet.onToggleTheme();
    const tree = shell();
    sheet = find(tree, MobileAccountSheet);
    expect(sheet.lang).toBe('hi');
    expect(sheet.theme).toBe('dark');
    expect(root(tree)).toMatch(/theme-dark/);
    expect(find(tree, MobileHeader).lang).toBe('hi');
  });

  it('Refresh reloads as the top bar\'s does, with its label', () => {
    install('#/national');
    const sheet = openSheet();
    expect(sheet.refreshLabel).toBe('Refresh desk summaries');
    const landingKey = (tree) => [...elements(tree)].find((e) => String(e.key || '').startsWith('national:'))?.key;
    expect(landingKey(shell())).toBe('national:0');
    sheet.onRefresh();
    expect(landingKey(shell())).toBe('national:1');
  });

  it('Search opens the top bar\'s catalogue search', () => {
    install('#/national');
    const click = vi.fn();
    doc.querySelector = (selector) => (selector === '.topbar .catalogue-open' ? { click } : null);
    openSheet().onSearch();
    expect(click).toHaveBeenCalledOnce();
  });

  it('focus goes back to the bottom nav\'s Account button', () => {
    install('#/national');
    let tree = shell();
    const ref = find(tree, MobileBottomNav).accountRef;
    find(tree, MobileBottomNav).onOpenAccount();
    tree = shell();
    expect(ref).toBeTruthy();
    expect(find(tree, MobileAccountSheet).returnFocusRef).toBe(ref);
  });
});

describe('SHELL-7: the menu button closes the drawer it opened', () => {
  it('toggles the drawer, and says so', () => {
    install('#/national');
    let tree = shell();
    find(tree, MobileHeader).onOpenNav();
    tree = shell();
    expect(find(tree, DeskRail).open).toBe(true);
    expect(find(tree, MobileHeader).navOpen).toBe(true);
    expect(find(tree, MobileBottomNav).desksOpen).toBe(true);
    find(tree, MobileHeader).onOpenNav();
    tree = shell();
    expect(find(tree, DeskRail)?.open ?? false).toBe(false);
  });
});
