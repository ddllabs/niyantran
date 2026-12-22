-- F556: The guest pilot has its own admission policy and reservations.
BEGIN;

CREATE SCHEMA guest_live_tv_internal;
REVOKE ALL ON SCHEMA guest_live_tv_internal FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE guest_live_tv_internal.policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false,
  daily_cap_paise integer CHECK (daily_cap_paise > 0),
  reservation_paise integer CHECK (reservation_paise > 0 AND reservation_paise <= daily_cap_paise),
  network_daily_limit integer CHECK (network_daily_limit > 0),
  transcribe_paise integer CHECK (transcribe_paise > 0),
  extract_paise integer CHECK (extract_paise > 0),
  check_paise integer CHECK (check_paise > 0),
  CHECK (NOT enabled OR (
    daily_cap_paise IS NOT NULL AND reservation_paise IS NOT NULL AND network_daily_limit IS NOT NULL
    AND transcribe_paise IS NOT NULL AND extract_paise IS NOT NULL AND check_paise IS NOT NULL
    AND transcribe_paise::bigint + extract_paise + check_paise <= reservation_paise
  ))
);

INSERT INTO guest_live_tv_internal.policy DEFAULT VALUES;

CREATE TABLE guest_live_tv_internal.trials (
  browser_id uuid PRIMARY KEY,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  UNIQUE (id, browser_id),
  network_key text NOT NULL CHECK (network_key ~ '^[0-9a-f]{64}$'),
  started_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at = started_at + interval '5 minutes'),
  reservation_paise integer NOT NULL CHECK (reservation_paise > 0),
  spent_paise integer NOT NULL DEFAULT 0 CHECK (spent_paise BETWEEN 0 AND reservation_paise),
  stopped_at timestamptz CHECK (stopped_at >= started_at)
);
CREATE INDEX guest_live_tv_trials_by_expiry ON guest_live_tv_internal.trials (expires_at);
REVOKE ALL ON ALL TABLES IN SCHEMA guest_live_tv_internal FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.guest_live_tv_session(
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
    -- The single policy row serializes reservations across browsers and with a policy edit.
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
    -- A trial running across midnight reserves its full envelope against both days.
    SELECT coalesce(sum(CASE WHEN t.stopped_at IS NOT NULL OR t.expires_at <= at_time
                            THEN t.spent_paise ELSE t.reservation_paise END), 0),
           count(*) FILTER (WHERE t.network_key = p_network_key)
      INTO reserved_paise, network_starts
      FROM guest_live_tv_internal.trials t
      WHERE t.expires_at > day_start;
    IF reserved_paise + rules.reservation_paise > rules.daily_cap_paise THEN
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

REVOKE ALL ON FUNCTION public.guest_live_tv_session(uuid, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.guest_live_tv_session(uuid, boolean, text) TO service_role;

COMMIT;
