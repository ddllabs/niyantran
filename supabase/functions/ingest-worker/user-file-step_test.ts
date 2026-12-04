// Unit tests for executeUserFileJob in user-file-step.ts (Feature F341).
// Tests clean step progression, budget-aware execution checkpointing, and error handling.

import { assert, assertEquals, assertExists } from 'jsr:@std/assert@1';
import {
  clearInMemoryOcrPages,
  executeUserFileJob,
  toOcrCheckpoint,
  type UserFileStepDeps,
} from './user-file-step.ts';
import {
  type UserFileAdvancePatch,
  type UserFileBlockRow,
  type UserFileChunkCommitRow,
  type UserFileClaimedJob,
  type UserFileIndexStatus,
  type UserFileIngestDb,
  type UserFileOcrPageCheckpoint,
  type UserFilePageRow,
  type UserFileSettleCreditsParams,
  type UserFileSettleCreditsResult,
} from '../_shared/userFiles.types.ts';
import { EmbeddingError, type EmbedResult } from '../_shared/embed.ts';
import { IngestError, type MistralOcrPage, type OcrCallResult, type OcrRequest } from './types.ts';
import { ocrCostUsd } from './mistral.ts';

const USER_ID = '11111111-1111-4111-a111-111111111111';
const FILE_ID = '22222222-2222-4222-a222-222222222222';
const JOB_ID = '101';
const CLAIM_TOKEN = 'token-f341-test';

function makeJob(overrides: Partial<UserFileClaimedJob> = {}): UserFileClaimedJob {
  return {
    id: JOB_ID,
    file_id: FILE_ID,
    user_id: USER_ID,
    status: 'running',
    step: 'ocr',
    attempt_count: 1,
    max_attempts: 3,
    claim_token: CLAIM_TOKEN,
    lease_until: null,
    error_code: null,
    error_message: null,
    credits_hold: 100,
    credits_settled: 0,
    created_at: '2026-11-15T00:00:00Z',
    started_at: '2026-11-15T00:00:01Z',
    finished_at: null,
    storage_path: `${USER_ID}/${FILE_ID}/sample_brief.pdf`,
    file_name: 'sample_brief.pdf',
    file_sha256: 'a'.repeat(64),
    file_size_bytes: 125000,
    page_count: null,
    ...overrides,
  };
}

interface FakeDbState {
  advances: Array<{ jobId: string; claimToken: string; patch: UserFileAdvancePatch }>;
  commits: Array<{ userId: string; fileId: string; chunks: UserFileChunkCommitRow[] }>;
  settlements: UserFileSettleCreditsParams[];
  fileStatuses: Array<{ fileId: string; status: UserFileIndexStatus; error?: string | null }>;
  ocrCheckpoints: Map<string, UserFileOcrPageCheckpoint[]>;
}

function createFakeDb(): { db: UserFileIngestDb; state: FakeDbState } {
  const state: FakeDbState = {
    advances: [],
    commits: [],
    settlements: [],
    fileStatuses: [],
    ocrCheckpoints: new Map(),
  };

  const db: UserFileIngestDb = {
    claim: () => Promise.resolve([]),
    advance: (jobId, claimToken, patch) => {
      state.advances.push({ jobId, claimToken, patch });
      return Promise.resolve();
    },
    commitChunks: (userId, fileId, chunks) => {
      state.commits.push({ userId, fileId, chunks });
      return Promise.resolve({ inserted: chunks.length, deleted: 0 });
    },
    settleCredits: (params: UserFileSettleCreditsParams): Promise<UserFileSettleCreditsResult> => {
      state.settlements.push(params);
      return Promise.resolve({
        success: true,
        credits_settled: params.p_actual_cost_paise ?? Math.round((params.p_actual_cost_usd ?? 0) * 9500),
        credits_refunded: 0,
        ledger_entry_id: 'ledger-mock-1',
      });
    },
    recordCallLog: () => Promise.resolve(),
    getOcrPages: (fileId: string) => Promise.resolve(state.ocrCheckpoints.get(fileId) ?? []),
    saveOcrPages: (fileId: string, pages: UserFileOcrPageCheckpoint[]) => {
      state.ocrCheckpoints.set(fileId, [...pages]);
      return Promise.resolve();
    },
    updateFileIndexStatus: (fileId, status, error) => {
      state.fileStatuses.push({ fileId, status, error });
      return Promise.resolve();
    },
  };

  return { db, state };
}

function fakeStorage(shouldFail = false) {
  return {
    signedUrl: (path: string, _expires: number) => {
      if (shouldFail) return Promise.reject(new Error('Storage service unavailable'));
      return Promise.resolve(`https://mock.storage/user-files/${path}?token=signed-token`);
    },
  };
}

function fakeOcrGenerator(totalPages: number) {
  return (req: OcrRequest): Promise<OcrCallResult> => {
    const pageIndex = req.pages[0];
    if (pageIndex >= totalPages) {
      // Simulate out-of-bounds error
      throw new IngestError('page_out_of_bounds', `Page index ${pageIndex} is out of bounds`, true, 400);
    }
    const page: MistralOcrPage = {
      index: pageIndex,
      markdown: `# Section ${pageIndex + 1}\n\nThis is the content for page ${pageIndex + 1} of the document.\nIt contains verifiable text for chunking and embedding.`,
      header: `Header Page ${pageIndex + 1}`,
      footer: `Footer Page ${pageIndex + 1}`,
      dimensions: { width: 800, height: 1100, dpi: 300 },
      blocks: [],
      tables: [],
      images: [],
    };
    return Promise.resolve({
      pages: [page],
      model: 'mistral-ocr-4-1',
      pagesProcessed: 1,
      docSizeBytes: 50000,
      bytes: 1200,
      latencyMs: 150,
    });
  };
}

function fakeEmbed(vectorsWidth = 1536) {
  return (texts: string[]): Promise<EmbedResult> => {
    const vectors = texts.map((_, i) => Array.from({ length: vectorsWidth }, (_, j) => (i + 1) * 0.001 + j * 0.0001));
    const promptTokens = texts.reduce((acc, t) => acc + Math.ceil(t.length / 4), 0);
    const costUsd = promptTokens * 0.00000002;
    return Promise.resolve({
      vectors,
      model: 'openai/text-embedding-3-small',
      promptTokens,
      costUsd,
      requests: 1,
    });
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

Deno.test('executeUserFileJob: clean step progression (OCR -> Chunks -> Embeddings -> Commit -> Settle)', async () => {
  clearInMemoryOcrPages();
  const { db, state } = createFakeDb();
  const job = makeJob({ page_count: 2 });
  const deps: UserFileStepDeps = {
    db,
    storage: fakeStorage(),
    ocr: fakeOcrGenerator(2),
    embed: fakeEmbed(1536),
    now: () => 1_000,
    budgetMs: 100_000,
  };

  const outcome = await executeUserFileJob(job, deps);

  assertEquals(outcome.status, 'completed');
  assertEquals(outcome.pagesProcessed, 2);
  assertExists(outcome.chunksCommitted);
  assert(outcome.chunksCommitted! > 0);
  assert(outcome.costUsd! > 0);

  // Verify advance patch
  assertEquals(outcome.patch.status, 'completed');
  assertEquals(outcome.patch.step, 'commit');
  assertEquals(outcome.patch.page_count, 2);
  assertExists(outcome.patch.extract_hash);
  assertExists(outcome.patch.credits_settled);

  // Verify DB commits
  assertEquals(state.commits.length, 1);
  assertEquals(state.commits[0].userId, USER_ID);
  assertEquals(state.commits[0].fileId, FILE_ID);
  const chunks = state.commits[0].chunks;
  assertEquals(chunks.length, outcome.chunksCommitted);

  for (const chunk of chunks) {
    assertEquals(chunk.embedding.length, 1536);
    assertEquals(chunk.text_hash.length, 64);
    assertEquals(chunk.chunk_hash.length, 64);
    assert(chunk.page_number !== null && chunk.page_number >= 1);
    assertEquals(chunk.metadata.source, 'user_file');
    assertEquals(chunk.metadata.file_name, 'sample_brief.pdf');
  }

  // Verify credits settlement
  assertEquals(state.settlements.length, 1);
  assertEquals(state.settlements[0].p_job_id, JOB_ID);
  assertEquals(state.settlements[0].p_final_status, 'completed');
  assertEquals(state.settlements[0].p_ocr_pages, 2);
  assert(state.settlements[0].p_embed_tokens! > 0);
  assert(state.settlements[0].p_actual_cost_usd! > 0);

  // Verify index_status updated to 'indexed'
  const indexedStatus = state.fileStatuses.find((s) => s.status === 'indexed');
  assertExists(indexedStatus);
  assertEquals(indexedStatus!.fileId, FILE_ID);
});

Deno.test('executeUserFileJob: budget-aware execution checkpointing pauses and saves state', async () => {
  clearInMemoryOcrPages();
  const { db, state } = createFakeDb();
  const job = makeJob({ page_count: 3 });

  // Clock simulates elapsed time exceeding budget before page 1
  let currentTime = 1_000;
  let ocrCalls = 0;
  const deps: UserFileStepDeps = {
    db,
    storage: fakeStorage(),
    ocr: (req) => {
      ocrCalls++;
      currentTime += 60; // Advance time by 60ms
      return fakeOcrGenerator(3)(req);
    },
    embed: fakeEmbed(1536),
    now: () => currentTime,
    budgetMs: 100, // Budget is 100ms
    reserveMs: 50, // Reserve is 50ms
  };

  const outcome = await executeUserFileJob(job, deps);

  // Job should checkpoint after 1 page because remaining time (40ms) < reserveMs (50ms)
  assertEquals(outcome.status, 'checkpointed');
  assertEquals(outcome.pagesProcessed, 1);
  assertEquals(ocrCalls, 1);
  assertEquals(outcome.patch.status, 'running');
  assertEquals(outcome.patch.step, 'ocr');
  assertEquals(outcome.patch.page_count, 1);

  // Verify checkpoint was persisted
  const savedPages = state.ocrCheckpoints.get(FILE_ID);
  assertExists(savedPages);
  assertEquals(savedPages!.length, 1);
  assertEquals(savedPages![0].page_number, 1);

  // Verify no chunks committed or credits settled yet
  assertEquals(state.commits.length, 0);
  assertEquals(state.settlements.length, 0);

  // Verify advance was called with checkpoint patch
  const lastAdvance = state.advances[state.advances.length - 1];
  assertEquals(lastAdvance.patch.status, 'running');
  assertEquals(lastAdvance.patch.step, 'ocr');
  assertEquals(lastAdvance.patch.page_count, 1);
});

Deno.test('executeUserFileJob: resumes from checkpointed OCR pages and completes successfully', async () => {
  const { db, state } = createFakeDb();
  const job = makeJob({ page_count: 3 });

  // Pre-populate page 1 in checkpoint store
  state.ocrCheckpoints.set(FILE_ID, [
    {
      page_number: 1,
      text: '# Section 1\n\nPre-checkpointed text from previous invocation.',
      header: 'Header 1',
      footer: 'Footer 1',
      width_px: 800,
      height_px: 1100,
    },
  ]);

  let ocrCalls = 0;
  const requestedPageIndexes: number[] = [];
  const deps: UserFileStepDeps = {
    db,
    storage: fakeStorage(),
    ocr: (req) => {
      ocrCalls++;
      requestedPageIndexes.push(req.pages[0]);
      return fakeOcrGenerator(3)(req);
    },
    embed: fakeEmbed(1536),
    now: () => 1_000,
    budgetMs: 100_000,
  };

  const outcome = await executeUserFileJob(job, deps);

  assertEquals(outcome.status, 'completed');
  assertEquals(outcome.pagesProcessed, 3);

  // Must NOT re-OCR page index 0; only pages 1 and 2
  assertEquals(ocrCalls, 2);
  assertEquals(requestedPageIndexes, [1, 2]);

  // All 3 pages must be in the final checkpoint store
  assertEquals(state.ocrCheckpoints.get(FILE_ID)!.length, 3);
  assertEquals(state.commits.length, 1);
  assertEquals(state.settlements.length, 1);
});

Deno.test('executeUserFileJob: error handling when OCR fails advances job to failed', async () => {
  clearInMemoryOcrPages();
  const { db, state } = createFakeDb();
  const job = makeJob({ page_count: 2 });

  const deps: UserFileStepDeps = {
    db,
    storage: fakeStorage(),
    ocr: () => {
      throw new IngestError('mistral_unavailable', 'Mistral OCR HTTP 500: Internal Server Error', false, 500);
    },
    embed: fakeEmbed(1536),
    now: () => 1_000,
  };

  const outcome = await executeUserFileJob(job, deps);

  assertEquals(outcome.status, 'failed');
  assertExists(outcome.error);
  assert(outcome.error!.includes('Mistral OCR HTTP 500'));
  assertEquals(outcome.patch.status, 'failed');
  assertEquals(outcome.patch.step, 'ocr');
  assertEquals(outcome.patch.error_code, 'mistral_unavailable');

  // Verify advance was called with status 'failed'
  const advance = state.advances.find((a) => a.patch.status === 'failed');
  assertExists(advance);

  // Verify index_status updated to 'indexing_failed'
  const failedStatus = state.fileStatuses.find((s) => s.status === 'indexing_failed');
  assertExists(failedStatus);
  assertEquals(failedStatus!.fileId, FILE_ID);

  // Zero chunks committed
  assertEquals(state.commits.length, 0);
});

Deno.test('executeUserFileJob: partial OCR failure settles credits for completed pages', async () => {
  clearInMemoryOcrPages();
  const { db, state } = createFakeDb();
  const job = makeJob({ page_count: 2 });

  let callCount = 0;
  const deps: UserFileStepDeps = {
    db,
    storage: fakeStorage(),
    ocr: (req) => {
      callCount++;
      if (callCount === 1) {
        return fakeOcrGenerator(2)(req); // Page 0 succeeds
      }
      throw new IngestError('mistral_rate_limited', 'Mistral OCR HTTP 429: Too Many Requests', false, 429);
    },
    embed: fakeEmbed(1536),
    now: () => 1_000,
  };

  const outcome = await executeUserFileJob(job, deps);

  assertEquals(outcome.status, 'failed');
  assertEquals(outcome.pagesProcessed, 1);
  assert(outcome.costUsd! > 0);

  // Verified settled credits for the 1 successful page
  assertEquals(state.settlements.length, 1);
  assertEquals(state.settlements[0].p_final_status, 'failed');
  assertEquals(state.settlements[0].p_ocr_pages, 1);
  assert(state.settlements[0].p_actual_cost_usd! > 0);

  // File status set to indexing_failed
  const failedStatus = state.fileStatuses.find((s) => s.status === 'indexing_failed');
  assertExists(failedStatus);
});

Deno.test('executeUserFileJob: error handling when Embedding fails advances to failed and settles OCR credits', async () => {
  clearInMemoryOcrPages();
  const { db, state } = createFakeDb();
  const job = makeJob({ page_count: 2 });

  const deps: UserFileStepDeps = {
    db,
    storage: fakeStorage(),
    ocr: fakeOcrGenerator(2),
    embed: () => {
      throw new EmbeddingError('OpenRouter rate limit 429', { costUsd: 0, promptTokens: 0 }, 429);
    },
    now: () => 1_000,
  };

  const outcome = await executeUserFileJob(job, deps);

  assertEquals(outcome.status, 'failed');
  assertExists(outcome.error);
  assert(outcome.error!.includes('OpenRouter rate limit'));
  assertEquals(outcome.patch.status, 'failed');
  assertEquals(outcome.patch.step, 'embed');
  assertEquals(outcome.patch.error_code, 'embed_failed');

  // Verify advance called with failed status
  const advance = state.advances.find((a) => a.patch.status === 'failed');
  assertExists(advance);
  assertEquals(advance!.patch.step, 'embed');

  // Verify credits settled for OCR work done
  assertEquals(state.settlements.length, 1);
  assertEquals(state.settlements[0].p_final_status, 'failed');
  assertEquals(state.settlements[0].p_ocr_pages, 2);
  assert(state.settlements[0].p_actual_cost_usd! > 0);

  // Verify index_status is indexing_failed
  const failedStatus = state.fileStatuses.find((s) => s.status === 'indexing_failed');
  assertExists(failedStatus);

  // No chunks committed
  assertEquals(state.commits.length, 0);
});

Deno.test('executeUserFileJob: handles storage failure cleanly', async () => {
  clearInMemoryOcrPages();
  const { db, state } = createFakeDb();
  const job = makeJob();

  const deps: UserFileStepDeps = {
    db,
    storage: fakeStorage(true), // Storage fails
    ocr: fakeOcrGenerator(1),
    embed: fakeEmbed(1536),
  };

  const outcome = await executeUserFileJob(job, deps);

  assertEquals(outcome.status, 'failed');
  assertEquals(outcome.patch.error_code, 'storage_unavailable');
  assertEquals(state.commits.length, 0);
  const failedStatus = state.fileStatuses.find((s) => s.status === 'indexing_failed');
  assertExists(failedStatus);
});

// F434: a slice that runs out of time pauses through user_file_checkpoint when the database has it, so the next slice
// starts at once and is not counted as an attempt.
Deno.test('executeUserFileJob: a slice pause uses checkpoint, not advance, when the database offers it', async () => {
  clearInMemoryOcrPages();
  const { db, state } = createFakeDb();
  const checkpoints: { jobId: string; claimToken: string; patch: unknown }[] = [];
  db.checkpoint = (jobId, claimToken, patch) => {
    checkpoints.push({ jobId, claimToken, patch });
    return Promise.resolve();
  };
  let currentTime = 1_000;
  const outcome = await executeUserFileJob(makeJob({ page_count: 3 }), {
    db,
    storage: fakeStorage(),
    ocr: (req) => {
      currentTime += 60;
      return fakeOcrGenerator(3)(req);
    },
    embed: fakeEmbed(1536),
    now: () => currentTime,
    budgetMs: 100,
    reserveMs: 50,
  });
  assertEquals(outcome.status, 'checkpointed');
  assertEquals(checkpoints.length, 1);
  assertEquals((checkpoints[0].patch as { step: string; page_count: number }).step, 'ocr');
  assertEquals((checkpoints[0].patch as { step: string; page_count: number }).page_count, 1);
  assertEquals(state.advances.filter((a) => (a.patch as { status?: string }).status === 'running').length, 0);
});

// F452: a PDF's pages are counted and the hold raised to them before the first OCR call.
Deno.test('executeUserFileJob: counts a PDF\'s pages and reserves them before OCR, then reads exactly that many', async () => {
  clearInMemoryOcrPages();
  const { db, state } = createFakeDb();
  const reserved: Array<{ jobId: string; workerId: string; pages: number }> = [];
  let ocrCalls = 0;
  db.reservePages = (jobId, workerId, pages) => {
    reserved.push({ jobId, workerId, pages });
    assertEquals(ocrCalls, 0); // before any page is paid for
    return Promise.resolve({ ok: true });
  };
  const deps: UserFileStepDeps = {
    db,
    storage: fakeStorage(),
    countPdfPages: () => Promise.resolve(2),
    ocr: (req) => { ocrCalls++; return fakeOcrGenerator(2)(req); },
    embed: fakeEmbed(1536),
    now: () => 1_000,
    budgetMs: 100_000,
  };
  const outcome = await executeUserFileJob(makeJob(), deps);
  assertEquals(reserved, [{ jobId: JOB_ID, workerId: CLAIM_TOKEN, pages: 2 }]);
  assertEquals(outcome.status, 'completed');
  assertEquals(outcome.pagesProcessed, 2);
  assertEquals(ocrCalls, 2); // no call past the last page
  assertEquals(state.settlements.length, 1);
});

Deno.test('executeUserFileJob: when the balance cannot cover the pages, nothing is read and nothing is settled', async () => {
  clearInMemoryOcrPages();
  const { db, state } = createFakeDb();
  db.reservePages = () => Promise.resolve({ ok: false, credits_needed: 4800 });
  let ocrCalls = 0;
  const deps: UserFileStepDeps = {
    db,
    storage: fakeStorage(),
    countPdfPages: () => Promise.resolve(120),
    ocr: (req) => { ocrCalls++; return fakeOcrGenerator(120)(req); },
    embed: fakeEmbed(1536),
    now: () => 1_000,
    budgetMs: 100_000,
  };
  const outcome = await executeUserFileJob(makeJob(), deps);
  assertEquals(outcome.status, 'failed');
  assert(outcome.error!.startsWith('credits_exhausted'));
  assertEquals(ocrCalls, 0);
  assertEquals(state.settlements.length, 0); // the database already failed the job and released its hold
  assertEquals(state.advances.length, 0);
});

Deno.test('executeUserFileJob: a resumed job or a known page count is not counted again', async () => {
  clearInMemoryOcrPages();
  const { db } = createFakeDb();
  let counted = 0;
  db.reservePages = () => Promise.resolve({ ok: true });
  const deps: UserFileStepDeps = {
    db,
    storage: fakeStorage(),
    countPdfPages: () => { counted++; return Promise.resolve(2); },
    ocr: fakeOcrGenerator(2),
    embed: fakeEmbed(1536),
    now: () => 1_000,
    budgetMs: 100_000,
  };
  await executeUserFileJob(makeJob({ page_count: 2 }), deps);
  assertEquals(counted, 0);
});

// ─── F552: a private PDF is indexed as the library indexes one ───────────────

function blockOcr(): (req: OcrRequest) => Promise<OcrCallResult> {
  const pages: MistralOcrPage[] = [
    {
      index: 0,
      markdown: '# Budget note\n\nThe fiscal deficit is 4.4 per cent of GDP in the revised estimate.\n\n[tbl-0.md](tbl-0.md)',
      header: null,
      footer: null,
      dimensions: { width: 1000, height: 2000, dpi: 200 },
      blocks: [
        { type: 'title', content: 'Budget note', top_left_x: 100, top_left_y: 100, bottom_right_x: 900, bottom_right_y: 200 },
        {
          type: 'text', content: 'The fiscal deficit is 4.4 per cent of GDP in the revised estimate.',
          top_left_x: 100, top_left_y: 300, bottom_right_x: 900, bottom_right_y: 400,
        },
      ],
      tables: [{ id: 'tbl-0.md', content: '| Year | Deficit |\n|---|---|\n| 2026 | 4.4 |', format: 'markdown' }],
      images: [{ id: 'img-0.jpeg', image_base64: 'data:image/jpeg;base64,AAAA', top_left_x: 1, top_left_y: 2, bottom_right_x: 3, bottom_right_y: 4 }],
    },
    {
      index: 1,
      markdown: 'Capital expenditure rises to 11.2 lakh crore.',
      header: null,
      footer: null,
      dimensions: { width: 1000, height: 2000, dpi: 200 },
      blocks: [{ type: 'text', content: 'Capital expenditure rises to 11.2 lakh crore.', top_left_x: 100, top_left_y: 500, bottom_right_x: 900, bottom_right_y: 600 }],
      tables: [],
      images: [],
    },
  ];
  return (req) => {
    const i = req.pages[0];
    if (i >= pages.length) throw new IngestError('page_out_of_bounds', `Page index ${i} is out of bounds`, true, 400);
    return Promise.resolve({ pages: [pages[i]], model: 'mistral-ocr-4-1', pagesProcessed: 1, docSizeBytes: 1, bytes: 1, latencyMs: 1 });
  };
}

function withPages(db: UserFileIngestDb) {
  const written: Array<{ fileId: string; pages: UserFilePageRow[]; blocks: UserFileBlockRow[] }> = [];
  const order: string[] = [];
  const commit = db.commitChunks;
  db.commitChunks = (u, f, c) => { order.push('chunks'); return commit(u, f, c); };
  db.replacePages = (fileId, pages, blocks) => {
    order.push('pages');
    written.push({ fileId, pages, blocks });
    return Promise.resolve();
  };
  return { written, order };
}

Deno.test('F552 toOcrCheckpoint keeps blocks, tables and image ids with their boxes, and no image bytes', () => {
  const cp = toOcrCheckpoint({
    index: 0, markdown: 'x', blocks: [{ type: 'text', content: 'x', top_left_x: 1, top_left_y: 2, bottom_right_x: 3, bottom_right_y: 4 }],
    tables: [{ id: 'tbl-0.md', content: '|a|', format: 'markdown' }],
    images: [{ id: 'img-0.jpeg', image_base64: 'AAAA', top_left_x: 5, top_left_y: 6, bottom_right_x: 7, bottom_right_y: 8 }],
  }, 1);
  assertEquals(cp.blocks, [{ type: 'text', content: 'x', top_left_x: 1, top_left_y: 2, bottom_right_x: 3, bottom_right_y: 4 }]);
  assertEquals(cp.tables, [{ id: 'tbl-0.md', content: '|a|', format: 'markdown' }]);
  assertEquals(cp.images, [{ id: 'img-0.jpeg', top_left_x: 5, top_left_y: 6, bottom_right_x: 7, bottom_right_y: 8 }]);
  assert(!JSON.stringify(cp).includes('AAAA'));
  // A page with none of them stays as small as before.
  assertEquals(Object.keys(toOcrCheckpoint({ index: 0, markdown: 'y' }, 1)).sort(),
    ['footer', 'header', 'height_px', 'page_number', 'text', 'width_px']);
});

Deno.test('F552 a private PDF: page chunks with spans and blocks, pages and blocks written before the chunks', async () => {
  clearInMemoryOcrPages();
  const { db, state } = createFakeDb();
  const { written, order } = withPages(db);
  const outcome = await executeUserFileJob(makeJob({ page_count: 2 }), {
    db, storage: fakeStorage(), ocr: blockOcr(), embed: fakeEmbed(1536), now: () => 1_000, budgetMs: 100_000,
  });
  assertEquals(outcome.status, 'completed');
  assertEquals(order, ['pages', 'chunks']);

  const [{ fileId, pages, blocks }] = written;
  assertEquals(fileId, FILE_ID);
  assertEquals(pages.map((p) => [p.page_number, p.user_id, p.file_id, p.extract_hash]),
    [[1, USER_ID, FILE_ID, outcome.patch.extract_hash], [2, USER_ID, FILE_ID, outcome.patch.extract_hash]]);
  // The table is inlined into the page text, not left as a placeholder.
  assert(pages[0].text.includes('| 2026 | 4.4 |'));
  assert(!pages[0].text.includes('[tbl-0.md]'));
  assertEquals(blocks.length, 3);
  const deficit = blocks.find((b) => b.content?.startsWith('The fiscal deficit'))!;
  assertEquals([deficit.x0, deficit.y0, deficit.x1, deficit.y1], [0.1, 0.15, 0.9, 0.2]);
  assertEquals(pages[0].text.slice(deficit.char_from!, deficit.char_to!), 'The fiscal deficit is 4.4 per cent of GDP in the revised estimate.');

  const chunks = state.commits[0].chunks;
  const ocrText = pages.map((p) => p.text).join('\n\n');
  const blockIds = new Set(blocks.map((b) => b.id));
  for (const c of chunks) {
    assertEquals(c.source_kind, 'pdf_page');
    assertEquals(c.extract_hash, outcome.patch.extract_hash);
    const page = pages.find((p) => p.page_number === c.page_number)!;
    // The span is global and inside its own page.
    assert(page.char_from <= c.char_from && c.char_to <= page.char_to, `chunk ${c.chunk_index} leaves page ${c.page_number}`);
    assertEquals(c.content, ocrText.slice(c.char_from, c.char_to));
    for (const id of c.block_ids) assert(blockIds.has(id));
  }
  assert(chunks.some((c) => c.page_number === 2 && c.block_ids.length === 1));
  assert(chunks.find((c) => c.page_number === 1)!.block_ids.includes(deficit.id));
});

Deno.test('F552 pages checkpointed before F552 (no blocks) still index as page chunks, with no block links', async () => {
  clearInMemoryOcrPages();
  const { db, state } = createFakeDb();
  const { written } = withPages(db);
  state.ocrCheckpoints.set(FILE_ID, [
    { page_number: 1, text: 'First page text about the deficit.', header: null, footer: null, width_px: 1000, height_px: 2000 },
    { page_number: 2, text: 'Second page text about capital expenditure.', header: null, footer: null, width_px: 1000, height_px: 2000 },
  ]);
  const outcome = await executeUserFileJob(makeJob({ page_count: 2, step: 'chunk' }), {
    db, storage: fakeStorage(), embed: fakeEmbed(1536), now: () => 1_000, budgetMs: 100_000,
  });
  assertEquals(outcome.status, 'completed');
  assertEquals(written[0].pages.length, 2);
  assertEquals(written[0].blocks, []);
  const chunks = state.commits[0].chunks;
  assertEquals(chunks.map((c) => [c.page_number, c.source_kind, c.block_ids.length]), [[1, 'pdf_page', 0], [2, 'pdf_page', 0]]);
});

Deno.test('F552 a database without replacePages gets page chunks but no block links', async () => {
  clearInMemoryOcrPages();
  const { db, state } = createFakeDb();
  const outcome = await executeUserFileJob(makeJob({ page_count: 2 }), {
    db, storage: fakeStorage(), ocr: blockOcr(), embed: fakeEmbed(1536), now: () => 1_000, budgetMs: 100_000,
  });
  assertEquals(outcome.status, 'completed');
  assert(state.commits[0].chunks.every((c) => c.source_kind === 'pdf_page' && c.block_ids.length === 0));
});

Deno.test('F552 a failed page write fails the job at commit and writes no chunks', async () => {
  clearInMemoryOcrPages();
  const { db, state } = createFakeDb();
  db.replacePages = () => Promise.reject(new Error('user_file_pages insert: relation does not exist'));
  const outcome = await executeUserFileJob(makeJob({ page_count: 2 }), {
    db, storage: fakeStorage(), ocr: blockOcr(), embed: fakeEmbed(1536), now: () => 1_000, budgetMs: 100_000,
  });
  assertEquals(outcome.status, 'failed');
  assertEquals(outcome.patch.error_code, 'commit_failed');
  assertEquals(state.commits.length, 0);
  assertEquals(state.fileStatuses.at(-1)?.status, 'indexing_failed');
});

// ─── F553: a re-index or a retry pays only for OCR pages not yet paid for ────

/** A stored page as getOcrPages returns it: `billed` when an earlier settlement already charged for it. */
function storedPage(n: number, billed: boolean): UserFileOcrPageCheckpoint {
  return {
    page_number: n,
    text: `# Section ${n}\n\nStored text of page ${n}, read by an earlier job and kept for re-indexing.`,
    header: null,
    footer: null,
    width_px: 800,
    height_px: 1100,
    ...(billed ? { billed: true } : {}),
  } as UserFileOcrPageCheckpoint;
}

function embedCostOf(texts: string[]): number {
  return texts.reduce((acc, t) => acc + Math.ceil(t.length / 4), 0) * 0.00000002;
}

Deno.test('F553 a re-index of a fully read file reads nothing and charges no OCR, only its embeddings', async () => {
  const { db, state } = createFakeDb();
  state.ocrCheckpoints.set(FILE_ID, [storedPage(1, true), storedPage(2, true), storedPage(3, true)]);
  let ocrCalls = 0;
  let embedded: string[] = [];
  const outcome = await executeUserFileJob(makeJob({ page_count: 3 }), {
    db,
    storage: fakeStorage(),
    ocr: (req) => {
      ocrCalls++;
      return fakeOcrGenerator(3)(req);
    },
    embed: (texts) => {
      embedded = texts;
      return fakeEmbed(1536)(texts);
    },
    now: () => 1_000,
  });

  assertEquals(outcome.status, 'completed');
  assertEquals(ocrCalls, 0);
  assertEquals(state.settlements.length, 1);
  assertEquals(state.settlements[0].p_ocr_pages, 0);
  assertEquals(state.settlements[0].p_actual_cost_usd, embedCostOf(embedded));
  assertEquals(outcome.costUsd, embedCostOf(embedded));
});

Deno.test('F553 a file partly paid for is charged only for the pages this job reads', async () => {
  const { db, state } = createFakeDb();
  state.ocrCheckpoints.set(FILE_ID, [storedPage(1, true), storedPage(2, true)]);
  const requested: number[] = [];
  let embedded: string[] = [];
  const outcome = await executeUserFileJob(makeJob({ page_count: 3 }), {
    db,
    storage: fakeStorage(),
    ocr: (req) => {
      requested.push(req.pages[0]);
      return fakeOcrGenerator(3)(req);
    },
    embed: (texts) => {
      embedded = texts;
      return fakeEmbed(1536)(texts);
    },
    now: () => 1_000,
  });

  assertEquals(outcome.status, 'completed');
  assertEquals(requested, [2]);
  assertEquals(state.settlements[0].p_ocr_pages, 1);
  assertEquals(state.settlements[0].p_actual_cost_usd, ocrCostUsd(1) + embedCostOf(embedded));
});

Deno.test('F553 pages read by an earlier slice of this job and not yet settled are still charged', async () => {
  const { db, state } = createFakeDb();
  state.ocrCheckpoints.set(FILE_ID, [storedPage(1, false), storedPage(2, false)]);
  let embedded: string[] = [];
  const outcome = await executeUserFileJob(makeJob({ page_count: 3 }), {
    db,
    storage: fakeStorage(),
    ocr: fakeOcrGenerator(3),
    embed: (texts) => {
      embedded = texts;
      return fakeEmbed(1536)(texts);
    },
    now: () => 1_000,
  });

  assertEquals(outcome.status, 'completed');
  assertEquals(state.settlements[0].p_ocr_pages, 3);
  assertEquals(state.settlements[0].p_actual_cost_usd, ocrCostUsd(3) + embedCostOf(embedded));
});

Deno.test('F553 a retry that fails on its first new page charges nothing for the pages an earlier attempt paid for', async () => {
  const { db, state } = createFakeDb();
  state.ocrCheckpoints.set(FILE_ID, [storedPage(1, true)]);
  const outcome = await executeUserFileJob(makeJob({ page_count: 2 }), {
    db,
    storage: fakeStorage(),
    ocr: () => {
      throw new IngestError('mistral_rate_limited', 'Mistral OCR HTTP 429: Too Many Requests', false, 429);
    },
    embed: fakeEmbed(1536),
    now: () => 1_000,
  });

  assertEquals(outcome.status, 'failed');
  assertEquals(state.settlements[0].p_ocr_pages, 0);
  assertEquals(state.settlements[0].p_actual_cost_usd, 0);
});

Deno.test('F553 an embedding failure on a re-index charges no OCR', async () => {
  const { db, state } = createFakeDb();
  state.ocrCheckpoints.set(FILE_ID, [storedPage(1, true), storedPage(2, true)]);
  const outcome = await executeUserFileJob(makeJob({ page_count: 2 }), {
    db,
    storage: fakeStorage(),
    ocr: fakeOcrGenerator(2),
    embed: () => {
      throw new EmbeddingError('OpenRouter rate limit 429', { costUsd: 0, promptTokens: 0 }, 429);
    },
    now: () => 1_000,
  });

  assertEquals(outcome.status, 'failed');
  assertEquals(state.settlements[0].p_ocr_pages, 0);
  assertEquals(state.settlements[0].p_actual_cost_usd, 0);
});
