-- F556. The same service-only guard protects each provider attempt.
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.assert_value(label text, actual text, expected text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION '%: expected %, got %', label, expected, actual;
  END IF;
END;
$$;
\set browser '00000000-0000-4000-8000-000000000010'
\set other '00000000-0000-4000-8000-000000000011'
SELECT pg_temp.assert_value('work RPC is private', has_function_privilege('anon',
  'public.guest_live_tv_work(uuid,text,uuid)', 'EXECUTE')::text, 'false');
SELECT pg_temp.assert_value('claims are private', has_table_privilege('authenticated',
  'public.guest_live_tv_claims', 'SELECT')::text, 'false');
UPDATE guest_live_tv_internal.policy SET enabled = true, daily_cap_paise = 600,
  reservation_paise = 600, network_daily_limit = 5,
  transcribe_paise = 100, extract_paise = 100, check_paise = 250;

SET ROLE service_role;
SELECT public.guest_live_tv_session(:'browser', true, repeat('a', 64));
SELECT public.guest_live_tv_work(:'browser', 'view')->>'id' AS trial \gset
SELECT pg_temp.assert_value('other browser cannot access trial',
  public.guest_live_tv_work(:'other', 'claim_check', :'trial')->>'status', 'not_found');
SELECT pg_temp.assert_value('first provider attempt',
  public.guest_live_tv_work(:'browser', 'transcription', :'trial')->>'status', 'active');
SELECT pg_temp.assert_value('claim call reserves separately',
  public.guest_live_tv_work(:'browser', 'claim_check', :'trial')->>'status', 'active');
SELECT pg_temp.assert_value('retry gets its own charge',
  public.guest_live_tv_work(:'browser', 'claim_check', :'trial')->>'status', 'active');
SELECT pg_temp.assert_value('budget is exhausted',
  public.guest_live_tv_work(:'browser', 'claim_extraction', :'trial')->>'status', 'budget_exhausted');
RESET ROLE;
SELECT pg_temp.assert_value('bounded amount', (SELECT spent_paise::text FROM guest_live_tv_internal.trials), '600');

UPDATE guest_live_tv_internal.policy SET enabled = false;
SET ROLE service_role;
SELECT pg_temp.assert_value('kill switch guards provider calls',
  public.guest_live_tv_work(:'browser', 'transcription', :'trial')->>'status', 'disabled');
RESET ROLE;

UPDATE guest_live_tv_internal.policy SET enabled = true, daily_cap_paise = 1500;
WITH deadline AS (SELECT clock_timestamp() AS at)
UPDATE guest_live_tv_internal.trials t SET started_at = deadline.at - interval '5 minutes', expires_at = deadline.at
FROM deadline WHERE t.browser_id = :'browser';
SET ROLE service_role;
SELECT pg_temp.assert_value('no provider call at expiry',
  public.guest_live_tv_work(:'browser', 'transcription', :'trial')->>'status', 'expired');
SELECT pg_temp.assert_value('own results are still accessible after expiry',
  public.guest_live_tv_work(:'browser', 'view')->>'status', 'expired');
SELECT public.guest_live_tv_session(:'other', true, repeat('a', 64));
SELECT public.guest_live_tv_work(:'other', 'view')->>'id' AS next_trial \gset
SELECT pg_temp.assert_value('stop ends the trial',
  public.guest_live_tv_work(:'other', 'stop', :'next_trial')->>'status', 'ended');
SELECT pg_temp.assert_value('stop blocks more provider work',
  public.guest_live_tv_work(:'other', 'transcription', :'next_trial')->>'status', 'ended');
SELECT pg_temp.assert_value('unused reservation can be admitted again for another browser',
  public.guest_live_tv_session('00000000-0000-4000-8000-000000000012', true, repeat('a', 64))->>'status', 'active');
RESET ROLE;
