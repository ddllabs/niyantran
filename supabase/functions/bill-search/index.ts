import { embedTexts } from '../_shared/embed.ts';
import { hydrateDocumentRoles } from '../_shared/retrieval.ts';
import { serviceClient, userClient } from '../_shared/supabase.ts';
import { sha256Hex } from '../_shared/textNormalise.ts';
import { BILL_FEATURE, handleBillSearch } from './handler.ts';

// Reuse the cross-instance counter, with isolated keys for this search surface.
async function rateHit(bucket: string, limit: number, signal: AbortSignal) {
  const { data, error } = await serviceClient().rpc('analytics_rate_hit', {
    p_bucket: bucket,
    p_limit: limit,
    p_window_seconds: 60,
  }).abortSignal(signal);
  if (error || typeof data !== 'boolean') throw new Error('search admission unavailable');
  return data;
}

Deno.serve((req) =>
  handleBillSearch(req, {
    admit: async (userId, signal) => {
      const key = await sha256Hex(userId);
      if (!await rateHit('bill-search:user:' + key, 12, signal)) return false;
      return await rateHit('bill-search:global', 120, signal);
    },
    embed: async (query, signal) => {
      const apiKey = Deno.env.get('OPENROUTER_API_KEY');
      if (!apiKey) throw new Error('embedding unavailable');
      const result = await embedTexts({ fetch, apiKey, signal }, [query]);
      const vector = result.vectors[0];
      if (!vector?.every(Number.isFinite)) throw new Error('invalid embedding');
      return { vector, model: result.model };
    },
    match: async (token, args, signal) => {
      const client = userClient(token);
      const result = await client.rpc('match_documents', args).abortSignal(signal);
      if (result.error) return result;
      const data = await hydrateDocumentRoles(result.data ?? [], async (ids) => {
        const read = await client.from('documents').select('id,metadata').in('id', ids)
          .eq('desk_tier', 'national').eq('desk_feature', BILL_FEATURE).not('indexed_at', 'is', null)
          .abortSignal(signal);
        if (read.error) throw new Error('document metadata unavailable');
        return read.data ?? [];
      });
      return { data, error: null };
    },
  })
);
