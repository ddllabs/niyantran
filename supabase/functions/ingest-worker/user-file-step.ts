// Feature F341: Ingestion worker step adapter for private user files.
// Reuses Mistral OCR, document composition, chunkPages (F552: page-bounded, as the library's index step),
// and OpenRouter embeddings (1536 dims). Commits directly to public.user_file_chunks.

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
  type UserFileStepOutcome,
} from '../_shared/userFiles.types.ts';
import { chunkPages, type PageChunkRow } from '../_shared/chunking.ts';
import { type ComposedDocument, composeDocument, locateBlocks, type MistralPage } from '../_shared/pageText.ts';
import {
  type EmbedDeps,
  type EmbedResult,
  EmbeddingError,
  embedTexts,
} from '../_shared/embed.ts';
import { normalise, sha256Hex } from '../_shared/textNormalise.ts';
import { buildOcrRequest, callMistralOcr, ocrCostUsd } from './mistral.ts';
import { extractHash, ocrHash } from './hashes.ts';
import { extractSpreadsheet } from '../_shared/spreadsheetExtractor.ts';
import { chunkDocx, chunkTxt, estimateTokens } from '../_shared/documentExtractor.ts';
import {
  INGEST,
  IngestError,
  type MistralOcrPage,
  type OcrCallResult,
  type OcrRequest,
  OCR_MODEL,
} from './types.ts';

export interface UserFileStepDeps {
  db: UserFileIngestDb;
  storage: {
    signedUrl(path: string, expiresInSeconds: number): Promise<string>;
  };
  ocr?: (request: OcrRequest) => Promise<OcrCallResult>;
  embed?: (texts: string[]) => Promise<EmbedResult>;
  embedDeps?: EmbedDeps;
  now?: () => number;
  budgetMs?: number;
  reserveMs?: number;
  workerId?: string;
  claimToken?: string;
  getOcrPages?: (fileId: string) => Promise<UserFileOcrPageCheckpoint[]>;
  saveOcrPages?: (fileId: string, pages: UserFileOcrPageCheckpoint[]) => Promise<void>;
  fetch?: typeof fetch;
  /** F452: the page count of the PDF at a signed URL (null when it cannot be read). */
  countPdfPages?: (signedUrl: string) => Promise<number | null>;
  mistralApiKey?: string;
  openRouterApiKey?: string;
  log?: (event: string, fields?: Record<string, unknown>) => void;
}

const inMemoryOcrPages = new Map<string, UserFileOcrPageCheckpoint[]>();

export function clearInMemoryOcrPages(): void {
  inMemoryOcrPages.clear();
}

const box = (b: { top_left_x?: number | null; top_left_y?: number | null; bottom_right_x?: number | null; bottom_right_y?: number | null }) => ({
  top_left_x: b.top_left_x ?? null,
  top_left_y: b.top_left_y ?? null,
  bottom_right_x: b.bottom_right_x ?? null,
  bottom_right_y: b.bottom_right_y ?? null,
});

/**
 * The page as the worker keeps it between slices. F552: Mistral's blocks (with their boxes), tables and image ids are
 * kept as the library keeps them (document_ocr_pages.raw), without the image bytes, so the page composes with its
 * tables inlined and its citations can be boxed.
 */
export function toOcrCheckpoint(p: MistralOcrPage, pageNumber: number): UserFileOcrPageCheckpoint {
  const cp: UserFileOcrPageCheckpoint = {
    page_number: pageNumber,
    text: p.markdown,
    header: p.header ?? null,
    footer: p.footer ?? null,
    width_px: p.dimensions?.width ?? null,
    height_px: p.dimensions?.height ?? null,
  };
  if (p.blocks?.length) cp.blocks = p.blocks.map((b) => ({ type: b.type, content: b.content, ...box(b) }));
  if (p.tables?.length) {
    cp.tables = p.tables.map((t) => ({ id: t.id, content: t.content, ...(t.format ? { format: t.format } : {}) }));
  }
  if (p.images?.length) cp.images = p.images.map((im) => ({ id: im.id, ...box(im) }));
  return cp;
}

export function toMistralPage(cp: UserFileOcrPageCheckpoint): MistralPage {
  return {
    index: cp.page_number - 1,
    markdown: cp.text,
    header: cp.header,
    footer: cp.footer,
    dimensions: cp.width_px && cp.height_px ? { width: cp.width_px, height: cp.height_px } : null,
    blocks: cp.blocks ?? [],
    tables: cp.tables ?? [],
    images: cp.images ?? [],
  };
}

/** F552: a private PDF's pages, blocks and page-bounded chunks, built as the library's index step builds them. */
export interface UserFilePdfPlan {
  document: ComposedDocument;
  chunks: PageChunkRow[];
  pages: UserFilePageRow[];
  blocks: UserFileBlockRow[];
  /** `<page>:<block_index>` → the block row's id. */
  blockIds: Map<string, string>;
}

/**
 * Compose the checkpointed pages (in page order), chunk them with chunkPages (a chunk never crosses a page, keeps its
 * global span and its blocks), and build the page and block rows. No I/O. Block ids are chosen here, so the chunks can
 * name them without reading them back.
 */
export async function planUserFilePdf(
  userId: string,
  fileId: string,
  extractHash: string,
  checkpoints: readonly UserFileOcrPageCheckpoint[],
  newId: () => string = () => crypto.randomUUID(),
): Promise<UserFilePdfPlan> {
  const raws = [...checkpoints].sort((a, b) => a.page_number - b.page_number).map(toMistralPage);
  const document = composeDocument(raws);
  const { rows: chunks } = await chunkPages({ document, pages: raws });
  const sources = new Map(raws.map((r) => [r.index + 1, r]));

  const pages: UserFilePageRow[] = document.pages.map((p) => ({ user_id: userId, file_id: fileId, extract_hash: extractHash, ...p }));
  const blocks: UserFileBlockRow[] = [];
  const blockIds = new Map<string, string>();
  for (const page of document.pages) {
    const raw = sources.get(page.page_number);
    const rawBlocks = raw?.blocks ?? [];
    for (const located of locateBlocks(page.text, rawBlocks, raw?.dimensions)) {
      const id = newId();
      blockIds.set(`${page.page_number}:${located.block_index}`, id);
      blocks.push({
        id,
        user_id: userId,
        file_id: fileId,
        extract_hash: extractHash,
        page_number: page.page_number,
        block_index: located.block_index,
        type: located.type,
        x0: located.box?.x0 ?? null,
        y0: located.box?.y0 ?? null,
        x1: located.box?.x1 ?? null,
        y1: located.box?.y1 ?? null,
        char_from: located.char_from,
        char_to: located.char_to,
        content: rawBlocks[located.block_index]?.content ?? null,
      });
    }
  }
  return { document, chunks, pages, blocks, blockIds };
}

export function isOutOfBoundsError(err: unknown): boolean {
  if (err instanceof IngestError) {
    if (err.status === 400 || err.code === 'ocr_page_mismatch' || err.code === 'page_out_of_bounds') {
      return true;
    }
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('out of bounds') ||
    msg.includes('page index') ||
    msg.includes('page out of range') ||
    msg.includes('bad page index')
  );
}

/**
 * Executes an interactive personal file indexing job.
 * Pipeline stages:
 *   1. OCR (Mistral OCR extraction page by page, respecting budgetMs and checkpointing).
 *   2. Compose & Chunk (compose OCR pages and run chunkPages: a chunk keeps its page, span and blocks).
 *   3. Embed (OpenRouter embeddings via embedTexts).
 *   4. Commit (pages and blocks to user_file_pages / user_file_page_blocks, then chunks to user_file_chunks).
 *   5. Advance & Settle credits (update job status, user_files index_status, and paise ledger).
 */
export async function executeUserFileJob(
  job: UserFileClaimedJob,
  deps: UserFileStepDeps,
): Promise<UserFileStepOutcome> {
  const now = deps.now ?? Date.now;
  const startTime = now();
  const budgetMs = deps.budgetMs ?? INGEST.budgetMs;
  const reserveMs = deps.reserveMs ?? Math.min(1000, budgetMs > 0 ? Math.max(10, budgetMs / 4) : 1000);
  const claimToken = deps.claimToken ?? deps.workerId ?? (job as unknown as Record<string, unknown>).claimed_by as string ?? job.claim_token ?? '';

  const loadPages = async (): Promise<UserFileOcrPageCheckpoint[]> => {
    if (deps.getOcrPages) return await deps.getOcrPages(job.file_id);
    if (deps.db.getOcrPages) return await deps.db.getOcrPages(job.file_id);
    return inMemoryOcrPages.get(job.file_id) ?? [];
  };

  const savePages = async (pages: UserFileOcrPageCheckpoint[]): Promise<void> => {
    if (deps.saveOcrPages) {
      await deps.saveOcrPages(job.file_id, pages);
      return;
    }
    if (deps.db.saveOcrPages) {
      await deps.db.saveOcrPages(job.file_id, pages);
      return;
    }
    inMemoryOcrPages.set(job.file_id, [...pages]);
  };

  const fileName = (job.file_name || '').toLowerCase();
  const isPdf = fileName.endsWith('.pdf') || (job as unknown as Record<string, unknown>).mime_type === 'application/pdf';
  const isXlsx = fileName.endsWith('.xlsx') || fileName.endsWith('.xlsm') || fileName.endsWith('.xls');
  const isCsv = fileName.endsWith('.csv');
  const isDocx = fileName.endsWith('.docx');
  const isTxt = fileName.endsWith('.txt') || fileName.endsWith('.md');
  const isNonPdf = isXlsx || isCsv || isDocx || isTxt;

  if (!isNonPdf && !isPdf) {
    const errMsg = `Unsupported file format for indexing: ${job.file_name}`;
    const patch: UserFileAdvancePatch = {
      step: 'commit',
      status: 'failed',
      error_message: errMsg,
      error_code: 'unsupported_file_format',
    };
    await deps.db.advance(job.id, claimToken, patch);
    await deps.db.updateFileIndexStatus?.(job.file_id, 'indexing_failed', errMsg);
    if (deps.db.settleCredits) {
      await deps.db.settleCredits({
        p_job_id: job.id,
        p_final_status: 'failed',
        p_ocr_pages: 0,
        p_embed_tokens: 0,
        p_actual_cost_usd: 0,
        p_actual_cost_paise: 0,
      });
    }
    return {
      status: 'failed',
      patch,
      pagesProcessed: 0,
      costUsd: 0,
      error: errMsg,
    };
  }

  if (isNonPdf) {
    let signedUrl = '';
    try {
      signedUrl = await deps.storage.signedUrl(job.storage_path, INGEST.signedUrlSeconds);
    } catch (storageErr) {
      const errMsg = storageErr instanceof Error ? storageErr.message : String(storageErr);
      const patch: UserFileAdvancePatch = {
        step: 'commit',
        status: 'failed',
        error_message: errMsg,
        error_code: 'storage_unavailable',
      };
      await deps.db.advance(job.id, claimToken, patch);
      await deps.db.updateFileIndexStatus?.(job.file_id, 'indexing_failed', errMsg);
      if (deps.db.settleCredits) {
        await deps.db.settleCredits({
          p_job_id: job.id,
          p_final_status: 'failed',
          p_ocr_pages: 0,
          p_actual_cost_usd: 0,
          p_actual_cost_paise: 0,
        });
      }
      return {
        status: 'failed',
        patch,
        pagesProcessed: 0,
        costUsd: 0,
        error: errMsg,
      };
    }

    let fileBytes: Uint8Array;
    try {
      const resp = await (deps.fetch ?? fetch)(signedUrl);
      if (!resp.ok) throw new Error(`Failed to download personal file: ${resp.statusText}`);
      fileBytes = new Uint8Array(await resp.arrayBuffer());
    } catch (fetchErr) {
      const errMsg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
      const patch: UserFileAdvancePatch = {
        step: 'commit',
        status: 'failed',
        error_message: errMsg,
        error_code: 'download_failed',
      };
      await deps.db.advance(job.id, claimToken, patch);
      await deps.db.updateFileIndexStatus?.(job.file_id, 'indexing_failed', errMsg);
      return {
        status: 'failed',
        patch,
        pagesProcessed: 0,
        costUsd: 0,
        error: errMsg,
      };
    }

    let rawChunks: Array<{
      content: string;
      charFrom?: number;
      charTo?: number;
      metadata: Record<string, unknown>;
    }> = [];

    try {
      if (isXlsx || isCsv) {
        const res = extractSpreadsheet(fileBytes, { fileName: job.file_name, isCsv });
        rawChunks = res.chunks.map((c) => ({
          content: c.content,
          charFrom: 0,
          charTo: c.content.length,
          metadata: {
            source: 'user_file',
            file_name: job.file_name,
            sheet_name: c.metadata.sheet_name,
            sheet_index: c.metadata.sheet_index,
            row_start: c.metadata.row_start,
            row_end: c.metadata.row_end,
            column_headers: c.metadata.column_headers,
            file_type: c.metadata.file_type,
          },
        }));
      } else if (isDocx) {
        const chunks = await chunkDocx(fileBytes);
        rawChunks = chunks.map((c) => ({
          content: c.content,
          charFrom: c.charFrom,
          charTo: c.charTo,
          metadata: {
            source: 'user_file',
            file_name: job.file_name,
            heading_hierarchy: c.metadata.headingHierarchy,
            current_heading: c.metadata.currentHeading,
            heading_level: c.metadata.headingLevel,
            content_type: c.metadata.contentType,
          },
        }));
      } else if (isTxt) {
        const chunks = await chunkTxt(fileBytes);
        rawChunks = chunks.map((c) => ({
          content: c.content,
          charFrom: c.charFrom,
          charTo: c.charTo,
          metadata: {
            source: 'user_file',
            file_name: job.file_name,
            section: c.metadata.section,
            paragraph_count: c.metadata.paragraphCount,
            content_type: c.metadata.contentType,
          },
        }));
      }
    } catch (extractErr) {
      const errMsg = extractErr instanceof Error ? extractErr.message : String(extractErr);
      const patch: UserFileAdvancePatch = {
        step: 'commit',
        status: 'failed',
        error_message: errMsg,
        error_code: 'extraction_failed',
      };
      await deps.db.advance(job.id, claimToken, patch);
      await deps.db.updateFileIndexStatus?.(job.file_id, 'indexing_failed', errMsg);
      if (deps.db.settleCredits) {
        await deps.db.settleCredits({
          p_job_id: job.id,
          p_final_status: 'failed',
          p_ocr_pages: 0,
          p_embed_tokens: 0,
          p_actual_cost_usd: 0,
          p_actual_cost_paise: 0,
        });
      }
      return {
        status: 'failed',
        patch,
        pagesProcessed: 0,
        costUsd: 0,
        error: errMsg,
      };
    }

    const textsToEmbed = rawChunks.map((c) => c.content);
    let vectors: number[][] = [];
    let embedTokens = 0;
    let embedCost = 0;

    if (textsToEmbed.length > 0) {
      try {
        if (deps.embed) {
          const res = await deps.embed(textsToEmbed);
          vectors = res.vectors;
          embedTokens = res.promptTokens;
          embedCost = res.costUsd;
        } else {
          const embedDeps: EmbedDeps = deps.embedDeps ?? {
            fetch: deps.fetch ?? fetch,
            apiKey: deps.openRouterApiKey ?? '',
          };
          const res = await embedTexts(embedDeps, textsToEmbed);
          vectors = res.vectors;
          embedTokens = res.promptTokens;
          embedCost = res.costUsd;
        }
      } catch (embedErr: unknown) {
        const errMsg = embedErr instanceof Error ? embedErr.message : String(embedErr);
        const spentTokens = embedErr instanceof EmbeddingError ? embedErr.promptTokens : 0;
        const spentEmbedCost = embedErr instanceof EmbeddingError ? embedErr.costUsd : 0;
        const patch: UserFileAdvancePatch = {
          step: 'embed',
          status: 'failed',
          error_message: errMsg,
          error_code: 'embed_failed',
        };
        await deps.db.advance(job.id, claimToken, patch);
        await deps.db.updateFileIndexStatus?.(job.file_id, 'indexing_failed', errMsg);
        if (deps.db.settleCredits) {
          await deps.db.settleCredits({
            p_job_id: job.id,
            p_final_status: 'failed',
            p_ocr_pages: 0,
            p_embed_tokens: spentTokens,
            p_actual_cost_usd: spentEmbedCost,
          });
        }
        return {
          status: 'failed',
          patch,
          pagesProcessed: 0,
          costUsd: spentEmbedCost,
          error: errMsg,
        };
      }
    }

    const safeSha = job.file_sha256 || '0'.repeat(64);
    const commitRows: UserFileChunkCommitRow[] = [];
    for (let i = 0; i < rawChunks.length; i++) {
      const c = rawChunks[i];
      const textHash = await sha256Hex(normalise(c.content));
      commitRows.push({
        chunk_hash: await sha256Hex(`chunk:${i}:${textHash}`),
        chunk_index: i,
        page_number: 1,
        char_from: c.charFrom ?? 0,
        char_to: c.charTo ?? c.content.length,
        content: c.content,
        token_count: estimateTokens(c.content),
        text_hash: textHash,
        extract_hash: safeSha,
        embedding: vectors[i] ?? [],
        metadata: c.metadata,
        block_ids: [],
        image_ids: [],
      });
    }

    if (commitRows.length > 0) {
      try {
        await deps.db.commitChunks(job.user_id, job.file_id, commitRows);
      } catch (commitErr: unknown) {
        const errMsg = commitErr instanceof Error ? commitErr.message : String(commitErr);
        const patch: UserFileAdvancePatch = {
          step: 'commit',
          status: 'failed',
          error_message: errMsg,
          error_code: 'commit_failed',
        };
        await deps.db.advance(job.id, claimToken, patch);
        await deps.db.updateFileIndexStatus?.(job.file_id, 'indexing_failed', errMsg);
        if (deps.db.settleCredits) {
          const inrPerUsd = (deps as unknown as Record<string, unknown>).inrPerUsd as number ?? 90;
          await deps.db.settleCredits({
            p_job_id: job.id,
            p_final_status: 'failed',
            p_ocr_pages: 0,
            p_embed_tokens: embedTokens,
            p_actual_cost_usd: embedCost,
            p_actual_cost_paise: Math.ceil(embedCost * inrPerUsd * 100),
          });
        }
        return {
          status: 'failed',
          patch,
          pagesProcessed: 0,
          costUsd: embedCost,
          error: errMsg,
        };
      }
    }

    if (embedTokens > 0 && deps.db.recordCallLog) {
      try {
        await deps.db.recordCallLog({
          user_id: job.user_id,
          caller: 'ingest-worker',
          purpose: 'embedding',
          model_requested: 'openai/text-embedding-3-small',
          model_served: 'openai/text-embedding-3-small',
          provider: 'openrouter',
          status: 'success',
          prompt_tokens: embedTokens,
          total_tokens: embedTokens,
          cost_usd: embedCost,
          raw_usage: {
            job_id: job.id,
            file_id: job.file_id,
            chunks_count: rawChunks.length,
            stage: 'user_file_indexing',
          },
        });
      } catch {
        // Non-fatal telemetry recording failure
      }
    }

    const inrPerUsd = (deps as unknown as Record<string, unknown>).inrPerUsd as number ?? 90;
    const settleRes = await deps.db.settleCredits({
      p_job_id: job.id,
      p_final_status: 'completed',
      p_ocr_pages: 0,
      p_embed_tokens: embedTokens,
      p_actual_cost_usd: embedCost,
      p_actual_cost_paise: Math.ceil(embedCost * inrPerUsd * 100),
    });
    const settledAmount = settleRes?.credits_settled ?? 0;

    const patch: UserFileAdvancePatch = {
      step: 'commit',
      status: 'completed',
      page_count: 1,
      extract_hash: safeSha,
      credits_settled: settledAmount,
    };

    await deps.db.advance(job.id, claimToken, patch);
    await deps.db.updateFileIndexStatus?.(job.file_id, 'indexed');

    return {
      status: 'completed',
      patch,
      pagesProcessed: 1,
      chunksCommitted: commitRows.length,
      costUsd: embedCost,
    };
  }

  // ─── Stage 1: Mistral OCR Extraction & Checkpointing ─────────────────────
  const storedPages: UserFileOcrPageCheckpoint[] = await loadPages();
  // F553: pages an earlier settlement already charged for (a re-index, or a retry after a failed attempt) are reused
  // without OCR and are not charged again; only the pages not yet billed are priced. The settlement marks them billed.
  const paidBefore = storedPages.filter((p) => p.billed === true).length;
  const unbilledPages = () => storedPages.length - paidBefore;
  let ocrCost = ocrCostUsd(unbilledPages());

  let isOcrComplete = false;
  if (
    job.page_count !== null &&
    job.page_count !== undefined &&
    job.page_count > 0 &&
    storedPages.length >= job.page_count
  ) {
    isOcrComplete = true;
  }

  if (!isOcrComplete && job.step === 'ocr') {
    let signedUrl = '';
    try {
      signedUrl = await deps.storage.signedUrl(job.storage_path, INGEST.signedUrlSeconds);
    } catch (storageErr) {
      const errMsg = storageErr instanceof Error ? storageErr.message : String(storageErr);
      const patch: UserFileAdvancePatch = {
        step: 'ocr',
        status: 'failed',
        error_message: errMsg,
        error_code: 'storage_unavailable',
      };
      await deps.db.advance(job.id, claimToken, patch);
      await deps.db.updateFileIndexStatus?.(job.file_id, 'indexing_failed', errMsg);
      if (deps.db.settleCredits) {
        await deps.db.settleCredits({
          p_job_id: job.id,
          p_final_status: 'failed',
          p_ocr_pages: 0,
          p_actual_cost_usd: 0,
          p_actual_cost_paise: 0,
        });
      }
      return {
        status: 'failed',
        patch,
        pagesProcessed: storedPages.length,
        costUsd: ocrCost,
        error: errMsg,
      };
    }

    // F452: before the first page is paid for, count the PDF's pages and raise the hold to them. If the balance does not
    // cover them the database fails the job and releases its hold, and nothing is read or charged. A count that cannot
    // be made, or a database without the function, leaves the job as before (the hold from enqueue's estimate).
    if (
      storedPages.length === 0 && (job.page_count === null || job.page_count === undefined) &&
      deps.countPdfPages && deps.db.reservePages
    ) {
      let pages: number | null = null;
      try {
        pages = await deps.countPdfPages(signedUrl);
      } catch (countErr) {
        deps.log?.('worker.user_file_page_count_failed', {
          job_id: job.id,
          message: countErr instanceof Error ? countErr.message : String(countErr),
        });
      }
      if (pages && pages > 0) {
        const reserved = await deps.db.reservePages(job.id, claimToken, pages);
        if (!reserved.ok) {
          const errMsg = `credits_exhausted: ${pages} pages need ${reserved.credits_needed ?? pages * 40} credits`;
          return {
            status: 'failed',
            patch: { step: 'ocr', status: 'failed', error_message: errMsg, error_code: 'credits_exhausted' },
            pagesProcessed: 0,
            costUsd: 0,
            error: errMsg,
          };
        }
        job.page_count = pages;
      }
    }

    let pageIdx = storedPages.length;
    while (!isOcrComplete) {
      if (
        job.page_count !== null &&
        job.page_count !== undefined &&
        pageIdx >= job.page_count
      ) {
        isOcrComplete = true;
        break;
      }

      // Respect budgetMs: if remaining wall-clock is below reserveMs, checkpoint and exit
      const elapsed = now() - startTime;
      if (budgetMs > 0 && (budgetMs - elapsed) < reserveMs) {
        await savePages(storedPages);
        const patch: UserFileAdvancePatch = {
          step: 'ocr',
          status: 'running',
          page_count: storedPages.length,
        };
        // F434: pause, not crash: user_file_checkpoint releases the lease so the next slice starts at once, and the
        // claim that resumes the job adds no attempt. Without it (not yet applied), the old advance.
        if (deps.db.checkpoint) await deps.db.checkpoint(job.id, claimToken, patch);
        else await deps.db.advance(job.id, claimToken, patch);
        return {
          status: 'checkpointed',
          patch,
          pagesProcessed: storedPages.length,
          costUsd: ocrCost,
        };
      }

      let ocrResult: OcrCallResult;
      try {
        const ocrReq = buildOcrRequest(OCR_MODEL, signedUrl, [pageIdx]);
        if (deps.ocr) {
          ocrResult = await deps.ocr(ocrReq);
        } else {
          ocrResult = await callMistralOcr(
            {
              fetch: deps.fetch ?? fetch,
              apiKey: deps.mistralApiKey ?? '',
              now,
            },
            ocrReq,
          );
        }
      } catch (ocrErr: unknown) {
        if (storedPages.length > 0 && isOutOfBoundsError(ocrErr)) {
          // Reached end of document
          isOcrComplete = true;
          break;
        }

        const errMsg = ocrErr instanceof Error ? ocrErr.message : String(ocrErr);
        const errCode = ocrErr instanceof IngestError ? ocrErr.code : 'ocr_failed';
        const patch: UserFileAdvancePatch = {
          step: 'ocr',
          status: 'failed',
          error_message: errMsg,
          error_code: errCode,
        };
        await deps.db.advance(job.id, claimToken, patch);
        await deps.db.updateFileIndexStatus?.(job.file_id, 'indexing_failed', errMsg);
        if (deps.db.settleCredits) {
          await deps.db.settleCredits({
            p_job_id: job.id,
            p_final_status: 'failed',
            p_ocr_pages: unbilledPages(),
            p_actual_cost_usd: ocrCost,
          });
        }
        return {
          status: 'failed',
          patch,
          pagesProcessed: storedPages.length,
          costUsd: ocrCost,
          error: errMsg,
        };
      }

      if (!ocrResult.pages || ocrResult.pages.length === 0) {
        isOcrComplete = true;
        break;
      }

      for (const p of ocrResult.pages) {
        const pNum = p.index + 1;
        if (!storedPages.some((sp) => sp.page_number === pNum)) {
          storedPages.push(toOcrCheckpoint(p, pNum));
        }
      }

      ocrCost = ocrCostUsd(unbilledPages());
      await savePages(storedPages);

      if (
        ocrResult.pages.length > 1 &&
        (job.page_count === null || job.page_count === undefined || pageIdx + ocrResult.pages.length >= job.page_count)
      ) {
        isOcrComplete = true;
        break;
      }

      pageIdx++;
    }
  }

  // ─── Stage 2: Compose & Chunk ──────────────────────────────────────────────
  // F552: as the library indexes a PDF (index-step.ts planIndex): chunkPages, so a chunk stays on its page with its span
  // and blocks, and the embedding input carries the section as the library's does.
  const safeSha = job.file_sha256 || '0'.repeat(64);
  const ocrHashVal = await ocrHash(safeSha, OCR_MODEL);
  const extractHashVal = await extractHash(ocrHashVal);
  const plan = await planUserFilePdf(job.user_id, job.file_id, extractHashVal, storedPages);
  const chunkRows = plan.chunks;

  // ─── Stage 3: Embedding via OpenRouter ─────────────────────────────────────
  const textsToEmbed = chunkRows.map((c) => c.embedding_input);
  let vectors: number[][] = [];
  let embedTokens = 0;
  let embedCost = 0;

  if (textsToEmbed.length > 0) {
    try {
      if (deps.embed) {
        const res = await deps.embed(textsToEmbed);
        vectors = res.vectors;
        embedTokens = res.promptTokens;
        embedCost = res.costUsd;
      } else {
        const embedDeps: EmbedDeps = deps.embedDeps ?? {
          fetch: deps.fetch ?? fetch,
          apiKey: deps.openRouterApiKey ?? '',
        };
        const res = await embedTexts(embedDeps, textsToEmbed);
        vectors = res.vectors;
        embedTokens = res.promptTokens;
        embedCost = res.costUsd;
      }
    } catch (embedErr: unknown) {
      const errMsg = embedErr instanceof Error ? embedErr.message : String(embedErr);
      const spentTokens = embedErr instanceof EmbeddingError ? embedErr.promptTokens : 0;
      const spentEmbedCost = embedErr instanceof EmbeddingError ? embedErr.costUsd : 0;
      const totalSpentUsd = ocrCost + spentEmbedCost;

      const patch: UserFileAdvancePatch = {
        step: 'embed',
        status: 'failed',
        error_message: errMsg,
        error_code: 'embed_failed',
      };
      await deps.db.advance(job.id, claimToken, patch);
      await deps.db.updateFileIndexStatus?.(job.file_id, 'indexing_failed', errMsg);
      if (deps.db.settleCredits) {
        await deps.db.settleCredits({
          p_job_id: job.id,
          p_final_status: 'failed',
          p_ocr_pages: unbilledPages(),
          p_embed_tokens: spentTokens,
          p_actual_cost_usd: totalSpentUsd,
        });
      }

      return {
        status: 'failed',
        patch,
        pagesProcessed: storedPages.length,
        costUsd: totalSpentUsd,
        error: errMsg,
      };
    }
  }

  // ─── Stage 4: Commit pages, blocks and chunks ──────────────────────────────
  // The blocks a chunk names are written just before it (replacePages); a database without it gets no block links.
  const writesPages = Boolean(deps.db.replacePages);
  const commitRows: UserFileChunkCommitRow[] = [];
  for (let i = 0; i < chunkRows.length; i++) {
    const c = chunkRows[i];
    const textHash = await sha256Hex(normalise(c.content));

    commitRows.push({
      chunk_hash: c.chunk_hash,
      chunk_index: c.chunk_index,
      page_number: c.page_number,
      char_from: c.char_from,
      char_to: c.char_to,
      content: c.content,
      token_count: c.token_estimate,
      text_hash: textHash,
      extract_hash: extractHashVal,
      embedding: vectors[i] ?? [],
      metadata: {
        source: 'user_file',
        file_name: job.file_name,
        page_number: c.page_number,
        section: c.section,
      },
      block_ids: writesPages
        ? c.block_refs.flatMap((ref) => plan.blockIds.get(`${ref.page_number}:${ref.block_index}`) ?? [])
        : [],
      image_ids: [],
      source_kind: 'pdf_page',
    });
  }

  if (commitRows.length > 0) {
    try {
      await deps.db.replacePages?.(job.file_id, plan.pages, plan.blocks);
      await deps.db.commitChunks(job.user_id, job.file_id, commitRows);
    } catch (commitErr: unknown) {
      const errMsg = commitErr instanceof Error ? commitErr.message : String(commitErr);
      const patch: UserFileAdvancePatch = {
        step: 'commit',
        status: 'failed',
        error_message: errMsg,
        error_code: 'commit_failed',
      };
      await deps.db.advance(job.id, claimToken, patch);
      await deps.db.updateFileIndexStatus?.(job.file_id, 'indexing_failed', errMsg);
      if (deps.db.settleCredits) {
        await deps.db.settleCredits({
          p_job_id: job.id,
          p_final_status: 'failed',
          p_ocr_pages: unbilledPages(),
          p_embed_tokens: embedTokens,
          p_actual_cost_usd: ocrCost + embedCost,
        });
      }
      return {
        status: 'failed',
        patch,
        pagesProcessed: storedPages.length,
        costUsd: ocrCost + embedCost,
        error: errMsg,
      };
    }
  }

  // Record embedding provider telemetry in model_call_logs for auditability
  if (embedTokens > 0 && deps.db.recordCallLog) {
    try {
      await deps.db.recordCallLog({
        user_id: job.user_id,
        caller: 'ingest-worker',
        purpose: 'embedding',
        model_requested: 'openai/text-embedding-3-small',
        model_served: 'openai/text-embedding-3-small',
        provider: 'openrouter',
        status: 'success',
        prompt_tokens: embedTokens,
        total_tokens: embedTokens,
        cost_usd: embedCost,
        raw_usage: {
          job_id: job.id,
          file_id: job.file_id,
          chunks_count: chunkRows.length,
          stage: 'user_file_indexing',
        },
      });
    } catch {
      // Non-fatal telemetry recording failure
    }
  }

  // ─── Stage 5: Settle Credits & Advance to Completed ────────────────────────
  // Authoritative credit debit is calculated by database credit_config() using (usd_to_inr / inr_per_credit).
  // No hardcoded multiplier is used in the worker.
  const totalCostUsd = ocrCost + embedCost;

  const settleRes = await deps.db.settleCredits({
    p_job_id: job.id,
    p_final_status: 'completed',
    p_ocr_pages: unbilledPages(),
    p_embed_tokens: embedTokens,
    p_actual_cost_usd: totalCostUsd,
  });

  const settledAmount = settleRes?.credits_settled ?? 0;

  const patch: UserFileAdvancePatch = {
    step: 'commit',
    status: 'completed',
    page_count: storedPages.length,
    extract_hash: extractHashVal,
    credits_settled: settledAmount,
  };

  await deps.db.advance(job.id, claimToken, patch);
  await deps.db.updateFileIndexStatus?.(job.file_id, 'indexed');

  return {
    status: 'completed',
    patch,
    pagesProcessed: storedPages.length,
    chunksCommitted: commitRows.length,
    costUsd: totalCostUsd,
  };
}
