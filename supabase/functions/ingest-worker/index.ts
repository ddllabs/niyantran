// ingest-worker: wiring. The pure entry point is handler.ts; this module binds IngestDb and
// IngestStorage to supabase-js with the service client, Mistral and OpenRouter to their keys, and
// serves handleWorker (docs/specs/2026-10-01-rag-v2-ingestion-v2.md, "The worker Edge Function").
//
// Environment (read here only, never logged): INGEST_WORKER_SECRET, MISTRAL_API_KEY,
// OPENROUTER_API_KEY, SUPABASE_URL (and the secret key through _shared/supabase.ts). For the local
// end-to-end run only, INGEST_DOCUMENT_URL_OVERRIDE_<file sha256> (see documentUrlOverride).

import type { SweepCandidate, UploadSweepDeps } from './uploadSweep.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { embedTexts, markNetworkErrors } from '../_shared/embed.ts';
import { log } from '../_shared/logging.ts';
import { serviceClient } from '../_shared/supabase.ts';
import { handleWorker, type RunDeps } from './handler.ts';
import { indexStep } from './index-step.ts';
import { suppliedTextStep } from './supplied-step.ts';
import { suppliedBatchStep } from './supplied-batch-step.ts';
import { callMistralOcr } from './mistral.ts';
import { ocrStep } from './ocr.ts';
import {
  CORPUS_BUCKET,
  type FilePart,
  INGEST,
  type IngestDb,
  type IngestJob,
  type IngestStorage,
  type StoredOcrPage,
} from './types.ts';
import {
  USER_FILES_BUCKET,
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
import { executeUserFileJob } from './user-file-step.ts';
import { countPdfPagesAt } from './pdfPages.ts';

type Env = (name: string) => string | undefined;

// ─── Database ────────────────────────────────────────────────────────────────

/**
 * Every list read is one PostgREST range. A range wider than db-max-rows would be cut short
 * silently, and the pager would take the short page as the end, so it is refused outright.
 */
function checkRange(op: string, from: number, to: number): void {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to - from + 1 > INGEST.readPage) {
    throw new Error(`${op}: range ${from}-${to} is not a page of at most ${INGEST.readPage} rows`);
  }
}

/** F552: rows per insert of a private file's pages or blocks (a few hundred KB of JSON at most). */
const USER_FILE_PAGE_BATCH = 500;

function fail(op: string, error: { message: string } | null): void {
  if (error) throw new Error(`${op}: ${error.message}`);
}

const ASC = { ascending: true } as const;

/** IngestDb over PostgREST with the service client (RLS bypassed; the handler checked the secret). */
export function supabaseIngestDb(client: SupabaseClient): IngestDb {
  async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await client.rpc(name, args);
    fail(name, error);
    return data as T;
  }

  async function upsert(table: string, rows: unknown[], onConflict: string): Promise<void> {
    if (!rows.length) return;
    const { error } = await client.from(table).upsert(rows, { onConflict });
    fail(`${table} upsert`, error);
  }

  return {
    async settings() {
      const { data, error } = await client.from('ingest_settings').select('max_running,claim_batch').single();
      fail('ingest_settings read', error);
      return data as { max_running: number; claim_batch: number };
    },
    async textInput(documentId) {
      const { data, error } = await client.from('ingest_text_inputs').select('payload,payload_sha256,expected').eq('document_id', documentId).single();
      fail('supplied-text read', error);
      return data!;
    },
    async textCommit(jobId, token, rows) { return await rpc('ingest_text_commit', { p_job: jobId, p_token: token, p_rows: rows }); },
    async textActivate(jobId, token, tokens, cost) { await rpc('ingest_text_activate', { p_job: jobId, p_token: token, p_tokens: tokens, p_cost: cost }); },
    async claim(limit, leaseSeconds) {
      return (await rpc<IngestJob[] | null>('ingest_claim', { p_limit: limit, p_lease: `${leaseSeconds} seconds` })) ??
        [];
    },
    async advance(jobId, token, patch) {
      await rpc('ingest_advance', { p_job: jobId, p_token: token, p: patch });
    },
    async activate(jobId, token, patch) {
      await rpc('ingest_activate', { p_job: jobId, p_token: token, p: patch });
    },

    async files(documentId, from, to) {
      checkRange('document_files', from, to);
      const { data, error } = await client
        .from('document_files')
        .select('document_id, part_index, page_offset, page_count, sha256, byte_size, storage_path')
        .eq('document_id', documentId)
        .order('part_index', ASC)
        .range(from, to);
      fail('document_files read', error);
      return (data ?? []) as FilePart[];
    },
    async ocrPageNumbers(documentId, ocrHash, from, to) {
      checkRange('document_ocr_pages', from, to);
      const { data, error } = await client
        .from('document_ocr_pages')
        .select('page_number')
        .eq('document_id', documentId)
        .eq('ocr_hash', ocrHash)
        .order('page_number', ASC)
        .range(from, to);
      fail('document_ocr_pages read', error);
      return (data ?? []).map((r) => r.page_number as number);
    },
    async ocrPages(documentId, ocrHash, from, to) {
      checkRange('document_ocr_pages', from, to);
      const { data, error } = await client
        .from('document_ocr_pages')
        .select('page_number, raw')
        .eq('document_id', documentId)
        .eq('ocr_hash', ocrHash)
        .order('page_number', ASC)
        .range(from, to);
      fail('document_ocr_pages read', error);
      return (data ?? []).map((r) => ({ page_number: r.page_number, raw: r.raw }) as StoredOcrPage);
    },
    async upsertOcrPages(documentId, ocrHash, pages) {
      const rows = pages.map((p) => ({
        document_id: documentId,
        ocr_hash: ocrHash,
        page_number: p.page_number,
        raw: p.raw,
      }));
      await upsert('document_ocr_pages', rows, 'document_id,ocr_hash,page_number');
    },

    async upsertPages(rows) {
      await upsert('document_pages', rows, 'document_id,extract_hash,page_number');
    },
    async upsertBlocks(rows) {
      await upsert('document_page_blocks', rows, 'document_id,extract_hash,page_number,block_index');
    },
    async upsertImages(rows) {
      await upsert('document_page_images', rows, 'document_id,extract_hash,placeholder');
    },
    async blockIds(documentId, extractHash, from, to) {
      checkRange('document_page_blocks', from, to);
      const { data, error } = await client
        .from('document_page_blocks')
        .select('id, page_number, block_index')
        .eq('document_id', documentId)
        .eq('extract_hash', extractHash)
        .order('page_number', ASC)
        .order('block_index', ASC)
        .range(from, to);
      fail('document_page_blocks read', error);
      return (data ?? []) as Array<{ id: string; page_number: number; block_index: number }>;
    },
    async imageIds(documentId, extractHash, from, to) {
      checkRange('document_page_images', from, to);
      const { data, error } = await client
        .from('document_page_images')
        .select('id, placeholder')
        .eq('document_id', documentId)
        .eq('extract_hash', extractHash)
        .order('placeholder', ASC)
        .range(from, to);
      fail('document_page_images read', error);
      return (data ?? []) as Array<{ id: string; placeholder: string }>;
    },

    async storedChunks(documentId, from, to) {
      checkRange('document_chunks', from, to);
      const { data, error } = await client
        .from('document_chunks')
        .select('chunk_hash, embed_hash')
        .eq('document_id', documentId)
        .order('chunk_hash', ASC)
        .range(from, to);
      fail('document_chunks read', error);
      return (data ?? []) as Array<{ chunk_hash: string; embed_hash: string | null }>;
    },
    async chunkCommit(documentId, rows, keep) {
      return await rpc<{ inserted: number; kept: number; deleted: number }>('chunk_commit', {
        p_document_id: documentId,
        p_rows: rows,
        p_keep_hashes: keep,
      });
    },

    async logCall(row) {
      const { error } = await client.from('model_call_logs').insert(row);
      fail('model_call_logs insert', error);
    },
  };
}

/** UserFileIngestDb over PostgREST with the service client. */
export function supabaseUserFileDb(client: SupabaseClient): UserFileIngestDb {
  const savedPages = new Map<string, Set<number>>();
  async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await client.rpc(name, args);
    fail(name, error);
    return data as T;
  }

  return {
    // F451: user_file_claim returns the job rows only (SETOF user_file_jobs); the step needs the file's name, storage
    // path, hash and size, so they are read from user_files here and added to each job. Not page_count: while a job
    // runs, user_files.page_count holds the pages read so far (each pause records it), and the step stops reading at
    // job.page_count, so a resumed job would end at its first pause. The job's total_pages (F452) is used instead, else
    // null, and OCR runs to the document's end.
    async claim(workerId: string, limit: number, leaseSeconds: number) {
      const jobs = (await rpc<UserFileClaimedJob[] | null>('user_file_claim', {
        p_worker_id: workerId,
        p_limit: limit,
        p_lease_seconds: leaseSeconds,
      })) ?? [];
      if (!jobs.length) return [];
      const { data: files, error } = await client.from('user_files')
        .select('id,name,storage_path,mime_type,sha256,size_bytes')
        .in('id', jobs.map((j) => j.file_id));
      fail('user_files read (claimed jobs)', error);
      const byId = new Map((files ?? []).map((f: Record<string, unknown>) => [f.id, f]));
      return jobs.map((j) => {
        const f = byId.get(j.file_id) as Record<string, unknown> | undefined;
        if (!f) return j;
        return {
          ...j,
          file_name: f.name as string,
          storage_path: f.storage_path as string,
          mime_type: f.mime_type as string,
          file_sha256: f.sha256 as string,
          file_size_bytes: f.size_bytes as number,
          // F452: the PDF's real page count once the worker has counted it (user_file_reserve_pages), else unknown.
          page_count: (j as unknown as { total_pages?: number | null }).total_pages ?? null,
        };
      });
    },
    async advance(jobId: string, claimToken: string, patch: UserFileAdvancePatch) {
      await rpc('user_file_advance', {
        p_job_id: jobId,
        p_worker_id: claimToken,
        p_step: patch.step ?? 'commit',
        p_status: patch.status ?? 'completed',
        p_error: patch.error_message ?? null,
        p_page_count: patch.page_count ?? null,
        p_extract_hash: patch.extract_hash ?? null,
      });
    },
    async commitChunks(userId: string, fileId: string, chunks: UserFileChunkCommitRow[]) {
      if (!chunks.length) return { inserted: 0, deleted: 0 };
      // F451: only the columns public.user_file_chunks has (page_number and metadata are not among them, and PostgREST
      // refuses a row with an unknown column). F552: a PDF page chunk also sends its page columns (source_kind, span,
      // extract_hash, block_ids), which 20261204100000 adds; DOCX, TXT and spreadsheet rows send none of them.
      const rows = chunks.map((c) => {
        const extra = c as unknown as { page_start?: number | null; page_end?: number | null };
        const pageStart = Math.max(1, extra.page_start ?? c.page_number ?? 1);
        return {
          user_id: userId,
          file_id: fileId,
          chunk_hash: c.chunk_hash,
          chunk_index: c.chunk_index,
          page_start: pageStart,
          page_end: Math.max(pageStart, extra.page_end ?? c.page_number ?? pageStart),
          content: c.content,
          token_count: c.token_count,
          text_hash: c.text_hash,
          embedding: c.embedding,
          ...(c.source_kind === 'pdf_page'
            ? { source_kind: 'pdf_page', char_from: c.char_from, char_to: c.char_to, extract_hash: c.extract_hash, block_ids: c.block_ids }
            : {}),
        };
      });
      const { error: delError } = await client.from('user_file_chunks').delete().eq('file_id', fileId);
      fail('user_file_chunks delete', delError);
      const { error: insError } = await client.from('user_file_chunks').insert(rows);
      fail('user_file_chunks insert', insError);
      return { inserted: rows.length, deleted: 0 };
    },
    // F552: a private PDF's pages and blocks, replaced as a set (a re-index may change the extract hash), in slices of
    // USER_FILE_PAGE_BATCH rows. Blocks go first on delete (nothing references a page row) and last on insert.
    async replacePages(fileId: string, pages: UserFilePageRow[], blocks: UserFileBlockRow[]) {
      const { error: delBlocks } = await client.from('user_file_page_blocks').delete().eq('file_id', fileId);
      fail('user_file_page_blocks delete', delBlocks);
      const { error: delPages } = await client.from('user_file_pages').delete().eq('file_id', fileId);
      fail('user_file_pages delete', delPages);
      for (let i = 0; i < pages.length; i += USER_FILE_PAGE_BATCH) {
        const { error } = await client.from('user_file_pages').insert(pages.slice(i, i + USER_FILE_PAGE_BATCH));
        fail('user_file_pages insert', error);
      }
      for (let i = 0; i < blocks.length; i += USER_FILE_PAGE_BATCH) {
        const { error } = await client.from('user_file_page_blocks').insert(blocks.slice(i, i + USER_FILE_PAGE_BATCH));
        fail('user_file_page_blocks insert', error);
      }
    },
    async heartbeat(jobId: string, workerId: string) {
      await rpc('user_file_heartbeat', { p_job_id: jobId, p_worker_id: workerId });
    },
    // F452: raise the job's hold to its real page count before OCR. Before the migration is applied the function does not
    // exist (PGRST202): carry on with enqueue's hold, as before.
    async reservePages(jobId: string, workerId: string, pages: number) {
      const { data, error } = await client.rpc('user_file_reserve_pages', { p_job_id: jobId, p_worker_id: workerId, p_pages: pages });
      if (error?.code === 'PGRST202') return { ok: true, skipped: true };
      fail('user_file_reserve_pages', error);
      return data as { ok: boolean; credits_needed?: number };
    },
    async checkpoint(jobId: string, workerId: string, patch: UserFileAdvancePatch) {
      const { error } = await client.rpc('user_file_checkpoint', {
        p_job_id: jobId,
        p_worker_id: workerId,
        p_step: patch.step ?? 'ocr',
        p_page_count: patch.page_count ?? null,
      });
      // F434: before the migration is applied the function does not exist (PostgREST PGRST202): pause the old way.
      if (error?.code === 'PGRST202') {
        await this.advance(jobId, workerId, { ...patch, status: 'running' });
        return;
      }
      fail('user_file_checkpoint', error);
    },
    // F451: p_actual_cost_paise has no default in user_file_settle_credits, so a call without it is refused; the USD
    // cost takes precedence there whenever it is given.
    async settleCredits(params: UserFileSettleCreditsParams) {
      return await rpc<UserFileSettleCreditsResult>('user_file_settle_credits',
        { p_actual_cost_paise: 0, ...params } as unknown as Record<string, unknown>);
    },
    // F451: a slice's OCR pages are kept in user_file_ocr_pages, so the next slice resumes after them instead of
    // starting the file again (each slice is a separate worker run).
    // The step passes the whole list after every page, so only pages not yet written in this run are sent.
    async getOcrPages(fileId: string) {
      // F553: billed_at marks a page an earlier settlement charged for; the step does not charge for it again.
      const { data, error } = await client.from('user_file_ocr_pages')
        .select('page_number,raw,billed_at').eq('file_id', fileId).order('page_number', ASC);
      fail('user_file_ocr_pages read', error);
      const pages = (data ?? []).map((r: { page_number: number; raw: UserFileOcrPageCheckpoint; billed_at: string | null }) => {
        const { billed: _stored, ...raw } = r.raw ?? ({} as UserFileOcrPageCheckpoint);
        return { ...raw, page_number: r.page_number, ...(r.billed_at ? { billed: true } : {}) };
      });
      savedPages.set(fileId, new Set(pages.map((p) => p.page_number)));
      return pages;
    },
    async saveOcrPages(fileId: string, pages: UserFileOcrPageCheckpoint[]) {
      const saved = savedPages.get(fileId) ?? new Set<number>();
      const fresh = pages.filter((p) => !saved.has(p.page_number));
      if (!fresh.length) return;
      const { error } = await client.from('user_file_ocr_pages').upsert(
        // F553: billed is the database's mark (billed_at), never part of the page record.
        fresh.map(({ billed: _billed, ...p }) => ({ file_id: fileId, page_number: p.page_number, raw: p })),
        { onConflict: 'file_id,page_number' },
      );
      fail('user_file_ocr_pages upsert', error);
      for (const p of fresh) saved.add(p.page_number);
      savedPages.set(fileId, saved);
    },
    async recordCallLog(row: Record<string, unknown>) {
      const { error } = await client.from('model_call_logs').insert(row);
      fail('model_call_logs insert (user file)', error);
    },
    async updateFileIndexStatus(fileId: string, status: UserFileIndexStatus, error?: string | null) {
      const updateData: Record<string, unknown> = {
        index_status: status,
        updated_at: new Date().toISOString(),
      };
      if (error !== undefined) {
        updateData.index_error = error;
      }
      const { error: updateError } = await client.from('user_files').update(updateData).eq('id', fileId);
      fail('user_files update', updateError);
    },
  };
}

// ─── Storage ─────────────────────────────────────────────────────────────────

interface StorageErrorShape {
  message?: string;
  status?: number;
  statusCode?: string;
  code?: string;
}

/**
 * Storage reports an existing object as HTTP 409, or (older servers) HTTP 400 with body
 * statusCode "409" / error "Duplicate"; newer ones also send code "ResourceAlreadyExists".
 */
function alreadyExists(error: StorageErrorShape): boolean {
  return error.status === 409 || error.statusCode === '409' || error.code === 'ResourceAlreadyExists' ||
    /\b(duplicate|already exists)\b/i.test(error.message ?? '');
}

function statusOf(error: StorageErrorShape): number | undefined {
  return error.status ?? (error.statusCode && /^\d+$/.test(error.statusCode) ? Number(error.statusCode) : undefined);
}

/**
 * The corpus bucket through the service client. `exists` uses storage-js's own exists() (a HEAD on
 * the object; present in the pinned @supabase/supabase-js@2, storage-js 2.117.2 as cached here),
 * which reports a missing object as data false with a 400/404 error and throws on anything else.
 * Error messages carry the path and Storage's message, never a signed URL.
 */
export function supabaseIngestStorage(client: SupabaseClient): IngestStorage {
  const bucket = () => client.storage.from(CORPUS_BUCKET);
  return {
    async signedUrl(path, expiresInSeconds) {
      const { data, error } = await bucket().createSignedUrl(path, expiresInSeconds);
      if (error || !data?.signedUrl) {
        throw new Error(`storage sign ${path}: ${error?.message ?? 'no signed URL returned'}`);
      }
      return data.signedUrl;
    },
    async exists(path) {
      const { data, error } = await bucket().exists(path);
      if (data === true) return true;
      if (!error) return false;
      const status = statusOf(error as StorageErrorShape);
      if (status === 400 || status === 404) return false;
      throw new Error(`storage exists ${path}: ${error.message}`);
    },
    async upload(path, bytes, contentType) {
      const { error } = await bucket().upload(path, bytes, { upsert: false, contentType });
      if (!error || alreadyExists(error as StorageErrorShape)) return;
      throw new Error(`storage upload ${path}: ${error.message}`);
    },
  };
}

/** The user-files private bucket through the service client. */
export function supabaseUserFileStorage(client: SupabaseClient) {
  const bucket = () => client.storage.from(USER_FILES_BUCKET);
  return {
    async signedUrl(path: string, expiresInSeconds: number): Promise<string> {
      const { data, error } = await bucket().createSignedUrl(path, expiresInSeconds);
      if (error || !data?.signedUrl) {
        throw new Error(`user-files storage sign ${path}: ${error?.message ?? 'no signed URL returned'}`);
      }
      return data.signedUrl;
    },
  };
}

/**
 * F436: the sweep's database and storage calls through the service client. Before the migration is applied the two
 * functions do not exist (PostgREST PGRST202), and the sweep does nothing.
 */
export function supabaseUploadSweep(client: SupabaseClient): UploadSweepDeps {
  return {
    async candidates(olderThanHours, limit) {
      const { data, error } = await client.rpc('user_file_sweep_candidates', { p_older_than_hours: olderThanHours, p_limit: limit });
      if (error?.code === 'PGRST202') return null;
      if (error) throw new Error(`user_file_sweep_candidates: ${error.message}`);
      return (data ?? []) as SweepCandidate[];
    },
    async removeObjects(paths) {
      const { error } = await client.storage.from(USER_FILES_BUCKET).remove(paths);
      if (error) throw new Error(`user-files storage remove: ${error.message}`);
    },
    async forget(fileIds) {
      const { data, error } = await client.rpc('user_file_sweep_forget', { p_file_ids: fileIds });
      if (error) throw new Error(`user_file_sweep_forget: ${error.message}`);
      return typeof data === 'number' ? data : 0;
    },
  };
}

// ─── The local-only URL override ─────────────────────────────────────────────

/**
 * Host names of the local Supabase stack. Inside `supabase functions serve` the edge runtime sees
 * SUPABASE_URL as http://kong:8000 (the gateway container), not localhost, so kong and
 * host.docker.internal are included; a hosted project is always https://<ref>.supabase.co.
 */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1', 'kong', 'host.docker.internal']);

export function isLocalStackUrl(url: string | undefined): boolean {
  if (!url) return false;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return LOCAL_HOSTS.has(host) || host.endsWith('.localhost');
}

/**
 * INGEST_DOCUMENT_URL_OVERRIDE_<sha256>: a public URL Mistral fetches instead of a signed URL, for
 * the local end-to-end run (Mistral cannot reach a laptop). Honoured only when SUPABASE_URL is a
 * local-stack address; on any other SUPABASE_URL the variable is not even read.
 */
export function documentUrlOverride(supabaseUrl: string | undefined, env: Env, sha256: string): string | null {
  if (!isLocalStackUrl(supabaseUrl)) return null;
  if (!/^[0-9a-f]{64}$/.test(sha256)) return null;
  const value = env(`INGEST_DOCUMENT_URL_OVERRIDE_${sha256}`);
  if (!value) return null;
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:' ? value : null;
  } catch {
    return null;
  }
}

// ─── Assembly ────────────────────────────────────────────────────────────────

export function buildWorkerDeps(client: SupabaseClient, env: Env): RunDeps {
  const mistralKey = env('MISTRAL_API_KEY') ?? '';
  const openrouterKey = env('OPENROUTER_API_KEY') ?? '';
  const supabaseUrl = env('SUPABASE_URL');
  return {
    db: supabaseIngestDb(client),
    storage: supabaseIngestStorage(client),
    // callMistralOcr refuses an empty key with a permanent mistral_key_missing error.
    ocr: (request) => callMistralOcr({ fetch, apiKey: mistralKey }, request),
    embed: (inputs, signal) => embedTexts({ fetch: markNetworkErrors(fetch), apiKey: openrouterKey, signal }, inputs),
    documentUrlOverride: (sha256) => documentUrlOverride(supabaseUrl, env, sha256),
    now: Date.now,
    log: (event, fields) => log(event, fields),
    steps: {
      ocr: ocrStep,
      index: (deps, job, deadline) => job.input_kind === 'supplied_text' ? suppliedTextStep(deps, job, deadline) : indexStep(deps, job, deadline),
      suppliedBatch: suppliedBatchStep,
    },
    userFiles: {
      db: supabaseUserFileDb(client),
      storage: supabaseUserFileStorage(client),
      step: (job, stepDeps) => executeUserFileJob(job, stepDeps),
      mistralApiKey: mistralKey,
      openRouterApiKey: openrouterKey,
      // F415: a private file is charged at the embedding cost OpenRouter reports.
      embed: (inputs) => embedTexts({ fetch: markNetworkErrors(fetch), apiKey: openrouterKey, reportedCost: true }, inputs),
      // F452: a PDF's pages are counted before OCR so its hold covers them.
      countPdfPages: (signedUrl) => countPdfPagesAt(fetch, signedUrl),
      // F436: abandoned uploads are swept when the worker is idle, only while app_flags.file_upload_sweep is true.
      sweep: supabaseUploadSweep(client),
    },
    secrets: [mistralKey, openrouterKey, env('INGEST_WORKER_SECRET') ?? ''].filter(Boolean),
  };
}

type EdgeRuntimeGlobal = { waitUntil(promise: Promise<unknown>): void };

/** EdgeRuntime.waitUntil in Supabase's runtime; elsewhere the (never-rejecting) work just runs. */
function waitUntil(work: Promise<unknown>): void {
  const edge = (globalThis as { EdgeRuntime?: EdgeRuntimeGlobal }).EdgeRuntime;
  if (edge?.waitUntil) edge.waitUntil(work);
}

// Guarded like ingest-documents/index.ts, so a test can import this module without serving.
if (import.meta.main) {
  const env: Env = (name) => Deno.env.get(name);
  Deno.serve((req) =>
    handleWorker(req, {
      secret: env('INGEST_WORKER_SECRET') ?? '',
      waitUntil,
      worker: () => buildWorkerDeps(serviceClient(), env),
      log: (event, fields) => log(event, fields),
    })
  );
}
