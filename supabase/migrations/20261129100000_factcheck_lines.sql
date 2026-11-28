-- Saved transcripts for Live TV fact-check sessions (open-work F428; docs/specs/2026-11-29-live-tv-saved-transcripts.md, task D).
--
-- Adds:
--   * public.factcheck_lines: one row per transcribed piece of a session, so the owner can reopen the transcript later. Row-level
--     security on; authenticated may read its own lines (the same form as factcheck_claims_select); nobody but the store function
--     writes. Deleting the session (or the user) deletes the lines (the composite foreign key cascades).
--   * public.factcheck_line_store(user, session, seq, start_ms, overlap_ms, video_s, text) -> jsonb: SECURITY DEFINER, EXECUTE for
--     service_role only (the factcheck Edge function). It locks the session row (FOR UPDATE, like factcheck_piece_store) and returns
--       {"ok": true}                        stored, or already stored for that (session, seq): the first text wins, a repeat changes nothing
--       {"ok": false, "reason": "not_found"} the session is not the user's (or does not exist)
--       {"ok": false, "reason": "settled"}   the session is no longer active
--       {"ok": false, "reason": "bad_line"}  a value is out of range, or the text is empty or longer than 5000 characters
--       {"ok": false, "reason": "too_many"}  the session already has 12 x minutes_bought + 20 lines
--     5000 is MAX_TEXT in supabase/functions/factcheck/transcribe.ts. A null user or session raises 22023.
--
-- Nothing existing is changed: no function, table or grant is replaced, so no drift guard is needed. Applying it twice fails at
-- CREATE TABLE (it is not meant to be re-run). The old Edge function never calls the store function; the new one tolerates its
-- absence (it reports saved: false), so this migration may be applied before or after the deploy; apply it first.
--
-- Down (rollback), after the Edge function that calls it is rolled back or tolerates its absence:
--   drop function public.factcheck_line_store(uuid, uuid, integer, integer, integer, numeric, text);
--   drop table public.factcheck_lines;   -- deletes the saved transcripts

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.factcheck_lines (
  session_id uuid        NOT NULL,
  user_id    uuid        NOT NULL,
  seq        integer     NOT NULL CHECK (seq BETWEEN 0 AND 100000),
  start_ms   integer     NOT NULL CHECK (start_ms BETWEEN 0 AND 86400000),
  overlap_ms integer     NOT NULL CHECK (overlap_ms BETWEEN 0 AND 60000),
  video_s    numeric     CHECK (video_s BETWEEN 0 AND 10000000),
  text       text        NOT NULL CHECK (char_length(text) BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, seq),
  CONSTRAINT factcheck_lines_session_user FOREIGN KEY (session_id, user_id)
    REFERENCES public.factcheck_sessions (id, user_id) ON DELETE CASCADE
);

ALTER TABLE public.factcheck_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY factcheck_lines_select ON public.factcheck_lines FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- Supabase's default privileges grant ALL on new tables to the API roles: reset them, then grant only what is needed.
REVOKE ALL ON public.factcheck_lines FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.factcheck_lines TO authenticated;
GRANT SELECT ON public.factcheck_lines TO service_role;

CREATE FUNCTION public.factcheck_line_store(p_user uuid, p_session uuid, p_seq integer, p_start_ms integer, p_overlap_ms integer,
  p_video_s numeric, p_text text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE
  s public.factcheck_sessions;
BEGIN
  IF p_user IS NULL OR p_session IS NULL THEN
    RAISE EXCEPTION 'A user and a session are required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO s FROM public.factcheck_sessions WHERE id = p_session AND user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  IF s.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'settled');
  END IF;
  IF p_seq IS NULL OR NOT (p_seq BETWEEN 0 AND 100000)
     OR p_start_ms IS NULL OR NOT (p_start_ms BETWEEN 0 AND 86400000)
     OR p_overlap_ms IS NULL OR NOT (p_overlap_ms BETWEEN 0 AND 60000)
     OR (p_video_s IS NOT NULL AND NOT (p_video_s BETWEEN 0 AND 10000000))
     OR p_text IS NULL OR btrim(p_text, E' \t\r\n') = '' OR char_length(p_text) > 5000 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_line');
  END IF;
  -- A repeat of a stored piece is a success and changes nothing: the first text wins.
  IF EXISTS (SELECT FROM public.factcheck_lines x WHERE x.session_id = s.id AND x.seq = p_seq) THEN
    RETURN jsonb_build_object('ok', true);
  END IF;
  IF (SELECT count(*) FROM public.factcheck_lines x WHERE x.session_id = s.id) >= 12 * s.minutes_bought + 20 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'too_many');
  END IF;
  INSERT INTO public.factcheck_lines (session_id, user_id, seq, start_ms, overlap_ms, video_s, text)
  VALUES (s.id, s.user_id, p_seq, p_start_ms, p_overlap_ms, p_video_s, p_text);
  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.factcheck_line_store(uuid, uuid, integer, integer, integer, numeric, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.factcheck_line_store(uuid, uuid, integer, integer, integer, numeric, text) TO service_role;

COMMIT;
