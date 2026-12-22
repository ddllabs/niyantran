-- F556: separate guest results and a reservation check for every provider attempt.
BEGIN;

CREATE VIEW public.guest_live_tv_sessions WITH (security_barrier = true) AS
  SELECT id, browser_id AS user_id, 'nic-lstv'::text AS video_id, 'sansad-tv'::text AS channel_id,
         'live'::text AS video_kind, NULL::text AS capture_route
  FROM guest_live_tv_internal.trials;

CREATE TABLE public.guest_live_tv_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  user_id uuid NOT NULL,
  video_id text NOT NULL CHECK (video_id = 'nic-lstv'),
  video_kind text NOT NULL CHECK (video_kind = 'live'),
  position_s numeric,
  spoken_at timestamptz NOT NULL,
  quote text NOT NULL CHECK (char_length(quote) BETWEEN 1 AND 300),
  claim_en text NOT NULL CHECK (char_length(claim_en) BETWEEN 1 AND 500),
  claimant text,
  reported_by text,
  kind text NOT NULL CHECK (kind IN ('claim', 'opinion', 'prediction', 'question')),
  status text NOT NULL CHECK (status IN ('pending', 'checked', 'needs_context', 'not_checkable', 'error')),
  verdict text CHECK (verdict IN ('supported', 'contradicted', 'partly_true', 'no_evidence', 'opinion')),
  reason text,
  sources jsonb NOT NULL DEFAULT '[]',
  checked_at timestamptz,
  fail_reason text,
  supersedes uuid CHECK (supersedes IS NULL),
  shared boolean NOT NULL DEFAULT false CHECK (NOT shared),
  topic text,
  FOREIGN KEY (session_id, user_id) REFERENCES guest_live_tv_internal.trials (id, browser_id) ON DELETE CASCADE
);
CREATE INDEX guest_live_tv_claims_session_time ON public.guest_live_tv_claims (session_id, spoken_at);

CREATE TABLE public.guest_live_tv_lines (
  session_id uuid NOT NULL,
  user_id uuid NOT NULL,
  seq integer NOT NULL CHECK (seq BETWEEN 0 AND 300000),
  overlap_ms integer NOT NULL DEFAULT 0,
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 5000),
  PRIMARY KEY (session_id, seq),
  FOREIGN KEY (session_id, user_id) REFERENCES guest_live_tv_internal.trials (id, browser_id) ON DELETE CASCADE
);

ALTER TABLE public.guest_live_tv_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guest_live_tv_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guest_live_tv_sessions, public.guest_live_tv_claims, public.guest_live_tv_lines
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.guest_live_tv_sessions TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.guest_live_tv_claims TO service_role;
GRANT SELECT, INSERT ON public.guest_live_tv_lines TO service_role;

CREATE FUNCTION public.guest_live_tv_work(p_browser_id uuid, p_operation text, p_session_id uuid DEFAULT NULL)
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

  RETURN jsonb_build_object('status', status, 'id', trial.id, 'started_at', trial.started_at,
    'remaining_ms', greatest(0, floor(extract(epoch FROM (trial.expires_at - at_time)) * 1000)::integer));
END;
$$;

REVOKE ALL ON FUNCTION public.guest_live_tv_work(uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.guest_live_tv_work(uuid, text, uuid) TO service_role;

COMMIT;
