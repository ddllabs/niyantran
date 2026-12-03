-- ============================================================================
-- F546: one storage allowance for every paid plan (20261203120000_storage_quota_standard.sql).
-- Free and a lapsed plan: 500 MB. Plus, Pro and Max: 2 GB (the app_plan enum has no other paid value). F410's owner check, the
-- function's security and its grants are unchanged.
-- Chain: user_files_quota_complete's full chain (USER_FILES_FULL), then the migration, as a non-superuser. The
-- vacuity check drops the migration: Pro returns 5 GB and Max 50 GB, and section 1 fails.
-- ============================================================================
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = public, extensions;

CREATE FUNCTION pg_temp.assert_true(actual boolean, label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FAIL: %', label;
  END IF;
  RAISE NOTICE 'PASS: %', label;
END;
$$;

DO $$
DECLARE
  v_free   uuid := '11111111-1111-4111-a111-111111111111';
  v_plus   uuid := '22222222-2222-4222-a222-222222222222';
  v_pro    uuid := '33333333-3333-4333-a333-333333333333';
  v_max    uuid := '44444444-4444-4444-a444-444444444444';
  v_lapsed uuid := '55555555-5555-4555-a555-555555555555';
  v_state  text;
BEGIN
  INSERT INTO auth.users (id, email) VALUES
    (v_free, 'free@example.test'), (v_plus, 'plus@example.test'), (v_pro, 'pro@example.test'),
    (v_max, 'max@example.test'), (v_lapsed, 'lapsed@example.test')
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.user_profiles (user_id, email, plan, plan_status, plan_period_end) VALUES
    (v_free,   'free@example.test',   'free',       'free',   NULL),
    (v_plus,   'plus@example.test',   'plus',       'active', now() + interval '30 days'),
    (v_pro,    'pro@example.test',    'pro',        'active', now() + interval '30 days'),
    (v_max,    'max@example.test',    'max',        'active', now() + interval '30 days'),
    (v_lapsed, 'lapsed@example.test', 'max',        'active', now() - interval '1 hour')
  ON CONFLICT (user_id) DO UPDATE SET plan = EXCLUDED.plan, plan_status = EXCLUDED.plan_status,
    plan_period_end = EXCLUDED.plan_period_end;

  -- 1. The allowances (read as the database owner, as the service does).
  PERFORM pg_temp.assert_true(public.user_storage_quota_bytes(v_free) = 524288000, 'Free: 500 MB');
  PERFORM pg_temp.assert_true(public.user_storage_quota_bytes(v_plus) = 2147483648, 'Plus: 2 GB');
  PERFORM pg_temp.assert_true(public.user_storage_quota_bytes(v_pro) = 2147483648, 'Pro: 2 GB (was 5 GB)');
  PERFORM pg_temp.assert_true(public.user_storage_quota_bytes(v_max) = 2147483648, 'Max: 2 GB (was 50 GB)');
  PERFORM pg_temp.assert_true(public.user_storage_quota_bytes(v_lapsed) = 524288000, 'A lapsed Max plan falls back to 500 MB');
  PERFORM pg_temp.assert_true(public.user_storage_quota_bytes(NULL) = 524288000, 'No user: 500 MB');

  -- 2. F410's owner check still holds: a signed-in user reads its own quota, not another's.
  PERFORM set_config('request.jwt.claim.sub', v_pro::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM pg_temp.assert_true(public.user_storage_quota_bytes() = 2147483648, 'A Pro user reads its own 2 GB');
  BEGIN
    PERFORM public.user_storage_quota_bytes(v_max);
    v_state := 'accepted';
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLSTATE;
  END;
  PERFORM pg_temp.assert_true(v_state = '42501', 'Another user''s quota is refused with 42501 (got ' || v_state || ')');
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
END;
$$;

-- 3. Security and grants unchanged.
SELECT pg_temp.assert_true(p.prosecdef AND p.provolatile = 's'
         AND p.proconfig @> ARRAY['search_path=public, pg_temp'], 'Still STABLE SECURITY DEFINER with search_path public, pg_temp')
FROM pg_proc p WHERE p.oid = 'public.user_storage_quota_bytes(uuid)'::regprocedure;
SELECT pg_temp.assert_true(NOT has_function_privilege('anon', 'public.user_storage_quota_bytes(uuid)', 'execute'), 'anon cannot execute it');
SELECT pg_temp.assert_true(has_function_privilege('authenticated', 'public.user_storage_quota_bytes(uuid)', 'execute')
         AND has_function_privilege('service_role', 'public.user_storage_quota_bytes(uuid)', 'execute'),
       'authenticated and service_role still can');

ROLLBACK;
