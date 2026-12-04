import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { supabaseUserFileDb } from './index.ts';

// F434: the worker's checkpoint calls user_file_checkpoint, and falls back to the old pause (advance, still running)
// only when the database does not have the function yet (PostgREST PGRST202). Any other error is reported.
function fakeClient(replies: Record<string, { error: { code?: string; message: string } | null }>) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const client = {
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return Promise.resolve({ data: null, error: replies[name]?.error ?? null });
    },
  };
  // deno-lint-ignore no-explicit-any
  return { client: client as any, calls };
}

Deno.test('checkpoint calls user_file_checkpoint with the step and page count', async () => {
  const { client, calls } = fakeClient({});
  await supabaseUserFileDb(client).checkpoint!('7', 'w1', { step: 'ocr', status: 'running', page_count: 20 });
  assertEquals(calls, [{ name: 'user_file_checkpoint', args: { p_job_id: '7', p_worker_id: 'w1', p_step: 'ocr', p_page_count: 20 } }]);
});

Deno.test('checkpoint falls back to advance (running) when the function is missing', async () => {
  const { client, calls } = fakeClient({ user_file_checkpoint: { error: { code: 'PGRST202', message: 'Could not find the function' } } });
  await supabaseUserFileDb(client).checkpoint!('7', 'w1', { step: 'ocr', status: 'running', page_count: 20 });
  assertEquals(calls.map((c) => c.name), ['user_file_checkpoint', 'user_file_advance']);
  assertEquals(calls[1].args.p_status, 'running');
  assertEquals(calls[1].args.p_page_count, 20);
});

Deno.test('checkpoint reports any other error', async () => {
  const { client } = fakeClient({ user_file_checkpoint: { error: { code: '55P03', message: 'fenced_out' } } });
  await assertRejects(() => supabaseUserFileDb(client).checkpoint!('7', 'w1', { step: 'ocr', status: 'running' }), Error, 'fenced_out');
});

// F451: the adapter fits main's schema. A fake PostgREST client that records every table call and answers reads.
function tableClient(tables: Record<string, Record<string, unknown>[]>, rpcData: Record<string, unknown> = {}) {
  const calls: { op: string; table?: string; name?: string; payload?: unknown; opts?: unknown }[] = [];
  const query = (table: string) => {
    const q: Record<string, unknown> = {};
    const result = () => Promise.resolve({ data: tables[table] ?? [], error: null });
    for (const m of ['select', 'eq', 'in', 'order']) {
      q[m] = (...args: unknown[]) => { calls.push({ op: m, table, payload: args }); return q; };
    }
    q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => result().then(res, rej);
    q.insert = (payload: unknown) => { calls.push({ op: 'insert', table, payload }); return Promise.resolve({ error: null }); };
    q.upsert = (payload: unknown, opts: unknown) => { calls.push({ op: 'upsert', table, payload, opts }); return Promise.resolve({ error: null }); };
    q.delete = () => { calls.push({ op: 'delete', table }); return { eq: () => Promise.resolve({ error: null }) }; };
    return q;
  };
  const client = {
    from: (table: string) => query(table),
    rpc: (name: string, payload: Record<string, unknown>) => {
      calls.push({ op: 'rpc', name, payload });
      return Promise.resolve({ data: rpcData[name] ?? null, error: null });
    },
  };
  // deno-lint-ignore no-explicit-any
  return { client: client as any, calls };
}

Deno.test('claim adds the file name, path, type, hash and size from user_files, and no page count', async () => {
  const job = { id: 5, file_id: 'f1', user_id: 'u1', status: 'running', step: 'ocr', claimed_by: 'w1', page_count: 7 };
  const file = { id: 'f1', name: 'Report.PDF', storage_path: 'u1/f1/Report.PDF', mime_type: 'application/pdf',
    sha256: 'a'.repeat(64), size_bytes: 3558 };
  const { client, calls } = tableClient({ user_files: [file] }, { user_file_claim: [job] });
  const [got] = await supabaseUserFileDb(client).claim('w1', 1, 300);
  assertEquals(got.file_name, 'Report.PDF');
  assertEquals(got.storage_path, 'u1/f1/Report.PDF');
  assertEquals(got.file_sha256, 'a'.repeat(64));
  assertEquals(got.file_size_bytes, 3558);
  assertEquals(got.page_count, null);
  assertEquals((got as unknown as Record<string, unknown>).mime_type, 'application/pdf');
  assertEquals(calls.find((c) => c.op === 'in')?.payload, ['id', ['f1']]);
});

Deno.test('claim with no job reads no file', async () => {
  const { client, calls } = tableClient({}, { user_file_claim: [] });
  assertEquals(await supabaseUserFileDb(client).claim('w1', 1, 300), []);
  assertEquals(calls.filter((c) => c.op !== 'rpc'), []);
});

Deno.test('commitChunks sends only the columns user_file_chunks has', async () => {
  const { client, calls } = tableClient({});
  await supabaseUserFileDb(client).commitChunks('u1', 'f1', [{
    chunk_hash: 'c'.repeat(64), chunk_index: 0, page_number: null, char_from: 0, char_to: 9, content: 'some text',
    token_count: 3, text_hash: 't'.repeat(64), extract_hash: 'e', embedding: [0.1], metadata: { a: 1 }, block_ids: [], image_ids: [],
  }]);
  const [row] = calls.find((c) => c.op === 'insert')!.payload as Record<string, unknown>[];
  assertEquals(Object.keys(row).sort(),
    ['chunk_hash', 'chunk_index', 'content', 'embedding', 'file_id', 'page_end', 'page_start', 'text_hash', 'token_count', 'user_id']);
  assertEquals([row.page_start, row.page_end], [1, 1]);
});

// F552: a PDF page chunk also sends its page columns; the other rows are unchanged (the test above).
Deno.test('F552 commitChunks sends a page chunk\'s source_kind, span, extract_hash and block_ids', async () => {
  const { client, calls } = tableClient({});
  await supabaseUserFileDb(client).commitChunks('u1', 'f1', [{
    chunk_hash: 'c'.repeat(64), chunk_index: 0, page_number: 3, char_from: 40, char_to: 49, content: 'some text',
    token_count: 3, text_hash: 't'.repeat(64), extract_hash: 'e'.repeat(64), embedding: [0.1], metadata: { a: 1 },
    block_ids: ['b1'], image_ids: [], source_kind: 'pdf_page',
  }]);
  const [row] = calls.find((c) => c.op === 'insert')!.payload as Record<string, unknown>[];
  assertEquals([row.page_start, row.page_end, row.source_kind, row.char_from, row.char_to, row.extract_hash, row.block_ids],
    [3, 3, 'pdf_page', 40, 49, 'e'.repeat(64), ['b1']]);
  assertEquals('metadata' in row || 'image_ids' in row || 'page_number' in row, false);
});

Deno.test('F552 replacePages deletes the file\'s blocks and pages, then inserts pages and blocks in slices', async () => {
  const { client, calls } = tableClient({});
  const page = (n: number) => ({ user_id: 'u1', file_id: 'f1', extract_hash: 'e', page_number: n, text: 't', char_from: 0, char_to: 1,
    header: null, footer: null, header_in_text: false, footer_in_text: false, width_px: null, height_px: null, dpi: null });
  const block = (n: number) => ({ id: `b${n}`, user_id: 'u1', file_id: 'f1', extract_hash: 'e', page_number: 1, block_index: n, type: 'text',
    x0: null, y0: null, x1: null, y1: null, char_from: null, char_to: null, content: null });
  await supabaseUserFileDb(client).replacePages!('f1', Array.from({ length: 501 }, (_, i) => page(i + 1)), [block(0)]);
  assertEquals(calls.filter((c) => c.op === 'delete' || c.op === 'insert').map((c) => `${c.op} ${c.table}`), [
    'delete user_file_page_blocks', 'delete user_file_pages',
    'insert user_file_pages', 'insert user_file_pages', 'insert user_file_page_blocks',
  ]);
  const inserts = calls.filter((c) => c.op === 'insert' && c.table === 'user_file_pages').map((c) => (c.payload as unknown[]).length);
  assertEquals(inserts, [500, 1]);
});

Deno.test('settleCredits always sends p_actual_cost_paise, which the function requires', async () => {
  const { client, calls } = tableClient({});
  const db = supabaseUserFileDb(client);
  await db.settleCredits({ p_job_id: '5', p_final_status: 'completed', p_ocr_pages: 3, p_actual_cost_usd: 0.012 });
  await db.settleCredits({ p_job_id: '6', p_final_status: 'failed', p_actual_cost_paise: 40 });
  const sent = calls.filter((c) => c.name === 'user_file_settle_credits').map((c) => (c.payload as Record<string, unknown>).p_actual_cost_paise);
  assertEquals(sent, [0, 40]);
});

Deno.test('OCR pages are read back in order and only new pages are saved', async () => {
  const stored = [{ page_number: 1, raw: { page_number: 1, text: 'one', header: null, footer: null, width_px: null, height_px: null } }];
  const { client, calls } = tableClient({ user_file_ocr_pages: stored });
  const db = supabaseUserFileDb(client);
  const pages = await db.getOcrPages!('f1');
  assertEquals(pages.map((p) => p.text), ['one']);
  const two = { page_number: 2, text: 'two', header: null, footer: null, width_px: null, height_px: null };
  await db.saveOcrPages!('f1', [...pages, two]);
  await db.saveOcrPages!('f1', [...pages, two]);
  const upserts = calls.filter((c) => c.op === 'upsert');
  assertEquals(upserts.length, 1);
  assertEquals((upserts[0].payload as Record<string, unknown>[]).map((r) => r.page_number), [2]);
  assertEquals(upserts[0].opts, { onConflict: 'file_id,page_number' });
});

// F553
Deno.test('F553 OCR pages carry billed from billed_at, and billed is never saved in a page record', async () => {
  const blank = { header: null, footer: null, width_px: null, height_px: null };
  const stored = [
    { page_number: 1, raw: { page_number: 1, text: 'one', ...blank }, billed_at: '2026-12-01T00:00:00Z' },
    { page_number: 2, raw: { page_number: 2, text: 'two', ...blank, billed: true }, billed_at: null },
  ];
  const { client, calls } = tableClient({ user_file_ocr_pages: stored });
  const db = supabaseUserFileDb(client);
  const pages = await db.getOcrPages!('f1');
  assertEquals(pages.map((p) => p.billed === true), [true, false]);
  assertEquals((calls.find((c) => c.op === 'select' && c.table === 'user_file_ocr_pages')?.payload as string[])[0],
    'page_number,raw,billed_at');
  await db.saveOcrPages!('f1', [...pages, { page_number: 3, text: 'three', ...blank, billed: true }]);
  const saved = (calls.find((c) => c.op === 'upsert')?.payload as { raw: Record<string, unknown> }[]);
  assertEquals(saved.map((r) => 'billed' in r.raw), [false]);
});

// F452
Deno.test('reservePages calls user_file_reserve_pages, and carries on when the function is missing', async () => {
  const { client, calls } = tableClient({}, { user_file_reserve_pages: { ok: true, credits_hold: 4800 } });
  assertEquals((await supabaseUserFileDb(client).reservePages!('9', 'w1', 120)).ok, true);
  assertEquals(calls[0], { op: 'rpc', name: 'user_file_reserve_pages', payload: { p_job_id: '9', p_worker_id: 'w1', p_pages: 120 } });
  const { client: old } = fakeClient({ user_file_reserve_pages: { error: { code: 'PGRST202', message: 'missing' } } });
  assertEquals(await supabaseUserFileDb(old).reservePages!('9', 'w1', 120), { ok: true, skipped: true });
});

Deno.test('claim passes the job\'s counted pages (total_pages) as its page count', async () => {
  const job = { id: 5, file_id: 'f1', user_id: 'u1', status: 'running', step: 'ocr', claimed_by: 'w1', total_pages: 120 };
  const file = { id: 'f1', name: 'a.pdf', storage_path: 'u1/f1/a.pdf', mime_type: 'application/pdf', sha256: 'a'.repeat(64), size_bytes: 9 };
  const { client } = tableClient({ user_files: [file] }, { user_file_claim: [job] });
  assertEquals((await supabaseUserFileDb(client).claim('w1', 1, 300))[0].page_count, 120);
});
