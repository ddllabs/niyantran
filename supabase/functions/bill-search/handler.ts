import { requireUser } from '../_shared/auth.ts';
import { corsHeaders, preflight } from '../_shared/cors.ts';
import { errorResponse, json } from '../_shared/http.ts';
import { type Chunk, type RetrievalDeps, search } from '../_shared/retrieval.ts';
import { normalise } from '../_shared/textNormalise.ts';

export const BILL_FEATURE = 'Bill Passage Probability Index';
const MAX_QUERY = 160;
const MAX_DOCUMENTS = 8;

export interface BillSearchDeps {
  origins?: string[];
  authenticate?: typeof requireUser;
  admit(userId: string, signal: AbortSignal): Promise<boolean>;
  embed(query: string, signal: AbortSignal): ReturnType<RetrievalDeps['embed']>;
  match(token: string, args: Record<string, unknown>, signal: AbortSignal): ReturnType<RetrievalDeps['rpc']>;
}

function relatedRows(chunks: Chunk[]) {
  const seen = new Set<string>();
  return chunks.flatMap((chunk) => {
    if (
      seen.size >= MAX_DOCUMENTS || seen.has(chunk.document_id) ||
      chunk.desk_tier !== 'national' || chunk.desk_feature !== BILL_FEATURE ||
      !chunk.document_id || !chunk.id || !chunk.title || !chunk.content.trim()
    ) return [];
    seen.add(chunk.document_id);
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

  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(6000)]);
  try {
    signal.throwIfAborted();
    if (!await deps.admit(caller.userId, signal)) {
      return json({ error: 'Too many related searches. Try again shortly.' }, 429, headers);
    }
    signal.throwIfAborted();
    // Phrase and title results have their own ranking. Retrieve one independent
    // vector list through the same scoped path as AI Research.
    const chunks = await search({
      signal,
      embed: (text) => deps.embed(text, signal),
      rpc: (fn, args) => {
        signal.throwIfAborted();
        if (fn !== 'match_documents') throw new Error('unexpected retrieval path');
        return deps.match(caller.token, args, signal);
      },
    }, { query, deskTier: 'national', deskFeature: BILL_FEATURE, topK: 24, scope: 'shared' });
    signal.throwIfAborted();
    return json(relatedRows(chunks), 200, headers);
  } catch {
    return json({ error: 'Related passages are temporarily unavailable.' }, 503, headers);
  }
}
