-- F556: admission stores one guest channel and either a two- or five-minute deadline.
\set ON_ERROR_STOP on

DO $$
DECLARE
  browser constant uuid := '00000000-0000-4000-8000-000000000031';
  legacy constant uuid := '00000000-0000-4000-8000-000000000032';
  invalid constant uuid := '00000000-0000-4000-8000-000000000033';
  network constant text := repeat('a', 64);
  admitted jsonb;
  retried jsonb;
  old_client jsonb;
  expires_now timestamptz;
  trial_id uuid;
BEGIN
  IF has_function_privilege('anon', 'public.guest_live_tv_session(uuid,boolean,text,integer,text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.guest_live_tv_session(uuid,boolean,text,integer,text,text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.guest_live_tv_session(uuid,boolean,text,integer,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Guest admission must be service-role only';
  END IF;
  UPDATE guest_live_tv_internal.policy SET enabled = true, network_daily_limit = 5;
  BEGIN
    PERFORM public.guest_live_tv_session(invalid, true, network, 10, 'sansad-tv');
    RAISE EXCEPTION 'Unsupported lengths must be refused';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.guest_live_tv_session(invalid, true, network, 2, 'not a channel');
    RAISE EXCEPTION 'Malformed channel IDs must be refused';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.guest_live_tv_session(invalid, true, network, 2, 'dd-news', 'live_stream');
    RAISE EXCEPTION 'Invalid video IDs must be refused';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM guest_live_tv_internal.trials) THEN
    RAISE EXCEPTION 'Invalid starts must not consume a trial';
  END IF;

  admitted := public.guest_live_tv_session(browser, true, network, 2, 'dd-news', 'abc123def45');
  IF admitted->>'status' IS DISTINCT FROM 'active'
     OR admitted->>'minutes' IS DISTINCT FROM '2'
     OR admitted->>'channel_id' IS DISTINCT FROM 'dd-news'
     OR admitted->>'video_id' IS DISTINCT FROM 'abc123def45'
     OR (admitted->>'expires_at')::timestamptz - (admitted->>'started_at')::timestamptz IS DISTINCT FROM interval '2 minutes' THEN
    RAISE EXCEPTION 'The two-minute trial must bind the second channel and corresponding expiry';
  END IF;
  retried := public.guest_live_tv_session(browser, true, network, 5, 'sansad-tv');
  IF (retried - 'server_now') IS DISTINCT FROM (admitted - 'server_now')
     OR (public.guest_live_tv_session(browser, false) - 'server_now') IS DISTINCT FROM (admitted - 'server_now') THEN
    RAISE EXCEPTION 'Reload and duplicate starts must keep the original channel and expiry';
  END IF;

  old_client := public.guest_live_tv_session(legacy, true, network);
  IF old_client->>'channel_id' IS DISTINCT FROM 'sansad-tv'
     OR old_client->>'minutes' IS DISTINCT FROM '5'
     OR (old_client->>'expires_at')::timestamptz - (old_client->>'started_at')::timestamptz IS DISTINCT FROM interval '5 minutes' THEN
    RAISE EXCEPTION 'An earlier client must still receive the original five-minute trial';
  END IF;

  trial_id := (public.guest_live_tv_work(browser, 'view')->>'id')::uuid;
  IF public.guest_live_tv_work(browser, 'transcription', trial_id)->>'status' IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'The shorter trial must admit provider work before expiry';
  END IF;
  expires_now := clock_timestamp();
  UPDATE guest_live_tv_internal.trials SET started_at = expires_now - interval '2 minutes', expires_at = expires_now
  WHERE browser_id = browser;
  IF public.guest_live_tv_work(browser, 'transcription', trial_id)->>'status' IS DISTINCT FROM 'expired'
     OR public.guest_live_tv_session(browser, false)->>'channel_id' IS DISTINCT FROM 'dd-news' THEN
    RAISE EXCEPTION 'At the two-minute deadline work must stop and the admitted channel remain available for results';
  END IF;
END;
$$;
