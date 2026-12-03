// F541: Files on phones, redesigned (developer, 2026-12-03). At 360 by 740 the list was a 151 px window under a desktop
// header squeezed down: a subtitle, a full-width search, two tabs, storage on its own row with a badge, three selects,
// three buttons over two rows and a breadcrumb, none of which scrolled; one ticked file opened a selection bar that
// covered all of the list. These run the shell and the phone bar with REAL state and effects (the shell's hook
// harness) over a fake browser, with the layout hook replaced so each test says whether the phone layout applies.
// The stylesheet's F541 block is read for what node cannot lay out; the measured sizes are in the task report.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { elements, harness } from '../shell/hookHarness.js';
import { fakeBrowser } from '../shell/fakeBrowser.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const layout = vi.hoisted(() => ({ phone: true, tap: true }));
vi.mock('./useFileManagerLayout.js', () => ({ default: () => layout }));
const fm = vi.hoisted(() => ({ state: {} }));
vi.mock('./useFileManager.js', () => ({ useFileManager: () => fm.state }));
vi.mock('../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));

const { fakeHistoryWindow, addRouter } = await import('../shell/fakeHistory.js');
const { pageBackStack, resetPageBackStackForTests } = await import('../shell/backStack.js');
const { default: FileManagerShell } = await import('./FileManagerShell.jsx');
const { default: FilesPhoneBar, activeFilterCount, storageSummary } = await import('./FilesPhoneBar.jsx');
const { default: DriveBreadcrumbs } = await import('./DriveBreadcrumbs.jsx');

const hasClass = (e, cls) => String(e.props?.className || '').split(/\s+/).includes(cls);
const all = (tree) => [...elements(tree)];
const byClass = (tree, cls) => all(tree).filter((e) => hasClass(e, cls));
const byLabel = (tree, label) => all(tree).find((e) => e.props?.['aria-label'] === label);
const text = (node) => {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  return text(node.props?.children);
};

const baseState = () => ({
  view: 'all', currentFolder: null, pathSegments: [], viewMode: 'grid', sort: { field: 'name', direction: 'asc' },
  folders: [], files: [], displayFolders: [], displayFiles: [], currentUser: null,
  quota: { plan: 'max', quota_bytes: 53687091200, used_bytes: 294707, remaining_bytes: 1, is_lapsed: false, unavailable: false },
  loading: false, error: null, selectedFolderIds: [], selectedFileIds: [], selectedCount: 0, totalSelectedSizeBytes: 0,
  hasSelectedPdf: false, uploadQueue: [], searchQuery: '', typeFilter: 'all', indexStatusFilter: 'any',
  ownerFilter: 'anyone', noticeMessage: null, isJobsOpen: false, previewFile: null, isCreateFolderOpen: false,
  renameTarget: null, isEmptyTrashConfirmOpen: false,
  setView: vi.fn(), setSearchQuery: vi.fn(), setIsJobsOpen: vi.fn(), setIsCreateFolderOpen: vi.fn(),
  setIsEmptyTrashConfirmOpen: vi.fn(), setTypeFilter: vi.fn(), setIndexStatusFilter: vi.fn(), setOwnerFilter: vi.fn(),
  clearFilters: vi.fn(), refresh: vi.fn(), navigateToFolder: vi.fn(),
});

let b;
beforeEach(() => {
  harness.reset();
  harness.refFactory = null;
  layout.phone = true;
  layout.tap = true;
  fm.state = baseState();
  b = fakeBrowser('#/files');
  vi.stubGlobal('window', b);
});
afterEach(() => {
  harness.unmount();
  resetPageBackStackForTests();
  vi.unstubAllGlobals();
});

const shell = (props = { onClose: vi.fn() }) => harness.render(FileManagerShell, props);
const phoneBarOf = (tree) => all(tree).find((e) => e.type === FilesPhoneBar);

describe('F541 — the shell on a phone', () => {
  it('renders the phone bar instead of the desktop header, tabs, selects and toolbar', () => {
    const tree = shell();
    expect(phoneBarOf(tree)).toBeTruthy();
    expect(byClass(tree, 'fm-header')).toHaveLength(0);
    expect(byClass(tree, 'fm-header-desc')).toHaveLength(0); // no subtitle on phones
    expect(byClass(tree, 'fm-tabs-bar')).toHaveLength(0);
    expect(byClass(tree, 'fm-filter-action-toolbar')).toHaveLength(0);
    expect(all(tree).filter((e) => e.type === 'select')).toHaveLength(0);
  });

  it('gives the phone bar every capability: back, tabs, search, filters, upload, new folder, index queue, empty trash', () => {
    const onClose = vi.fn();
    const bar = phoneBarOf(shell({ onClose })).props;
    expect(bar.onClose).toBe(onClose);
    bar.setView('trash');
    expect(fm.state.setView).toHaveBeenCalledWith('trash');
    bar.onIndexQueue();
    expect(fm.state.setIsJobsOpen).toHaveBeenCalledWith(true);
    bar.onNewFolder();
    expect(fm.state.setIsCreateFolderOpen).toHaveBeenCalledWith(true);
    bar.onEmptyTrash();
    expect(fm.state.setIsEmptyTrashConfirmOpen).toHaveBeenCalledWith(true);
    for (const key of ['setSearchQuery', 'setTypeFilter', 'setIndexStatusFilter', 'setOwnerFilter', 'clearFilters']) {
      expect(bar[key]).toBe(fm.state[key]);
    }
    expect(typeof bar.onUpload).toBe('function');
    expect(bar.quota).toBe(fm.state.quota);
  });

  it('drops the breadcrumb row at the top level (the tab names the place) and keeps it inside a folder', () => {
    expect(all(shell()).some((e) => e.type === DriveBreadcrumbs)).toBe(false);
    fm.state.currentFolder = { id: 'd1', name: 'Research' };
    fm.state.pathSegments = [{ id: 'd1', name: 'Research' }];
    harness.reset();
    expect(all(shell()).some((e) => e.type === DriveBreadcrumbs)).toBe(true);
  });

  it('marks the page while items are selected, so the list keeps room above the selection bar', () => {
    expect(hasClass(shell(), 'has-selection')).toBe(false);
    fm.state.selectedCount = 1;
    fm.state.selectedFileIds = ['f1'];
    harness.reset();
    expect(hasClass(shell(), 'has-selection')).toBe(true);
  });

  it('keeps the desktop header, tabs, selects and toolbar unchanged above the phone width', () => {
    layout.phone = false;
    const tree = shell();
    expect(phoneBarOf(tree)).toBeUndefined();
    expect(byClass(tree, 'fm-header')).toHaveLength(1);
    expect(byClass(tree, 'fm-header-desc')).toHaveLength(1);
    expect(all(tree).filter((e) => e.type === 'select')).toHaveLength(3);
    expect(byClass(tree, 'fm-btn-upload-here')).toHaveLength(1);
    expect(all(tree).some((e) => e.type === DriveBreadcrumbs)).toBe(true);
  });
});

const barProps = (extra = {}) => ({
  onClose: vi.fn(), view: 'all', setView: vi.fn(), searchQuery: '', setSearchQuery: vi.fn(),
  quota: { quota_bytes: 524288000, used_bytes: 122880, unavailable: false },
  typeFilter: 'all', indexStatusFilter: 'any', ownerFilter: 'anyone',
  setTypeFilter: vi.fn(), setIndexStatusFilter: vi.fn(), setOwnerFilter: vi.fn(), clearFilters: vi.fn(),
  onUpload: vi.fn(), onNewFolder: vi.fn(), onIndexQueue: vi.fn(), onEmptyTrash: vi.fn(), ...extra,
});

describe('F541 — the phone bar', () => {
  it('is one compact header row: Back (an icon with a name), "Files", Search and More; no subtitle', () => {
    const props = barProps();
    const tree = harness.render(FilesPhoneBar, props);
    const head = byClass(tree, 'fm-phone-head')[0];
    const back = byLabel(head, 'Back to the terminal');
    expect(back.type).toBe('button');
    expect(hasClass(back, 'ui-btn--icon')).toBe(true);
    back.props.onClick();
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(all(head).find((e) => e.type === 'h1') && text(all(head).find((e) => e.type === 'h1'))).toBe('Files');
    expect(byLabel(head, 'Search files')).toBeTruthy();
    expect(byLabel(head, 'More actions')).toBeTruthy();
    expect(all(tree).filter((e) => e.type === 'input')).toHaveLength(0); // the search field opens on demand
    expect(all(tree).some((e) => e.type === 'p')).toBe(false);
  });

  it('opens the search field in place of the title, and closing it clears the query', () => {
    const props = barProps();
    let tree = harness.render(FilesPhoneBar, props);
    byLabel(tree, 'Search files').props.onClick();
    tree = harness.render(FilesPhoneBar, props);
    const head = byClass(tree, 'fm-phone-head')[0];
    const input = all(head).find((e) => e.type === 'input');
    expect(input.props.type).toBe('search');
    expect(input.props.autoFocus).toBe(true);
    expect(all(head).some((e) => e.type === 'h1')).toBe(false);
    input.props.onChange({ target: { value: 'budget' } });
    expect(props.setSearchQuery).toHaveBeenCalledWith('budget');
    byLabel(head, 'Close search').props.onClick();
    expect(props.setSearchQuery).toHaveBeenLastCalledWith('');
    tree = harness.render(FilesPhoneBar, props);
    expect(all(tree).some((e) => e.type === 'input')).toBe(false);
  });

  it('shows the tabs in one row, Organisation with its Enterprise tag, and the storage as one short line with no badge', () => {
    const props = barProps();
    const tree = harness.render(FilesPhoneBar, props);
    const tabs = byClass(tree, 'fm-phone-tab');
    expect(tabs.map((t) => text(t))).toEqual(['My files', 'OrganisationEnterprise', 'AI artifacts', 'Trash']);
    expect(tabs[0].props['aria-current']).toBe('page');
    tabs[1].props.onClick();
    expect(props.setView).toHaveBeenCalledWith('organisation');
    expect(text(byClass(tree, 'fm-phone-storage-text')[0])).toBe('120 KB of 500 MB');
    expect(byClass(tree, 'storage-plan-badge')).toHaveLength(0);
    expect(all(tree).find((e) => e.props?.role === 'progressbar').props['aria-valuenow']).toBe(0);
  });

  it('has one primary button, Upload; New folder and Index queue are in the More menu, with 44 px items', () => {
    const props = barProps();
    let tree = harness.render(FilesPhoneBar, props);
    const primary = all(tree).filter((e) => hasClass(e, 'ui-btn--primary'));
    expect(primary).toHaveLength(1);
    expect(text(primary[0])).toBe('Upload');
    primary[0].props.onClick();
    expect(props.onUpload).toHaveBeenCalledTimes(1);
    expect(all(tree).some((e) => /New folder|Index queue/.test(text(e)) && e.type === 'button')).toBe(false);
    byLabel(tree, 'More actions').props.onClick();
    tree = harness.render(FilesPhoneBar, props);
    expect(byLabel(tree, 'More actions').props['aria-expanded']).toBe(true);
    const items = all(tree).filter((e) => e.props?.role === 'menuitem');
    expect(items.map((i) => text(i))).toEqual(['New folder', 'Index queue']);
    items[1].props.onClick();
    expect(props.onIndexQueue).toHaveBeenCalledTimes(1);
    tree = harness.render(FilesPhoneBar, props);
    expect(all(tree).some((e) => e.props?.role === 'menu')).toBe(false);
  });

  it('in Trash, offers Empty trash instead of Upload, and the menu has no New folder', () => {
    const props = barProps({ view: 'trash' });
    let tree = harness.render(FilesPhoneBar, props);
    expect(all(tree).some((e) => hasClass(e, 'ui-btn--primary'))).toBe(false);
    const empty = byClass(tree, 'fm-phone-primary')[0];
    expect(text(empty)).toBe('Empty trash');
    empty.props.onClick();
    expect(props.onEmptyTrash).toHaveBeenCalledTimes(1);
    byLabel(tree, 'More actions').props.onClick();
    tree = harness.render(FilesPhoneBar, props);
    expect(all(tree).filter((e) => e.props?.role === 'menuitem').map((i) => text(i))).toEqual(['Index queue']);
  });

  it('puts the three filters behind one Filter button with the count of active filters, in a bottom sheet', () => {
    const props = barProps({ typeFilter: 'pdf', ownerFilter: 'me' });
    let tree = harness.render(FilesPhoneBar, props);
    expect(all(tree).filter((e) => e.type === 'select')).toHaveLength(0);
    const filter = byClass(tree, 'fm-phone-filter-btn')[0];
    expect(filter.props['aria-label']).toBe('Filter, 2 active');
    expect(text(byClass(filter, 'fm-phone-filter-count')[0])).toBe('2');
    filter.props.onClick();
    tree = harness.render(FilesPhoneBar, props);
    const sheet = all(tree).find((e) => e.props?.role === 'dialog');
    expect(sheet.props['aria-modal']).toBe('true');
    const groups = all(sheet).filter((e) => e.props?.role === 'radiogroup');
    expect(groups.map((g) => g.props['aria-label'])).toEqual(['Type', 'Index status', 'Owner']);
    const checked = all(sheet).filter((e) => e.props?.role === 'radio' && e.props['aria-checked']).map((e) => text(e));
    expect(checked).toEqual(['PDF documents', 'Any status', 'Me']);
    const searchable = all(groups[1]).find((e) => e.props?.role === 'radio' && text(e) === 'Searchable');
    searchable.props.onClick();
    expect(props.setIndexStatusFilter).toHaveBeenCalledWith('indexed');
    all(sheet).find((e) => e.type === 'button' && text(e) === 'Reset').props.onClick();
    expect(props.clearFilters).toHaveBeenCalledTimes(1);
    all(sheet).find((e) => e.type === 'button' && text(e) === 'Done').props.onClick();
    tree = harness.render(FilesPhoneBar, props);
    expect(all(tree).some((e) => e.props?.role === 'dialog')).toBe(false);
    expect(activeFilterCount({})).toBe(0);
  });

  it('closes the Filter sheet and the More menu on Escape', () => {
    const props = barProps();
    let tree = harness.render(FilesPhoneBar, props);
    byClass(tree, 'fm-phone-filter-btn')[0].props.onClick();
    tree = harness.render(FilesPhoneBar, props);
    expect(all(tree).some((e) => e.props?.role === 'dialog')).toBe(true);
    b.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
    tree = harness.render(FilesPhoneBar, props);
    expect(all(tree).some((e) => e.props?.role === 'dialog')).toBe(false);
    byLabel(tree, 'More actions').props.onClick();
    tree = harness.render(FilesPhoneBar, props);
    expect(all(tree).some((e) => e.props?.role === 'menu')).toBe(true);
    b.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
    tree = harness.render(FilesPhoneBar, props);
    expect(all(tree).some((e) => e.props?.role === 'menu')).toBe(false);
    expect(b.count('keydown')).toBe(0);
  });

  it('reports storage as unavailable without a number, and a near-full quota as a warning', () => {
    expect(storageSummary({ unavailable: true }).text).toBe('Storage unavailable');
    expect(storageSummary({ quota_bytes: 100, used_bytes: 85 }).variant).toBe('warning');
    expect(storageSummary({ quota_bytes: 100, used_bytes: 99 }).variant).toBe('danger');
  });
});

describe('F541 — Android Back closes the Filter sheet and the More menu (the Back stack)', () => {
  let win;
  const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
  beforeEach(() => {
    win = fakeHistoryWindow('https://x.test/app#/files');
    vi.stubGlobal('window', win);
    pageBackStack();
    addRouter(win);
  });

  it.each([['the Filter sheet', 'fm-phone-filter-btn', 'dialog'], ['the More menu', 'fm-phone-more-btn', 'menu']])('%s holds one entry; Back closes it and stays on Files', async (_n, btn, role) => {
    const props = barProps();
    let tree = harness.render(FilesPhoneBar, props);
    byClass(tree, btn)[0].props.onClick();
    tree = harness.render(FilesPhoneBar, props);
    expect(all(tree).some((e) => e.props?.role === role)).toBe(true);
    expect(win.entries).toHaveLength(2);
    win.history.back(); win.settle(); await flush();
    tree = harness.render(FilesPhoneBar, props);
    expect(all(tree).some((e) => e.props?.role === role)).toBe(false);
    expect(win.index).toBe(0);
    expect(win.routerPops).toBe(0);
  });

  it('pushes nothing at desktop widths', () => {
    win.phone = false;
    const props = barProps();
    const tree = harness.render(FilesPhoneBar, props);
    byClass(tree, 'fm-phone-filter-btn')[0].props.onClick();
    harness.render(FilesPhoneBar, props);
    expect(win.entries).toHaveLength(1);
  });
});

// ─── The stylesheet ────────────────────────────────────────────────────────────────────────────────────────────────
const raw = readFileSync(new URL('./fileManager.css', import.meta.url), 'utf8');
const MARK = '/* ─── F541';
const f541 = raw.includes(MARK) ? raw.slice(raw.indexOf(MARK)).replace(/\/\*[\s\S]*?\*\//g, '') : '';
const rule = (selector) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|[\\s,{}])${esc}\\s*\\{([^}]*)\\}`).exec(f541);
  expect(m, selector).toBeTruthy();
  return m[1];
};

describe('F541 — the phone stylesheet', () => {
  it('has its block, inside the phone width only', () => {
    expect(f541).toMatch(/@media \(max-width: 768px\)/);
    expect(f541).not.toMatch(/@media \(min-width/);
  });

  it('makes the page one scroller: the header, tabs, controls and breadcrumb scroll away with the list', () => {
    expect(rule('.fm-shell')).toMatch(/overflow-y:\s*auto/);
    const main = rule('.fm-shell .fm-main-content');
    expect(main).toMatch(/flex:\s*none/);
    expect(main).toMatch(/overflow-y:\s*visible/);
    expect(main).not.toMatch(/overflow-x:\s*(hidden|auto|scroll)/); // either would make it a scroller again
    expect(rule('.fm-shell.has-selection .fm-main-content')).toMatch(/padding-bottom:/);
  });

  it('keeps the three rows slim: a 52 px header, 44 px tabs and controls, and phone side padding', () => {
    expect(rule('.fm-phone-head')).toMatch(/min-height:\s*52px/);
    expect(rule('.fm-phone-head')).toMatch(/padding:\s*4px var\(--gutter-phone\)/);
    expect(rule('.fm-phone-tab')).toMatch(/min-height:\s*var\(--btn-height\)/);
    expect(rule('.fm-phone-tabs')).toMatch(/overflow-x:\s*auto/);
    expect(rule('.fm-phone-controls')).toMatch(/padding:\s*\d+px var\(--gutter-phone\)/);
    expect(rule('.fm-shell .fm-phone-icon-btn')).toMatch(/min-height:\s*var\(--btn-height\)/);
    expect(rule('.fm-more-item')).toMatch(/min-height:\s*var\(--btn-height\)/);
  });

  it('shows the list as rows the width of the screen, not 176 px cards two to a row', () => {
    expect(rule('.fm-shell .fm-grid')).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(rule('.fm-shell .fm-grid-card')).toMatch(/grid-template-areas:/);
    // The name is the row's button: its hit area is the whole row.
    expect(rule('.fm-shell .fm-grid-card .fm-name-btn::after')).toMatch(/inset:\s*0/);
  });

  it('keeps the selection bar one slim row (56 px or less) above the bottom nav', () => {
    const bar = rule('.fm-bulk-bar');
    expect(bar).toMatch(/flex-wrap:\s*nowrap/);
    expect(bar).toMatch(/bottom:\s*calc\(56px \+ var\(--sab, 0px\)\)/);
    expect(Number(/max-height:\s*(\d+)px/.exec(bar)?.[1])).toBeLessThanOrEqual(56);
    // The labels are read, not drawn: each action is a 44 px icon button with its name.
    expect(rule('.fm-bulk-bar > button > span')).toMatch(/clip/);
    expect(rule('.fm-bulk-bar > button')).toMatch(/min-height:\s*var\(--btn-height\)/);
  });

  it('opens the Filter sheet from the bottom, over the bottom nav, with room for the safe area', () => {
    expect(Number(/z-index:\s*(\d+)/.exec(rule('.fm-sheet-backdrop'))?.[1])).toBeGreaterThan(900);
    expect(rule('.fm-sheet')).toMatch(/padding-bottom:\s*calc\([^)]*var\(--sab, 0px\)/);
  });

  it('sizes text from the --fs-* tokens only (nothing under 11 px) and draws with the app colour tokens', () => {
    const sizes = [...f541.matchAll(/font-size:\s*([^;}]+)/g)].map((m) => m[1].trim());
    expect(sizes.length).toBeGreaterThan(5);
    for (const s of sizes) expect(s).toMatch(/^var\(--fs-(caption|meta|body|lead|title)\)$/);
    expect(f541).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });
});
