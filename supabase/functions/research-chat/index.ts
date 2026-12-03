import { PERSONA_MAP } from '../_shared/personaMap.ts';
import { resolvePersonaPrompt } from '../_shared/personaPilot.ts';
// Request-scoped wiring only. Imports do not read environment, start a server,
// or contact Auth/providers. The handler owns the durable turn lifecycle.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { requireUser } from '../_shared/auth.ts';
import type { PageBlockRow, PageImageRow } from '../_shared/citations.ts';
import { corsHeaders, preflight } from '../_shared/cors.ts';
import { recordDocumentKey } from '../_shared/deskRows.ts';
import { deskCatalogBlock } from '../_shared/deskCatalog.ts';
import { EMBED_DIMS, EMBED_MODEL, embedTexts, servedModelMatches } from '../_shared/embed.ts';
import { errorResponse, HttpError } from '../_shared/http.ts';
import { log } from '../_shared/logging.ts';
import { personaPrompt } from '../_shared/personas.ts';
import { type AttemptMetadata, streamChat } from '../_shared/openrouterStream.ts';
import { afterRpcFailure, HYBRID_FEATURE, hydrateDocumentRoles, hydrateFileNames, search } from '../_shared/retrieval.ts';
import { hydrateLawContext, LAW_CONTEXT_CHUNKS, type LawContextRow } from '../_shared/lawContext.ts';
import { serviceClient, userClient } from '../_shared/supabase.ts';
import { type DeskRow, executeSearchDeskRows } from '../_shared/tools/searchDeskRows.ts';
import {
  type CreditsGate,
  type DocumentModule,
  type HandlerDeps,
  handleResearchChat,
  type RetrievalContext,
} from './handler.ts';
import { createHybridFlagCache, HYBRID_FLAG_KEY, HYBRID_FLAG_READ_TIMEOUT_MS, type HybridFlagCache } from './hybridFlag.ts';
import { rpcTurnStore } from './persistence.ts';
import { resolvePersona } from './persona.ts';

export const NETWORK_TIMEOUT_MS = 4_000;
/** settle_turn_credits' limit (AI credits spec §3 step 4). reserve_turn_credits shares
 * NETWORK_TIMEOUT_MS with lookup and claim: it is one RPC under one wallet row lock, which only
 * another reserve or a settle holds, each bounded, and a turn that cannot be checked in 4 s fails
 * closed with 503 rather than keeping the reader waiting. */
export const SETTLE_TIMEOUT_MS = 3_000;
/** OpenRouter's per-generation record, which carries total_cost (AI credits spec §3.1). It answers
 * 404 until the record exists: 6-15 s after a stream ended, in the 2026-10-14 probe. */
export const OPENROUTER_GENERATION_URL = 'https://openrouter.ai/api/v1/generation';
/** PostgREST's max_rows. A read by id returns at most one row per id, so a page of ids is never truncated. */
// 100 uuids keep the PostgREST query URL near 3.7 KB, well inside gateway URL limits.
export const PAGE_EVIDENCE_IDS = 100;
// The storage path is deliberately not selected: nothing downstream of this
// read needs it, and the model must never see one (chunk-contract spec).
const BLOCK_COLUMNS = 'id,document_id,extract_hash,page_number,x0,y0,x1,y1';
const PRIVATE_BLOCK_COLUMNS = 'id,document_id:file_id,extract_hash,page_number,x0,y0,x1,y1';
const IMAGE_COLUMNS = 'id,document_id,extract_hash,page_number,sha256,mime';
/** Which desk modules have indexed documents. Per-isolate; only an ingest moves it. */
let documentModulesCache: DocumentModule[] | null = null;
/** The `hybrid_search` switch (F288), per isolate: 15 s when read, 5 s when unreadable. */
const hybridFlagCache = createHybridFlagCache({
  now: () => Date.now(),
  onFailure: (kind) => log('research.hybrid_flag_read_failed', { kind, scope: 'nclt' }),
});
/**
 * The per-desk switches (F393), one cache per desk, same windows. Bounded by the number of desks. A failed read is logged
 * with the kind of error and the label `desk`: never the desk's name or anything from the question.
 */
const hybridDeskFlagCaches = new Map<string, HybridFlagCache>();
const hybridDeskFlagCache = (desk: string): HybridFlagCache => {
  let cache = hybridDeskFlagCaches.get(desk);
  if (!cache) {
    cache = createHybridFlagCache({
      now: () => Date.now(),
      onFailure: (kind) => log('research.hybrid_flag_read_failed', { kind, scope: 'desk' }),
    });
    hybridDeskFlagCaches.set(desk, cache);
  }
  return cache;
};
export const resetHybridFlagCache = (): void => {
  hybridFlagCache.reset();
  hybridDeskFlagCaches.clear();
};
export interface Runtime {
  userClient: typeof userClient;
  serviceClient: typeof serviceClient;
  fetch: typeof fetch;
  env(name: string): string | undefined;
  readPersona(file: string): Promise<string>;
  timeoutMs: number;
  settleTimeoutMs: number;
  sleep?(ms: number, signal: AbortSignal): Promise<void>;
  waitUntil?(work: Promise<unknown>): void;
}
function runtime(overrides: Partial<Runtime>): Runtime {
  return {
    userClient,
    serviceClient,
    fetch: (...args) => fetch(...args),
    env: (name) => Deno.env.get(name),
    // Resolved from the bundled JSON, never the filesystem: a runtime read is
    // outside the deploy's import graph, so the markdown is not uploaded and
    // every turn fails with `path not found` before a model is called.
    readPersona: (file) =>
      Promise.resolve(personaPrompt(file) ?? personaPrompt('analyst.md') ?? ''),
    timeoutMs: NETWORK_TIMEOUT_MS,
    settleTimeoutMs: SETTLE_TIMEOUT_MS,
    waitUntil: (work) =>
      (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime?.waitUntil(work),
    ...overrides,
  };
}
/** Timeouts can leave a committed RPC behind. Never retry here: the caller
 * recovers with the same durable owner/key, including after a claim timeout. */
async function bounded<T>(run: (signal: AbortSignal) => PromiseLike<T>, ms: number, parent?: AbortSignal): Promise<T> {
  parent?.throwIfAborted();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    stop = () => {
      controller.abort();
      reject(parent?.reason ?? new HttpError(503, 'Research service unavailable'));
    };
    parent?.addEventListener('abort', stop, { once: true });
    timer = setTimeout(() => {
      controller.abort();
      reject(new HttpError(503, 'Research service unavailable'));
    }, ms);
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return run(controller.signal);
      }),
      aborted,
    ]);
  } catch (e) {
    // The 503 sent to the caller stays deliberately generic, but the reason must
    // not be lost server-side: this wrapper covers every database query and RPC,
    // so discarding it made a permission error, a missing column and a genuine
    // timeout all indistinguishable.
    if (!parent?.aborted) {
      log('research.bounded_failed', {
        timeout_ms: ms,
        kind: (e as Error)?.name ?? 'unknown',
        message: String((e as Error)?.message ?? e).slice(0, 300),
      });
    }
    throw parent?.aborted ? parent.reason : new HttpError(503, 'Research service unavailable');
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', stop);
  }
}
function number(value: unknown): number | null {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}
/** A credit amount: any finite number, negative included (a balance may be in debt). */
function credits(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function scalar(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value)
    ? value
    : null;
}
function metadata(payload: Record<string, unknown>, generation: string | null): AttemptMetadata {
  const u = payload.usage && typeof payload.usage === 'object' ? payload.usage as Record<string, unknown> : null;
  const observed = (v: unknown) => typeof v === 'number' ? number(v) : null;
  const usage = u
    ? {
      prompt_tokens: observed(u.prompt_tokens),
      completion_tokens: observed(u.completion_tokens),
      total_tokens: observed(u.total_tokens),
      ...(observed(u.cost) === null ? {} : { cost: observed(u.cost)! }),
    }
    : null;
  return {
    served: scalar(payload.model),
    generationId: scalar(payload.id) ?? scalar(generation),
    provider: scalar(payload.provider),
    usage,
  };
}
/** Local to query retrieval: ingestion keeps its existing batching behavior.
 * Validate before marking success; shared embedTexts' inferred cost/zeros are
 * never used as observed usage for accounting.
 * F296: embedTexts retries a provider's answer, but a call that never answers
 * throws straight through it. One such call is retried per query; embedding
 * writes nothing, so unlike the RPCs in bounded() a retry cannot double a write. */
export async function embedQuery(query: string, context: RetrievalContext, r: Runtime, apiKey: string) {
  let noResponseRetried = false;
  const callProvider = async (url: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    context.signal.throwIfAborted();
    let attempt: ReturnType<RetrievalContext['beginEmbeddingAttempt']> | undefined;
    let responded = false;
    try {
      return await bounded(
        async (signal) => {
          context.signal.throwIfAborted();
          attempt = context.beginEmbeddingAttempt(EMBED_MODEL);
          const response = await r.fetch(url, { ...(init ?? {}), signal });
          responded = true;
          context.signal.throwIfAborted();
          attempt.observe(metadata({}, response.headers.get('x-generation-id')));
          const payload = await response.json().catch(() => ({}));
          context.signal.throwIfAborted();
          const data = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
          attempt.observe(metadata(data, response.headers.get('x-generation-id')));
          if (response.ok) {
            const vectors = data.data as { index: unknown; embedding: unknown }[];
            if (
              !servedModelMatches(String(data.model ?? '')) || !Array.isArray(vectors) || vectors.length !== 1 ||
              vectors[0]?.index !== 0 ||
              !Array.isArray(vectors[0].embedding) || vectors[0].embedding.length !== EMBED_DIMS ||
              !vectors[0].embedding.every((v) => typeof v === 'number' && Number.isFinite(v))
            ) throw new Error('Invalid query embedding');
          }
          signal.throwIfAborted();
          attempt.finish(response.ok ? 'success' : 'error');
          return new Response(JSON.stringify(data), {
            status: response.status,
            headers: { 'content-type': 'application/json' },
          });
        },
        r.timeoutMs,
        context.signal,
      );
    } catch (error) {
      attempt?.finish(context.signal.aborted ? 'aborted' : 'error');
      if (responded || noResponseRetried) throw error;
      noResponseRetried = true;
      return await callProvider(url, init);
    }
  };
  const result = await embedTexts({
    apiKey,
    fetch: callProvider,
    sleep: (ms) =>
      bounded(
        (signal) =>
          r.sleep ? r.sleep(ms, signal) : new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              signal.removeEventListener('abort', abort);
              resolve();
            }, ms);
            const abort = () => {
              clearTimeout(timer);
              reject(signal.reason);
            };
            signal.addEventListener('abort', abort, { once: true });
          }),
        Math.max(ms + 100, r.timeoutMs),
        context.signal,
      ),
  }, [query]);
  context.signal.throwIfAborted();
  return { vector: result.vectors[0], model: result.model };
}
export function createDependencies(req: Request, overrides: Partial<Runtime> = {}): HandlerDeps {
  const r = runtime(overrides);
  let owner: string | null = null;
  let asCaller: SupabaseClient | null = null;
  const caller = () => {
    if (!owner || !asCaller) throw new HttpError(401, 'Sign in required');
    return asCaller;
  };
  const service = () => {
    caller();
    return r.serviceClient();
  };
  const observedCancellations = new Map<string, string>();
  async function query<T>(
    run: (signal: AbortSignal) => PromiseLike<{ data: T | null; error: unknown }>,
    signal?: AbortSignal,
    ms = r.timeoutMs,
  ): Promise<T> {
    const result = await bounded(run, ms, signal);
    if (result.error) {
      // PostgREST reports failures as a value rather than a throw, so this
      // branch never reached the catch above and wrote nothing anywhere.
      const err = result.error as { message?: string; code?: string; details?: string; hint?: string };
      log('research.query_failed', {
        code: err?.code ?? null,
        message: String(err?.message ?? '').slice(0, 300),
        details: String(err?.details ?? '').slice(0, 200),
        hint: String(err?.hint ?? '').slice(0, 200),
      });
      throw new HttpError(503, 'Research service unavailable');
    }
    return result.data as T;
  }
  async function resolveLawKeys(keys: string[]) {
    const rows: { document_key: string; document_id: string }[] = [];
    // Twelve pins plus a selected record can exceed the RPC's per-call bound.
    for (let i = 0; i < keys.length; i += 12) {
      const data = await query((signal) => caller().rpc('law_resolve_document_keys', { p_keys: keys.slice(i, i + 12) }).abortSignal(signal));
      rows.push(...(data ?? []));
    }
    return rows;
  }
  async function resolveRecordKeys(keys: string[]) {
    const rows: { document_key: string; document_id: string | null; coverage: string }[] = [];
    for (let i = 0; i < keys.length; i += 24) {
      const data = await query(signal => caller().rpc('record_resolve_document_keys', { p_keys: keys.slice(i, i + 24) }).abortSignal(signal));
      rows.push(...(data ?? []));
    }
    return rows;
  }
  const persistence = rpcTurnStore({
    rpc: (fn, args) => {
      if (!owner || args.p_user_id !== owner) throw new HttpError(403, 'Turn owner mismatch');
      return bounded((signal) => service().rpc(fn, args).abortSignal(signal), r.timeoutMs);
    },
  });
  // AI credits (spec §3, §12): service-role RPCs for the verified owner only. Anything but a
  // well-formed answer rejects, so the handler fails closed.
  const creditRpc = (fn: string, userId: string, args: Record<string, unknown>, ms: number) => {
    if (!owner || userId !== owner) throw new HttpError(403, 'Turn owner mismatch');
    return query<unknown>((signal) => service().rpc(fn, { p_user: userId, ...args }).abortSignal(signal), undefined, ms);
  };
  // Enforced for everyone (owner, 2026-10-14): p_enforced is always true, so a blocked reserve
  // creates no hold and the handler answers 402.
  const creditsGate: CreditsGate = {
    reserve: async (userId, turnKey) => {
      const data = await creditRpc('reserve_turn_credits', userId, { p_turn_key: turnKey, p_enforced: true }, r.timeoutMs);
      const answer = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
      if (typeof answer?.ok !== 'boolean') throw new Error('Invalid credit reservation');
      return { ok: answer.ok, balance: credits(answer.balance) };
    },
    settle: async (userId, turnKey) => {
      const data = await creditRpc('settle_turn_credits', userId, { p_turn_key: turnKey }, r.settleTimeoutMs);
      const answer = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
      if (answer?.state === 'pending') return { state: 'pending', credits: null };
      if ((answer?.state === 'charged' || answer?.state === 'free') && credits(answer.credits) !== null) {
        return { state: answer.state, credits: credits(answer.credits) };
      }
      throw new Error('Invalid credit settlement');
    },
  };
  return {
    credits: creditsGate,
    requireUser: async (request) => {
      const verified = await requireUser(request, async (token) => {
        asCaller = r.userClient(token);
        const response = await bounded(() => asCaller!.auth.getUser(token), r.timeoutMs);
        return response.error ? null : response.data.user;
      });
      owner = verified.userId;
      return verified;
    },
    persistence,
    models: async () =>
      await query((signal) =>
        caller().from('ai_models').select('model_id,label,efforts,is_default,tier,min_plan,params').eq('enabled', true).order(
          'sort_order',
          { ascending: true },
        ).abortSignal(signal)
      ) ?? [],
    // F150: the plan comes from the database with the service client, for the verified owner only.
    plan: async (userId) => {
      if (!owner || userId !== owner) throw new HttpError(403, 'Turn owner mismatch');
      const row = await query((signal) =>
        service().rpc('billing_effective_profile_manual', { p_user: userId }).abortSignal(signal)
      );
      if (!row) return row;
      // Asked as the caller, so the answer is about this bearer, not the service key.
      const admin = (await query((signal) => caller().rpc('is_platform_admin').abortSignal(signal))) === true;
      return { ...row, admin };
    },
    pricing: async (model) => {
      const row = await query<{ prompt_usd: unknown; completion_usd: unknown } | null>((signal) =>
        service().from('model_pricing').select('prompt_usd,completion_usd').eq('model_id', model).abortSignal(signal)
          .maybeSingle()
      );
      return row ? { prompt_usd: number(row.prompt_usd), completion_usd: number(row.completion_usd) } : null;
    },
    canEditPersona: async (userId) => {
      if (userId !== owner) return false;
      return (await query(signal => service().rpc('persona_admin_access', { p_actor: userId }).abortSignal(signal))) === true;
    },
    persona: async (userId, probe, override, report) => {
      if (userId !== owner) throw new HttpError(403, 'Turn owner mismatch');
      return await resolvePersona(probe, {
        profilePersona: async () => {
          const row = await query<{ persona: string | null } | null>((signal) =>
            caller().from('user_profiles').select('persona').eq('user_id', userId).abortSignal(signal).maybeSingle()
          );
          return row?.persona;
        },
        // Asked as the caller, so the answer is about this bearer, not the service key.
        isAdmin: async () => (await query((signal) => caller().rpc('is_platform_admin').abortSignal(signal))) === true,
        readPersona: async (file) => {
          let published = false;
          const resolved = await resolvePersonaPrompt(file, {
            published: async () => {
              published = (await query(signal => service().rpc('persona_published_access', { p_actor: userId }).abortSignal(signal))) === true;
              return published;
            },
            canEdit: async () => (await query(signal => service().rpc('persona_admin_access', { p_actor: userId }).abortSignal(signal))) === true,
            active: async () => {
              const entry = PERSONA_MAP.find(p => p.prompt === file);
              return await query(signal => service().rpc('persona_active', {
                p_actor: userId, p_persona: entry?.db,
              }).abortSignal(signal)) as {id:string; text:string} | null;
            },
            bundled: () => bounded(() => r.readPersona(file), r.timeoutMs),
          }, override);
          const { text, ...meta } = resolved;
          if (published || resolved.source === 'editor_test') report?.(meta);
          if (resolved.reason) log('persona.fallback', { user_id: userId, ...meta });
          return published || resolved.source === 'editor_test' ? text : text.trim();
        },
      });
    },
    catalogue: deskCatalogBlock,
    documentModules: async () => {
      // Cached for the life of the isolate. The set changes only when documents
      // are ingested, and a stale-by-one-isolate list is far cheaper than a
      // distinct scan on every turn. It used to read one desk_feature per
      // document and fold them here, which PostgREST's max_rows (1,000) cut
      // short of the corpus's 2,338 documents, so a module whose documents
      // sorted late could vanish. document_modules() returns the distinct
      // (desk_tier, desk_feature) pairs instead: a handful of rows.
      if (documentModulesCache) return documentModulesCache;
      const rows = await query((signal) => caller().rpc('document_modules').abortSignal(signal)) as
        | { desk_tier: unknown; desk_feature: unknown }[]
        | null;
      const modules: DocumentModule[] = [];
      for (const r of Array.isArray(rows) ? rows : []) {
        // Verbatim, not trimmed: a feature scope filters on these exact values.
        if (typeof r?.desk_tier !== 'string' || typeof r.desk_feature !== 'string') continue;
        if (!r.desk_tier.trim() || !r.desk_feature.trim()) continue;
        modules.push({ desk_tier: r.desk_tier, desk_feature: r.desk_feature });
      }
      if (modules.length) documentModulesCache = modules;
      return modules;
    },
    db: {
      recentMessages: async (conversationId, excluded) => {
        const data = await query((signal) => {
          let q = caller().from('chat_messages').select('role,content,created_at').eq('conversation_id', conversationId)
            .eq('user_id', owner!);
          for (const id of excluded) q = q.neq('id', id);
          return q.order('created_at', { ascending: false }).limit(40).abortSignal(signal);
        });
        return (data ?? []).reverse().map((m) => ({
          role: m.role as 'user' | 'assistant',
          content: String(m.content ?? ''),
        }));
      },
      cancelRequestedSince: async (id, since) => {
        const row = await query<{ cancel_requested_at: string | null } | null>((signal) =>
          caller().from('chat_cancellations').select('cancel_requested_at').eq('conversation_id', id).eq(
            'user_id',
            owner!,
          ).abortSignal(signal).maybeSingle()
        );
        const at = row?.cancel_requested_at;
        if (typeof at === 'string' && Date.parse(at) >= Date.parse(since)) {
          observedCancellations.set(id, at);
          return true;
        }
        return false;
      },
      clearCancellation: async (id) => {
        const timestamp = observedCancellations.get(id);
        if (!timestamp) return;
        await query((signal) =>
          caller().from('chat_cancellations').delete().eq('conversation_id', id).eq('user_id', owner!).eq(
            'cancel_requested_at',
            timestamp,
          ).abortSignal(signal)
        );
        if (observedCancellations.get(id) === timestamp) observedCancellations.delete(id);
      },
      resolveDocumentScope: async ({ keys, ids, signal }) => {
        signal?.throwIfAborted();
        const lawKeys = keys.filter(key => key.startsWith('law-record:'));
        const recordKeys = [...new Set([...keys.filter(key => key.startsWith('desk-record:')), ...ids.map(id => `document-id:${id}`)])];
        const legacyKeys = keys.filter(key => !key.startsWith('law-record:') && !key.startsWith('desk-record:'));
        type Row = { document_key: string; document_id: string | null; coverage: string };
        const reads: Promise<Row[]>[] = [];
        if (legacyKeys.length) reads.push(query<{ id: string; document_key: string }[]>((s) => caller().from('documents')
          .select('id,document_key:metadata->>document_key').in('metadata->>document_key', legacyKeys)
          .not('indexed_at', 'is', null).abortSignal(s), signal).then(rows =>
            (rows ?? []).map(row => ({ document_key: row.document_key, document_id: row.id, coverage: 'full' }))));
        for (let i = 0; i < lawKeys.length; i += 12) {
          const batch = lawKeys.slice(i, i + 12);
          reads.push(query<{ document_key: string; document_id: string }[]>((s) => caller().rpc('law_resolve_document_keys', { p_keys: batch }).abortSignal(s), signal)
            .then(rows => (rows ?? []).map(row => ({ ...row, coverage: 'full' }))));
        }
        for (let i = 0; i < recordKeys.length; i += 24) {
          const batch = recordKeys.slice(i, i + 24);
          reads.push(query<Row[]>((s) => caller().rpc('record_resolve_document_keys', { p_keys: batch }).abortSignal(s), signal)
            .then(rows => rows ?? []));
        }
        const settled = await Promise.allSettled(reads);
        signal?.throwIfAborted();
        const byKey: Record<string, { coverage: string; ids: string[] }> = {};
        for (const read of settled) {
          if (read.status !== 'fulfilled') continue; // Failed batch is unknown, never absence.
          for (const row of read.value) {
            const entry = byKey[row.document_key] ??= { coverage: row.coverage, ids: [] };
            if (row.document_id && !entry.ids.includes(row.document_id)) entry.ids.push(row.document_id);
          }
        }
        return { byKey, ids: [...new Set(Object.values(byKey).flatMap(row => row.ids))] };
      },
      resolveDocumentIds: async ({ keys, ids }) => {
        // Two reads rather than one `or`: a key is free text, and PostgREST's
        // `or` grammar would need it quoted. Both keep only indexed documents,
        // so a key and an id that name nothing searchable resolve the same way.
        const indexed = (column: string, values: string[]) =>
          values.length
            ? query((signal) =>
              caller().from('documents').select('id').in(column, values).not('indexed_at', 'is', null)
                .abortSignal(signal)
            )
            : Promise.resolve([] as { id: string }[]);
        const lawKeys = keys.filter((key) => key.startsWith('law-record:'));
        const [byKey, byId, law, records] = await Promise.all([
          indexed('metadata->>document_key', keys.filter((key) => !key.startsWith('law-record:') && !key.startsWith('desk-record:'))), resolveRecordKeys(ids.map(id => `document-id:${id}`)).then(rows => rows.filter(row => row.document_id).map(row => ({id:row.document_id!}))),
          resolveLawKeys(lawKeys),
          resolveRecordKeys(keys.filter(key => key.startsWith('desk-record:'))),
        ]);
        return [...new Set([...(byKey ?? []), ...(byId ?? []), ...(law ?? []).map((row: { document_id: string }) => ({ id: row.document_id })), ...records.filter(row => row.document_id).map(row => ({ id: row.document_id! }))].map((d) => String(d.id)))];
      },
      indexedDocumentKeys: async (keys) => {
        // web-search spec §1: the keys that name an indexed document. Same filter as
        // resolveDocumentIds, so "has embeddings" and "is searchable" cannot disagree.
        if (!keys.length) return [];
        const lawKeys = keys.filter((key) => key.startsWith('law-record:'));
        const legacyKeys = keys.filter((key) => !key.startsWith('law-record:') && !key.startsWith('desk-record:'));
        const [legacy, law, records] = await Promise.all([
          legacyKeys.length ? query((signal) => caller().from('documents').select('document_key:metadata->>document_key')
            .in('metadata->>document_key', legacyKeys).not('indexed_at', 'is', null).abortSignal(signal)) : Promise.resolve([]),
          resolveLawKeys(lawKeys),
          resolveRecordKeys(keys.filter(key => key.startsWith('desk-record:'))),
        ]);
        return [...new Set([...legacy ?? [], ...law ?? [], ...records.filter(row => row.coverage === 'full')].map((d) => String((d as { document_key: unknown }).document_key ?? '')).filter(Boolean))];
      },
      webSearchOverride: async (conversationId, requested) => {
        // The reader's own client: conversations RLS limits both the read and the write to the
        // owner's conversation (migration 0002's conversations_update).
        if (typeof requested === 'boolean') {
          await query((signal) =>
            caller().from('conversations').update({ web_search: requested }).eq('id', conversationId).eq('user_id', owner!)
              .abortSignal(signal)
          );
          return requested;
        }
        const row = await query<{ web_search: boolean | null } | null>((signal) =>
          caller().from('conversations').select('web_search').eq('id', conversationId).eq('user_id', owner!)
            .abortSignal(signal).maybeSingle()
        );
        return typeof row?.web_search === 'boolean' ? row.web_search : null;
      },
      findDeskRow: async (tier, feature, key) => {
        const row = await query((signal) =>
          caller().from('desk_rows').select('tier,feature,row_key,row,record_text,document_key,snapshot_at').eq(
            'tier',
            tier,
          ).eq('feature', feature).eq('row_key', key).abortSignal(signal).maybeSingle()
        ) as DeskRow | null;
        return row ? { ...row, document_key: recordDocumentKey(row.tier, row.feature, row.row_key) } : null;
      },
    },
    telemetry: {
      logModelCall: async (row) => {
        if (row.user_id !== owner) throw new HttpError(403, 'Turn owner mismatch');
        const data = await query<{ id: string } | null>((signal) =>
          service().from('model_call_logs').insert(row).select('id').abortSignal(signal).single()
        );
        return data?.id ?? null;
      },
      logTurnTraces: async (rows) => {
        if (rows.some((row) => row.user_id !== owner)) throw new HttpError(403, 'Turn owner mismatch');
        if (rows.length) await query((signal) => service().from('chat_turn_traces').insert(rows).abortSignal(signal));
      },
      // A cost found after the turn (spec §3.1), on the row the flush inserted, by its id. Only a row
      // still without a cost is touched, so a figure is never overwritten; the hold's sweep charges it.
      saveGenerationCost: async (id, cost, rawUsage) => {
        await query((signal) =>
          service().from('model_call_logs').update({ cost_usd: cost, raw_usage: rawUsage }).eq('id', id)
            .eq('user_id', owner!).is('cost_usd', null).abortSignal(signal)
        );
      },
    },
    stream: (request) => streamChat({ fetch: r.fetch, apiKey: r.env('OPENROUTER_API_KEY') ?? '' }, request),
    // The round Stop cut off (spec §3.1): one lookup of its cost. The background job owns the
    // schedule and the bound (`signal`). Not there yet (404), any other answer, or a cost that is not
    // a finite non-negative number is null, which never means free.
    generationCost: async (id, signal) => {
      const apiKey = r.env('OPENROUTER_API_KEY');
      if (!apiKey) return null;
      try {
        const response = await r.fetch(`${OPENROUTER_GENERATION_URL}?id=${encodeURIComponent(id)}`, {
          headers: { authorization: `Bearer ${apiKey}` },
          signal,
        });
        if (!response.ok) {
          await response.body?.cancel();
          return null;
        }
        const body = await response.json().catch(() => null) as { data?: { total_cost?: unknown } } | null;
        const cost = body?.data?.total_cost;
        return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null;
      } catch {
        return null;
      }
    },
    searchDocuments: async (args, ids, context) => {
      caller();
      if (!context) throw new Error('Retrieval context required');
      const chunks = await search({
        onTiming: context.onTiming,
        embed: (q) => embedQuery(q, context, r, r.env('OPENROUTER_API_KEY') ?? ''),
        signal: context.signal,
        hybrid: {
          // Read with the caller's own client (app_flags is readable by authenticated users) under its own short
          // bound, and not under the turn's signal: a Stop must not be cached as "unreadable".
          config: (deskFeature) => deskFeature === HYBRID_FEATURE
            ? hybridFlagCache.get(async () => {
              const flag = await bounded(
                (signal) => caller().from('app_flags').select('value').eq('key', HYBRID_FLAG_KEY).abortSignal(signal).maybeSingle(),
                HYBRID_FLAG_READ_TIMEOUT_MS,
              );
              if (flag.error) throw new Error('app_flags read failed');
              return (flag.data as { value?: unknown } | null)?.value;
            })
            // F393: every other desk has its own row in hybrid_search_desks (absent: off). The row's columns are the
            // shape of the hybrid_search value, so one parser reads both.
            : hybridDeskFlagCache(deskFeature).get(async () => {
              const flag = await bounded(
                (signal) =>
                  caller().from('hybrid_search_desks').select('enabled,hybrid_ms,fallback_ms').eq('desk_feature', deskFeature)
                    .abortSignal(signal).maybeSingle(),
                HYBRID_FLAG_READ_TIMEOUT_MS,
              );
              if (flag.error) throw new Error('hybrid_search_desks read failed');
              return flag.data ?? undefined;
            }),
        },
        onPath: (info) => {
          if (info.path === 'hybrid_fallback') {
            // Counts, a reason and the kind of switch (never the desk's name): never the query, the user, or an error message.
            log('research.hybrid_fallback', {
              scope: args.desk_feature === HYBRID_FEATURE ? 'nclt' : 'desk',
              reason: info.fallbackReason,
              hybrid_ms: info.hybridMs,
              fallback_ms: info.fallbackMs,
              code: info.errorCode ?? null,
            });
          }
          context.onPath?.(info);
        },
        rpc: async (fn, a, budgetMs) => {
          const result = await bounded((signal) => caller().rpc(fn, a).abortSignal(signal), budgetMs ?? r.timeoutMs, context.signal);
          if (result.error) return result;
          // The RPC has answered; a failure of the role lookup is not the RPC's, so search() must not repeat the search.
          // F455: a private file's rows get its name (its citation's title) from the caller's own files.
          if (fn === 'match_user_files') {
            const named = await hydrateFileNames(result.data ?? [], async ids =>
              await query<{ id: string; name?: unknown }[] | null>((signal) =>
                caller().from('user_files').select('id,name').in('id', ids).abortSignal(signal), context.signal) ?? [])
              .catch(afterRpcFailure);
            return { data: named, error: null };
          }
          const data = await hydrateDocumentRoles(result.data ?? [], async ids =>
            await query<{ id: string; metadata?: unknown }[] | null>((signal) =>
              caller().from('documents').select('id,metadata').in('id', ids).not('indexed_at', 'is', null)
                .abortSignal(signal), context.signal) ?? []).catch(afterRpcFailure);
          return { data, error: null };
        },
      }, { query: args.query, deskTier: args.desk_tier, deskFeature: args.desk_feature, documentIds: ids, topK: context.topK, privateFileIds: context.privateFileIds, scope: context.scope });
      return await hydrateLawContext(chunks, async id =>
        await query<LawContextRow[] | null>((signal) => caller().from('document_chunks')
          .select('id,document_id,chunk_index,char_from,char_to,content,source_kind,page_number,block_ids,image_ids').eq('document_id', id)
          .order('chunk_index', { ascending: true }).limit(LAW_CONTEXT_CHUNKS)
          .abortSignal(signal), context.signal) ?? []);
    },
    searchDeskRows: async (args, context) => {
      caller();
      if (!context) throw new Error('Retrieval context required');
      return await executeSearchDeskRows({
        rpc: (fn, a) => bounded((signal) => caller().rpc(fn, a).abortSignal(signal), r.timeoutMs, context.signal),
      }, args);
    },
    pageEvidence: async ({ blockIds, imageIds, privateBlockIds = [] }, signal) => {
      const own = caller();
      // One bounded service-role select per table, by id; paged only past
      // PAGE_EVIDENCE_IDS ids. The handler asks for the cited chunks' ids only.
      const read = async <T>(table: string, columns: string, ids: string[]): Promise<T[]> => {
        const out: T[] = [];
        for (let i = 0; i < ids.length; i += PAGE_EVIDENCE_IDS) {
          const page = ids.slice(i, i + PAGE_EVIDENCE_IDS);
          const rows = await query(
            (s) => service().from(table).select(columns).in('id', page).abortSignal(s),
            signal,
          );
          if (Array.isArray(rows)) out.push(...(rows as T[]));
        }
        return out;
      };
      // F552: the reader's own files' blocks are read as the reader, so RLS (owner only) decides what comes back; the
      // ids come from the reader's own chunks (match_user_files). file_id is read as document_id, which is what a
      // private chunk's document_id holds.
      const readOwn = async (ids: string[]): Promise<PageBlockRow[]> => {
        const out: PageBlockRow[] = [];
        for (let i = 0; i < ids.length; i += PAGE_EVIDENCE_IDS) {
          const page = ids.slice(i, i + PAGE_EVIDENCE_IDS);
          const rows = await query(
            (s) => own.from('user_file_page_blocks').select(PRIVATE_BLOCK_COLUMNS).in('id', page).abortSignal(s),
            signal,
          );
          if (Array.isArray(rows)) out.push(...(rows as PageBlockRow[]));
        }
        return out;
      };
      const [blocks, images, privateBlocks] = await Promise.all([
        read<PageBlockRow>('document_page_blocks', BLOCK_COLUMNS, blockIds),
        read<PageImageRow>('document_page_images', IMAGE_COLUMNS, imageIds),
        readOwn(privateBlockIds),
      ]);
      return { blocks: [...blocks, ...privateBlocks], images };
    },
    repairModel: r.env('AI_REPAIR_MODEL') ?? '',
    presearch: true,
    headers: corsHeaders(req),
    waitUntil: r.waitUntil,
    today: () =>
      new Date().toLocaleDateString('en-IN', {
        timeZone: 'Asia/Kolkata',
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }) + ' (IST)',
  };
}
export function createResearchHandler(overrides: Partial<Runtime> = {}) {
  return async (req: Request): Promise<Response> => {
    const pre = preflight(req);
    if (pre) return pre;
    try {
      return await handleResearchChat(req, createDependencies(req, overrides));
    } catch (error) {
      return errorResponse(error, corsHeaders(req));
    }
  };
}
if (import.meta.main) Deno.serve(createResearchHandler());
