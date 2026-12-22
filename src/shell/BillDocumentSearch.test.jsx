import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import BillDocumentSearch, { BillDocumentResults, BillSearchResults, DOCUMENT_COLLECTIONS, searchBillDocuments, searchIndexedDocuments, searchRelatedBillDocuments } from './BillDocumentSearch.jsx';

describe('National bill document search', () => {
  it('uses the submitted term and an abortable authenticated RPC', async () => {
    const signal = new AbortController().signal;
    const rows = [{ document_id: 'bill', match_kind: 'alias' }];
    const abortSignal = vi.fn().mockResolvedValue({ data: rows, error: null });
    const rpc = vi.fn(() => ({ abortSignal }));
    await expect(searchBillDocuments(' D.P.D.P. Act ', signal, { rpc })).resolves.toEqual(rows);
    expect(rpc).toHaveBeenCalledWith('search_national_bill_documents', { p_query: 'D.P.D.P. Act' });
    expect(abortSignal).toHaveBeenCalledWith(signal);
  });

  it('waits for a search submission and labels the indexed scope', () => {
    const html = renderToStaticMarkup(<BillDocumentSearch query="DPDP" onQuery={() => {}} />);
    expect(html).toContain('Search indexed National bill documents');
    expect(html).toContain('type="submit"');
    expect(html).not.toContain('No bill documents found');
  });

  it('keeps Bill versions and shows a separate passage on a differently titled bill', () => {
    const html = renderToStaticMarkup(<BillDocumentResults onPassage={() => {}} rows={[
      { document_id: 'one', title: 'Digital Personal Data Protection Bill', match_kind: 'alias', document_role: 'as_passed_both_houses', file_url: 'https://example.org/bill' },
      { document_id: 'two', title: 'Digital Health Records Bill', match_kind: 'passage', excerpt: '… processing of personal data …', chunk_id: 'chunk' },
      { document_id: 'three', title: 'Source unavailable', match_kind: 'title', file_url: 'javascript:alert(1)' },
    ]} />);
    expect(html).toContain('Digital Personal Data Protection Bill');
    expect(html).toContain('As passed by both Houses');
    expect(html).toContain('Digital Health Records Bill');
    expect(html).toContain('processing of personal data');
    expect(html).toContain('Open passage');
    expect(html).not.toContain('javascript:');
  });
});

describe('combined National bill results', () => {
  const alias = { document_id: 'one', title: 'Digital Personal Data Protection Bill', match_kind: 'alias' };
  const phrase = { document_id: 'two', title: 'Digital Health Records Bill', match_kind: 'passage', excerpt: 'processing of personal data' };
  const related = { document_id: 'three', title: 'Clinical Records Bill', match_kind: 'semantic', excerpt: 'retain clinical records' };
  const lexical = { phase: 'ready', rows: [alias, phrase] };
  const render = semantic => renderToStaticMarkup(<BillSearchResults lexical={lexical} semantic={semantic} onPassage={() => {}} />);

  it('sends one abortable semantic invocation with the submitted query', async () => {
    const signal = new AbortController().signal;
    const invoke = vi.fn().mockResolvedValue({ data: [related], error: null });
    await expect(searchRelatedBillDocuments(' hospital records ', signal, { functions: { invoke } })).resolves.toEqual([related]);
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledWith('bill-search', { body: { query: 'hospital records' }, signal });
  });

  it('keeps aliases and phrase matches ahead of related passages and removes duplicate documents', () => {
    const html = render({ phase: 'ready', rows: [{ ...phrase, match_kind: 'semantic' }, related] });
    expect(html.indexOf(alias.title)).toBeLessThan(html.indexOf(related.title));
    expect(html.indexOf(phrase.title)).toBeLessThan(html.indexOf(related.title));
    expect(html.split(phrase.title)).toHaveLength(2);
    expect(html).toContain('Related passage');
    expect(html).toContain(related.excerpt);
  });

  it('shows keyword results while the semantic query is pending or unavailable', () => {
    for (const phase of ['loading', 'error']) {
      const html = render({ phase, rows: [] });
      expect(html).toContain(alias.title);
      expect(html).toContain(phrase.excerpt);
      expect(html).toContain(phase === 'loading' ? 'Looking for related passages' : 'Related passages are temporarily unavailable');
    }
  });
});

describe('Parliamentary Questions document search', () => {
  it('requests the selected collection from both retrieval paths', async () => {
    const signal = new AbortController().signal;
    const rpc = vi.fn(() => ({ abortSignal: vi.fn().mockResolvedValue({ data: [], error: null }) }));
    const invoke = vi.fn().mockResolvedValue({ data: { collection: 'questions', rows: [] }, error: null });
    await searchIndexedDocuments(' 6302 ', signal, 'questions', { rpc });
    await searchRelatedBillDocuments(' 6302 ', signal, { functions: { invoke } }, 'questions');
    expect(rpc).toHaveBeenCalledWith('search_indexed_document_collection', { p_collection: 'questions', p_query: '6302' });
    expect(invoke).toHaveBeenCalledWith('bill-search', { body: { query: '6302', collection: 'questions' }, signal });
  });

  it('rejects a legacy or wrong-collection response for a scoped semantic search', async () => {
    const wrong = [{ document_id: 'bill', title: 'Unrelated bill' }];
    const invoke = vi.fn()
      .mockResolvedValueOnce({ data: wrong, error: null })
      .mockResolvedValueOnce({ data: { collection: 'questions', rows: wrong }, error: null });
    const signal = new AbortController().signal;
    await expect(searchRelatedBillDocuments('water supply', signal, { functions: { invoke } }, 'questions')).rejects.toThrow();
    await expect(searchRelatedBillDocuments('order', signal, { functions: { invoke } }, 'law')).rejects.toThrow();
  });

  it('shows the section selector and a searchable question reference', () => {
    const form = renderToStaticMarkup(<BillDocumentSearch query="6302" onQuery={() => {}} collections={DOCUMENT_COLLECTIONS} />);
    expect(form).toContain('Parliamentary Questions');
    expect(form).toContain('National bills');
    expect(form).toContain('Law · NCLT / NCLAT');
    const result = renderToStaticMarkup(<BillDocumentResults rows={[{ document_id: 'question', title: 'Rural water supply',
      source_reference: '6302', match_kind: 'reference' }]} onPassage={() => {}} />);
    expect(result).toContain('Reference match');
    expect(result).toContain('6302');
  });
});

it('offers Regulatory under National and opens stored text when a title match has no file', () => {
  const collection = DOCUMENT_COLLECTIONS.find(item => item.id === 'regulatory');
  expect(collection).toMatchObject({ desk: 'national', label: 'Regulatory Body Watch' });
  const row = { document_id: 'notice', title: 'Payment Directions', match_kind: 'title' };
  const html = renderToStaticMarkup(<BillSearchResults
    lexical={{ phase: 'ready', rows: [row] }}
    semantic={{ phase: 'error', rows: [] }}
    collection={collection}
    onPassage={() => {}}
  />);
  expect(html).toContain('Payment Directions');
  expect(html).toContain('Open document');
  expect(html).not.toContain('Open passage');
});
