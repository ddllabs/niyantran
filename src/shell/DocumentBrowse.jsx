import { useEffect, useState } from 'react';
import { ArrowUpRight, BookOpen, ChevronRight } from 'lucide-react';
import { safeSourceUrl } from '../ai/SourceReader.jsx';
import { supabase } from '../lib/supabaseClient.js';
import { documentRoleLabel } from '../types/citation.js';

const PAGE_SIZE = 10;
const FILE_PATH = /\.(?:pdf|docx?|xlsx?|pptx?|csv|zip|odt|rtf|txt)$/i;

export async function fetchDocumentBrowsePage(collection, after, signal, client = supabase) {
  const { data, error } = await client.rpc('browse_indexed_documents', {
    p_collection: collection,
    p_after_title: after?.title ?? null,
    p_after_id: after?.document_id ?? null,
  }).abortSignal(signal);
  if (error || !Array.isArray(data)) throw error || new Error('Invalid document list');
  return { rows: data.slice(0, PAGE_SIZE), hasMore: data.length > PAGE_SIZE };
}

export function DocumentBrowseRows({ rows, onRead }) {
  return <ul className="document-browse-rows">
    {rows.map(row => {
      const title = row.title.trim() || 'Untitled document';
      const url = safeSourceUrl(row.file_url);
      const action = url && FILE_PATH.test(new URL(url).pathname) ? 'Open file' : 'Open source page';
      const version = documentRoleLabel(row.document_role);
      return <li key={row.document_id}>
        <div className="document-browse-name">
          <strong>{title}</strong>
          {version && <small>{version}</small>}
        </div>
        {url ? (
          <a className="bill-search-action" href={url} target="_blank" rel="noreferrer" aria-label={action + ' for ' + title}>
            {action}<ArrowUpRight size={15} aria-hidden="true" />
          </a>
        ) : row.has_text ? (
          <button className="bill-search-action" type="button" aria-label={'Read text for ' + title}
            onClick={event => onRead(row, event.currentTarget)}>
            <BookOpen size={15} aria-hidden="true" />Read text
          </button>
        ) : <small>Source unavailable</small>}
      </li>;
    })}
  </ul>;
}

const PENDING = { phase: 'loading', rows: [], hasMore: false };

function DocumentBrowsePage({ collection, onRead }) {
  const [cursors, setCursors] = useState([null]);
  const [page, setPage] = useState(PENDING);
  const [attempt, setAttempt] = useState(0);
  const after = cursors.at(-1);
  const loading = page.phase === 'loading';
  const previous = cursors.length > 1 && !loading;
  const showPager = loading || page.hasMore || cursors.length > 1;

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    fetchDocumentBrowsePage(collection.id, after, controller.signal)
      .then(result => { if (active) setPage({ phase: 'ready', ...result }); })
      .catch(() => { if (active) setPage({ ...PENDING, phase: 'error' }); })
      .finally(() => clearTimeout(timeout));
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timeout);
    };
  }, [collection.id, after, attempt]);

  function changePage(next) {
    setPage(PENDING);
    setCursors(next);
  }

  return <div className="document-browse-page" aria-busy={loading}>
    {page.rows.length > 0 && <DocumentBrowseRows rows={page.rows} onRead={(row, trigger) => onRead(row, trigger, collection.id)} />}
    {loading && <p className="bill-search-status" role="status">Loading documents…</p>}
    {page.phase === 'ready' && !page.rows.length && <p className="bill-search-status" role="status">No indexed documents on this page.</p>}
    {page.phase === 'error' && <div className="document-browse-retry">
      <span role="status">Can't load documents.</span>
      <button className="bill-search-action" type="button" onClick={() => { setPage(PENDING); setAttempt(n => n + 1); }}>Retry</button>
    </div>}
    {showPager && <nav className="document-browse-pages" aria-label={collection.label + ' pages'}>
      <button className="bill-search-action" type="button" aria-disabled={!previous}
        onClick={() => { if (previous) changePage(cursors.slice(0, -1)); }}>Previous</button>
      <span role="status">Page {cursors.length}</span>
      <button className="bill-search-action" type="button" aria-disabled={!page.hasMore}
        onClick={() => { if (page.hasMore) changePage([...cursors, page.rows.at(-1)]); }}>Next</button>
    </nav>}
  </div>;
}

function DocumentBrowseSection({ collection, initiallyOpen, onRead }) {
  const [visited, setVisited] = useState(initiallyOpen);
  return <details className="document-browse-section" open={initiallyOpen}
    onToggle={event => { if (event.currentTarget.open) setVisited(true); }}>
    <summary>
      {collection.label}
      <ChevronRight size={17} aria-hidden="true" />
    </summary>
    {visited && <DocumentBrowsePage collection={collection} onRead={onRead} />}
  </details>;
}

export default function DocumentBrowse({ collections, onRead }) {
  return <section className="document-browse" aria-label="Browse indexed documents">
    <h3>Browse indexed documents</h3>
    {collections.map((collection, index) => <DocumentBrowseSection key={collection.id}
      collection={collection} initiallyOpen={index === 0} onRead={onRead} />)}
  </section>;
}
