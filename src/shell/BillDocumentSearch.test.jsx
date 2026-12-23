import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import * as documentSearch from './BillDocumentSearch.jsx';
import BillDocumentSearch, { BillDocumentResults, BillSearchResults, DOCUMENT_COLLECTIONS, searchBillDocuments, searchIndexedDocuments, searchRelatedBillDocuments } from './BillDocumentSearch.jsx';
import { DocumentBrowseRows, fetchDocumentBrowsePage } from './DocumentBrowse.jsx';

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
  it('offers the source handoff for indexed question cards only', () => {
    const row = { document_id: '58feec61-3eac-4705-b060-25d477aec089', title: 'Rural water supply', match_kind: 'reference' };
    const props = {
      lexical: { phase: 'ready', rows: [row, { ...row, document_id: '', title: 'Missing document' }] },
      semantic: { phase: 'ready', rows: [] },
      onAskQuestion: () => {},
      onPassage: () => {},
    };
    const questions = renderToStaticMarkup(<BillSearchResults {...props} collection={DOCUMENT_COLLECTIONS.find(c => c.id === 'questions')} />);
    expect(questions.match(/aria-label="Ask AI about /g)).toHaveLength(1);
    expect(questions).toContain('Ask AI about Rural water supply');
    expect(renderToStaticMarkup(<BillSearchResults {...props} />)).not.toContain('Ask AI about');
  });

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

it.each([
  ['regulatory', 'Regulatory Body Watch'],
  ['mp-profiles', 'MP Profiles & Performance'],
  ['cabinet', 'Cabinet Decisions'],
  ['budget', 'Budget & Schemes'],
  ['industry', 'Industry Updates'],
  ['transfers', 'Bureaucratic Transfers'],
])('offers %s under National and opens stored text when a title match has no file', (id, label) => {
  const collection = DOCUMENT_COLLECTIONS.find(item => item.id === id);
  expect(collection).toMatchObject({ desk: 'national', label });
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

it('only advertises reference search for collections with reference IDs', () => {
  for (const item of DOCUMENT_COLLECTIONS.filter(item => item.id !== 'bills')) {
    const html = renderToStaticMarkup(<BillDocumentSearch query="" onQuery={() => {}} collections={[item]} />);
    expect(html.includes('references'), item.id).toBe(['questions', 'law', 'regulatory', 'mp-profiles', 'cabinet'].includes(item.id));
  }
});

describe('All indexed collections', () => {
  it('lists every eligible browse section when the search box is empty', () => {
    const html = renderToStaticMarkup(<BillDocumentSearch query="" onQuery={() => {}} />);
    expect((html.match(/<summary[^>]*>/g) || [])).toHaveLength(9);
    expect(html).toContain('Bureaucratic Transfers');
    const restricted = renderToStaticMarkup(<BillDocumentSearch query="" onQuery={() => {}} collections={DOCUMENT_COLLECTIONS.filter(c => c.id !== 'law')} />);
    expect((restricted.match(/<summary[^>]*>/g) || [])).toHaveLength(8);
    expect(restricted).not.toContain('NCLT');
  });

  it('uses the last displayed result as the next cursor and keeps the lookahead off the page', async () => {
    const signal = new AbortController().signal;
    const documents = Array.from({ length: 11 }, (_, index) => ({
      document_id: String(index), title: 'Duplicate title',
    }));
    const abortSignal = vi.fn().mockResolvedValueOnce({ data: documents, error: null })
      .mockResolvedValueOnce({ data: documents.slice(10), error: null });
    const rpc = vi.fn(() => ({ abortSignal }));
    const first = await fetchDocumentBrowsePage('bills', null, signal, { rpc });
    expect(first).toEqual({ rows: documents.slice(0, 10), hasMore: true });
    const next = await fetchDocumentBrowsePage('bills', first.rows.at(-1), signal, { rpc });
    expect(next).toEqual({ rows: documents.slice(10), hasMore: false });
    expect(rpc).toHaveBeenNthCalledWith(1, 'browse_indexed_documents', {
      p_collection: 'bills', p_after_title: null, p_after_id: null,
    });
    expect(rpc).toHaveBeenNthCalledWith(2, 'browse_indexed_documents', {
      p_collection: 'bills', p_after_title: 'Duplicate title', p_after_id: '9',
    });
    expect(abortSignal).toHaveBeenCalledWith(signal);
  });

  it('gives file, publisher page and stored text their own actions', () => {
    const html = renderToStaticMarkup(<DocumentBrowseRows onRead={() => {}} rows={[
      { document_id: 'file', title: 'Order', file_url: 'https://example.org/order.PDF?source=archive' },
      { document_id: 'page', title: 'Cabinet announcement', file_url: 'https://example.org/article?id=9' },
      { document_id: 'text', title: 'Stored notice', has_text: true, file_url: 'javascript:alert(1)' },
      { document_id: 'missing', title: 'Unavailable notice', file_url: 'https://user:pass@example.org/private' },
    ]} />);
    expect(html).toContain('Open file for Order');
    expect(html).toContain('Open source page for Cabinet announcement');
    expect(html).toContain('Read text for Stored notice');
    expect(html).toContain('Source unavailable');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('user:pass');
  });

  it('offers the grouped search alongside individual collections', () => {
    const full = renderToStaticMarkup(<BillDocumentSearch query="payments" onQuery={() => {}} />);
    const single = renderToStaticMarkup(<BillDocumentSearch query="payments" onQuery={() => {}} collections={[DOCUMENT_COLLECTIONS[2]]} />);
    expect(full).toContain('value="all">All indexed collections');
    expect(full).toContain('value="bills" selected=""');
    expect(single).not.toContain('All indexed collections');
  });

  it('uses one grouped invocation and rejects a response with missing or unexpected collections', async () => {
    const signal = new AbortController().signal;
    const ids = ['bills', 'law'];
    const groups = { bills: [{ document_id: 'bill' }], law: null };
    const invoke = vi.fn()
      .mockResolvedValueOnce({ data: { collection: 'all', groups }, error: null })
      .mockResolvedValueOnce({ data: { collection: 'all', groups: { bills: [], questions: [] } }, error: null })
      .mockResolvedValueOnce({ data: { collection: 'law', rows: [] }, error: null });
    const client = { functions: { invoke } };
    await expect(documentSearch.searchRelatedCollections(' relief ', signal, ids, client)).resolves.toEqual(groups);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('bill-search', { body: { query: 'relief', collection: 'all', collections: ids }, signal });
    await expect(documentSearch.searchRelatedCollections('relief', signal, ids, client)).rejects.toThrow();
    await expect(documentSearch.searchRelatedCollections('relief', signal, ids, client)).rejects.toThrow();
  });

  it('groups results in collection order and keeps exact matches when some related searches fail', () => {
    const bill = { document_id: 'bill', title: 'Digital Payments Bill', match_kind: 'alias' };
    const answer = { document_id: 'question', title: 'Lok Sabha Payments Question', match_kind: 'reference' };
    const order = { document_id: 'order', title: 'Resolution Plan Order', match_kind: 'semantic', chunk_id: 'order-passage' };
    const notice = { document_id: 'notice', title: 'Regulatory Payment Circular', match_kind: 'title' };
    const lexical = {
      bills: { phase: 'ready', rows: [bill] },
      questions: { phase: 'ready', rows: [answer] },
      law: { phase: 'ready', rows: [] },
      regulatory: { phase: 'ready', rows: [notice] },
    };
    const semantic = {
      bills: { phase: 'ready', rows: [{ ...bill, match_kind: 'semantic' }] },
      questions: { phase: 'ready', rows: [] },
      law: { phase: 'ready', rows: [order] },
      regulatory: { phase: 'error', rows: [] },
    };
    for (const { id } of DOCUMENT_COLLECTIONS.slice(4)) {
      lexical[id] = { phase: 'ready', rows: [{ document_id: id, title: id, match_kind: 'title' }] };
      semantic[id] = { phase: 'ready', rows: [] };
    }
    const html = renderToStaticMarkup(<documentSearch.GroupedDocumentResults
      collections={DOCUMENT_COLLECTIONS} lexical={lexical} semantic={semantic} onPassage={() => {}}
    />);
    expect([...html.matchAll(/<h3[^>]*>([^<]+)<\/h3>/g)].map(match => match[1].replaceAll('&amp;', '&')))
      .toEqual(DOCUMENT_COLLECTIONS.map(collection => collection.label));
    const sections = html.split('</section>');
    expect(sections[0].split(bill.title)).toHaveLength(2);
    expect(sections[1]).toContain(answer.title);
    expect(sections[2]).toContain(order.title);
    expect(sections[2]).toContain('Open passage');
    expect(sections[3]).toContain(notice.title);
    expect(sections[3]).toContain('Open document');
    expect(sections[3]).toContain('Related passages are temporarily unavailable');
  });
});

it('marks literal phrase matches inside excerpts and keeps excerpt content as text', () => {
  const html = renderToStaticMarkup(<BillSearchResults
    lexical={{ phase: 'ready', rows: [{ document_id: 'notice', title: 'Broadband tariff', match_kind: 'passage',
      excerpt: 'The Retail Fiber\n to the Home plan <em>applies</em>.', chunk_id: 'notice-chunk' }] }}
    semantic={{ phase: 'ready', rows: [{ document_id: 'other', title: 'Another tariff', match_kind: 'semantic',
      excerpt: 'The tariff applies to an equivalent household connection.' }] }}
    query=" retail fiber to the home " onPassage={() => {}}
  />);
  expect(html).toContain('<mark>Retail Fiber to the Home</mark>');
  expect(html).toContain('&lt;em&gt;applies&lt;/em&gt;');
  expect(html.match(/<mark>/g)).toHaveLength(1);
  expect(html).toContain('class="bill-search-action"');
  expect(html).toContain('Open passage');
});

describe('bill document handoff', () => {
  it('offers Ask AI on indexed bill matches in the bill and grouped views without enabling unrelated collections', () => {
    const row = { document_id: '58feec61-3eac-4705-b060-25d477aec089', title: 'Water Bill', match_kind: 'passage', chunk_id: 'chunk' };
    const props = {
      lexical: { phase: 'ready', rows: [row, { ...row, document_id: '', title: 'Invalid' }] },
      semantic: { phase: 'ready', rows: [] },
      onAskBill: () => {}, onPassage: () => {},
    };
    const markup = renderToStaticMarkup(<BillSearchResults {...props} />);
    expect(markup.match(/aria-label="Ask AI about /g)).toHaveLength(1);
    expect(markup).toContain('Ask AI about Water Bill');
    const ids = ['bills', 'questions', 'law'];
    const grouped = renderToStaticMarkup(<documentSearch.GroupedDocumentResults {...props} collections={DOCUMENT_COLLECTIONS.slice(0, 3)}
      lexical={Object.fromEntries(ids.map(id => [id, props.lexical]))} semantic={Object.fromEntries(ids.map(id => [id, props.semantic]))} />);
    expect(grouped.match(/aria-label="Ask AI about /g)).toHaveLength(1);
  });
});
