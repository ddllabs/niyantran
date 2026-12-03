// F550: which PDF viewer the Files preview uses. Chrome on Android draws no PDF in a frame (its "PDF / Open"
// placeholder did nothing), Safari on iPhone draws only the first page, so phones, tablets and any browser that says
// it has no PDF viewer get our own; a desktop browser keeps its own in the frame. Real state and effects
// (shell/hookHarness.js), no browser.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { elements, harness } from '../shell/hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('./fileManagerService.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getDownloadUrl: vi.fn(async () => 'https://store.example/signed?token=x'),
}));

const { default: FilePreviewModal, readOwnPdfViewer } = await import('./FilePreviewModal.jsx');
const { default: FilePdfViewer } = await import('./FilePdfViewer.jsx');
const { OWN_PDF_QUERY } = await import('./filePdfModel.js');

const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
const pdf = { id: 'f1', name: 'budget.pdf', mime_type: 'application/pdf', size_bytes: 1000 };

function browser({ pdfViewerEnabled, small }) {
  const listeners = [];
  vi.stubGlobal('navigator', { pdfViewerEnabled });
  vi.stubGlobal('window', {
    addEventListener() {}, removeEventListener() {},
    matchMedia: vi.fn((q) => ({ matches: q === OWN_PDF_QUERY && small, addEventListener: (_, f) => listeners.push(f), removeEventListener() {} })),
    innerWidth: small ? 390 : 1280,
  });
  return listeners;
}

async function preview(onDownload = vi.fn()) {
  const props = { file: pdf, isOpen: true, onClose: vi.fn(), onDownload };
  harness.render(FilePreviewModal, props);
  await flush();
  return { tree: harness.render(FilePreviewModal, props), props };
}
const frame = (tree) => [...elements(tree)].find((e) => e.type === 'iframe');
const ours = (tree) => [...elements(tree)].find((e) => e.type === FilePdfViewer);

beforeEach(() => harness.reset());
afterEach(() => { harness.unmount(); vi.unstubAllGlobals(); });

describe('the Files preview picks its PDF viewer', () => {
  it('a phone gets our own viewer, given the signed link, with Download wired to the file', async () => {
    browser({ pdfViewerEnabled: false, small: true });
    const onDownload = vi.fn();
    const { tree } = await preview(onDownload);
    expect(frame(tree)).toBeUndefined();
    const viewer = ours(tree);
    expect(viewer.props.url).toBe('https://store.example/signed?token=x');
    expect(viewer.props.name).toBe('budget.pdf');
    viewer.props.onDownload();
    expect(onDownload).toHaveBeenCalledWith(pdf);
  });

  it('an iPhone (says it has a viewer, but is a touch screen) gets ours too', async () => {
    browser({ pdfViewerEnabled: true, small: true });
    expect(ours((await preview()).tree)).toBeDefined();
  });

  it('a desktop browser with its own viewer keeps the frame', async () => {
    browser({ pdfViewerEnabled: true, small: false });
    const { tree } = await preview();
    expect(ours(tree)).toBeUndefined();
    expect(frame(tree).props.src).toContain('https://store.example/signed?token=x');
  });

  it('a desktop browser without one (PDF viewing turned off) gets ours', async () => {
    browser({ pdfViewerEnabled: false, small: false });
    expect(ours((await preview()).tree)).toBeDefined();
  });

  it('a window narrowed to phone width switches to ours', async () => {
    const listeners = browser({ pdfViewerEnabled: true, small: false });
    const { props } = await preview();
    window.matchMedia.mockImplementation((q) => ({ matches: q === OWN_PDF_QUERY, addEventListener() {}, removeEventListener() {} }));
    listeners.forEach((f) => f());
    expect(ours(harness.render(FilePreviewModal, props))).toBeDefined();
  });

  it('readOwnPdfViewer asks the browser and the screen', () => {
    browser({ pdfViewerEnabled: true, small: false });
    expect(readOwnPdfViewer()).toBe(false);
    browser({ pdfViewerEnabled: true, small: true });
    expect(readOwnPdfViewer()).toBe(true);
  });
});
