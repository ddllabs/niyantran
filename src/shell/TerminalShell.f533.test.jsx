// F533 (docs/plans/2026-12-02-mobile-closeout.md): the shell's part of the phone close-out. LNK-3 (#/files survives a
// load and a reload), F525 (1) and (2) (the record sheet under a covering page; the workspace class), F527 (2) (a
// reload on a phone does not reopen the record sheet). The shell runs with REAL effects and state (hookHarness.js) over
// a fake browser, as TerminalShell.f526.test.jsx; the side panel is a stand-in whose props are read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from './fakeBrowser.js';
import { elements, harness } from './hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/userStore.js', () => ({ sessionUser: () => ({ id: 'u1', type: 'policy', active: true }), userTypeOf: () => ({ id: 'policy', startTab: 'national' }), clearSessionUser: vi.fn() }));
vi.mock('./SidePanel.jsx', () => ({ default: function SidePanel() { return null; }, useSidePanel: () => ({ collapsed: false, aiOpen: false, act: vi.fn() }) }));
vi.mock('../desks/DeskView.jsx', () => ({ default: () => null }));
vi.mock('../desks/DeskLandingView.jsx', () => ({ default: () => null }));
vi.mock('../desks/HomeDesk.jsx', () => ({ default: () => null }));
vi.mock('./OnboardingTour.jsx', () => ({ default: () => null }));
vi.mock('./CommandSearch.jsx', () => ({ default: () => null }));
vi.mock('./LiveTvPage.jsx', () => ({ default: () => null }));
vi.mock('../fileManager/FileManagerShell.jsx', () => ({ default: () => null }));
vi.mock('../lib/liveTvClient.js', () => ({ prefetchLiveTvChannels: vi.fn() }));
vi.mock('../lib/userPrefsSync.js', () => ({ startUserPrefsSync: vi.fn(), hydrateUserPrefs: vi.fn(async () => {}) }));
vi.mock('../lib/entitlementStore.js', async (importOriginal) => ({ ...(await importOriginal()), refreshEntitlement: vi.fn(), watchEntitlementTransitions: vi.fn(() => () => {}) }));
vi.mock('../lib/homeCache.js', () => ({ kickHomeRefreshIfDue: vi.fn() }));
vi.mock('../lib/siteHead.js', () => ({ setPageTitle: vi.fn() }));

const { default: TerminalShell } = await import('./TerminalShell.jsx');
const { writeWorkspace, workspaceScopeKey, clearWorkspace } = await import('./workspaceState.js');
const { deskRowKey } = await import('../lib/deskRows.js');
const { parseDeskHash } = await import('../lib/deskRoute.js');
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
const byName = (tree, name) => [...elements(tree)].find((e) => e.type?.name === name)?.props;
// DeskView is lazy (no function name): it is the element with the feed callbacks and a tier.
const deskView = (tree) => [...elements(tree)].find((e) => e.props?.onFeed && 'tier' in e.props)?.props;
const filesPage = (tree) => [...elements(tree)].find((e) => e.props?.className === 'files-workbench-overlay');
const workspaceOf = (tree) => [...elements(tree)].find((e) => typeof e.props?.className === 'string' && /^workspace\b/.test(e.props.className));

beforeEach(() => { harness.reset(); clearWorkspace(); });
afterEach(() => { harness.unmount(); resetPageBackStackForTests(); vi.unstubAllGlobals(); });

describe('LNK-3: the file manager keeps its address', () => {
  it('a load at #/files shows the file manager and leaves the address at #/files', () => {
    install('#/files');
    const tree = shell();
    expect(filesPage(tree)).toBeTruthy();
    expect(b.location.hash).toBe('#/files');
    expect(b.replaced).toEqual([]);
  });

  it('a reload there shows it again (a new shell on the same address)', () => {
    install('#/files');
    shell();
    harness.unmount();
    harness.reset();
    const again = b.location.hash;
    install(again);
    expect(filesPage(shell())).toBeTruthy();
    expect(b.location.hash).toBe('#/files');
  });

  it('closing it still returns to the desk underneath (Home on a cold load)', () => {
    install('#/files');
    filesPage(shell()).props.children.props.onClose();
    expect(filesPage(shell())).toBeUndefined();
    expect(b.location.hash).toBe('#/');
  });
});

describe('F525: the record sheet and the pages that cover the workspace', () => {
  it('(1) the side panel is told the workspace is covered on Live TV and the credits page, and not on the desk', () => {
    install('#/global/Open%20Fronts');
    expect(byName(shell(), 'SidePanel').covered).toBe(false);
    b.location.hash = '#/livetv';
    expect(byName(shell(), 'SidePanel').covered).toBe(true);
    b.location.hash = '#/account/credits';
    expect(byName(shell(), 'SidePanel').covered).toBe(true);
  });

  it('(2) the workspace carries has-record-sheet while the panel reports its phone sheet open, from React', () => {
    install('#/global/Open%20Fronts');
    let tree = shell();
    expect(workspaceOf(tree).props.className).not.toMatch(/\bhas-record-sheet\b/);
    byName(tree, 'SidePanel').onSheetChange(true);
    tree = shell();
    expect(workspaceOf(tree).props.className).toMatch(/\bhas-record-sheet\b/);
    byName(tree, 'SidePanel').onSheetChange(false);
    expect(workspaceOf(shell()).props.className).not.toMatch(/\bhas-record-sheet\b/);
  });
});

describe('F527 (2): a reload does not reopen the record sheet on a phone', () => {
  const hash = '#/global/Open%20Fronts';
  const row = { title: 'Front A', region: 'X' };
  function reloadWithStoredSelection(phone) {
    install(hash, { phone });
    const { tab, feature } = parseDeskHash(hash);
    writeWorkspace(workspaceScopeKey('u1', `${tab}:${feature}`), 'selected', deskRowKey(row));
    let tree = shell();
    deskView(tree).onFeed({ feature, rows: [row] });
    tree = shell();
    return byName(tree, 'SidePanel').selected;
  }

  it('on a phone the stored selection is not restored, so the panel stays collapsed', () => {
    expect(reloadWithStoredSelection(true)).toBeNull();
  });

  it('on a desktop it is restored as before (the docked record opens)', () => {
    expect(reloadWithStoredSelection(false)).toEqual(row);
  });
});
