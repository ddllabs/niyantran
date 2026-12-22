import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import SourceReader, { safeSourceUrl } from '../ai/SourceReader.jsx';
import { supabase } from '../lib/supabaseClient.js';
import { documentRoleLabel } from '../types/citation.js';

const MAX_QUERY = 160;

export async function searchBillDocuments(query, signal, client = supabase) {
  const { data, error } = await client.rpc('search_national_bill_documents', {
    p_query: query.trim(),
  }).abortSignal(signal);
  if (error) throw error;
  return data ?? [];
}

export function BillDocumentResults({ rows, onPassage }) {
  return <ul className="bill-search-results">
    {rows.map(row => {
      const url = safeSourceUrl(row.file_url);
      const label = row.match_kind === 'passage' ? 'Passage match' : row.match_kind === 'alias' ? 'Title alias' : 'Title match';
      const version = documentRoleLabel(row.document_role);
      return <li key={row.document_id}>
        <strong>{row.title}</strong>
        <small>{[version, label].filter(Boolean).join(' · ')}</small>
        {row.excerpt && <p>{row.excerpt}</p>}
        {row.chunk_id
          ? <button type="button" onClick={() => onPassage(row)}>Open passage</button>
          : url && <a href={url} target="_blank" rel="noreferrer">Open source file</a>}
      </li>;
    })}
  </ul>;
}

export default function BillDocumentSearch({ query, onQuery }) {
  const request = useRef(null);
  const [state, setState] = useState({ phase: 'idle', rows: [] });
  const [passage, setPassage] = useState(null);
  const term = query.trim();

  function cancel() {
    request.current?.abort();
    request.current = null;
  }

  useEffect(() => cancel, []);

  async function submit(event) {
    event.preventDefault();
    if (term.length < 2 || term.length > MAX_QUERY) return;
    cancel();
    const controller = new AbortController();
    request.current = controller;
    setState({ phase: 'loading', rows: [] });
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const rows = await searchBillDocuments(term, controller.signal);
      if (request.current === controller) setState({ phase: 'ready', rows });
    } catch {
      if (request.current === controller) setState({ phase: 'error', rows: [] });
    } finally {
      clearTimeout(timeout);
    }
  }

  function showPassage(row) {
    setPassage({ ...row, kind: 'text', source_kind: 'document' });
  }

  if (passage) return <div className="bill-search-reader">
    <button type="button" autoFocus onClick={() => setPassage(null)}>Back to bill results</button>
    <SourceReader citation={passage} />
  </div>;

  return <>
    <form className="catalogue-field" onSubmit={submit}>
      <Search size={18} aria-hidden="true" />
      <input type="search" aria-label="Search indexed National bill documents"
        value={query} maxLength={MAX_QUERY} placeholder="Search bill titles or text…" onChange={event => {
          cancel();
          setState({ phase: 'idle', rows: [] });
          onQuery(event.target.value);
        }} />
      <button type="submit" disabled={term.length < 2 || term.length > MAX_QUERY || state.phase === 'loading'}>Search</button>
    </form>
    <p className="bill-search-status" role="status">
      {state.phase === 'loading' ? 'Searching National bills…'
        : state.phase === 'error' ? 'Bill search is unavailable. Try again.'
        : state.phase === 'ready' && !state.rows.length ? 'No matches in indexed National bill documents.'
        : state.phase === 'idle' ? 'Indexed National bills · Title, acronym or exact phrase' : ''}
    </p>
    {state.rows.length > 0 && <BillDocumentResults rows={state.rows} onPassage={showPassage} />}
  </>;
}
