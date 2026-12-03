// F550 (2026-12-03): the Files preview's own PDF viewer, for phones, tablets and browsers that draw no PDF in a frame
// (filePdfModel.js says why and when). pdf.js comes through the app's one lazy loader (lib/pdfjs.js) with its
// character maps and standard fonts (lib/pdfAssets.js), so Hindi and government PDFs draw as they do elsewhere.
// - The file is read in ONE request (disableRange): the preview link lives 60 seconds, and range requests made
//   later, as the reader scrolls, would fail once it expired. Files are at most 50 MB.
// - Pages scroll top to bottom at the width that fits, zoom in steps (filePdfModel PDF_ZOOMS), and only the page in
//   view and two either side are drawn; a page further away gives its canvas back, so a long file stays light.
// - Every page's shape is read when the file opens (up to SHAPES_READ pages), so a landscape page's slot is the right
//   size before it draws and nothing below it jumps as the reader scrolls.
// - Anything that fails becomes one fixed sentence and the Download button; no error text is shown.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, Download, Loader2, ZoomIn, ZoomOut } from 'lucide-react';
import { loadPdfjs as defaultLoadPdfjs } from '../lib/pdfjs.js';
import { pdfAssetOptions } from '../lib/pdfAssets.js';
import { PDF_ZOOMS, canvasSize, mostVisible, pageCounter, pagesToDraw, zoomLabel } from './filePdfModel.js';

export const FILE_PDF_TEXT = Object.freeze({
  loading: 'Loading PDF…',
  failed: 'This PDF could not be shown here. You can still download it.',
});

const PAD = 12;
/** Pages whose shape is read when the file opens; a longer file's later pages take the first page's shape until drawn. */
export const SHAPES_READ = 400;
const shapeOf = (page) => { const v = page.getViewport({ scale: 1 }); return v.height / v.width; };

export function PdfPage({ doc, number, width, aspect, draw }) {
  const canvas = useRef(null);
  const [own, setOwn] = useState(null);
  const shape = own ?? aspect;
  useEffect(() => {
    const c = canvas.current;
    if (!draw || !width || !c) {
      if (c) { c.width = 0; c.height = 0; } // gives the pixels back
      return undefined;
    }
    let stopped = false;
    let task = null;
    doc.getPage(number).then((page) => {
      if (stopped) return undefined;
      const base = page.getViewport({ scale: 1 });
      const pageAspect = base.height / base.width;
      if (Math.abs(pageAspect - aspect) > 0.01) setOwn(pageAspect);
      const size = canvasSize(width, pageAspect, globalThis.devicePixelRatio);
      const viewport = page.getViewport({ scale: size.width / base.width });
      c.width = size.width;
      c.height = Math.round(viewport.height);
      task = page.render({ canvasContext: c.getContext('2d'), viewport });
      return task.promise;
    }).catch(() => { /* a cancelled or failed page stays blank; the others still draw */ });
    return () => { stopped = true; task?.cancel?.(); };
  }, [doc, number, width, aspect, draw]);
  return (
    <div className="fm-pdf-page" data-page={number} role="img" aria-label={`Page ${number}`} style={{ width, height: Math.round(width * shape) }}>
      <canvas ref={canvas} aria-hidden="true" />
    </div>
  );
}

export default function FilePdfViewer({ url, name = '', onDownload, loadPdfjs = defaultLoadPdfjs }) {
  const [state, setState] = useState({ status: 'loading' });
  const [zoom, setZoom] = useState(0);
  const [current, setCurrent] = useState(1);
  const [fit, setFit] = useState(0);
  const scroller = useRef(null);
  const currentRef = useRef(1);
  currentRef.current = current;

  // Open the file: pdf.js, the whole file in one request, then each page's shape.
  useEffect(() => {
    let cancelled = false;
    let task = null;
    setState({ status: 'loading' });
    setCurrent(1);
    setZoom(0);
    Promise.resolve()
      .then(() => loadPdfjs())
      .then((pdfjs) => {
        if (cancelled) return null;
        task = pdfjs.getDocument({ url, disableRange: true, disableAutoFetch: true, isEvalSupported: false, ...pdfAssetOptions() });
        return task.promise;
      })
      .then(async (doc) => {
        if (cancelled || !doc) return;
        const count = Math.min(doc.numPages, SHAPES_READ);
        const aspects = await Promise.all(Array.from({ length: count }, (_, i) => doc.getPage(i + 1).then(shapeOf)));
        if (!cancelled) setState({ status: 'ready', doc, total: doc.numPages, aspects });
      })
      .catch(() => { if (!cancelled) setState({ status: 'error' }); });
    return () => { cancelled = true; task?.destroy?.(); };
  }, [url, loadPdfjs]);

  // The width that fits: the scroller's inner width.
  useEffect(() => {
    const el = scroller.current;
    if (!el || state.status !== 'ready') return undefined;
    const measure = () => setFit(Math.max(0, el.clientWidth - 2 * PAD));
    measure();
    if (typeof ResizeObserver !== 'function') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [state.status]);

  // The current page is the one filling most of the view (its visible height, not its visible share: a short
  // landscape page wholly in view is not current while a tall page fills the rest).
  useEffect(() => {
    const el = scroller.current;
    if (!el || state.status !== 'ready' || typeof IntersectionObserver !== 'function') return undefined;
    const ratios = new Map();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) ratios.set(Number(e.target.dataset.page), e.isIntersecting ? e.intersectionRect.height : 0);
      setCurrent(mostVisible(ratios, currentRef.current));
    }, { root: el, threshold: Array.from({ length: 11 }, (_, i) => i / 10) });
    el.querySelectorAll('[data-page]').forEach((p) => io.observe(p));
    return () => io.disconnect();
  }, [state.status, state.total]);

  // A zoom keeps the current page at the top of the view.
  const zoomed = useRef(false);
  useLayoutEffect(() => {
    if (!zoomed.current) return;
    zoomed.current = false;
    const el = scroller.current;
    const page = el?.querySelector(`[data-page="${currentRef.current}"]`);
    if (el && page) el.scrollTop = page.offsetTop - PAD;
  }, [zoom]);
  const zoomTo = (next) => { zoomed.current = true; setZoom(Math.min(Math.max(next, 0), PDF_ZOOMS.length - 1)); };

  if (state.status === 'error') {
    return (
      <div className="fm-preview-frame fm-pdf fm-pdf--notice" role="alert">
        <AlertCircle size={20} aria-hidden="true" />
        <p>{FILE_PDF_TEXT.failed}</p>
        <button type="button" className="fm-btn fm-btn-secondary" data-pdf="download" onClick={() => onDownload?.()}>
          <Download size={14} aria-hidden="true" /> Download
        </button>
      </div>
    );
  }
  if (state.status !== 'ready') {
    return (
      <div className="fm-preview-frame fm-pdf fm-pdf--notice" role="status">
        <Loader2 size={20} className="fm-spin" aria-hidden="true" />
        <p>{FILE_PDF_TEXT.loading}</p>
      </div>
    );
  }
  const width = Math.round(fit * PDF_ZOOMS[zoom]);
  const drawn = new Set(pagesToDraw(current, state.total));
  const pages = [];
  for (let n = 1; n <= state.total; n += 1) {
    pages.push(<PdfPage key={n} doc={state.doc} number={n} width={width} aspect={state.aspects[n - 1] ?? state.aspects[0]} draw={drawn.has(n) && width > 0} />);
  }
  return (
    <div className="fm-preview-frame fm-pdf" role="region" aria-label={name ? `PDF preview of ${name}` : 'PDF preview'}>
      <div className="fm-pdf-bar">
        <span className="fm-pdf-count" data-pdf="count">{pageCounter(current, state.total)}</span>
        <div className="fm-pdf-zoom">
          <button type="button" className="fm-pdf-btn" data-pdf="zoom-out" aria-label="Zoom out" title="Zoom out" disabled={zoom === 0} onClick={() => zoomTo(zoom - 1)}>
            <ZoomOut size={18} aria-hidden="true" />
          </button>
          <span className="fm-pdf-zoomval" data-pdf="zoom">{zoomLabel(zoom)}</span>
          <button type="button" className="fm-pdf-btn" data-pdf="zoom-in" aria-label="Zoom in" title="Zoom in" disabled={zoom === PDF_ZOOMS.length - 1} onClick={() => zoomTo(zoom + 1)}>
            <ZoomIn size={18} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="fm-pdf-scroll" ref={scroller} tabIndex={0} aria-label="Pages">
        {pages}
      </div>
    </div>
  );
}
