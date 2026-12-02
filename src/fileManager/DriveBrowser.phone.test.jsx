// F513: the file list on phones and touch screens, run with REAL state and effects over a fake browser (the shell's
// hook harness). The layout hook is replaced, so each test says which conditions hold: `phone` (the phone layout
// applies) and `tap` (a tap opens an item; selection is by the checkbox).
//   OTHER-2  a single tap opens a folder or previews a file; the name is a real button; double click is the desktop's.
//   OTHER-1  Move is in each item's menu, so one file can be moved by touch.
//   BP-5     from 640 to 768 px the list is the grid and Upload is there (one condition decides, not 639).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { elements, harness } from '../shell/hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const layout = vi.hoisted(() => ({ phone: false, tap: false }));
vi.mock('./useFileManagerLayout.js', () => ({ default: () => layout }));

const { default: DriveBrowser } = await import('./DriveBrowser.jsx');

const folder = { id: 'd1', name: 'Board papers', updated_at: '2026-11-01T00:00:00Z' };
const file = { id: 'f1', name: 'report.pdf', mime_type: 'application/pdf', size_bytes: 2048, upload_status: 'uploaded', index_status: 'indexed', updated_at: '2026-11-01T00:00:00Z' };
const event = (extra = {}) => ({ stopPropagation: vi.fn(), shiftKey: false, ctrlKey: false, metaKey: false, ...extra });
const hasClass = (e, cls) => String(e.props?.className || '').split(/\s+/).includes(cls);
const find = (tree, cls) => [...elements(tree)].filter((e) => hasClass(e, cls));
const byLabel = (tree, label) => [...elements(tree)].find((e) => e.props?.['aria-label'] === label);

let handlers;
let props;
const render = (extra = {}) => harness.render(DriveBrowser, { ...props, ...extra });
beforeEach(() => {
  harness.reset();
  layout.phone = false;
  layout.tap = false;
  handlers = Object.fromEntries(['onSelectFolder', 'onSelectFile', 'onOpenFolder', 'onPreviewFile', 'onMoveItem', 'onUploadClick', 'onDownloadFile', 'onChatWithFile', 'onRenameItem', 'onTrashItem'].map((n) => [n, vi.fn()]));
  props = { folders: [folder], files: [file], selectedFolderIds: [], selectedFileIds: [], viewMode: 'grid', onSelectAll: vi.fn(), onIndexFile: vi.fn(), ...handlers };
  vi.useFakeTimers();
  vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal('window', { innerWidth: 700, addEventListener: vi.fn(), removeEventListener: vi.fn() }); // 700 px: wider than 640, inside the phone layout
});
afterEach(() => {
  harness.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('F513 OTHER-2 — a tap opens, the checkbox selects (phones and touch screens)', () => {
  it('opens a folder with one click and a file with one click, and selects neither', () => {
    layout.phone = true;
    layout.tap = true;
    const [folderCard, fileCard] = find(render(), 'fm-grid-card');
    folderCard.props.onClick(event());
    vi.advanceTimersByTime(500); // two separate taps, not a double tap
    fileCard.props.onClick(event());
    expect(handlers.onOpenFolder).toHaveBeenCalledTimes(1);
    expect(handlers.onOpenFolder).toHaveBeenCalledWith(folder);
    expect(handlers.onPreviewFile).toHaveBeenCalledTimes(1);
    expect(handlers.onPreviewFile).toHaveBeenCalledWith(file);
    expect(handlers.onSelectFolder).not.toHaveBeenCalled();
    expect(handlers.onSelectFile).not.toHaveBeenCalled();
  });

  it('does the same from a table row on a wide touch screen (a tablet keeps the list)', () => {
    layout.tap = true; // coarse pointer, wider than the phone layout
    const rows = find(render({ viewMode: 'list' }), 'fm-table').flatMap((t) => [...elements(t)].filter((e) => e.type === 'tr'));
    const bodyRows = rows.filter((r) => r.props.onClick);
    bodyRows[0].props.onClick(event());
    vi.advanceTimersByTime(500);
    bodyRows[1].props.onClick(event());
    expect(handlers.onOpenFolder).toHaveBeenCalledWith(folder);
    expect(handlers.onPreviewFile).toHaveBeenCalledWith(file);
    expect(handlers.onSelectFolder).not.toHaveBeenCalled();
  });

  it('selects with the checkbox, which sits in a 44 px target', () => {
    layout.phone = true;
    layout.tap = true;
    const tree = render();
    const box = byLabel(tree, 'Select file report.pdf');
    box.props.onChange({});
    expect(handlers.onSelectFile).toHaveBeenCalledWith('f1', false, true);
    const wrapper = [...elements(tree)].find((e) => e.type === 'label' && hasClass(e, 'fm-check-hit'));
    expect(wrapper).toBeTruthy();
  });

  it('makes the name a real button that opens the item once, however the click bubbles', () => {
    layout.phone = true;
    layout.tap = true;
    const tree = render();
    const names = [...elements(tree)].filter((e) => e.type === 'button' && hasClass(e, 'fm-grid-card-title'));
    expect(names).toHaveLength(2);
    expect(names[0].props.type).toBe('button');
    const ev = event();
    names[0].props.onClick(ev);
    expect(ev.stopPropagation).toHaveBeenCalled(); // the card's own click must not open it a second time
    expect(handlers.onOpenFolder).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(500);
    names[1].props.onClick(event());
    expect(handlers.onPreviewFile).toHaveBeenCalledTimes(1);
  });

  it('ignores the second tap of a double tap, which lands on whatever the opened folder now shows', () => {
    layout.phone = true;
    layout.tap = true;
    const [folderCard, fileCard] = find(render(), 'fm-grid-card');
    folderCard.props.onClick(event()); // opens the folder at once: a single tap is not delayed
    expect(handlers.onOpenFolder).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(150);
    fileCard.props.onClick(event()); // the second click of the double tap, on an item of the new view
    folderCard.props.onClick(event());
    expect(handlers.onOpenFolder).toHaveBeenCalledTimes(1);
    expect(handlers.onPreviewFile).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300); // 450 ms after the first open: a new tap again opens
    fileCard.props.onClick(event());
    expect(handlers.onPreviewFile).toHaveBeenCalledTimes(1);
  });

  it('guards the name button the same way', () => {
    layout.phone = true;
    layout.tap = true;
    const names = [...elements(render())].filter((e) => e.type === 'button' && hasClass(e, 'fm-grid-card-title'));
    names[0].props.onClick(event());
    vi.advanceTimersByTime(100);
    names[0].props.onClick(event());
    expect(handlers.onOpenFolder).toHaveBeenCalledTimes(1);
  });

  it('has no double-click handler where a single tap already opens (it would open twice)', () => {
    layout.phone = true;
    layout.tap = true;
    for (const card of find(render(), 'fm-grid-card')) expect(card.props.onDoubleClick).toBeUndefined();
  });

  it('keeps desktop selection for a mouse in a narrow window: phone layout, click selects, double click opens', () => {
    layout.phone = true; // a 700 px desktop window: the grid, but a fine pointer
    layout.tap = false;
    const tree = render({ viewMode: 'list' });
    expect(find(tree, 'fm-grid')).toHaveLength(1);
    const [folderCard, fileCard] = find(tree, 'fm-grid-card');
    folderCard.props.onClick(event({ ctrlKey: true }));
    expect(handlers.onSelectFolder).toHaveBeenCalledWith('d1', false, true);
    expect(handlers.onOpenFolder).not.toHaveBeenCalled();
    fileCard.props.onDoubleClick();
    expect(handlers.onPreviewFile).toHaveBeenCalledTimes(1);
    expect([...elements(tree)].some((e) => hasClass(e, 'fm-check-hit'))).toBe(false);
  });

  it('leaves the desktop alone: a click selects, a double click opens, the name is a span', () => {
    const tree = render();
    const [folderCard, fileCard] = find(tree, 'fm-grid-card');
    folderCard.props.onClick(event());
    fileCard.props.onClick(event());
    expect(handlers.onSelectFolder).toHaveBeenCalledWith('d1', false, false);
    expect(handlers.onSelectFile).toHaveBeenCalledWith('f1', false, false);
    folderCard.props.onDoubleClick();
    fileCard.props.onDoubleClick();
    expect(handlers.onOpenFolder).toHaveBeenCalledTimes(1);
    expect(handlers.onPreviewFile).toHaveBeenCalledTimes(1);
    expect([...elements(tree)].some((e) => e.type === 'button' && hasClass(e, 'fm-grid-card-title'))).toBe(false);
    expect([...elements(tree)].some((e) => hasClass(e, 'fm-check-hit'))).toBe(false);
  });
});

describe('F513 OTHER-1 — Move is in each item\'s menu (by touch)', () => {
  const openMenu = (label) => {
    byLabel(render(), label).props.onClick(event());
    return render();
  };
  const menuItems = (tree) => find(tree, 'fm-context-menu').flatMap((m) => [...elements(m.props.children)].filter((e) => e.type === 'button'));
  const text = (b) => [b.props.children].flat(5).filter((c) => typeof c === 'string').join('').trim();

  it('moves a file from its card menu on a phone: the file alone, through the shell\'s handler', () => {
    layout.phone = true;
    layout.tap = true;
    const items = menuItems(openMenu('Actions for file report.pdf'));
    const move = items.find((b) => text(b) === 'Move');
    expect(move).toBeTruthy();
    move.props.onClick(event());
    expect(handlers.onMoveItem).toHaveBeenCalledWith(file, 'file');
  });

  it('moves a folder from its card menu on a phone', () => {
    layout.phone = true;
    layout.tap = true;
    const move = menuItems(openMenu('Actions for folder Board papers')).find((b) => text(b) === 'Move');
    move.props.onClick(event());
    expect(handlers.onMoveItem).toHaveBeenCalledWith(folder, 'folder');
  });

  it('moves a file from a table row on a wide touch screen', () => {
    layout.tap = true;
    props.viewMode = 'list';
    const move = menuItems(openMenu('More actions for file report.pdf')).find((b) => text(b) === 'Move');
    move.props.onClick(event());
    expect(handlers.onMoveItem).toHaveBeenCalledWith(file, 'file');
  });

  it('adds nothing to the desktop menu', () => {
    const items = menuItems(openMenu('Actions for file report.pdf'));
    expect(items.some((b) => text(b) === 'Move')).toBe(false);
  });

  it('offers no Move in Trash', () => {
    layout.phone = true;
    layout.tap = true;
    byLabel(render({ view: 'trash' }), 'Actions for file report.pdf').props.onClick(event());
    const items = menuItems(render({ view: 'trash' }));
    expect(items.some((b) => text(b) === 'Restore')).toBe(true); // the Trash menu is open
    expect(items.some((b) => text(b) === 'Move')).toBe(false);
  });
});

describe('F513 BP-5 — one condition for the phone layout; F536: one Upload entry point', () => {
  it('shows the grid when the phone layout applies, whatever the list setting', () => {
    layout.phone = true;
    layout.tap = true;
    const tree = render({ viewMode: 'list' });
    expect(find(tree, 'fm-grid')).toHaveLength(1);
    expect(find(tree, 'fm-table')).toHaveLength(0);
  });

  // F536 (DSN-12): the round Upload button over the grid duplicated the toolbar's "Upload Here" (two upload controls on
  // one screen, and one of them offered in Trash). The toolbar's button is the one entry point on phones.
  it('draws no floating Upload button on a phone: the toolbar\'s Upload Here is the one entry point', () => {
    layout.phone = true;
    layout.tap = true;
    expect(find(render({ viewMode: 'list' }), 'fm-mob-fab')).toHaveLength(0);
    expect(find(render({ view: 'trash' }), 'fm-mob-fab')).toHaveLength(0);
  });

  it('keeps the table, and no floating Upload, where the phone layout does not apply', () => {
    const tree = render({ viewMode: 'list' });
    expect(find(tree, 'fm-table')).toHaveLength(1);
    expect(find(tree, 'fm-mob-fab')).toHaveLength(0);
  });

  it('keeps the list a tablet chose: a coarse pointer alone does not force the grid', () => {
    layout.tap = true;
    expect(find(render({ viewMode: 'list' }), 'fm-table')).toHaveLength(1);
  });

});
