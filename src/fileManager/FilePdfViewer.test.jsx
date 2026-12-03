// F550: the Files preview's own PDF viewer, run with real state and effects (shell/hookHarness.js) against a fake
// pdf.js. Child components are not rendered by the harness, so PdfPage is run on its own below.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from '../shell/hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const { default: FilePdfViewer, PdfPage, FILE_PDF_TEXT, SHAPES_READ } = await import('./FilePdfViewer.jsx');

const all = (out) => [...elements(out)];
const byData = (out, key) => all(out).find((e) => e.props?.['data-pdf'] === key);
const textOf = (node) => all(node).flatMap((e) => [e.props.children].flat()).filter((c) => typeof c === 'string').join('');
const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

function fakePage(w = 600, h = 800) {
  const render = { promise: Promise.resolve(), cancel: vi.fn() };
  return {
    getViewport: vi.fn(({ scale }) => ({ width: w * scale, height: h * scale })),
    render: vi.fn(() => render),
    task: render,
  };
}
function fakePdfjs({ pages = 12, fail = false, landscape = [] } = {}) {
  const page = fakePage();
  const wide = fakePage(800, 600);
  const doc = { numPages: pages, getPage: vi.fn(async (n) => (landscape.includes(n) ? wide : page)) };
  const task = { promise: fail ? Promise.reject(new Error('Invalid PDF structure')) : Promise.resolve(doc), destroy: vi.fn() };
  return { pdfjs: { getDocument: vi.fn(() => task) }, doc, page, task };
}
const scrollerStub = () => ({ clientWidth: 384, querySelectorAll: () => [], querySelector: () => null, scrollTop: 0 });

beforeEach(() => { harness.reset(); harness.refFactory = scrollerStub; });
afterEach(() => { harness.refFactory = null; });

async function open(fake, props = {}) {
  const view = { url: 'https://store.example/signed?token=x', name: 'budget.pdf', onDownload: vi.fn(), loadPdfjs: vi.fn(async () => fake.pdfjs), ...props };
  let out = harness.render(FilePdfViewer, view);
  await flush();
  out = harness.render(FilePdfViewer, view);
  return { out, view, again: () => harness.render(FilePdfViewer, view) };
}

describe('FilePdfViewer', () => {
  it('says it is loading until pdf.js has the file', () => {
    const out = harness.render(FilePdfViewer, { url: 'u', loadPdfjs: () => new Promise(() => {}) });
    expect(all(out)[0].props.role).toBe('status');
    expect(textOf(out)).toContain(FILE_PDF_TEXT.loading);
  });

  it('reads the whole file in one request, because the signed link lives 60 seconds', async () => {
    const fake = fakePdfjs();
    await open(fake);
    expect(fake.pdfjs.getDocument).toHaveBeenCalledTimes(1);
    const opts = fake.pdfjs.getDocument.mock.calls[0][0];
    expect(opts.url).toBe('https://store.example/signed?token=x');
    expect(opts.disableRange).toBe(true);
    expect(opts.isEvalSupported).toBe(false);
  });

  it('shows the page count, one slot per page, and draws only the pages near the one in view', async () => {
    const { out } = await open(fakePdfjs({ pages: 12 }));
    expect(textOf(byData(out, 'count'))).toBe('Page 1 of 12');
    const pages = all(out).filter((e) => e.type === PdfPage);
    expect(pages).toHaveLength(12);
    expect(pages.filter((p) => p.props.draw).map((p) => p.props.number)).toEqual([1, 2, 3]);
    expect(pages[0].props.width).toBe(384 - 24); // the scroller's width less its padding
    expect(pages[0].props.aspect).toBeCloseTo(800 / 600);
  });

  it('every slot has its own page\'s shape before it draws, so a landscape page does not shift the pages below', async () => {
    const { out } = await open(fakePdfjs({ pages: 8, landscape: [5] }));
    const pages = all(out).filter((e) => e.type === PdfPage);
    expect(pages[4].props.aspect).toBeCloseTo(600 / 800);
    expect(pages[4].props.draw).toBe(false); // not drawn yet, already the right shape
    expect(pages[3].props.aspect).toBeCloseTo(800 / 600);
  });

  it(`a file longer than ${SHAPES_READ} pages reads the first ${SHAPES_READ} shapes; later slots take the first page's`, async () => {
    const fake = fakePdfjs({ pages: SHAPES_READ + 50, landscape: [1] });
    const { out } = await open(fake);
    expect(fake.doc.getPage.mock.calls.filter(([n]) => n > SHAPES_READ)).toHaveLength(0);
    const pages = all(out).filter((e) => e.type === PdfPage);
    expect(pages).toHaveLength(SHAPES_READ + 50);
    expect(pages[SHAPES_READ + 10].props.aspect).toBeCloseTo(600 / 800);
  });

  it('zooms in steps, with the step shown, and the buttons stop at either end', async () => {
    const { out, again } = await open(fakePdfjs());
    expect(textOf(byData(out, 'zoom'))).toBe('100%');
    expect(byData(out, 'zoom-out').props.disabled).toBe(true);
    byData(out, 'zoom-in').props.onClick();
    let next = again();
    expect(textOf(byData(next, 'zoom'))).toBe('125%');
    expect(all(next).find((e) => e.type === PdfPage).props.width).toBe(Math.round(360 * 1.25));
    for (let i = 0; i < 6; i += 1) { byData(next, 'zoom-in').props.onClick(); next = again(); }
    expect(textOf(byData(next, 'zoom'))).toBe('300%');
    expect(byData(next, 'zoom-in').props.disabled).toBe(true);
    expect(byData(next, 'zoom-in').props['aria-label']).toBe('Zoom in');
    expect(byData(next, 'zoom-out').props['aria-label']).toBe('Zoom out');
  });

  it('a file pdf.js cannot read gives one fixed sentence and a Download button, never the error text', async () => {
    const { out, view } = await open(fakePdfjs({ fail: true }));
    expect(all(out)[0].props.role).toBe('alert');
    expect(textOf(out)).toContain(FILE_PDF_TEXT.failed);
    expect(textOf(out)).not.toContain('Invalid PDF structure');
    byData(out, 'download').props.onClick();
    expect(view.onDownload).toHaveBeenCalledTimes(1);
  });

  it('pdf.js failing to load is the same', async () => {
    const { out } = await open(fakePdfjs(), { loadPdfjs: vi.fn(async () => { throw new Error('chunk'); }) });
    expect(textOf(out)).toContain(FILE_PDF_TEXT.failed);
  });

  it('closing the preview stops the download', async () => {
    const fake = fakePdfjs();
    await open(fake);
    harness.unmount();
    expect(fake.task.destroy).toHaveBeenCalled();
  });
});

describe('PdfPage', () => {
  const canvas = () => ({ width: 0, height: 0, getContext: vi.fn(() => ({ ctx: true })) });

  it('draws its page at the screen density, sized to its slot', async () => {
    const c = canvas();
    harness.refFactory = () => c;
    vi.stubGlobal('devicePixelRatio', 2);
    const page = fakePage(600, 800);
    const doc = { getPage: vi.fn(async () => page) };
    const out = harness.render(PdfPage, { doc, number: 4, width: 300, aspect: 800 / 600, draw: true });
    await flush();
    expect(out.props['data-page']).toBe(4);
    expect(out.props.style).toEqual({ width: 300, height: 400 });
    expect(doc.getPage).toHaveBeenCalledWith(4);
    expect(c.width).toBe(600);
    expect(c.height).toBe(800);
    expect(page.render).toHaveBeenCalledWith(expect.objectContaining({ canvasContext: { ctx: true } }));
    vi.unstubAllGlobals();
  });

  it('a page out of reach gives its pixels back and asks pdf.js for nothing', () => {
    const c = Object.assign(canvas(), { width: 900, height: 1200 });
    harness.refFactory = () => c;
    const doc = { getPage: vi.fn() };
    harness.render(PdfPage, { doc, number: 9, width: 300, aspect: 1.3, draw: false });
    expect(c.width).toBe(0);
    expect(c.height).toBe(0);
    expect(doc.getPage).not.toHaveBeenCalled();
  });

  it('a page shaped unlike the first takes its own shape', async () => {
    harness.refFactory = canvas;
    const doc = { getPage: vi.fn(async () => fakePage(800, 600)) };
    const props = { doc, number: 2, width: 300, aspect: 800 / 600, draw: true };
    harness.render(PdfPage, props);
    await flush();
    const out = harness.render(PdfPage, props);
    expect(out.props.style.height).toBe(Math.round(300 * 0.75));
  });

  it('leaving cancels a drawing in progress', async () => {
    harness.refFactory = canvas;
    const page = fakePage();
    harness.render(PdfPage, { doc: { getPage: async () => page }, number: 1, width: 300, aspect: 1.3, draw: true });
    await flush();
    harness.unmount();
    expect(page.task.cancel).toHaveBeenCalled();
  });
});

describe('the viewer\'s styles', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('./fileManager.css', import.meta.url), 'utf8');
  const rule = (sel) => (new RegExp(`(?:^|[}\\n])\\s*${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css) || [])[1] || '';
  it('the scroller is positioned, so a page\'s offsetTop (the zoom keeps the page in place by it) is measured from it', () => {
    expect(rule('.fm-pdf-scroll')).toMatch(/position:\s*relative/);
    expect(rule('.fm-pdf-scroll')).toMatch(/overflow:\s*auto/);
  });
  it('a zoomed page scrolls sideways inside the viewer from its left edge (flex-start; centring would cut it off)', () => {
    expect(rule('.fm-pdf-scroll')).toMatch(/align-items:\s*flex-start/);
    expect(rule('.fm-pdf-page')).toMatch(/margin-inline:\s*auto/);
  });
  it('the zoom buttons are 44 px on a phone or touch screen', () => {
    const phone = css.slice(css.lastIndexOf('@media (max-width: 768px), (pointer: coarse)'));
    expect(phone).toMatch(/\.fm-pdf-btn\s*\{[^}]*width:\s*var\(--btn-height,\s*44px\)[^}]*height:\s*var\(--btn-height,\s*44px\)/);
  });
});

describe('the viewer\'s box', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('./fileManager.css', import.meta.url), 'utf8');
  it('padding and border stay inside the frame\'s width (the error notice ran past the modal at 390 px)', () => {
    expect((/(?:^|\n)\.fm-pdf \{([^}]*)\}/.exec(css) || [])[1]).toMatch(/box-sizing:\s*border-box/);
  });
  it('a tapped zoom button does not stay highlighted on a touch screen', () => {
    expect(css).not.toMatch(/(?:^|\n)\.fm-pdf-btn:hover/);
    expect(css).toMatch(/@media \(hover: hover\) \{\s*\.fm-pdf-btn:hover/);
  });
});
