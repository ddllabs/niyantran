import { requireUser } from '../_shared/auth.ts';
import { corsHeaders, preflight } from '../_shared/cors.ts';
import { errorResponse, json } from '../_shared/http.ts';
import { type Chunk, HYBRID_FEATURE, type HybridConfig, type RetrievalDeps, search } from '../_shared/retrieval.ts';
import { normalise } from '../_shared/textNormalise.ts';

export const BILL_FEATURE = 'Bill Passage Probability Index';
export const MP_PROFILE_FEATURE = 'MP Profiles & Performance (MPLAD attendance debates)';
const COLLECTIONS = {
  bills: { tier: 'national', feature: BILL_FEATURE },
  questions: { tier: 'national', feature: 'Parliamentary Question Database' },
  law: { tier: 'law', feature: HYBRID_FEATURE },
  regulatory: { tier: 'national', feature: 'Regulatory Body Watch (RBI SEBI TRAI CCI)' },
  'mp-profiles': { tier: 'national', feature: MP_PROFILE_FEATURE },
  cabinet: { tier: 'national', feature: 'Cabinet Decisions' },
  budget: { tier: 'national', feature: 'Budget Utilisation & Schemes' },
  industry: { tier: 'national', feature: 'Industry Updates (Ministry Data)' },
  transfers: { tier: 'national', feature: 'Bureaucratic Transfers — AGMUT Cadre' },
};
type Collection = keyof typeof COLLECTIONS;

function isCollection(value: unknown): value is Collection {
  return typeof value === 'string' && Object.hasOwn(COLLECTIONS, value);
}
const MAX_QUERY = 160;
const MAX_DOCUMENTS = 8;

export interface BillSearchDeps {
  origins?: string[];
  authenticate?: typeof requireUser;
  admit(userId: string, signal: AbortSignal): Promise<boolean>;
  embed(query: string, signal: AbortSignal): ReturnType<RetrievalDeps['embed']>;
  lawHybrid?(token: string): Promise<HybridConfig>;
  representativeIds?(token: string, constituency: string, signal: AbortSignal): Promise<string[]>;
  match(
    token: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    fn: 'match_documents' | 'match_documents_hybrid',
  ): ReturnType<RetrievalDeps['rpc']>;
}

function currentConstituency(query: string) {
  const text = normalise(query);
  if (/\b(?:19|20)\d{2}\b/.test(text)) return;
  return /\b(?:who\b.*?\brepresents|which\b.*?\brepresents|(?:who is the|current|sitting) (?:lok sabha )?mp (?:for|from))\s+([\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} '’().-]*?)(?=\s+(?:and|who|in)\s|[,?!;]|$)/iu
    .exec(text)?.[1].trim();
}

function relatedRows(chunks: Chunk[], collection: Collection, query: string) {
  const scope = COLLECTIONS[collection];
  const years = collection === 'transfers' ? new Set(query.match(/\b(?:19|20)\d{2}\b/g)) : new Set<string>();
  const year = years.size === 1 ? [...years][0] : undefined;
  const orderYear = (chunk: Chunk) => /(?:^|\D)[0-3]\d[01]\d((?:19|20)\d{2})(?!\d)/.exec(chunk.title)?.[1];
  const ordered = year
    ? chunks.toSorted((a, b) => Number(orderYear(b) === year) - Number(orderYear(a) === year))
    : chunks;
  const seen = new Set<string>();
  return ordered.flatMap((chunk) => {
    const titleKey = collection === 'bills'
      ? chunk.title?.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
      : undefined;
    const key = titleKey || chunk.document_id;
    if (
      seen.size >= MAX_DOCUMENTS || seen.has(key) ||
      chunk.desk_tier !== scope.tier || chunk.desk_feature !== scope.feature ||
      !chunk.document_id || !chunk.id || !chunk.title || !chunk.content.trim()
    ) return [];
    seen.add(key);
    const body = normalise(chunk.content);
    return [{
      document_id: chunk.document_id,
      title: chunk.title,
      file_url: chunk.file_url,
      document_role: chunk.document_role,
      match_kind: 'semantic',
      excerpt: body.length <= 400 ? body : body.slice(0, 399).trimEnd() + '…',
      chunk_id: chunk.id,
      text_hash: chunk.text_hash,
      char_from: chunk.char_from,
      char_to: chunk.char_to,
    }];
  });
}

export async function handleBillSearch(req: Request, deps: BillSearchDeps): Promise<Response> {
  const options = preflight(req, deps.origins);
  if (options) return options;
  const headers = { ...corsHeaders(req, deps.origins), 'Cache-Control': 'no-store' };
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405, headers);

  let caller;
  try {
    caller = await (deps.authenticate ?? requireUser)(req);
  } catch (error) {
    return errorResponse(error, headers);
  }
  const body = await req.json().catch(() => null);
  const query = typeof body?.query === 'string' ? body.query.trim() : '';
  if (query.length < 2 || query.length > MAX_QUERY) {
    return json({ error: 'Enter a query of 2–160 characters.' }, 400, headers);
  }

  const collection = body?.collection === undefined ? 'bills' : body.collection;
  const selected: unknown = collection === 'all' ? body?.collections : [collection];
  if (
    !Array.isArray(selected) || selected.length === 0 || selected.length > Object.keys(COLLECTIONS).length ||
    !selected.every(isCollection) || new Set(selected).size !== selected.length
  ) {
    return json({ error: 'Unknown document collection.' }, 400, headers);
  }

  const { userId, token } = caller;
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(6000)]);
  try {
    signal.throwIfAborted();
    if (!await deps.admit(userId, signal)) {
      return json({ error: 'Too many related searches. Try again shortly.' }, 429, headers);
    }
    signal.throwIfAborted();
    const embedding = await deps.embed(query, signal);
    signal.throwIfAborted();
    const lawHybrid = deps.lawHybrid;
    const searchCollection = async (id: Collection) => {
      const scope = COLLECTIONS[id];
      const retrieval: RetrievalDeps = {
        signal,
        embed: () => Promise.resolve(embedding),
        hybrid: id === 'law' && lawHybrid ? { config: () => lawHybrid(token) } : undefined,
        rpc: (fn, args, budgetMs) => {
          signal.throwIfAborted();
          if (fn === 'match_user_files') throw new Error('unexpected retrieval path');
          const timeout = budgetMs === undefined ? signal : AbortSignal.any([signal, AbortSignal.timeout(budgetMs)]);
          return deps.match(token, args, timeout, fn);
        },
      };
      const input = { query, deskTier: scope.tier, deskFeature: scope.feature, topK: 24, scope: 'shared' } as const;
      const constituency = id === 'mp-profiles' ? currentConstituency(query) : undefined;
      const candidates = constituency && deps.representativeIds
        ? await deps.representativeIds(token, constituency, AbortSignal.any([signal, AbortSignal.timeout(900)])).catch(() => [])
        : [];
      // Ambiguous and historical queries keep the existing collection-wide retrieval.
      if (candidates.length === 1) {
        const focused = await search(retrieval, { ...input, documentIds: candidates }).catch(() => []);
        signal.throwIfAborted();
        const rows = relatedRows(focused.filter(chunk => chunk.document_id === candidates[0]), id, query);
        if (rows.length) return rows;
      }
      const chunks = await search(retrieval, input);
      signal.throwIfAborted();
      return relatedRows(chunks, id, query);
    };

    if (collection === 'all') {
      const results = await Promise.allSettled(selected.map(searchCollection));
      if (results.every(result => result.status === 'rejected')) {
        return json({ error: 'Related passages are temporarily unavailable.' }, 503, headers);
      }
      const groups = Object.fromEntries(results.map((result, i) => [
        selected[i], result.status === 'fulfilled' ? result.value : null,
      ]));
      return json({ collection, groups }, 200, headers);
    }

    const rows = await searchCollection(selected[0]);
    return json(collection === 'bills' ? rows : { collection, rows }, 200, headers);
  } catch {
    return json({ error: 'Related passages are temporarily unavailable.' }, 503, headers);
  }
}
