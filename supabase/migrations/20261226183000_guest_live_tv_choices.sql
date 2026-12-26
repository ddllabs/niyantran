-- F556: bind the selected broadcast and length to the original browser trial.
BEGIN;

ALTER TABLE guest_live_tv_internal.trials
  ADD COLUMN channel_id text NOT NULL DEFAULT 'sansad-tv'
    CHECK (channel_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  ADD COLUMN video_id text CHECK (video_id ~ '^[A-Za-z0-9_-]{11}$' AND video_id <> 'live_stream'),
  DROP CONSTRAINT trials_check,
  ADD CONSTRAINT trials_preview_duration
    CHECK (expires_at - started_at IN (interval '2 minutes', interval '5 minutes'));

CREATE FUNCTION public.guest_live_tv_session(
  p_browser_id uuid,
  p_start boolean,
  p_network_key text,
  p_minutes integer,
  p_channel_id text,
  p_video_id text DEFAULT NULL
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
    IF p_minutes IS NULL OR p_minutes NOT IN (2, 5)
       OR p_channel_id IS NULL OR p_channel_id !~ '^[a-z0-9][a-z0-9-]{0,63}$'
       OR (p_video_id IS NOT NULL AND (p_video_id !~ '^[A-Za-z0-9_-]{11}$' OR p_video_id = 'live_stream')) THEN
      RAISE EXCEPTION 'Unsupported preview choice' USING ERRCODE = '22023';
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

    INSERT INTO guest_live_tv_internal.trials (browser_id, network_key, started_at, expires_at, reservation_paise, channel_id, video_id)
      VALUES (p_browser_id, p_network_key, at_time, at_time + make_interval(mins => p_minutes), rules.reservation_paise, p_channel_id, p_video_id)
      RETURNING * INTO trial;
  END IF;

  RETURN jsonb_build_object(
    'status', CASE WHEN trial.expires_at <= at_time THEN 'expired'
                   WHEN trial.stopped_at IS NOT NULL THEN 'ended' ELSE 'active' END,
    'started_at', trial.started_at, 'expires_at', trial.expires_at, 'server_now', at_time,
    'channel_id', trial.channel_id, 'video_id', trial.video_id,
    'minutes', extract(epoch FROM (trial.expires_at - trial.started_at))::integer / 60
  );
END;
$$;

REVOKE ALL ON FUNCTION public.guest_live_tv_session(uuid, boolean, text, integer, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.guest_live_tv_session(uuid, boolean, text, integer, text, text) TO service_role;

-- Preserve the earlier HTTP server and its status reads during rollout.
CREATE OR REPLACE FUNCTION public.guest_live_tv_session(
  p_browser_id uuid,
  p_start boolean,
  p_network_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT public.guest_live_tv_session(p_browser_id, p_start, p_network_key, 5, 'sansad-tv')
$$;

COMMIT;
