import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, BookOpen, Search, Sparkles } from 'lucide-react';
import SourceReader, { safeSourceUrl } from '../ai/SourceReader.jsx';
import { isIndexedCard } from '../ai/questionCardResearch.js';
import { lowerAsDatabase, snippetParts } from '../ai/page-viewer/searchModel.js';
import { supabase } from '../lib/supabaseClient.js';
import { normalise } from '../lib/textNormalise.js';
import { documentRoleLabel } from '../types/citation.js';
import DocumentBrowse from './DocumentBrowse.jsx';

const MAX_QUERY = 160;

export const DOCUMENT_COLLECTIONS = [
  { id: 'bills', desk: 'national', label: 'National bills', inputLabel: 'Search indexed National bill documents', referenceLabel: 'acronyms' },
  { id: 'questions', desk: 'national', label: 'Parliamentary Questions', inputLabel: 'Search indexed Parliamentary Questions', referenceLabel: 'references' },
  { id: 'law', desk: 'law', label: 'Law · NCLT / NCLAT', inputLabel: 'Search indexed NCLT and NCLAT orders', referenceLabel: 'references' },
  { id: 'regulatory', desk: 'national', label: 'Regulatory Body Watch', inputLabel: 'Search indexed Regulatory documents', openUnlinkedDocuments: true, referenceLabel: 'references' },
  { id: 'mp-profiles', desk: 'national', label: 'MP Profiles & Performance', openUnlinkedDocuments: true, referenceLabel: 'references' },
  { id: 'cabinet', desk: 'national', label: 'Cabinet Decisions', openUnlinkedDocuments: true, referenceLabel: 'references' },
  { id: 'budget', desk: 'national', label: 'Budget & Schemes', openUnlinkedDocuments: true },
  { id: 'industry', desk: 'national', label: 'Industry Updates', openUnlinkedDocuments: true },
  { id: 'transfers', desk: 'national', label: 'Bureaucratic Transfers', openUnlinkedDocuments: true },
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

export async function searchRelatedCollections(query, signal, collections, client = supabase) {
  const { data, error } = await client.functions.invoke('bill-search', {
    body: { query: query.trim(), collection: 'all', collections }, signal,
  });
  if (error) throw error;
  const groups = data?.groups;
  if (data?.collection !== 'all' || !groups || Object.keys(groups).length !== collections.length ||
    !collections.every(id => Object.hasOwn(groups, id) && (groups[id] === null || Array.isArray(groups[id])))) {
    throw new Error('Related search returned different collections');
  }
  return groups;
}

const MATCH_LABELS = { title: 'Title match', alias: 'Title alias', passage: 'Passage match', reference: 'Reference match', semantic: 'Related passage' };

export function BillDocumentResults({ rows, onPassage, onAsk, openUnlinkedDocuments = false, query = '' }) {
  const needle = lowerAsDatabase(normalise(query));
  return <ul className="bill-search-results">
    {rows.map(row => {
      const url = safeSourceUrl(row.file_url);
      const label = MATCH_LABELS[row.match_kind];
      const openInReader = row.chunk_id || (openUnlinkedDocuments && !url);
      const version = documentRoleLabel(row.document_role);
      const action = row.chunk_id ? 'Open passage' : 'Open document';
      return <li key={row.document_id}>
        <strong>{row.title}</strong>
        <small>{[version, row.source_reference, label].filter(Boolean).join(' · ')}</small>
        {row.excerpt && <p>{snippetParts(normalise(row.excerpt), needle, { cutStart: false, cutEnd: false })
          .map((part, index) => part.match ? <mark key={index}>{part.text}</mark> : part.text)}</p>}
        {openInReader
          ? <button type="button" className="bill-search-action" onClick={event => onPassage(row, event.currentTarget)}>
              <BookOpen size={15} aria-hidden="true" />{action}
            </button>
          : url && <a className="bill-search-action" href={url} target="_blank" rel="noreferrer">
              Open source file<ArrowUpRight size={15} aria-hidden="true" />
            </a>}
        {onAsk && isIndexedCard(row) && <button type="button" className="bill-search-action"
          aria-label={'Ask AI about ' + row.title} onClick={event => onAsk(row, event.currentTarget)}>
          <Sparkles size={15} aria-hidden="true" />Ask AI
        </button>}
      </li>;
    })}
  </ul>;
}

export function BillSearchResults({ lexical, semantic, onPassage, onAskQuestion, onAskBill, collection = DOCUMENT_COLLECTIONS[0], grouped = false, query = '' }) {
  const Heading = grouped ? 'h4' : 'h3';
  const exactIds = new Set(lexical.rows.map(row => row.document_id));
  const related = lexical.phase === 'loading' ? [] : semantic.rows.filter(row => !exactIds.has(row.document_id));
  const empty = lexical.phase === 'ready' && semantic.phase === 'ready' && !lexical.rows.length && !related.length;
  const ask = collection.id === 'questions' ? onAskQuestion : collection.id === 'bills' ? onAskBill : undefined;
  const read = (row, trigger) => onPassage(row, trigger, collection.id);
  return <>
    {lexical.phase === 'idle' && <p className="bill-search-status">{collection.label} · Titles, {collection.referenceLabel && `${collection.referenceLabel}, `}phrases and related passages</p>}
    {lexical.phase === 'loading' && <p className="bill-search-status" role="status">Searching {collection.label}…</p>}
    {lexical.phase === 'error' && <p className="bill-search-status" role="status">Title and phrase search is unavailable. Try again.</p>}
    {lexical.rows.length > 0 && <>
      <Heading className="bill-search-group">Title and phrase matches</Heading>
      <BillDocumentResults rows={lexical.rows} onPassage={read} onAsk={ask} query={query} openUnlinkedDocuments={collection.openUnlinkedDocuments} />
    </>}
    {semantic.phase === 'loading' && <p className="bill-search-status" role="status">Looking for related passages…</p>}
    {semantic.phase === 'error' && <p className="bill-search-status" role="status">Related passages are temporarily unavailable.</p>}
    {related.length > 0 && <>
      <Heading className="bill-search-group">Related passages</Heading>
      <BillDocumentResults rows={related} onPassage={read} onAsk={ask} query={query} />
    </>}
    {empty && <p className="bill-search-status" role="status">No matches in {collection.label}.</p>}
  </>;
}

const EMPTY = { phase: 'idle', rows: [] };
const LOADING = { phase: 'loading', rows: [] };
const UNAVAILABLE = { phase: 'error', rows: [] };
const ALL_COLLECTIONS = { id: 'all', label: 'All indexed collections', inputLabel: 'Search all available indexed collections' };

function settledRows(rows) {
  return rows === null ? UNAVAILABLE : { phase: 'ready', rows };
}

export function GroupedDocumentResults({ collections, lexical, semantic, onPassage, onAskQuestion, onAskBill, query }) {
  return collections.filter(item => lexical[item.id]).map(item => (
    <section key={item.id} className="bill-search-collection" aria-label={item.label}>
      <h3 className="bill-search-collection-title">{item.label}</h3>
      <BillSearchResults lexical={lexical[item.id]} semantic={semantic[item.id]} collection={item} onPassage={onPassage} onAskQuestion={onAskQuestion} onAskBill={onAskBill} query={query} grouped />
    </section>
  ));
}

export default function DocumentCollectionSearch({ query, onQuery, onAskQuestion, onAskBill, collections = DOCUMENT_COLLECTIONS }) {
  const request = useRef(null);
  const returnToSource = useRef(null);
  const [lexical, setLexical] = useState({});
  const [semantic, setSemantic] = useState({});
  const [passage, setPassage] = useState(null);
  const [collectionId, setCollectionId] = useState(collections[0].id);
  const grouped = collectionId === ALL_COLLECTIONS.id && collections.length > 1;
  const collection = grouped ? ALL_COLLECTIONS : collections.find(item => item.id === collectionId) ?? collections[0];
  const targets = grouped ? collections : [collection];
  const term = query.trim();
  const loading = targets.some(({ id }) => lexical[id]?.phase === 'loading' || semantic[id]?.phase === 'loading');

  function cancel() {
    request.current?.abort();
    request.current = null;
  }

  useEffect(() => cancel, []);

  useEffect(() => {
    if (!passage && returnToSource.current) {
      const { trigger, dialog, scrollTop } = returnToSource.current;
      trigger?.focus({ preventScroll: true });
      if (dialog) dialog.scrollTop = scrollTop;
      returnToSource.current = null;
    }
  }, [passage]);

  async function submit(event) {
    event.preventDefault();
    if (term.length < 2 || term.length > MAX_QUERY) return;
    cancel();
    const controller = new AbortController();
    request.current = controller;
    const ids = targets.map(item => item.id);
    const scopedState = entry => Object.fromEntries(ids.map(id => [id, entry(id)]));
    const pending = scopedState(() => LOADING);
    setLexical(pending);
    setSemantic(pending);
    const { signal } = controller;
    const timeout = setTimeout(() => controller.abort(), 8000);

    async function loadLexical(id) {
      const rows = await searchIndexedDocuments(term, signal, id).catch(() => null);
      if (request.current === controller) setLexical(previous => ({ ...previous, [id]: settledRows(rows) }));
    }

    async function loadSemantic() {
      const response = grouped
        ? searchRelatedCollections(term, signal, ids)
        : searchRelatedBillDocuments(term, signal, supabase, collection.id).then(rows => ({ [collection.id]: rows }));
      const groups = await response.catch(() => null);
      if (request.current === controller) setSemantic(scopedState(id => settledRows(groups?.[id] ?? null)));
    }

    try {
      await Promise.all([...ids.map(loadLexical), loadSemantic()]);
    } finally {
      clearTimeout(timeout);
    }
  }

  function resetResults() {
    cancel();
    setLexical({});
    setSemantic({});
  }

  function showPassage(row, trigger, sourceCollection) {
    const dialog = trigger?.closest('dialog');
    returnToSource.current = { trigger, dialog, scrollTop: dialog?.scrollTop };
    setPassage({ ...row, sourceCollection, kind: 'text', source_kind: 'document' });
  }

  return <>
    {passage && <div className="bill-search-reader">
      <div className="bill-reader-actions">
        <button type="button" className="bill-search-action" autoFocus onClick={() => setPassage(null)}>
          <ArrowLeft size={15} aria-hidden="true" />Back to results
        </button>
        {onAskBill && passage.sourceCollection === 'bills' && isIndexedCard(passage) &&
          <button type="button" className="bill-search-action" aria-label={'Ask AI about ' + passage.title}
            onClick={event => onAskBill(passage, event.currentTarget)}>
            <Sparkles size={15} aria-hidden="true" />Ask AI
          </button>}
      </div>
      <SourceReader citation={passage} />
    </div>}
    <div hidden={Boolean(passage)}>
      {collections.length > 1 && <label className="document-collection-field">
        Search in
        <select value={collection.id} onChange={event => {
          resetResults();
          setCollectionId(event.target.value);
        }}>
          <option value={ALL_COLLECTIONS.id}>{ALL_COLLECTIONS.label}</option>
          {collections.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>}
      <form className="catalogue-field" onSubmit={submit}>
        <Search size={18} aria-hidden="true" />
        <input type="search" aria-label={collection.inputLabel ?? `Search indexed ${collection.label}`}
          value={query} maxLength={MAX_QUERY} placeholder="Search by title, phrase, or meaning…" onChange={event => {
            resetResults();
            onQuery(event.target.value);
          }} />
        <button type="submit" disabled={term.length < 2 || term.length > MAX_QUERY || loading}>Search</button>
      </form>
      {grouped
        ? <GroupedDocumentResults collections={targets} lexical={lexical} semantic={semantic} onPassage={showPassage} onAskQuestion={onAskQuestion} onAskBill={onAskBill} query={term} />
        : (term || collections.length === 1) && <BillSearchResults lexical={lexical[collection.id] ?? EMPTY} semantic={semantic[collection.id] ?? EMPTY}
            collection={collection} onPassage={showPassage} onAskQuestion={onAskQuestion} onAskBill={onAskBill} query={term} />}
      {!term && <DocumentBrowse collections={collections} onRead={showPassage} />}
    </div>
  </>;
}
