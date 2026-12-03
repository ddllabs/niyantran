/**
 * Work mode is the viewer (streaming spec §G, owner's decision 2026-09-21).
 * The button no longer changes the prompt — the evidence-first discipline is
 * always on — it opens this layer over the thread, which holds whatever
 * source the reader asked to see: the document reader for a text citation,
 * the record for a row. The panel stays the single right-side surface.
 */
import RowSource from './RowSource.jsx';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isReadableCitation, sanitizeCitation } from './CitationBubble.jsx';
import './research.css';
import SourceReader from './SourceReader.jsx';
import WebSourcesList, { cleanWebPages } from './WebSourcesList.jsx';
import { documentRoleLabel, publisherLine } from '../types/citation.js';
import { isPrivateCitation } from './privateFileReader.js';

/*
 * The page-wise viewer for `pdf_page` citations (docs/specs/2026-10-01-rag-v2-citations-pdf.md).
 * A lazy chunk: it and pdf.js load only when such a citation is opened, so neither reaches the
 * main bundle (`npm run check:bundle`).
 */
const PageViewer = lazy(() => import('./page-viewer/PageViewer.jsx'));
/* F457: a private file's citation (the reader's own file), loaded the same lazy way with pdf.js. */
const PrivateFileReader = lazy(() => import('./PrivateFileReader.jsx'));

const isPage = value => Number.isSafeInteger(value) && value >= 1;

/**
 * The single sanitising point (spec, "The flow" step 1): the open source and every entry of the
 * source list pass `sanitizeCitation` here, after the readability check, so the bubble, chip and
 * list paths all reach a viewer with malformed boxes, images and sections already removed.
 * `reader` picks the viewer: 'page' for a `pdf_page` citation with a page number (F552: the reader's own PDF too),
 * 'private' for any other citation of the reader's own file, 'text' for
 * any other text citation (today's SourceReader), 'row' for a desk record, 'web' for the pages a
 * turn searched on the web (F130). Web pages are not citations: that case is decided before the
 * readability check, is never `invalid`, and never produces a `source`.
 */
export function resolveViewer(viewer, sources) {
  const raw = viewer?.source || null;
  if (raw?.kind === 'web') {
    const searches = Number.isInteger(raw.searches) && raw.searches > 0 ? raw.searches : null;
    return { source: null, invalid: false, sources: [], reader: 'web', pages: cleanWebPages(raw.pages), searches };
  }
  const invalid = Boolean(raw && !isReadableCitation(raw));
  const source = raw && !invalid ? sanitizeCitation(raw) : null;
  const list = (Array.isArray(sources) ? sources : []).filter(isReadableCitation).map(sanitizeCitation);
  let reader = null;
  const pageCitation = source?.kind === 'text' && source.source_kind === 'pdf_page' && isPage(source.page_number);
  if (source?.kind === 'row') reader = 'row';
  // F552: a page citation of the reader's own PDF opens in the same page viewer as a library one; an older private
  // citation (no page span) and a DOCX or TXT passage keep the private reader.
  else if (pageCitation) reader = 'page';
  else if (source?.kind === 'text' && isPrivateCitation(source)) reader = 'private';
  else if (source?.kind === 'text') reader = 'text';
  return { source, invalid, sources: list, reader, pages: [], searches: null };
}

/**
 * The document states, reported by the open viewer, that rule out "Ask about this document"
 * (revision 5, F45), with the reason its tooltip gives. Every other state leaves it to `locked`.
 */
const DOCUMENT_REASONS = new Map([
  ['gone', 'This document is no longer available'],
  ['not_live', 'This document is still processing'],
]);

/** The reported state if it was reported for this source (`document_id:chunk_id`), else null. */
export function currentDocumentState(record, key) {
  return record && record.key === key ? record.state : null;
}

/**
 * "Ask about this document" (retrieval-scope decision 1): attaches the cited
 * document as a chip, so the next questions search only it. Off unless the
 * thread is known to be free (`locked === false`) and there is a handler:
 * attach() refuses while a turn runs, and a live button would do nothing.
 * Off too, with the reason as its tooltip, when the viewer found the document
 * gone or not live (`documentState`).
 */
export function AskAboutDocument({ citation, locked, onAsk, documentState }) {
  const reason = DOCUMENT_REASONS.get(documentState) || '';
  const off = Boolean(reason) || locked !== false || typeof onAsk !== 'function';
  return (
    <button
      type="button"
      className="ai-work-ask"
      disabled={off}
      title={reason || (off ? 'Available when the current answer has finished' : 'Attach this document so the next questions search only it')}
      onClick={() => { if (!off) onAsk(citation); }}
    >
      Ask about this document
    </button>
  );
}

export default function WorkSurface({ viewer, sources = [], onOpen, onClose, client, onAskAboutDocument, locked }) {
  const back = useRef(null);
  const visible = Boolean(viewer);
  useEffect(() => {
    if (!visible) return;
    const previous = document.activeElement;
    back.current?.focus();
    return () => { if (previous?.isConnected) previous.focus?.(); };
  }, [visible]);
  const sourceKey = viewer?.source ? (viewer.source.kind === 'web' ? `web:${viewer.source.messageId}` : `${viewer.source.kind}:${viewer.source.id}`) : 'list';
  useEffect(() => { if (visible) back.current?.focus(); }, [visible, sourceKey]);
  // Memoised so the viewers see one citation object per opened source, not a copy per render.
  const resolved = useMemo(() => resolveViewer(viewer, sources), [viewer, sources]);
  // What the open viewer found about its document (revision 5, F45), kept against the citation it
  // was reported for, so a new source starts unknown until its own viewer reports.
  const citationKey = resolved.source?.kind === 'text' ? `${resolved.source.document_id}:${resolved.source.chunk_id}` : '';
  const [reported, setReported] = useState(null);
  const onDocumentState = useCallback((state) => setReported({ key: citationKey, state }), [citationKey]);
  const documentState = currentDocumentState(reported, citationKey);
  if (!viewer) return null;
  const { source, invalid, sources: validSources, reader, pages, searches } = resolved;
  const closeLabel = reader === 'web' ? 'Close web sources' : 'Close citation';
  // F332: a text citation's publisher goes on a second line under the title, in full; none, and the bar is what it was.
  // The bar carries has-publisher only then, so the narrow layout can give the heading its own row.
  const publisher = source?.kind === 'text' ? publisherLine(source, 'en') : '';
  const title = (
    <span className="ai-work-title">
      {source ? (source.kind === 'row' ? source.title || source.row_key : source.title) : (reader === 'web' ? 'Web sources' : 'Sources')}
    </span>
  );

  // "← Back" and the ✕ close the citation only; the chat stays open (revision 5, point 2). The ✕
  // is the viewer's one close control, so the readers below are not given their own.
  return (
    <div className="ai-work-surface" role="region" aria-label="Evidence" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose?.(); } }}>
      <div className={publisher ? 'ai-work-bar has-publisher' : 'ai-work-bar'}>
        <button type="button" ref={back} className="ai-work-back" onClick={onClose} aria-label="Back to the answer">
          ← Back
        </button>
        {publisher ? <span className="ai-work-heading">{title}<span className="ai-work-publisher">{publisher}</span></span> : title}
        {source?.kind === 'text' && documentRoleLabel(source.document_role) ? <small className="ai-work-version">{documentRoleLabel(source.document_role)}</small> : null}
        {source?.kind === 'text' ? <AskAboutDocument citation={source} locked={locked} onAsk={onAskAboutDocument} documentState={documentState} /> : null}
        {/* The web list (F130) is not a citation, so its ✕ says what it closes. */}
        <button type="button" className="ai-work-close" onClick={onClose} aria-label={closeLabel} title={closeLabel}>✕</button>
      </div>

      <div className="ai-work-body">
        {reader === 'page' ? (
          <Suspense fallback={<p className="ai-reader-notice pv-lazy">Loading the page viewer…</p>}>
            <PageViewer key={citationKey} citation={source} revealRequest={viewer} client={client} onDocumentState={onDocumentState} />
          </Suspense>
        ) : null}
        {reader === 'private' ? (
          <Suspense fallback={<p className="ai-reader-notice pv-lazy">Loading the file viewer…</p>}>
            <PrivateFileReader key={citationKey} citation={source} client={client} onDocumentState={onDocumentState} />
          </Suspense>
        ) : null}
        {reader === 'text' ? <SourceReader key={citationKey} citation={source} client={client} onDocumentState={onDocumentState} /> : null}
        {reader === 'row' ? <RowSource citation={source} onClose={onClose} /> : null}
        {reader === 'web' ? <WebSourcesList pages={pages} searches={searches} /> : null}
        {invalid ? <p role="status">This source is unavailable. Return to the answer to choose another.</p> : null}
        {!source && !invalid && reader !== 'web' ? (validSources.length ? (
          <ul className="ai-work-sources" aria-label="Sources">
            {validSources.map((s, index) => <li key={`${s.kind}:${s.id}:${index}`}>
              <button type="button" onClick={() => onOpen?.(s)}>
                <span>{s.title}</span><small>{s.kind === 'row' ? `Desk record · ${s.feature}` : [documentRoleLabel(s.document_role), s.file_name || s.desk_feature || 'Document', publisherLine(s, 'en')].filter(Boolean).join(' · ')}</small>
              </button>
            </li>)}
          </ul>
        ) : <p className="rail-empty">This answer cites no sources yet.</p>) : null}
      </div>
    </div>
  );
}
