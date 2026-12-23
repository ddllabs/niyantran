// F526: on a phone, a chat left for another page stays closed. Home > Ask AI > drawer Live TV > Files showed the chat
// over the file manager (and hid the bottom nav): Live TV only hid the chat, so it came back on Files. The shell runs
// with REAL effects and state (hookHarness.js) over a fake browser; the side panel is a small stateful stand-in.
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
const { OPEN_BILLING_EVENT } = await import('../ai/CreditBalance.jsx');
const { resetPageBackStackForTests } = await import('./backStack.js');
const { PHONE_QUERY } = await import('../ai/usePhoneLayout.js');

let b;
function install(hash, { phone = true } = {}) {
  b = fakeBrowser(hash);
  b.matchMedia = (query) => ({ matches: phone && query === PHONE_QUERY, addEventListener() {}, removeEventListener() {} });
  const doc = fakeBrowser();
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
const chatShown = (tree) => /\bai-open\b/.test(tree.props.className);

beforeEach(() => {
  harness.reset();
  panel.aiOpen = false;
  // The panel's reducer as far as the chat goes (sidePanelModel.js): open on ai-open, closed on dismiss-ai and landing.
  panel.act = vi.fn((action) => {
    const next = action.type === 'ai-open' ? true : action.type === 'dismiss-ai' || action.type === 'landing' ? false : panel.aiOpen;
    if (next !== panel.aiOpen) { panel.aiOpen = next; harness.dirty = true; }
  });
});
afterEach(() => { harness.unmount(); resetPageBackStackForTests(); vi.unstubAllGlobals(); });

/** Home > Ask AI: the chat is shown. */
function openChatOnHome(options) {
  install('#/', options);
  let tree = shell();
  find(tree, MobileBottomNav).onOpenAi();
  tree = shell();
  expect(chatShown(tree)).toBe(true);
  return tree;
}
/** The drawer (hamburger) > Live TV. */
function drawerLiveTv(tree) {
  find(tree, MobileHeader).onOpenNav();
  tree = shell();
  find(tree, DeskRail).onLiveTv();
  tree = shell();
  expect(b.location.hash).toBe('#/livetv');
  return tree;
}
const accountFiles = (tree) => {
  if (!window.matchMedia(PHONE_QUERY).matches) {
    const filesButton = [...elements(tree)].find(element => element.props['aria-label'] === 'Private Files');
    filesButton.props.onClick();
    return shell();
  }
  find(tree, MobileBottomNav).onOpenAccount();
  const sheet = find(shell(), MobileAccountSheet);
  sheet.onClose();
  sheet.onFiles();
  return shell();
};

describe('F526: on a phone, leaving the chat for another page closes it', () => {
  it('Home > Ask AI > drawer Live TV > Files: the file manager is shown, the chat is closed, the bottom nav is back', () => {
    let tree = drawerLiveTv(openChatOnHome());
    tree = accountFiles(tree);
    expect(b.location.hash).toBe('#/files');
    expect(panel.aiOpen).toBe(false);
    expect(chatShown(tree)).toBe(false);
    expect(find(tree, MobileBottomNav).aiOpen).toBe(false);
    expect(find(tree, MobileBottomNav).filesOpen).toBe(true);
  });

  it('Home > Ask AI > the credits page (the chat\'s Buy credits) > Files: likewise', () => {
    let tree = openChatOnHome();
    b.dispatchEvent({ type: OPEN_BILLING_EVENT, detail: {} });
    tree = shell();
    expect(b.location.hash).toMatch(/^#\/account\/billing/);
    tree = accountFiles(tree);
    expect(panel.aiOpen).toBe(false);
    expect(chatShown(tree)).toBe(false);
  });

  it('Home > Ask AI > drawer desk > Files: likewise', () => {
    let tree = openChatOnHome();
    find(tree, MobileHeader).onOpenNav();
    tree = shell();
    find(tree, DeskRail).onDesk('national');
    tree = accountFiles(shell());
    expect(panel.aiOpen).toBe(false);
    expect(chatShown(tree)).toBe(false);
  });

  it('Ask AI opens the chat again afterwards', () => {
    let tree = accountFiles(drawerLiveTv(openChatOnHome()));
    find(tree, MobileBottomNav).onOpenAi();
    tree = shell();
    expect(panel.aiOpen).toBe(true);
    expect(chatShown(tree)).toBe(true);
  });

  it('Back from Live TV does not bring the chat back either (it was closed, once)', () => {
    drawerLiveTv(openChatOnHome());
    expect(panel.act.mock.calls.filter(([a]) => a.type === 'dismiss-ai')).toHaveLength(1);
    b.location.hash = '#/';
    const tree = shell();
    expect(chatShown(tree)).toBe(false);
  });
});

describe('F529: a change from one covering page to another closes the chat too', () => {
  /** Files (bottom nav) > Ask AI: the chat opens over the file manager, which stays at #/files. */
  function askAiOverFiles(options) {
    install('#/', options);
    let tree = accountFiles(shell());
    expect(b.location.hash).toBe('#/files');
    find(tree, MobileBottomNav).onOpenAi();
    tree = shell();
    expect(panel.aiOpen).toBe(true);
    expect(chatShown(tree)).toBe(true);
    return tree;
  }

  it('Files > Ask AI > drawer Live TV > Files: the chat is closed and the bottom nav is back', () => {
    let tree = drawerLiveTv(askAiOverFiles());
    expect(panel.aiOpen).toBe(false);
    tree = accountFiles(tree);
    expect(b.location.hash).toBe('#/files');
    expect(panel.aiOpen).toBe(false);
    expect(chatShown(tree)).toBe(false);
    expect(find(tree, MobileBottomNav).aiOpen).toBe(false);
    expect(find(tree, MobileBottomNav).filesOpen).toBe(true);
  });

  it('Files > Ask AI > the credits page > Files: likewise', () => {
    let tree = askAiOverFiles();
    b.dispatchEvent({ type: OPEN_BILLING_EVENT, detail: {} });
    tree = shell();
    expect(b.location.hash).toMatch(/^#\/account\/billing/);
    expect(panel.aiOpen).toBe(false);
    tree = accountFiles(tree);
    expect(chatShown(tree)).toBe(false);
  });

  it('Ask AI from a covering page still opens the chat (Files, and Files again after Live TV)', () => {
    let tree = accountFiles(drawerLiveTv(askAiOverFiles()));
    find(tree, MobileBottomNav).onOpenAi();
    tree = shell();
    expect(panel.aiOpen).toBe(true);
    expect(chatShown(tree)).toBe(true);
  });

  it('on a desktop the side panel stays open across the same pages', () => {
    const tree = drawerLiveTv(askAiOverFiles({ phone: false }));
    accountFiles(tree);
    expect(panel.aiOpen).toBe(true);
    expect(panel.act).not.toHaveBeenCalledWith({ type: 'dismiss-ai' });
  });
});

describe('F526: on a desktop the chat is a side panel and stays open across pages', () => {
  it('Home > Ask AI > Live TV > Files keeps the panel open', () => {
    const tree = drawerLiveTv(openChatOnHome({ phone: false }));
    expect(panel.aiOpen).toBe(true);
    expect(find(accountFiles(tree), MobileBottomNav).filesOpen).toBe(true);
    expect(panel.aiOpen).toBe(true);
    expect(panel.act).not.toHaveBeenCalledWith({ type: 'dismiss-ai' });
  });
});
