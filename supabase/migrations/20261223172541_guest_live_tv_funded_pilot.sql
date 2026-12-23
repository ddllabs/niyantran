-- F556: a funded guest preview has no monetary cap or trial reservation.
BEGIN;

ALTER TABLE guest_live_tv_internal.policy
  DROP CONSTRAINT policy_check1,
  ADD CONSTRAINT guest_live_tv_enabled_policy CHECK (NOT enabled OR (
    network_daily_limit IS NOT NULL AND (
      (daily_cap_paise IS NULL AND reservation_paise IS NULL)
      OR (daily_cap_paise IS NOT NULL AND reservation_paise IS NOT NULL
          AND transcribe_paise IS NOT NULL AND extract_paise IS NOT NULL AND check_paise IS NOT NULL
          AND transcribe_paise::bigint + extract_paise + check_paise <= reservation_paise)
    )
  ));

ALTER TABLE guest_live_tv_internal.trials ALTER COLUMN reservation_paise DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.guest_live_tv_session(
  p_browser_id uuid,
  p_start boolean,
  p_network_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  rules guest_live_tv_internal.policy%ROWTYPE;
  trial guest_live_tv_internal.trials%ROWTYPE;
  at_time timestamptz;
  day_start timestamptz;
  reserved_paise bigint;
  network_starts bigint;
BEGIN
  IF p_browser_id IS NULL OR p_start IS NULL THEN
    RAISE EXCEPTION 'Browser and action required' USING ERRCODE = '22023';
  END IF;

  IF p_start THEN
    -- Serialize starts across browsers and with policy edits.
    SELECT * INTO rules FROM guest_live_tv_internal.policy WHERE singleton FOR UPDATE;
  ELSE
    SELECT * INTO rules FROM guest_live_tv_internal.policy WHERE singleton;
  END IF;
  IF rules.enabled IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('status', 'disabled');
  END IF;

  at_time := clock_timestamp();
  SELECT * INTO trial FROM guest_live_tv_internal.trials WHERE browser_id = p_browser_id;
  IF NOT FOUND THEN
    IF NOT p_start THEN
      RETURN jsonb_build_object('status', 'ready');
    END IF;
    IF p_network_key IS NULL OR p_network_key !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'Network key required' USING ERRCODE = '22023';
    END IF;

    day_start := date_trunc('day', at_time, 'Asia/Kolkata');
    -- A capped trial running across midnight reserves its full envelope against both days.
    SELECT coalesce(sum(CASE WHEN t.stopped_at IS NOT NULL OR t.expires_at <= at_time
                            THEN t.spent_paise ELSE t.reservation_paise END), 0),
           count(*) FILTER (WHERE t.network_key = p_network_key)
      INTO reserved_paise, network_starts
      FROM guest_live_tv_internal.trials t
      WHERE t.expires_at > day_start;
    IF rules.daily_cap_paise IS NOT NULL AND reserved_paise + rules.reservation_paise > rules.daily_cap_paise THEN
      RETURN jsonb_build_object('status', 'budget_exhausted');
    END IF;
    IF network_starts >= rules.network_daily_limit THEN
      RETURN jsonb_build_object('status', 'rate_limited');
    END IF;

    INSERT INTO guest_live_tv_internal.trials (browser_id, network_key, started_at, expires_at, reservation_paise)
      VALUES (p_browser_id, p_network_key, at_time, at_time + interval '5 minutes', rules.reservation_paise)
      RETURNING * INTO trial;
  END IF;

  RETURN jsonb_build_object(
    'status', CASE WHEN trial.expires_at <= at_time THEN 'expired'
                   WHEN trial.stopped_at IS NOT NULL THEN 'ended' ELSE 'active' END,
    'started_at', trial.started_at, 'expires_at', trial.expires_at, 'server_now', at_time
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.guest_live_tv_work(p_browser_id uuid, p_operation text, p_session_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  policy guest_live_tv_internal.policy%ROWTYPE;
  trial guest_live_tv_internal.trials%ROWTYPE;
  at_time timestamptz;
  status text;
  price integer;
BEGIN
  IF p_operation IS NULL OR p_operation NOT IN ('view', 'stop', 'transcription', 'claim_extraction', 'claim_check') THEN
    RETURN jsonb_build_object('status', 'disabled');
  END IF;

  IF p_operation = 'view' THEN
    SELECT * INTO policy FROM guest_live_tv_internal.policy WHERE singleton;
  ELSE
    SELECT * INTO policy FROM guest_live_tv_internal.policy WHERE singleton FOR UPDATE;
  END IF;

  SELECT * INTO trial FROM guest_live_tv_internal.trials WHERE browser_id = p_browser_id;
  IF NOT FOUND OR (p_operation <> 'view' AND trial.id IS DISTINCT FROM p_session_id) THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  at_time := clock_timestamp();
  status := CASE WHEN trial.expires_at <= at_time THEN 'expired'
                 WHEN trial.stopped_at IS NOT NULL THEN 'ended'
                 WHEN policy.enabled IS DISTINCT FROM true THEN 'disabled'
                 ELSE 'active' END;

  IF p_operation = 'stop' AND status IN ('active', 'disabled') THEN
    UPDATE guest_live_tv_internal.trials SET stopped_at = at_time WHERE browser_id = p_browser_id;
    status := 'ended';
  ELSIF p_operation NOT IN ('view', 'stop') AND status = 'active' THEN
    IF trial.reservation_paise IS NULL AND policy.daily_cap_paise IS NOT NULL THEN
      -- A funded trial may not bypass a cap that was restored after admission.
      RETURN jsonb_build_object('status', 'disabled');
    END IF;
    IF trial.reservation_paise IS NOT NULL THEN
      price := CASE p_operation
        WHEN 'transcription' THEN policy.transcribe_paise
        WHEN 'claim_extraction' THEN policy.extract_paise
        WHEN 'claim_check' THEN policy.check_paise
      END;
      IF price IS NULL THEN
        RETURN jsonb_build_object('status', 'disabled');
      END IF;
      IF trial.spent_paise::bigint + price > trial.reservation_paise THEN
        RETURN jsonb_build_object('status', 'budget_exhausted');
      END IF;
      UPDATE guest_live_tv_internal.trials SET spent_paise = spent_paise + price WHERE browser_id = p_browser_id;
    END IF;
  END IF;

  RETURN jsonb_build_object('status', status, 'id', trial.id, 'started_at', trial.started_at,
    'remaining_ms', greatest(0, floor(extract(epoch FROM (trial.expires_at - at_time)) * 1000)::integer));
END;
$$;

COMMIT;
