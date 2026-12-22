import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import BillDocumentSearch, { BillDocumentResults, searchBillDocuments } from './BillDocumentSearch.jsx';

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
