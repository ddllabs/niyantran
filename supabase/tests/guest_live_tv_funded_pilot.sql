-- F556: a funded guest trial runs without a cap or reservation.
\set ON_ERROR_STOP on

DO $$
DECLARE
  browser constant uuid := '00000000-0000-4000-8000-000000000021';
  other constant uuid := '00000000-0000-4000-8000-000000000022';
  network constant text := repeat('a', 64);
  admission jsonb;
  trial uuid;
  other_trial uuid;
  operation text;
  deadline timestamptz;
BEGIN
  IF has_function_privilege('anon', 'public.guest_live_tv_session(uuid,boolean,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.guest_live_tv_work(uuid,text,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Guest RPCs must be private';
  END IF;
  IF public.guest_live_tv_session(browser, false)->>'status' IS DISTINCT FROM 'disabled' THEN
    RAISE EXCEPTION 'The new migration must leave the pilot off by default';
  END IF;

  UPDATE guest_live_tv_internal.policy SET enabled = true, network_daily_limit = 1;
  IF public.guest_live_tv_session(browser, false)->>'status' IS DISTINCT FROM 'ready'
     OR EXISTS (SELECT 1 FROM guest_live_tv_internal.trials) THEN
    RAISE EXCEPTION 'A funded status check should be ready without creating a trial';
  END IF;
  admission := public.guest_live_tv_session(browser, true, network);
  trial := (public.guest_live_tv_work(browser, 'view')->>'id')::uuid;
  IF admission->>'status' IS DISTINCT FROM 'active'
     OR (admission->>'expires_at')::timestamptz - (admission->>'started_at')::timestamptz IS DISTINCT FROM interval '5 minutes'
     OR trial IS NULL THEN
    RAISE EXCEPTION 'A funded start must admit a trial with a five-minute deadline';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM guest_live_tv_internal.trials t WHERE t.id = trial AND t.reservation_paise IS NULL) THEN
    RAISE EXCEPTION 'A funded trial must have no reservation';
  END IF;
  IF public.guest_live_tv_session(browser, true, network)->>'expires_at' IS DISTINCT FROM admission->>'expires_at'
     OR public.guest_live_tv_session(browser, false)->>'expires_at' IS DISTINCT FROM admission->>'expires_at' THEN
    RAISE EXCEPTION 'A retry or reload must keep the original deadline';
  END IF;
  IF public.guest_live_tv_session(other, true, network)->>'status' IS DISTINCT FROM 'rate_limited'
     OR public.guest_live_tv_session(other, true, repeat('b', 64))->>'status' IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'The network limit must apply even with no monetary cap';
  END IF;
  other_trial := (public.guest_live_tv_work(other, 'view')->>'id')::uuid;

  FOREACH operation IN ARRAY ARRAY['transcription', 'claim_extraction', 'claim_check', 'claim_check'] LOOP
    IF public.guest_live_tv_work(browser, operation, trial)->>'status' IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'Funded trials must admit valid provider work without a reservation: %', operation;
    END IF;
  END LOOP;
  IF public.guest_live_tv_work(other, 'claim_check', trial)->>'status' IS DISTINCT FROM 'not_found'
     OR public.guest_live_tv_work(browser, 'unknown', trial)->>'status' IS DISTINCT FROM 'disabled' THEN
    RAISE EXCEPTION 'Funded work must reject another browser or an unknown operation';
  END IF;
  deadline := clock_timestamp();
  UPDATE guest_live_tv_internal.trials t
    SET started_at = deadline - interval '5 minutes', expires_at = deadline
    WHERE t.id = trial;
  IF public.guest_live_tv_work(browser, 'transcription', trial)->>'status' IS DISTINCT FROM 'expired'
     OR public.guest_live_tv_session(browser, true, network)->>'status' IS DISTINCT FROM 'expired' THEN
    RAISE EXCEPTION 'Expiry must block funded work and a second trial';
  END IF;
  UPDATE guest_live_tv_internal.policy SET daily_cap_paise = 300, reservation_paise = 300,
    transcribe_paise = 100, extract_paise = 100, check_paise = 100;
  IF public.guest_live_tv_work(other, 'claim_check', other_trial)->>'status' IS DISTINCT FROM 'disabled' THEN
    RAISE EXCEPTION 'A funded trial cannot use a later capped policy without a reservation';
  END IF;
  UPDATE guest_live_tv_internal.policy SET daily_cap_paise = NULL, reservation_paise = NULL,
    transcribe_paise = NULL, extract_paise = NULL, check_paise = NULL;
  UPDATE guest_live_tv_internal.policy SET enabled = false;
  IF public.guest_live_tv_work(other, 'claim_check', other_trial)->>'status' IS DISTINCT FROM 'disabled' THEN
    RAISE EXCEPTION 'The kill switch must block funded work';
  END IF;
END;
$$;
