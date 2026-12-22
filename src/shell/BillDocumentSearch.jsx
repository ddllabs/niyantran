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

export async function searchRelatedBillDocuments(query, signal, client = supabase) {
  const { data, error } = await client.functions.invoke('bill-search', {
    body: { query: query.trim() }, signal,
  });
  if (error || !Array.isArray(data)) throw error ?? new Error('Related search returned an invalid result');
  return data;
}

const MATCH_LABELS = { title: 'Title match', alias: 'Title alias', passage: 'Passage match', semantic: 'Related passage' };

export function BillDocumentResults({ rows, onPassage }) {
  return <ul className="bill-search-results">
    {rows.map(row => {
      const url = safeSourceUrl(row.file_url);
      const label = MATCH_LABELS[row.match_kind];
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

export function BillSearchResults({ lexical, semantic, onPassage }) {
  const exactIds = new Set(lexical.rows.map(row => row.document_id));
  const related = lexical.phase === 'loading' ? [] : semantic.rows.filter(row => !exactIds.has(row.document_id));
  const empty = lexical.phase === 'ready' && semantic.phase === 'ready' && !lexical.rows.length && !related.length;
  return <>
    {lexical.phase === 'idle' && <p className="bill-search-status">Indexed National bills · Titles, acronyms, phrases and related passages</p>}
    {lexical.phase === 'loading' && <p className="bill-search-status" role="status">Searching National bills…</p>}
    {lexical.phase === 'error' && <p className="bill-search-status" role="status">Title and phrase search is unavailable. Try again.</p>}
    {lexical.rows.length > 0 && <>
      <h3 className="bill-search-group">Title and phrase matches</h3>
      <BillDocumentResults rows={lexical.rows} onPassage={onPassage} />
    </>}
    {semantic.phase === 'loading' && <p className="bill-search-status" role="status">Looking for related passages…</p>}
    {semantic.phase === 'error' && <p className="bill-search-status" role="status">Related passages are temporarily unavailable.</p>}
    {related.length > 0 && <>
      <h3 className="bill-search-group">Related passages</h3>
      <BillDocumentResults rows={related} onPassage={onPassage} />
    </>}
    {empty && <p className="bill-search-status" role="status">No matches in indexed National bill documents.</p>}
  </>;
}

const EMPTY = { phase: 'idle', rows: [] };
const LOADING = { phase: 'loading', rows: [] };

export default function BillDocumentSearch({ query, onQuery }) {
  const request = useRef(null);
  const [lexical, setLexical] = useState(EMPTY);
  const [semantic, setSemantic] = useState(EMPTY);
  const [passage, setPassage] = useState(null);
  const term = query.trim();
  const loading = lexical.phase === 'loading' || semantic.phase === 'loading';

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
    setLexical(LOADING);
    setSemantic(LOADING);
    const timeout = setTimeout(() => controller.abort(), 8000);

    async function run(search, update) {
      let result;
      try {
        result = { phase: 'ready', rows: await search(term, controller.signal) };
      } catch {
        result = { phase: 'error', rows: [] };
      }
      if (request.current === controller) update(result);
    }

    try {
      await Promise.all([
        run(searchBillDocuments, setLexical),
        run(searchRelatedBillDocuments, setSemantic),
      ]);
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
        value={query} maxLength={MAX_QUERY} placeholder="Search bills by title or meaning…" onChange={event => {
          cancel();
          setLexical(EMPTY);
          setSemantic(EMPTY);
          onQuery(event.target.value);
        }} />
      <button type="submit" disabled={term.length < 2 || term.length > MAX_QUERY || loading}>Search</button>
    </form>
    <BillSearchResults lexical={lexical} semantic={semantic} onPassage={showPassage} />
  </>;
}
