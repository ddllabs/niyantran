import { embedTexts } from '../_shared/embed.ts';
import { afterRpcFailure, hydrateDocumentRoles } from '../_shared/retrieval.ts';
import { serviceClient, userClient } from '../_shared/supabase.ts';
import { sha256Hex } from '../_shared/textNormalise.ts';
import { handleBillSearch, MP_PROFILE_FEATURE } from './handler.ts';
import { createHybridFlagCache, HYBRID_FLAG_KEY, HYBRID_FLAG_READ_TIMEOUT_MS } from '../research-chat/hybridFlag.ts';

const lawHybrid = createHybridFlagCache({ now: Date.now });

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
    lawHybrid: (token) =>
      lawHybrid.get(async () => {
        const flag = await userClient(token).from('app_flags').select('value').eq('key', HYBRID_FLAG_KEY)
          .abortSignal(AbortSignal.timeout(HYBRID_FLAG_READ_TIMEOUT_MS)).maybeSingle();
        if (flag.error) throw new Error('Law hybrid flag unavailable');
        return flag.data?.value;
      }),
    representativeIds: async (token, constituency, signal) => {
      const { data, error } = await userClient(token).from('documents').select('id')
        .eq('desk_tier', 'national').eq('desk_feature', MP_PROFILE_FEATURE)
        .eq('metadata->citation->>kind', 'mp_member_record')
        .eq('metadata->citation->>status', 'Sitting')
        .eq('metadata->citation->>house', 'Lok Sabha')
        .ilike('metadata->citation->>constituency', constituency)
        .not('indexed_at', 'is', null).limit(2).abortSignal(signal);
      if (error) throw new Error('Constituency lookup unavailable');
      return (data ?? []).map(row => row.id);
    },
    match: async (token, args, signal, fn) => {
      const client = userClient(token);
      const result = await client.rpc(fn, args).abortSignal(signal);
      if (result.error) return result;
      const data = await hydrateDocumentRoles(result.data ?? [], async (ids) => {
        const read = await client.from('documents').select('id,metadata').in('id', ids)
          .eq('desk_tier', args.p_desk_tier).eq('desk_feature', args.p_desk_feature).not('indexed_at', 'is', null)
          .abortSignal(signal);
        if (read.error) throw new Error('document metadata unavailable');
        return read.data ?? [];
      }).catch(afterRpcFailure);
      return { data, error: null };
    },
  })
);
