// LNK-6 (F536): on a phone, Android Back closes the Files preview, the PDF preview and the Index Queue drawer instead of
// leaving the page (docs/design.md, "The Back stack on phones"). Each overlay holds one history entry while it is open,
// at phone widths only. The components run in the hook harness over the history model in fakeHistory.js.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness } from '../shell/hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/supabaseClient.js', () => ({
  supabase: { channel: () => ({ on() { return this; }, subscribe() { return this; } }), removeChannel() {}, rpc: async () => ({ data: [], error: null }) },
  accessToken: async () => null,
  functionsUrl: () => '',
}));
vi.mock('./fileManagerService.js', () => ({
  getDownloadUrl: () => new Promise(() => {}),
  formatBytes: (n) => `${n} B`,
  listIndexJobs: async () => [],
  retryIndexJob: async () => ({}),
  cancelIndexJob: async () => ({}),
}));
const { fakeHistoryWindow, addRouter } = await import('../shell/fakeHistory.js');
const { pageBackStack, resetPageBackStackForTests } = await import('../shell/backStack.js');
const { default: FilePreviewModal } = await import('./FilePreviewModal.jsx');
const { default: PdfPreviewModal } = await import('./PdfPreviewModal.jsx');
const { default: DriveJobsDrawer } = await import('./DriveJobsDrawer.jsx');

const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
let win;
const back = async () => { win.history.back(); win.settle(); await flush(); };
beforeEach(() => {
  harness.reset(); harness.refFactory = null;
  win = fakeHistoryWindow('https://x.test/app#/files');
  globalThis.window = win;
  pageBackStack();
  addRouter(win);
  globalThis.document = { activeElement: null, body: {}, addEventListener() {}, removeEventListener() {}, querySelector: () => null, getElementById: () => null };
});
afterEach(() => { harness.unmount(); resetPageBackStackForTests(); delete globalThis.window; delete globalThis.document; });

const file = { id: 'f1', name: 'Budget.pdf', mime_type: 'application/pdf', size_bytes: 1200 };
const OVERLAYS = [
  ['the Files preview', FilePreviewModal, (onClose, isOpen = true) => ({ file, isOpen, onClose })],
  ['the PDF preview', PdfPreviewModal, (onClose, isOpen = true) => ({ file, isOpen, onClose })],
  ['the Index Queue drawer', DriveJobsDrawer, (onClose, isOpen = true) => ({ isOpen, onClose })],
];

describe.each(OVERLAYS)('%s', (_name, Component, props) => {
  it('holds a history entry while open, and Back closes it without leaving the page', async () => {
    const onClose = vi.fn();
    harness.render(Component, props(onClose));
    expect(win.entries).toHaveLength(2);
    await back();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(win.index).toBe(0);
    expect(win.routerPops).toBe(0);
  });

  it('pushes nothing at desktop widths', () => {
    win.phone = false;
    harness.render(Component, props(vi.fn()));
    expect(win.entries).toHaveLength(1);
  });

  it('pushes nothing while closed', () => {
    harness.render(Component, props(vi.fn(), false));
    expect(win.entries).toHaveLength(1);
  });
});
