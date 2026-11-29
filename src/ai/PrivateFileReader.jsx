/**
 * F457: the citation viewer for one of the reader's own files. A PDF opens in the right-side
 * viewer on the cited page, rendered by pdf.js (the same lazily loaded build the page viewer
 * uses), with page controls; the cited passage, the text the worker OCR'd from that page, is
 * shown under it. Private PDFs are mostly scans, so the passage is shown beside the page rather
 * than highlighted in a text layer the file may not have. Any other file type shows the passage.
 *
 * The file is downloaded once (signed URL, owner only) and closed when the viewer closes. Every
 * notice is a fixed sentence; no error text and no signed URL is rendered or logged.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { tidyDocTitle } from '../lib/docTitle.js';
import { loadPdfjs as defaultLoadPdfjs } from '../lib/pdfjs.js';
import { pdfAssetOptions } from '../lib/pdfAssets.js';
import { supabase } from '../lib/supabaseClient.js';
import {
  PRIVATE_NOTICES, citedPage, downloadPrivateFile, isPdfFile, loadPrivateSource, pageRangeLabel, privateFileId,
} from './privateFileReader.js';

import './research.css';
import './reader.css';

const MAX_CANVAS_PIXELS = 16_777_216;
const DEFAULT_WIDTH = 560;

/** Canvas pixels for a page drawn `cssWidth` wide, capped so a huge page cannot exhaust memory. */
export function canvasScale(pageWidth, cssWidth, dpr) {
  const fit = cssWidth / pageWidth;
  return { fit, pixel: fit * Math.max(1, Math.min(dpr || 1, 3)) };
}

function PdfPage({ pdf, page, onFailed }) {
  const wrap = useRef(null);
  const canvas = useRef(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return undefined;
    const measure = () => setWidth(Math.floor(el.clientWidth) || DEFAULT_WIDTH);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!pdf || !width) return undefined;
    let task = null;
    let alive = true;
    (async () => {
      try {
        const p = await pdf.getPage(page);
        if (!alive) return;
        const base = p.getViewport({ scale: 1 });
        const { fit, pixel } = canvasScale(base.width, width, globalThis.devicePixelRatio);
        let scale = pixel;
        if (base.width * base.height * scale * scale > MAX_CANVAS_PIXELS) scale = Math.sqrt(MAX_CANVAS_PIXELS / (base.width * base.height));
        const viewport = p.getViewport({ scale });
        const c = canvas.current;
        if (!c) return;
        c.width = Math.floor(viewport.width);
        c.height = Math.floor(viewport.height);
        c.style.width = `${Math.floor(base.width * fit)}px`;
        c.style.height = `${Math.floor(base.height * fit)}px`;
        task = p.render({ canvasContext: c.getContext('2d'), viewport });
        await task.promise;
      } catch (error) {
        if (alive && error?.name !== 'RenderingCancelledException') onFailed?.();
      }
    })();
    return () => {
      alive = false;
      task?.cancel?.();
    };
  }, [pdf, page, width, onFailed]);

  return (
    <div className="pfr-page" ref={wrap}>
      <canvas ref={canvas} className="pfr-canvas" role="img" aria-label={`Page ${page}`} />
    </div>
  );
}

/**
 * @param {{ citation: object, client?: object, onDocumentState?: (state: string) => void,
 *   loadPdfjs?: () => Promise<object>, download?: (client: object, fileId: string) => Promise<Uint8Array> }} props
 */
export default function PrivateFileReader({
  citation, client = supabase, onDocumentState, loadPdfjs = defaultLoadPdfjs, download = downloadPrivateFile,
}) {
  const [source, setSource] = useState({ state: 'loading' });
  const [pdf, setPdf] = useState({ status: 'idle', doc: null, total: 0 });
  const [page, setPage] = useState(1);
  const reportState = useRef(onDocumentState);
  useEffect(() => { reportState.current = onDocumentState; }, [onDocumentState]);

  useEffect(() => {
    let alive = true;
    setSource({ state: 'loading' });
    setPdf({ status: 'idle', doc: null, total: 0 });
    loadPrivateSource(citation, client).then((result) => {
      if (!alive) return;
      setSource(result);
      if (result.state === 'ok' || result.state === 'gone') reportState.current?.(result.state);
      if (result.state === 'ok') setPage(citedPage(citation, result.chunk));
    });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the citation's identity, not a re-created object.
  }, [citation.file_id, citation.document_id, citation.chunk_id, client]);

  const file = source.state === 'ok' ? source.file : null;
  const chunk = source.state === 'ok' ? source.chunk : null;
  const showPdf = isPdfFile(file);

  useEffect(() => {
    if (!file || !showPdf) return undefined;
    let alive = true;
    let doc = null;
    setPdf({ status: 'loading', doc: null, total: 0 });
    (async () => {
      try {
        const [pdfjs, bytes] = await Promise.all([loadPdfjs(), download(client, file.id)]);
        if (!alive) return;
        doc = await pdfjs.getDocument({ data: bytes, ...pdfAssetOptions() }).promise;
        if (!alive) { doc.destroy?.(); return; }
        setPdf({ status: 'ready', doc, total: doc.numPages });
        setPage(current => Math.min(Math.max(1, current), doc.numPages));
      } catch {
        if (alive) setPdf({ status: 'failed', doc: null, total: 0 });
      }
    })();
    return () => {
      alive = false;
      doc?.destroy?.();
    };
  }, [file, showPdf, client, loadPdfjs, download]);

  const onFailed = useCallback(() => setPdf(p => ({ ...p, status: 'failed' })), []);

  if (source.state === 'loading') return <p className="ai-reader-notice" role="status">Loading the file…</p>;
  if (source.state === 'gone') return <p className="ai-reader-notice" role="status">{PRIVATE_NOTICES.gone}</p>;
  if (source.state !== 'ok') return <p className="ai-reader-notice" role="status">{PRIVATE_NOTICES.unavailable}</p>;

  const cited = citedPage(citation, chunk, pdf.total);
  const range = pageRangeLabel(chunk, citation);
  const total = pdf.total;
  const go = next => setPage(Math.min(Math.max(1, next), total || 1));

  return (
    <section className="ai-reader pfr" aria-label="Cited source" data-file-id={privateFileId(citation) || undefined}>
      <header className="ai-reader-head">
        <div>
          <strong>{tidyDocTitle(file.name || citation.title)}</strong>
          <span className="ai-reader-file">Your file{range ? ` · cited ${range}` : ''}</span>
        </div>
      </header>

      {showPdf ? (
        <div className="pfr-viewer">
          {pdf.status === 'ready' ? (
            <>
              <nav className="pfr-controls" aria-label="Pages">
                <button type="button" onClick={() => go(page - 1)} disabled={page <= 1} aria-label="Previous page">‹</button>
                <span aria-live="polite">Page {page} of {total}</span>
                <button type="button" onClick={() => go(page + 1)} disabled={page >= total} aria-label="Next page">›</button>
                {page !== cited ? (
                  <button type="button" className="pfr-cited" onClick={() => go(cited)}>Back to cited page</button>
                ) : <span className="pfr-badge">Cited page</span>}
              </nav>
              <PdfPage pdf={pdf.doc} page={page} onFailed={onFailed} />
            </>
          ) : null}
          {pdf.status === 'loading' || pdf.status === 'idle' ? <p className="ai-reader-notice" role="status">Opening the PDF…</p> : null}
          {pdf.status === 'failed' ? <p className="ai-reader-notice" role="status">{PRIVATE_NOTICES.pdf}</p> : null}
        </div>
      ) : null}

      <div className="pfr-passage">
        <h4>Cited passage{range ? ` · ${range}` : ''}</h4>
        {chunk?.content ? <p className="pfr-passage-text">{chunk.content}</p> : <p className="ai-reader-notice">{PRIVATE_NOTICES.noPassage}</p>}
        {showPdf ? <small>Text read from the page by OCR; the page above is the original.</small> : null}
      </div>
    </section>
  );
}
