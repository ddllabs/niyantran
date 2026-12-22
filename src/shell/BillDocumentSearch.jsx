import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import SourceReader, { safeSourceUrl } from '../ai/SourceReader.jsx';
import { supabase } from '../lib/supabaseClient.js';
import { documentRoleLabel } from '../types/citation.js';

const MAX_QUERY = 160;

export const DOCUMENT_COLLECTIONS = [
  { id: 'bills', desk: 'national', label: 'National bills', inputLabel: 'Search indexed National bill documents' },
  { id: 'questions', desk: 'national', label: 'Parliamentary Questions', inputLabel: 'Search indexed Parliamentary Questions' },
  { id: 'law', desk: 'law', label: 'Law · NCLT / NCLAT', inputLabel: 'Search indexed NCLT and NCLAT orders' },
  { id: 'regulatory', desk: 'national', label: 'Regulatory Body Watch', inputLabel: 'Search indexed Regulatory documents' },
];

export async function searchBillDocuments(query, signal, client = supabase) {
  const { data, error } = await client.rpc('search_national_bill_documents', {
    p_query: query.trim(),
  }).abortSignal(signal);
  if (error) throw error;
  return data ?? [];
}

export async function searchIndexedDocuments(query, signal, collection, client = supabase) {
  if (collection === 'bills') return searchBillDocuments(query, signal, client);
  const { data, error } = await client.rpc('search_indexed_document_collection', {
    p_collection: collection, p_query: query.trim(),
  }).abortSignal(signal);
  if (error) throw error;
  return data ?? [];
}

export async function searchRelatedBillDocuments(query, signal, client = supabase, collection = 'bills') {
  const { data, error } = await client.functions.invoke('bill-search', {
    body: { query: query.trim(), ...(collection === 'bills' ? {} : { collection }) }, signal,
  });
  if (error) throw error;
  const rows = collection === 'bills' ? data : data?.rows;
  if (!Array.isArray(rows) || (collection !== 'bills' && data?.collection !== collection)) {
    throw new Error('Related search returned a different collection');
  }
  return rows;
}

const MATCH_LABELS = { title: 'Title match', alias: 'Title alias', passage: 'Passage match', reference: 'Reference match', semantic: 'Related passage' };

export function BillDocumentResults({ rows, onPassage, openUnlinkedDocuments = false }) {
  return <ul className="bill-search-results">
    {rows.map(row => {
      const url = safeSourceUrl(row.file_url);
      const label = MATCH_LABELS[row.match_kind];
      const openInReader = row.chunk_id || (openUnlinkedDocuments && !url);
      const version = documentRoleLabel(row.document_role);
      return <li key={row.document_id}>
        <strong>{row.title}</strong>
        <small>{[version, row.source_reference, label].filter(Boolean).join(' · ')}</small>
        {row.excerpt && <p>{row.excerpt}</p>}
        {openInReader
          ? <button type="button" onClick={() => onPassage(row)}>{row.chunk_id ? 'Open passage' : 'Open document'}</button>
          : url && <a href={url} target="_blank" rel="noreferrer">Open source file</a>}
      </li>;
    })}
  </ul>;
}

export function BillSearchResults({ lexical, semantic, onPassage, collection = DOCUMENT_COLLECTIONS[0] }) {
  const exactIds = new Set(lexical.rows.map(row => row.document_id));
  const related = lexical.phase === 'loading' ? [] : semantic.rows.filter(row => !exactIds.has(row.document_id));
  const empty = lexical.phase === 'ready' && semantic.phase === 'ready' && !lexical.rows.length && !related.length;
  return <>
    {lexical.phase === 'idle' && <p className="bill-search-status">{collection.label} · Titles, {collection.id === 'bills' ? 'acronyms' : 'references'}, phrases and related passages</p>}
    {lexical.phase === 'loading' && <p className="bill-search-status" role="status">Searching {collection.label}…</p>}
    {lexical.phase === 'error' && <p className="bill-search-status" role="status">Title and phrase search is unavailable. Try again.</p>}
    {lexical.rows.length > 0 && <>
      <h3 className="bill-search-group">Title and phrase matches</h3>
      <BillDocumentResults rows={lexical.rows} onPassage={onPassage} openUnlinkedDocuments={collection.id === 'regulatory'} />
    </>}
    {semantic.phase === 'loading' && <p className="bill-search-status" role="status">Looking for related passages…</p>}
    {semantic.phase === 'error' && <p className="bill-search-status" role="status">Related passages are temporarily unavailable.</p>}
    {related.length > 0 && <>
      <h3 className="bill-search-group">Related passages</h3>
      <BillDocumentResults rows={related} onPassage={onPassage} />
    </>}
    {empty && <p className="bill-search-status" role="status">No matches in {collection.label}.</p>}
  </>;
}

const EMPTY = { phase: 'idle', rows: [] };
const LOADING = { phase: 'loading', rows: [] };

export default function DocumentCollectionSearch({ query, onQuery, collections = DOCUMENT_COLLECTIONS }) {
  const request = useRef(null);
  const [lexical, setLexical] = useState(EMPTY);
  const [semantic, setSemantic] = useState(EMPTY);
  const [passage, setPassage] = useState(null);
  const [collectionId, setCollectionId] = useState(collections[0].id);
  const collection = collections.find(item => item.id === collectionId) ?? collections[0];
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

    async function run(pending, update) {
      let result;
      try {
        result = { phase: 'ready', rows: await pending };
      } catch {
        result = { phase: 'error', rows: [] };
      }
      if (request.current === controller) update(result);
    }

    try {
      await Promise.all([
        run(searchIndexedDocuments(term, controller.signal, collection.id), setLexical),
        run(searchRelatedBillDocuments(term, controller.signal, supabase, collection.id), setSemantic),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  function resetResults() {
    cancel();
    setLexical(EMPTY);
    setSemantic(EMPTY);
  }

  function showPassage(row) {
    setPassage({ ...row, kind: 'text', source_kind: 'document' });
  }

  if (passage) return <div className="bill-search-reader">
    <button type="button" autoFocus onClick={() => setPassage(null)}>Back to results</button>
    <SourceReader citation={passage} />
  </div>;

  return <>
    {collections.length > 1 && <label className="document-collection-field">
      Collection
      <select value={collection.id} onChange={event => {
        resetResults();
        setCollectionId(event.target.value);
      }}>
        {collections.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
    </label>}
    <form className="catalogue-field" onSubmit={submit}>
      <Search size={18} aria-hidden="true" />
      <input type="search" aria-label={collection.inputLabel}
        value={query} maxLength={MAX_QUERY} placeholder="Search by title, phrase, or meaning…" onChange={event => {
          resetResults();
          onQuery(event.target.value);
        }} />
      <button type="submit" disabled={term.length < 2 || term.length > MAX_QUERY || loading}>Search</button>
    </form>
    <BillSearchResults lexical={lexical} semantic={semantic} collection={collection} onPassage={showPassage} />
  </>;
}
