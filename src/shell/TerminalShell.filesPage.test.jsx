// F437: the file manager is a page in the shell's work area, under the site header, not a window-covering overlay.
// TerminalShell runs with REAL state and effects (hookHarness.js) over a fake browser, as TerminalShell.files.test.jsx.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from './fakeBrowser.js';
import { elements, harness } from './hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/userStore.js', () => ({ sessionUser: () => ({ id: 'u1', type: 'policy', active: true }), userTypeOf: () => ({ id: 'policy', startTab: 'national' }), clearSessionUser: vi.fn() }));
vi.mock('./SidePanel.jsx', () => ({ default: () => null, useSidePanel: () => ({ collapsed: false, aiOpen: false, act: vi.fn() }) }));
vi.mock('../desks/DeskView.jsx', () => ({ default: () => null }));
vi.mock('../desks/DeskLandingView.jsx', () => ({ default: () => null }));
vi.mock('../desks/HomeDesk.jsx', () => ({ default: () => null }));
vi.mock('./OnboardingTour.jsx', () => ({ default: () => null }));
vi.mock('./CommandSearch.jsx', () => ({ default: () => null }));
vi.mock('./LiveTvPage.jsx', () => ({ default: () => null }));
vi.mock('../fileManager/FileManagerShell.jsx', () => ({ default: () => null }));
vi.mock('../lib/userPrefsSync.js', () => ({ startUserPrefsSync: vi.fn(), hydrateUserPrefs: vi.fn(async () => {}) }));
vi.mock('../lib/entitlementStore.js', async (importOriginal) => ({ ...(await importOriginal()), refreshEntitlement: vi.fn(), watchEntitlementTransitions: vi.fn(() => () => {}) }));
vi.mock('../lib/homeCache.js', () => ({ kickHomeRefreshIfDue: vi.fn() }));
vi.mock('../lib/siteHead.js', () => ({ setPageTitle: vi.fn() }));

const { default: TerminalShell } = await import('./TerminalShell.jsx');

let b;
function install(hash) {
  b = fakeBrowser(hash);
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
const page = (tree) => [...elements(tree)].find((e) => e.props?.className === 'files-workbench-overlay');

beforeEach(() => { harness.reset(); });
afterEach(() => { harness.unmount(); vi.unstubAllGlobals(); });

describe('F437 — the file manager page in the shell', () => {
  it('carries no inline window-covering style, so the stylesheet places it in the work area under the header', () => {
    install('#/files');
    const files = page(shell());
    expect(files).toBeTruthy();
    expect(files.props.style).toBeUndefined();
  });

  // Unchanged by F437 (kept as a guard): the onClose the page's Back and Escape call closes it and leaves #/files.
  it('onClose closes it and leaves #/files', () => {
    install('#/files');
    const files = page(shell());
    files.props.children.props.onClose();
    expect(page(shell())).toBeUndefined();
    expect(b.location.hash).not.toBe('#/files');
  });

  // F437: opening the file manager from a desk and pressing Back returns to that desk (it used to go to Home, because
  // the hashchange to #/files was read as a desk address and reset the desk).
  it('Back returns to the desk the file manager was opened from', () => {
    install('#/law');
    shell();
    const deskHash = b.location.hash;
    expect(deskHash).toMatch(/^#\/law/);
    b.location.hash = '#/files';
    const files = page(shell());
    expect(files).toBeTruthy();
    files.props.children.props.onClose();
    expect(page(shell())).toBeUndefined();
    expect(b.location.hash).toBe(deskHash);
  });

  // F437: while the file manager is open no desk tab shows as current, as on Live TV.
  it('no desk tab is current while the file manager is open', () => {
    install('#/law');
    const tabs = (tree) => [...elements(tree)].filter((e) => e.type?.name === 'DeskLandingTabs' || e.type?.name === 'DeskDirectory');
    expect(tabs(shell()).every((e) => e.props.tab === 'law')).toBe(true);
    b.location.hash = '#/files';
    const open = tabs(shell());
    expect(open.length).toBeGreaterThan(0);
    expect(open.every((e) => e.props.tab === null)).toBe(true);
  });
});
