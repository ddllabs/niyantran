// OpenRouter embeddings (RAG spec §C, ADR 0002). One model, one width,
// asserted on every call before anything is stored. Response fields verified
// against OpenRouter's API reference on 2026-09-21:
//   { data: [{ embedding: number[], index: number }], model: string,
//     usage: { prompt_tokens: number, total_tokens: number } }
// Price from GET /api/v1/embeddings/models the same day: prompt 0.00000002 USD/token.

export const EMBED_MODEL = 'openai/text-embedding-3-small';
export const EMBED_DIMS = 1536;
export const EMBED_PRICE_USD_PER_TOKEN = 0.00000002;
export const EMBED_URL = 'https://openrouter.ai/api/v1/embeddings';

/** Request bounds: inputs per request, estimated tokens per request, and per single input. */
export interface EmbedBatchBounds {
  maxCount: number;
  maxTokens: number;
  maxInputTokens: number;
}
export const EMBED_BATCH: Readonly<EmbedBatchBounds> = Object.freeze({ maxCount: 96, maxTokens: 200_000, maxInputTokens: 7_000 });

const MAX_ATTEMPTS = 3;

export interface EmbedResult {
  vectors: number[][];
  model: string;
  promptTokens: number;
  costUsd: number;
  requests: number;
  /** Requests priced at the fixed rate because the reply reported no cost (only with reportedCost). */
  costFallbacks?: number;
}

export class EmbeddingError extends Error {
  /** Cost and tokens already spent by the batches that succeeded before the failure. */
  costUsd: number;
  promptTokens: number;
  status?: number;
  constructor(message: string, spent: { costUsd: number; promptTokens: number }, status?: number) {
    super(message);
    this.costUsd = spent.costUsd;
    this.promptTokens = spent.promptTokens;
    this.status = status;
  }
}

export type EmbedOutageClass = 'rate_limited' | 'server_error' | 'network';

/**
 * A rejection of the fetch itself (no response arrived), marked by markNetworkErrors. The message is fixed:
 * a runtime's own text can carry the request URL.
 */
export class EmbedNetworkError extends Error {
  constructor() {
    super('embeddings request did not complete');
    this.name = 'EmbedNetworkError';
  }
}

/**
 * A fetch that rethrows every rejection as an EmbedNetworkError, so a caller can tell "the request never
 * completed" from a programming error in the code that reads the reply. The ingest worker passes its fetch
 * through this; embedTexts itself is unchanged for other callers. A fetch aborted by its own signal rethrows the
 * signal's reason when that is a TimeoutError or AbortError.
 */
export function markNetworkErrors(inner: typeof fetch): typeof fetch {
  return (async (...args: Parameters<typeof fetch>) => {
    try {
      return await inner(...args);
    } catch {
      // A call aborted through its signal says so: the reason (a TimeoutError or AbortError, still an outage of
      // class network) rather than the generic mark, so the logged error shows it was a time limit.
      const signal = args[1]?.signal;
      const reason = signal?.reason;
      if (signal?.aborted && (reason instanceof Error || reason instanceof DOMException) &&
        (reason.name === 'TimeoutError' || reason.name === 'AbortError')) throw reason;
      throw new EmbedNetworkError();
    }
  }) as typeof fetch;
}

/**
 * Whether a failed embedding call says the provider is unavailable rather than that the request is wrong:
 * HTTP 408, 429 or 5xx (after the call's own attempts), or a marked fetch rejection. Anything else (another
 * 4xx, a malformed or mismatched reply, a bare TypeError, an unknown error) is not an outage and returns
 * null. AbortError and TimeoutError (an EmbedDeps.signal that fired) are recognised too.
 */
export function embedOutageClass(err: unknown): EmbedOutageClass | null {
  if (err instanceof EmbeddingError) {
    if (err.status === 429) return 'rate_limited';
    // 408: the provider timed out waiting for the request; transient, like a 5xx.
    if (err.status === 408) return 'server_error';
    if (err.status !== undefined && err.status >= 500 && err.status <= 599) return 'server_error';
    return null;
  }
  if (err instanceof EmbedNetworkError) return 'network';
  if ((err instanceof Error || err instanceof DOMException) && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
    return 'network';
  }
  return null;
}

export interface EmbedDeps {
  fetch: typeof fetch;
  apiKey: string;
  /** Aborts the call: any request in flight or waiting to be retried ends with the signal's reason. */
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
  /** Overrides for tests; production uses EMBED_BATCH. */
  batch?: Partial<EmbedBatchBounds>;
  /**
   * F415: price each request at the cost OpenRouter reports (`usage.cost`, US dollars) instead of tokens at
   * EMBED_PRICE_USD_PER_TOKEN. A reply without a usable cost falls back to the fixed price and is counted in
   * `costFallbacks`. Off unless a caller asks for it (private-file indexing does).
   */
  reportedCost?: boolean;
}

/**
 * OpenRouter echoes the upstream name without the vendor prefix
 * ('text-embedding-3-small' for 'openai/text-embedding-3-small'), observed on
 * the first live call, 2026-09-21. Both spellings are the one model; anything
 * else is refused.
 */
export function servedModelMatches(served: string): boolean {
  return served === EMBED_MODEL || served === EMBED_MODEL.slice(EMBED_MODEL.indexOf('/') + 1);
}

function estimate(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Split inputs into request-sized batches, preserving order. A single input never exceeds maxInputTokens. */
export function planBatches(inputs: string[], maxCount = EMBED_BATCH.maxCount, maxTokens = EMBED_BATCH.maxTokens): string[][] {
  const batches: string[][] = [];
  let cur: string[] = [];
  let curTokens = 0;
  for (const input of inputs) {
    const t = estimate(input);
    if (cur.length && (cur.length >= maxCount || curTokens + t > maxTokens)) {
      batches.push(cur);
      cur = [];
      curTokens = 0;
    }
    cur.push(input);
    curTokens += t;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

interface ProviderResponse {
  data?: { embedding?: unknown; index?: unknown }[];
  model?: unknown;
  usage?: { prompt_tokens?: unknown; total_tokens?: unknown; cost?: unknown };
  error?: { message?: unknown };
}

async function requestBatch(
  deps: EmbedDeps,
  batch: string[],
  spent: { costUsd: number; promptTokens: number },
): Promise<{ vectors: number[][]; model: string; promptTokens: number; reportedCostUsd: number | null }> {
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let lastStatus = 0;
  let lastMessage = '';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const res = await deps.fetch(EMBED_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${deps.apiKey}`,
        'content-type': 'application/json',
        'http-referer': 'https://niyantran.ai',
        'x-title': 'Niyantran Terminal',
      },
      body: JSON.stringify({ model: EMBED_MODEL, input: batch, encoding_format: 'float' }),
      signal: deps.signal,
    });
    lastStatus = res.status;
    const payload = (await res.json().catch(() => ({}))) as ProviderResponse;
    // An abort while the body was being read is not a reply to interpret.
    deps.signal?.throwIfAborted();
    if (res.status === 429 || res.status >= 500) {
      lastMessage = String(payload?.error?.message ?? `HTTP ${res.status}`);
      if (attempt < MAX_ATTEMPTS) await sleep(500 * attempt);
      deps.signal?.throwIfAborted();
      continue;
    }
    if (!res.ok) {
      throw new EmbeddingError(`embeddings HTTP ${res.status}: ${String(payload?.error?.message ?? 'no detail')}`, spent, res.status);
    }
    const model = typeof payload.model === 'string' ? payload.model : '';
    if (!servedModelMatches(model)) {
      throw new EmbeddingError(`embeddings served by ${model || 'an unnamed model'}, expected ${EMBED_MODEL}`, spent, res.status);
    }
    const data = Array.isArray(payload.data) ? payload.data : [];
    if (data.length !== batch.length) {
      throw new EmbeddingError(`embeddings returned ${data.length} vectors for ${batch.length} inputs`, spent, res.status);
    }
    const ordered: number[][] = new Array(batch.length);
    for (const item of data) {
      const idx = typeof item.index === 'number' ? item.index : -1;
      const vec = item.embedding;
      if (idx < 0 || idx >= batch.length || !Array.isArray(vec)) {
        throw new EmbeddingError('embeddings response item is malformed', spent, res.status);
      }
      if (vec.length !== EMBED_DIMS) {
        throw new EmbeddingError(`embedding width ${vec.length}, expected ${EMBED_DIMS}`, spent, res.status);
      }
      ordered[idx] = vec as number[];
    }
    const promptTokens = Number(payload.usage?.prompt_tokens ?? 0);
    const cost = payload.usage?.cost;
    const reportedCostUsd = typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null;
    return { vectors: ordered, model, promptTokens: Number.isFinite(promptTokens) ? promptTokens : 0, reportedCostUsd };
  }
  throw new EmbeddingError(`embeddings HTTP ${lastStatus} after ${MAX_ATTEMPTS} attempts: ${lastMessage}`, spent, lastStatus);
}

/** Embed every input, in order. Throws EmbeddingError carrying the cost already spent. */
export async function embedTexts(deps: EmbedDeps, inputs: string[]): Promise<EmbedResult> {
  const bounds = { ...EMBED_BATCH, ...deps.batch };
  const maxChars = bounds.maxInputTokens * 4;
  const clamped = inputs.map((s) => (s.length > maxChars ? s.slice(0, maxChars) : s));
  const spent = { costUsd: 0, promptTokens: 0 };
  const vectors: number[][] = [];
  let requests = 0;
  let costFallbacks = 0;
  if (!clamped.length) return { vectors, model: EMBED_MODEL, promptTokens: 0, costUsd: 0, requests, costFallbacks };
  for (const batch of planBatches(clamped, bounds.maxCount, bounds.maxTokens)) {
    const r = await requestBatch(deps, batch, spent);
    requests += 1;
    vectors.push(...r.vectors);
    spent.promptTokens += r.promptTokens;
    if (deps.reportedCost && r.reportedCostUsd !== null) {
      spent.costUsd += r.reportedCostUsd;
    } else {
      if (deps.reportedCost) costFallbacks += 1;
      spent.costUsd += r.promptTokens * EMBED_PRICE_USD_PER_TOKEN;
    }
  }
  return { vectors, model: EMBED_MODEL, promptTokens: spent.promptTokens, costUsd: spent.costUsd, requests, costFallbacks };
}
