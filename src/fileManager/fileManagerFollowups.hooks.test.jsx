// F437 follow-ups that need REAL state and effects (the shell's hook harness, no browser, no network):
// - uploadFiles (the file input and drag-and-drop both call it) uploads only files AI can read, and tells the user,
//   in one notice, which files were left out and what is taken; supported files in the same batch still upload;
// - the indexing pop-up's insufficient-credit line takes a class the sheet colours from the site tokens.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { elements, harness } from '../shell/hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/supabaseClient.js', () => ({
  supabase: { rpc: vi.fn(async () => ({ data: { available: 10 }, error: null })) },
}));
vi.mock('./fileManagerService.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    listFilesAndFolders: vi.fn(async () => ({ folders: [], files: [] })),
    getStorageQuota: vi.fn(async () => ({ remaining_bytes: 1e9 })),
    getCurrentUser: vi.fn(async () => null),
    prepareUpload: vi.fn(async ({ name }) => ({ file_id: `id-${name}`, storage_path: `p/${name}`, signed_upload_url: 'u' })),
    uploadBinary: vi.fn(async () => {}),
    completeUpload: vi.fn(async () => {}),
    cleanupPendingUpload: vi.fn(async () => {}),
    calculateSha256: vi.fn(async () => 'a'.repeat(64)),
  };
});

const service = await import('./fileManagerService.js');
const { useFileManager } = await import('./useFileManager.js');
const { default: IndexConfirmationModal } = await import('./IndexConfirmationModal.jsx');

const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
const file = (name, type = '') => new File(['x'], name, { type });

beforeEach(() => {
  harness.reset();
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  vi.clearAllMocks();
});
afterEach(() => {
  harness.unmount();
  vi.unstubAllGlobals();
});

describe('uploadFiles takes only files AI can read', () => {
  const Probe = () => useFileManager();

  it('uploads the supported files of a batch and names the rest in one notice', async () => {
    let state = harness.render(Probe, {});
    await flush();
    state = harness.render(Probe, {});

    await state.uploadFiles([
      file('photo.jpg', 'image/jpeg'),
      file('Report.PDF', 'application/pdf'),
      file('notes.pages'),
      file('budget.xlsx'),
    ]);
    state = harness.render(Probe, {});

    expect(service.prepareUpload.mock.calls.map(([arg]) => arg.name)).toEqual(['Report.PDF', 'budget.xlsx']);
    expect(state.uploadQueue.map((q) => q.name)).toEqual(['Report.PDF', 'budget.xlsx']);
    expect(state.noticeMessage).toBe(service.unsupportedUploadMessage(['photo.jpg', 'notes.pages']));
    expect(state.noticeMessage).toMatch(/^2 files were not uploaded: photo\.jpg, notes\.pages\. /);
  });

  it('checks the extension, not the type the browser reports', async () => {
    let state = harness.render(Probe, {});
    await flush();
    state = harness.render(Probe, {});
    await state.uploadFiles([file('page.html', 'text/plain')]);
    state = harness.render(Probe, {});
    expect(service.prepareUpload).not.toHaveBeenCalled();
    expect(state.uploadQueue).toEqual([]);
    expect(state.noticeMessage).toMatch(/^1 file was not uploaded: page\.html\. /);
  });

  it('shows no notice when every file is supported', async () => {
    let state = harness.render(Probe, {});
    await flush();
    state = harness.render(Probe, {});
    await state.uploadFiles([file('a.md'), file('b.txt'), file('c.csv'), file('d.docx'), file('e.xls'), file('f.xlsm')]);
    state = harness.render(Probe, {});
    expect(service.prepareUpload).toHaveBeenCalledTimes(6);
    expect(state.noticeMessage).toBeNull();
  });
});

describe('indexing pop-up, short of credits', () => {
  it('marks the cost block and its warning with the classes the sheet colours, without inline colours', async () => {
    const props = {
      file: { id: 'f1', name: 'big.pdf', mime_type: 'application/pdf', size_bytes: 1, page_count: 50 },
      isOpen: true,
      onClose: () => {},
      onConfirm: () => {},
    };
    harness.render(IndexConfirmationModal, props);
    await flush();
    const tree = harness.render(IndexConfirmationModal, props);
    const all = [...elements(tree)];
    const cost = all.find((e) => String(e.props?.className || '').startsWith('fm-index-cost'));
    expect(cost.props.className).toBe('fm-index-cost is-short');
    const short = all.find((e) => e.props?.className === 'fm-index-short');
    expect(short).toBeTruthy();
    expect([...elements(short)].some((e) => e.props?.className === 'fm-index-short-text')).toBe(true);
    for (const e of [cost, ...elements(cost.props.children)]) {
      const style = JSON.stringify(e.props?.style || {}).replace(/var\([^)]*\)/g, 'var()');
      expect(style).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    }
  });
});
