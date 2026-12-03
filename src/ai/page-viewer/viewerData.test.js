import { describe, expect, it } from 'vitest';
import { BLOCK_COLUMNS, DOCUMENT_COLUMNS, PAGE_COLUMNS, PAGE_SIZE_ROWS, PART_COLUMNS, TEXT_COLUMNS, USER_FILE_COLUMNS, createPageLoader, loadDocument, loadPageSizes, loadPageTexts, searchPages } from './viewerData.js';

/**
 * A fake Supabase client. Every query is recorded as {table, columns, filters, order, signal};
 * `answer(query)` returns {data, error} or a promise of it (to hold a fetch open).
 */
function fakeClient(answer) {
  const queries = [];
  const client = {
    queries,
    from(table) {
      const query = { table, columns: null, filters: {}, order: null, signal: null };
      queries.push(query);
      const run = () => Promise.resolve(answer(query));
      const builder = {
        select(columns) { query.columns = columns; return builder; },
        eq(column, value) { query.filters[column] = value; return builder; },
        order(column, options) { query.order = [column, options]; return builder; },
        range(from, to) { query.range = [from, to]; return builder; },
        gte(column, value) { query.filters[`${column}>=`] = value; return builder; },
        lte(column, value) { query.filters[`${column}<=`] = value; return builder; },
        abortSignal(signal) { query.signal = signal; return builder; },
        maybeSingle() { query.single = true; return run(); },
        then(resolve, reject) { return run().then(resolve, reject); },
      };
      return builder;
    },
  };
  return client;
}

const LIVE = { id: 'd1', title: 'Bill', file_url: 'https://example.org/bill.pdf', storage_path: 'files/a.pdf', extract_hash: 'x1', page_count: 12, indexed_at: '2026-10-01' };
const PARTS = [{ part_index: 0, page_offset: 0, page_count: 12, byte_size: 999 }];

describe('loadDocument', () => {
  it('reads the document columns and its parts, in part order', async () => {
    const client = fakeClient(q => ({ data: q.table === 'documents' ? LIVE : PARTS, error: null }));
    const out = await loadDocument(client, 'd1');
    expect(out).toEqual({ status: 'ok', doc: LIVE, parts: PARTS });
    const [docQuery, partQuery] = client.queries;
    expect(docQuery).toMatchObject({ table: 'documents', columns: DOCUMENT_COLUMNS, filters: { id: 'd1' }, single: true });
    expect(DOCUMENT_COLUMNS).toBe('id, title, file_url, storage_path, extract_hash, page_count, indexed_at');
    expect(partQuery).toMatchObject({ table: 'document_files', columns: PART_COLUMNS, filters: { document_id: 'd1' }, order: ['part_index', { ascending: true }] });
    expect(PART_COLUMNS).toBe('part_index, page_offset, page_count, byte_size');
  });

  it('is gone when the row is missing, and does not ask for parts', async () => {
    const client = fakeClient(() => ({ data: null, error: null }));
    expect(await loadDocument(client, 'd1')).toEqual({ status: 'gone' });
    expect(client.queries).toHaveLength(1);
  });

  it('is an error, not gone, when the read fails or throws', async () => {
    expect(await loadDocument(fakeClient(() => ({ data: null, error: { message: 'boom' } })), 'd1')).toEqual({ status: 'error' });
    expect(await loadDocument({ from() { throw new Error('offline'); } }, 'd1')).toEqual({ status: 'error' });
  });

  it('skips the parts for a document that is not live or has no storage', async () => {
    for (const doc of [{ ...LIVE, indexed_at: null }, { ...LIVE, storage_path: null }]) {
      const client = fakeClient(() => ({ data: doc, error: null }));
      expect(await loadDocument(client, 'd1')).toEqual({ status: 'ok', doc, parts: [] });
      expect(client.queries).toHaveLength(1);
    }
  });

  it('keeps the document readable when the parts read fails', async () => {
    const client = fakeClient(q => (q.table === 'documents' ? { data: LIVE, error: null } : { data: null, error: { message: 'x' } }));
    expect(await loadDocument(client, 'd1')).toEqual({ status: 'ok', doc: LIVE, parts: [] });
  });

  it('drops an unsafe public file URL', async () => {
    const client = fakeClient(q => ({ data: q.table === 'documents' ? { ...LIVE, file_url: 'javascript:alert(1)' } : PARTS, error: null }));
    expect((await loadDocument(client, 'd1')).doc.file_url).toBeNull();
  });
});

const row = n => ({ page_number: n, text: `page ${n}`, char_from: n * 10, char_to: n * 10 + 6, width_px: 1000, height_px: 1414 });
const blocksOf = n => [
  { page_number: n, type: 'header', x0: 0.1, y0: 0.01, x1: 0.9, y1: 0.04 },
  { page_number: n, type: 'text', x0: 0.2, y0: 0.1, x1: 0.8, y1: 0.5 },
  { page_number: n, type: 'image', x0: null, y0: null, x1: null, y1: null },
];
/** The blocks as the loader hands them on: boxed blocks only, type and box. */
const cleanBlocks = [
  { type: 'header', x0: 0.1, y0: 0.01, x1: 0.9, y1: 0.04 },
  { type: 'text', x0: 0.2, y0: 0.1, x1: 0.8, y1: 0.5 },
];
/** Answers both page reads: the row from document_pages, the blocks from document_page_blocks. */
const pages = q => (q.table === 'document_page_blocks'
  ? { data: blocksOf(q.filters.page_number), error: null }
  : { data: row(q.filters.page_number), error: null });
const ok = n => ({ status: 'ok', row: row(n), blocks: cleanBlocks });
const rowQueries = client => client.queries.filter(q => q.table === 'document_pages');

describe('createPageLoader', () => {
  it('reads one page for the document extract, then its neighbours, and serves them from cache', async () => {
    const client = fakeClient(pages);
    const loader = createPageLoader({ client, documentId: 'd1', extractHash: 'x1', total: 12 });
    expect(await loader.load(5)).toEqual(ok(5));
    expect(client.queries[0]).toMatchObject({ table: 'document_pages', columns: PAGE_COLUMNS, filters: { document_id: 'd1', extract_hash: 'x1', page_number: 5 }, single: true });
    expect(PAGE_COLUMNS).toBe('page_number, text, char_from, char_to, width_px, height_px');
    await new Promise(r => setTimeout(r, 0));
    expect(rowQueries(client).map(q => q.filters.page_number).sort()).toEqual([4, 5, 6]);
    expect(await loader.load(6)).toEqual(ok(6));
    expect(loader.peek(4)).toEqual({ row: row(4), blocks: cleanBlocks });
    expect(rowQueries(client).filter(q => q.filters.page_number === 6)).toHaveLength(1);
  });

  it('reads the page\'s block boxes with its row, for the same extract and page, and drops null boxes', async () => {
    const client = fakeClient(pages);
    const loader = createPageLoader({ client, documentId: 'd1', extractHash: 'x1', total: 1 });
    expect(await loader.load(1)).toEqual(ok(1));
    const blockQuery = client.queries.find(q => q.table === 'document_page_blocks');
    expect(blockQuery).toMatchObject({ columns: BLOCK_COLUMNS, filters: { document_id: 'd1', extract_hash: 'x1', page_number: 1 } });
    expect(BLOCK_COLUMNS).toBe('page_number, type, x0, y0, x1, y1');
    expect(blockQuery.signal).toBeInstanceOf(AbortSignal);
    expect(await loader.load(1)).toEqual(ok(1));
    expect(client.queries.filter(q => q.table === 'document_page_blocks')).toHaveLength(1);
  });

  it('keeps the page when its blocks fail, without caching, so the blocks are read again', async () => {
    let failBlocks = true;
    const client = fakeClient(q => (q.table === 'document_page_blocks' && failBlocks ? { data: null, error: { message: 'x' } } : pages(q)));
    const loader = createPageLoader({ client, documentId: 'd1', extractHash: 'x1', total: 1 });
    expect(await loader.load(1)).toEqual({ status: 'ok', row: row(1), blocks: [] });
    expect(loader.peek(1)).toBeUndefined();
    failBlocks = false;
    expect(await loader.load(1)).toEqual(ok(1));
  });

  it('does not prefetch outside the document', async () => {
    const client = fakeClient(pages);
    const loader = createPageLoader({ client, documentId: 'd1', extractHash: 'x1', total: 1 });
    await loader.load(1);
    await new Promise(r => setTimeout(r, 0));
    expect(rowQueries(client).map(q => q.filters.page_number)).toEqual([1]);
  });

  it('caches a missing page row as null', async () => {
    const client = fakeClient(q => (q.table === 'document_page_blocks' ? { data: [], error: null } : { data: null, error: null }));
    const loader = createPageLoader({ client, documentId: 'd1', extractHash: 'x1', total: 1 });
    expect(await loader.load(1)).toEqual({ status: 'ok', row: null, blocks: [] });
    expect(await loader.load(1)).toEqual({ status: 'ok', row: null, blocks: [] });
    expect(rowQueries(client)).toHaveLength(1);
  });

  it('aborts a stale fetch, row and blocks, when the reader pages away', async () => {
    const held = [];
    const client = fakeClient(q => new Promise(resolve => held.push({ q, resolve })));
    const loader = createPageLoader({ client, documentId: 'd1', extractHash: 'x1', total: 50 });
    const first = loader.load(2);
    const second = loader.load(20);
    const stale = held.filter(h => h.q.filters.page_number === 2);
    expect(stale.map(h => h.q.table).sort()).toEqual(['document_page_blocks', 'document_pages']);
    expect(stale.every(h => h.q.signal.aborted)).toBe(true);
    stale.forEach(h => h.resolve(pages(h.q)));
    expect(await first).toEqual({ status: 'aborted' });
    held.filter(h => h.q.filters.page_number === 20).forEach(h => h.resolve(pages(h.q)));
    expect(await second).toEqual(ok(20));
    expect(loader.peek(2)).toBeUndefined();
  });

  it('reports an error without caching it, so the next load retries', async () => {
    let fail = true;
    const client = fakeClient(q => (fail && q.table === 'document_pages' ? { data: null, error: { message: 'x' } } : pages(q)));
    const loader = createPageLoader({ client, documentId: 'd1', extractHash: 'x1', total: 1 });
    expect(await loader.load(1)).toEqual({ status: 'error' });
    fail = false;
    expect(await loader.load(1)).toEqual(ok(1));
  });

  it('keeps a small cache', async () => {
    const client = fakeClient(pages);
    const loader = createPageLoader({ client, documentId: 'd1', extractHash: 'x1', total: 100, cacheSize: 3, prefetch: false });
    for (const n of [1, 2, 3, 4]) await loader.load(n);
    expect(loader.peek(1)).toBeUndefined();
    expect(loader.peek(4)).toEqual({ row: row(4), blocks: cleanBlocks });
  });

  it('has no page rows without an extract hash, and asks nothing', async () => {
    const client = fakeClient(pages);
    const loader = createPageLoader({ client, documentId: 'd1', extractHash: null, total: 3 });
    expect(await loader.load(1)).toEqual({ status: 'ok', row: null, blocks: [] });
    expect(client.queries).toHaveLength(0);
  });

  it('dispose aborts everything in flight', async () => {
    const held = [];
    const client = fakeClient(q => new Promise(resolve => held.push({ q, resolve })));
    const loader = createPageLoader({ client, documentId: 'd1', extractHash: 'x1', total: 3 });
    const pending = loader.load(1);
    loader.dispose();
    expect(held.length).toBeGreaterThan(0);
    expect(held.every(h => h.q.signal.aborted)).toBe(true);
    held.forEach(h => h.resolve(pages(h.q)));
    expect(await pending).toEqual({ status: 'aborted' });
  });
});

// viewer-continuous spec, section 1: every page's stored size, read once, so the continuous view
// lays out every page before drawing any.
describe('loadPageSizes', () => {
  const rows = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ page_number: from + i + 1, width_px: 720, height_px: 1018 }));

  it('reads the page sizes of the extraction in page order', async () => {
    const client = fakeClient(() => ({ data: rows(0, 11), error: null }));
    const out = await loadPageSizes(client, 'd1', 'x1');
    expect(out).toEqual({ status: 'ok', rows: rows(0, 11) });
    expect(client.queries[0]).toMatchObject({
      table: 'document_pages', columns: 'page_number, width_px, height_px', filters: { document_id: 'd1', extract_hash: 'x1' },
      order: ['page_number', { ascending: true }], range: [0, PAGE_SIZE_ROWS - 1],
    });
  });

  it('reads a long document in ranges until a short one', async () => {
    const client = fakeClient(q => ({ data: rows(q.range[0], Math.min(q.range[1], 2499)), error: null }));
    const out = await loadPageSizes(client, 'd1', 'x1');
    expect(out.rows).toHaveLength(2500);
    expect(client.queries.map(q => q.range)).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it('stops at the document\'s page count even if a server ignored the range and kept answering', async () => {
    const client = fakeClient(() => ({ data: rows(0, 999), error: null }));
    const out = await loadPageSizes(client, 'd1', 'x1', undefined, { total: 1000 });
    expect(out.rows).toHaveLength(1000);
    expect(client.queries).toHaveLength(1);
  });

  it('is an error when a read fails or throws, and empty without an extraction', async () => {
    expect(await loadPageSizes(fakeClient(() => ({ data: null, error: { message: 'x' } })), 'd1', 'x1')).toEqual({ status: 'error' });
    expect(await loadPageSizes({ from() { throw new Error('offline'); } }, 'd1', 'x1')).toEqual({ status: 'error' });
    const client = fakeClient(() => ({ data: [], error: null }));
    expect(await loadPageSizes(client, 'd1', '')).toEqual({ status: 'ok', rows: [] });
    expect(client.queries).toHaveLength(0);
  });
});

describe('searchPages', () => {
  function rpcClient(answer) {
    const calls = [];
    return {
      calls,
      rpc(fn, args) {
        const call = { fn, args, signal: null };
        calls.push(call);
        const builder = {
          abortSignal(signal) { call.signal = signal; return builder; },
          then(resolve, reject) { return Promise.resolve(answer(call)).then(resolve, reject); },
        };
        return builder;
      },
    };
  }

  it('calls search_document_pages for the extraction, with the signal, and keeps well-formed pages', async () => {
    const signal = new AbortController().signal;
    const client = rpcClient(() => ({
      data: [
        { page_number: 4, hits: 2, snippets: ['the accused was', 'an accused person'] },
        { page_number: 'x', hits: 1, snippets: [] },
        { page_number: 9, hits: 0, snippets: [] },
        { page_number: 7, hits: 1, snippets: null },
      ],
      error: null,
    }));
    const out = await searchPages(client, { documentId: 'd1', extractHash: 'x1', query: 'accused', fromPage: 4, signal });
    expect(client.calls[0]).toMatchObject({ fn: 'search_document_pages', args: { p_document_id: 'd1', p_extract_hash: 'x1', p_query: 'accused', p_from_page: 4 }, signal });
    expect(out).toEqual({ status: 'ok', pages: [{ page: 4, hits: 2, snippets: ['the accused was', 'an accused person'] }, { page: 7, hits: 1, snippets: [] }] });
  });

  it('lists the pages in page order, though the database returns them from the reader\'s page on', async () => {
    const client = rpcClient(() => ({
      data: [{ page_number: 9, hits: 1, snippets: [] }, { page_number: 12, hits: 2, snippets: [] }, { page_number: 2, hits: 1, snippets: [] }],
      error: null,
    }));
    const out = await searchPages(client, { documentId: 'd1', extractHash: 'x1', query: 'act', fromPage: 9 });
    expect(out.pages.map(p => p.page)).toEqual([2, 9, 12]);
  });

  it('answers error on a failed or thrown call, and aborted once the signal is aborted', async () => {
    expect(await searchPages(rpcClient(() => ({ data: null, error: { message: 'boom' } })), { documentId: 'd1', extractHash: 'x1', query: 'ab' })).toEqual({ status: 'error' });
    expect(await searchPages(rpcClient(() => { throw new Error('offline'); }), { documentId: 'd1', extractHash: 'x1', query: 'ab' })).toEqual({ status: 'error' });
    const abort = new AbortController();
    abort.abort();
    expect(await searchPages(rpcClient(() => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }), { documentId: 'd1', extractHash: 'x1', query: 'ab', signal: abort.signal })).toEqual({ status: 'aborted' });
  });

  it('asks nothing without an extraction', async () => {
    const client = rpcClient(() => ({ data: [], error: null }));
    expect(await searchPages(client, { documentId: 'd1', extractHash: null, query: 'ab' })).toEqual({ status: 'ok', pages: [] });
    expect(client.calls).toHaveLength(0);
  });
});

describe('loadPageTexts', () => {
  it('reads one range of pages of the extraction, in page order, with their text and offsets', async () => {
    const rows = [{ page_number: 11, text: 'a', char_from: 0, char_to: 1 }, { page_number: 12, text: 'b', char_from: 3, char_to: 4 }];
    const client = fakeClient(() => ({ data: rows, error: null }));
    const signal = new AbortController().signal;
    expect(await loadPageTexts(client, { documentId: 'd1', extractHash: 'x1', from: 11, to: 20, signal })).toEqual({ status: 'ok', rows });
    expect(client.queries[0]).toMatchObject({
      table: 'document_pages', columns: TEXT_COLUMNS, order: ['page_number', { ascending: true }], signal,
      filters: { document_id: 'd1', extract_hash: 'x1', 'page_number>=': 11, 'page_number<=': 20 },
    });
  });

  it('is an error on a failed read, aborted once aborted, and asks nothing without an extraction', async () => {
    expect(await loadPageTexts(fakeClient(() => ({ data: null, error: { message: 'x' } })), { documentId: 'd1', extractHash: 'x1', from: 1, to: 10 })).toEqual({ status: 'error' });
    const abort = new AbortController();
    abort.abort();
    expect(await loadPageTexts(fakeClient(() => { throw new Error('aborted'); }), { documentId: 'd1', extractHash: 'x1', from: 1, to: 10, signal: abort.signal })).toEqual({ status: 'aborted' });
    const none = fakeClient(() => ({ data: [], error: null }));
    expect(await loadPageTexts(none, { documentId: 'd1', extractHash: '', from: 1, to: 10 })).toEqual({ status: 'ok', rows: [] });
    expect(none.queries).toHaveLength(0);
  });
});

// F552: the reader's own PDF, read from user_files, user_file_pages and user_file_page_blocks (owner-only RLS).
describe('F552 a private file as the viewer\'s source', () => {
  const FILE = { id: 'f1', name: 'Budget note.pdf', extract_hash: 'xh', page_count: 4, size_bytes: 5000, index_status: 'indexed', upload_status: 'uploaded', deleted_at: null };

  it('loads the file as a live document with one part, and reads no library table', async () => {
    const client = fakeClient(() => ({ data: FILE, error: null }));
    const out = await loadDocument(client, 'f1', undefined, { origin: 'private' });
    expect(out).toEqual({
      status: 'ok',
      doc: { id: 'f1', title: 'Budget note.pdf', file_url: null, storage_path: 'user-files', extract_hash: 'xh', page_count: 4, indexed_at: 'indexed' },
      parts: [{ part_index: 0, page_offset: 0, page_count: 4, byte_size: 5000 }],
    });
    expect(client.queries.map(q => [q.table, q.columns, q.filters])).toEqual([['user_files', USER_FILE_COLUMNS, { id: 'f1' }]]);
  });

  it('is gone in Trash or when not found, not live (no part) until indexed, and an error when the read fails', async () => {
    expect(await loadDocument(fakeClient(() => ({ data: { ...FILE, deleted_at: '2026-12-01' }, error: null })), 'f1', undefined, { origin: 'private' })).toEqual({ status: 'gone' });
    expect(await loadDocument(fakeClient(() => ({ data: null, error: null })), 'f1', undefined, { origin: 'private' })).toEqual({ status: 'gone' });
    const indexing = await loadDocument(fakeClient(() => ({ data: { ...FILE, index_status: 'indexing' }, error: null })), 'f1', undefined, { origin: 'private' });
    expect([indexing.doc.indexed_at, indexing.doc.storage_path, indexing.parts]).toEqual([null, null, []]);
    expect(await loadDocument(fakeClient(() => ({ data: null, error: { message: 'x' } })), 'f1', undefined, { origin: 'private' })).toEqual({ status: 'error' });
  });

  it('reads a page and its blocks from the private tables by file_id', async () => {
    const client = fakeClient(q => (q.table === 'user_file_pages'
      ? { data: { page_number: 2, text: 'two', char_from: 5, char_to: 8, width_px: 1000, height_px: 2000 }, error: null }
      : { data: [{ page_number: 2, type: 'text', x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.3 }], error: null }));
    const loader = createPageLoader({ client, documentId: 'f1', extractHash: 'xh', total: 4, prefetch: false, origin: 'private' });
    const out = await loader.load(2);
    expect(out).toMatchObject({ status: 'ok', row: { text: 'two' }, blocks: [{ type: 'text', x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.3 }] });
    expect(client.queries.map(q => [q.table, q.columns, q.filters])).toEqual([
      ['user_file_pages', PAGE_COLUMNS, { file_id: 'f1', extract_hash: 'xh', page_number: 2 }],
      ['user_file_page_blocks', BLOCK_COLUMNS, { file_id: 'f1', extract_hash: 'xh', page_number: 2 }],
    ]);
  });

  it('reads page sizes and page texts from user_file_pages by file_id', async () => {
    const client = fakeClient(() => ({ data: [], error: null }));
    await loadPageSizes(client, 'f1', 'xh', undefined, { total: 4, origin: 'private' });
    await loadPageTexts(client, { documentId: 'f1', extractHash: 'xh', from: 1, to: 4, origin: 'private' });
    expect(client.queries.map(q => [q.table, q.filters.file_id, 'document_id' in q.filters])).toEqual([
      ['user_file_pages', 'f1', false], ['user_file_pages', 'f1', false],
    ]);
  });

  it('a library source still reads the library tables', async () => {
    const client = fakeClient(() => ({ data: [], error: null }));
    await loadPageTexts(client, { documentId: 'd1', extractHash: 'x', from: 1, to: 2 });
    expect(client.queries[0]).toMatchObject({ table: 'document_pages', filters: { document_id: 'd1' } });
  });
});
