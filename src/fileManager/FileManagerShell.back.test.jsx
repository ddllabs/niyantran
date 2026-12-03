// F450: the way back out of the file manager. FileManagerShell runs with REAL state and effects (the shell's hook
// harness) over a fake browser: Back sits first in the header and calls onClose; Escape on the window calls onClose
// only when nothing inside is open and the key was not pressed in a field.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from '../shell/fakeBrowser.js';
import { elements, harness } from '../shell/hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
// F541: the shell reads the phone layout; these test the desktop header (the phone's Back is FilesPhoneBar.test.jsx).
vi.mock('./useFileManagerLayout.js', () => ({ default: () => ({ phone: false, tap: false }) }));
vi.mock('./useFileManager.js', () => ({
  useFileManager: () => ({
    view: 'all', currentFolder: null, pathSegments: [], viewMode: 'list', sort: { field: 'name', direction: 'asc' },
    folders: [], files: [], displayFolders: [], displayFiles: [], currentUser: null, quota: null, loading: false,
    error: null, selectedFolderIds: [], selectedFileIds: [], selectedCount: 0, totalSelectedSizeBytes: 0,
    hasSelectedPdf: false, uploadQueue: [], searchQuery: '', typeFilter: 'all', indexStatusFilter: 'any',
    ownerFilter: 'anyone', noticeMessage: null, isJobsOpen: false, previewFile: null, isCreateFolderOpen: false,
    renameTarget: null, isEmptyTrashConfirmOpen: false,
  }),
}));

const { default: FileManagerShell, escapeLeavesFileManager } = await import('./FileManagerShell.jsx');

let b;
let openLayer;
beforeEach(() => {
  harness.reset();
  openLayer = null;
  // Every ref behaves as the mounted shell: querySelector finds an open dialog, drawer or menu only when one is set.
  harness.refFactory = () => ({ querySelector: (selector) => (openLayer && selector.includes(openLayer) ? {} : null) });
  b = fakeBrowser('#/files');
  vi.stubGlobal('window', b);
});
afterEach(() => {
  harness.unmount();
  harness.refFactory = null;
  vi.unstubAllGlobals();
});

const render = (props) => harness.render(FileManagerShell, props);
const backButton = (tree) => [...elements(tree)].find((e) => String(e.props?.className || '').split(' ').includes('fm-btn-back'));
const press = (key, target = { tagName: 'BODY' }) => b.dispatchEvent({ type: 'keydown', key, target, defaultPrevented: false });

describe('F450 — Back from the file manager', () => {
  it('shows a labelled Back control first in the header, and it calls onClose', () => {
    const onClose = vi.fn();
    const tree = render({ onClose });
    const back = backButton(tree);
    expect(back).toBeTruthy();
    expect(back.props['aria-label']).toBe('Back to the terminal');
    expect([...elements(back.props.children)].some((e) => e.props?.children === 'Back')).toBe(true);
    const header = [...elements(tree)].find((e) => e.props?.className === 'fm-header');
    const left = [...elements(header)].find((e) => e.props?.className === 'fm-header-left');
    expect([left.props.children].flat().find(Boolean)).toBe(back);
    back.props.onClick();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('has no Back control when it is not given onClose', () => {
    expect(backButton(render({}))).toBeUndefined();
  });

  it('closes on Escape when nothing inside is open', () => {
    const onClose = vi.fn();
    render({ onClose });
    press('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each(['.fm-modal-backdrop', '.fm-drawer-overlay', '.fm-context-menu'])('leaves Escape to %s while it is open', (layer) => {
    const onClose = vi.fn();
    render({ onClose });
    openLayer = layer;
    press('Escape');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('leaves Escape to a field that has focus, and ignores other keys', () => {
    const onClose = vi.fn();
    render({ onClose });
    press('Escape', { tagName: 'INPUT' });
    press('Escape', { tagName: 'TEXTAREA' });
    press('Enter');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('stops listening once unmounted', () => {
    render({ onClose: vi.fn() });
    expect(b.count('keydown')).toBe(1);
    harness.unmount();
    expect(b.count('keydown')).toBe(0);
  });
});

describe('escapeLeavesFileManager', () => {
  it('is true only for an unhandled Escape outside fields with no open layer', () => {
    const root = { querySelector: () => null };
    expect(escapeLeavesFileManager({ key: 'Escape', target: {} }, root)).toBe(true);
    expect(escapeLeavesFileManager({ key: 'Escape', target: {}, defaultPrevented: true }, root)).toBe(false);
    expect(escapeLeavesFileManager({ key: 'Escape', target: { tagName: 'SELECT' } }, root)).toBe(false);
    expect(escapeLeavesFileManager({ key: 'Escape', target: { isContentEditable: true } }, root)).toBe(false);
    expect(escapeLeavesFileManager({ key: 'Escape', target: {} }, { querySelector: () => ({}) })).toBe(false);
    expect(escapeLeavesFileManager({ key: 'a', target: {} }, root)).toBe(false);
  });
});
