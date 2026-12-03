// F541: on a Max account the storage badge read FREE beside a 50 GB limit. getStorageQuota read my_entitlement() as a
// list (`ent[0].plan`), but the server returns one jsonb object (entitlement_from(), supabase/migrations
// 20260929100000 and 20261018160700), so `ent[0]` was undefined and every account showed FREE. The 50 GB came from
// user_storage_quota_bytes, which was read correctly. These answer with the server's own shape.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../lib/supabaseClient.js';
import { getStorageQuota } from './fileManagerService.js';

afterEach(() => vi.restoreAllMocks());

const answer = (entitlement, quotaBytes) => {
  vi.spyOn(supabase.auth, 'getUser').mockResolvedValue({ data: { user: { id: 'u-max' } }, error: null });
  vi.spyOn(supabase, 'rpc').mockImplementation(async (name) => {
    if (name === 'my_entitlement') return { data: entitlement, error: null };
    if (name === 'user_storage_quota_bytes') return { data: quotaBytes, error: null };
    if (name === 'user_storage_used_bytes') return { data: 294707, error: null };
    return { data: null, error: null };
  });
};

describe('F541 — the storage plan is the account\'s plan', () => {
  it('reads the plan from the object my_entitlement() returns (a Max account is MAX, not FREE)', async () => {
    answer({ plan: 'max', status: 'active', period_end: null, lapsed: false, granted_plan: 'max', source: 'manual', trial_used: false }, 53687091200);
    const quota = await getStorageQuota();
    expect(quota.plan).toBe('max');
    expect(quota.is_lapsed).toBe(false);
    expect(quota.quota_bytes).toBe(53687091200);
  });

  it('names the lapsed plan by the plan that was granted (the server answers "explorer" with lapsed true)', async () => {
    answer({ plan: 'explorer', status: 'free', lapsed: true, granted_plan: 'pro', source: 'payment' }, 524288000);
    const quota = await getStorageQuota();
    expect(quota.plan).toBe('pro');
    expect(quota.is_lapsed).toBe(true);
  });

  it('still reads a one-row list, and an unknown or missing plan is free', async () => {
    answer([{ plan: 'plus', lapsed: false }], 2147483648);
    expect((await getStorageQuota()).plan).toBe('plus');
    vi.restoreAllMocks();
    answer({ plan: 'explorer', status: 'free', lapsed: false }, 524288000);
    expect((await getStorageQuota()).plan).toBe('free');
    vi.restoreAllMocks();
    answer(null, 524288000);
    expect((await getStorageQuota()).plan).toBe('free');
  });
});
