// F546 (2026-12-03): Free keeps 500 MB and every paid plan gets 2 GB. The client's fallback quota must match
// public.user_storage_quota_bytes as 20261203120000_storage_quota_standard.sql defines it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STORAGE_TIER_QUOTA_BYTES } from './fileManager.ts';

const GB2 = 2_147_483_648;
const MB500 = 524_288_000;

describe('storage allowances', () => {
  it('gives Free 500 MB and every paid plan 2 GB', () => {
    expect(STORAGE_TIER_QUOTA_BYTES).toEqual({ free: MB500, plus: GB2, pro: GB2, max: GB2 });
  });

  it('matches the database function', () => {
    const sql = readFileSync(new URL('../../supabase/migrations/20261203120000_storage_quota_standard.sql', import.meta.url), 'utf8');
    const returns = [...sql.matchAll(/RETURN (\d+);/g)].map((m) => Number(m[1]));
    expect(new Set(returns)).toEqual(new Set([MB500, GB2]));
    expect(sql).toMatch(/v_plan IN \('plus', 'pro', 'professional', 'max', 'enterprise'\) THEN\s+RETURN 2147483648;/);
  });
});
