-- F556. Use only on a fresh disposable database with the guest admission migration.
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.assert_value(label text, actual text, expected text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION '%: expected %, got %', label, expected, actual;
  END IF;
END;
$$;

SELECT pg_temp.assert_value('anon has no admission RPC', has_function_privilege(
  'anon', 'public.guest_live_tv_session(uuid,boolean,text)', 'EXECUTE')::text, 'false');
SELECT pg_temp.assert_value('a signed-in account has no direct admission RPC', has_function_privilege(
  'authenticated', 'public.guest_live_tv_session(uuid,boolean,text)', 'EXECUTE')::text, 'false');

\set browser_a '00000000-0000-4000-8000-000000000001'
\set browser_b '00000000-0000-4000-8000-000000000002'
\set browser_c '00000000-0000-4000-8000-000000000003'

SET ROLE service_role;
SELECT pg_temp.assert_value('disabled by default', public.guest_live_tv_session(:'browser_a', true, repeat('a', 64))->>'status', 'disabled');
RESET ROLE;

DO $$
BEGIN
  UPDATE guest_live_tv_internal.policy
  SET enabled = true, daily_cap_paise = 1000, reservation_paise = 500, network_daily_limit = 1;
  RAISE EXCEPTION 'Incomplete provider pricing enabled the pilot';
EXCEPTION WHEN check_violation THEN NULL;
END;
$$;

UPDATE guest_live_tv_internal.policy
SET enabled = true, daily_cap_paise = 1000, reservation_paise = 500, network_daily_limit = 1,
  transcribe_paise = 100, extract_paise = 100, check_paise = 250;

SET ROLE service_role;
SELECT pg_temp.assert_value('status is ready', public.guest_live_tv_session(:'browser_a', false)->>'status', 'ready');
RESET ROLE;
SELECT pg_temp.assert_value('status does not reserve', (SELECT count(*)::text FROM guest_live_tv_internal.trials), '0');

SET ROLE service_role;
SELECT public.guest_live_tv_session(:'browser_a', true, repeat('a', 64)) AS first \gset
SELECT pg_temp.assert_value('admitted', :'first'::jsonb->>'status', 'active');
SELECT pg_temp.assert_value('deadline is exactly five minutes',
  ((:'first'::jsonb->>'expires_at')::timestamptz - (:'first'::jsonb->>'started_at')::timestamptz)::text, '00:05:00');
SELECT pg_temp.assert_value('retry uses the same deadline',
  public.guest_live_tv_session(:'browser_a', true, repeat('b', 64))->>'expires_at', :'first'::jsonb->>'expires_at');
SELECT pg_temp.assert_value('reload uses the same deadline',
  public.guest_live_tv_session(:'browser_a', false)->>'expires_at', :'first'::jsonb->>'expires_at');
SELECT pg_temp.assert_value('another browser cannot see the session',
  public.guest_live_tv_session(:'browser_b', false)->>'status', 'ready');
SELECT pg_temp.assert_value('soft network limit', public.guest_live_tv_session(:'browser_b', true, repeat('a', 64))->>'status', 'rate_limited');
SELECT pg_temp.assert_value('another network can start', public.guest_live_tv_session(:'browser_b', true, repeat('b', 64))->>'status', 'active');
SELECT pg_temp.assert_value('hard cap refuses another reservation',
  public.guest_live_tv_session(:'browser_c', true, repeat('c', 64))->>'status', 'budget_exhausted');
RESET ROLE;

SELECT pg_temp.assert_value('only two reservations', (SELECT sum(reservation_paise)::text FROM guest_live_tv_internal.trials), '1000');

WITH deadline AS (SELECT clock_timestamp() AS at)
UPDATE guest_live_tv_internal.trials t SET started_at = deadline.at - interval '5 minutes', expires_at = deadline.at
FROM deadline WHERE t.browser_id = :'browser_a';
SET ROLE service_role;
SELECT pg_temp.assert_value('expired at deadline', public.guest_live_tv_session(:'browser_a', false)->>'status', 'expired');
SELECT pg_temp.assert_value('expired trial cannot restart', public.guest_live_tv_session(:'browser_a', true, repeat('c', 64))->>'status', 'expired');
RESET ROLE;

UPDATE guest_live_tv_internal.policy SET enabled = false;
SET ROLE service_role;
SELECT pg_temp.assert_value('kill switch applies to an active trial',
  public.guest_live_tv_session(:'browser_b', false)->>'status', 'disabled');
RESET ROLE;
