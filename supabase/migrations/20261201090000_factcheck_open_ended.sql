-- Live TV fact-check: a session that runs until the user stops it (open-work F480;
-- docs/specs/2026-12-01-fact-check-open-ended-session.md, docs/plans/2026-12-01-fact-check-open-ended-session.md).
-- Before: a session is bought for 1, 2, 5, 10, 15, 20 or 30 minutes and holds the whole block at the start. After: the same, or
-- "until I stop": a block of 5 minutes is held at the start and raised by 5 minutes at a time while the user's credits cover it,
-- never above 180 minutes. The fixed lengths behave exactly as before. The charge (whole started minutes, at least one, at most
-- the minutes bought), the settle path, the sweep, the limits and the check budget are the rules of 20261116090000_factcheck.sql,
-- unchanged: every one of them reads minutes_bought, which an extension raises. One budget changes, below (F481).
--
-- F481: the per-session extract budget becomes 6 x m + 4 (was 3 x m + 2), m the minutes charged so far. The browser makes an
-- extract call at most once per 10 seconds (LIMITS.extractGapMs in src/lib/factcheck/session.js), up to 6 a minute, so on
-- dense speech a compliant browser outran 3 x m + 2: on 2026-12-01 a 30-minute live session was refused 'budget' on its 27th
-- extract, 8 minutes in, and found no more claims. At 6 a minute a browser that keeps the gap can never reach 6 x m + 4; the
-- budget stays a guard against a client that ignores the gap. The check budget (8 x m + 4) and the per-user per-minute rate
-- limits (transcribe 10, extract 6, check 20) are unchanged. This applies to fixed and open-ended sessions alike.
--
--   * public.factcheck_sessions.open_ended boolean NOT NULL DEFAULT false. The CHECK on minutes_bought (from
--     20261120090000_factcheck_session_lengths_20_30.sql) is replaced, under the same name, by one that also allows 5 to 180
--     minutes for an open-ended session. The old constraint is found by name and its exact text; anything else stops the
--     migration with 55000.
--   * public.factcheck_start gains a last parameter p_open_ended boolean DEFAULT false. The eight-argument function is dropped
--     (two overloads would make every eight-argument call ambiguous) and the new one gets exactly the old grants: EXECUTE for
--     service_role only, revoked from PUBLIC, anon and authenticated. With p_open_ended true, p_minutes must be NULL and the
--     first block is 5 minutes; otherwise the body is the old one. The answer adds open_ended, minutes_bought, block_minutes (5)
--     and max_minutes (180).
--   * public.factcheck_touch, same signature, grants kept by the replace. For 'transcribe' on an active open-ended session whose
--     held time ends within 60 seconds (or ended under 15 seconds ago, the grace in which a piece is still accepted), after every
--     existing refusal and the rate limit: an extension of least(5, 180 - minutes_bought) minutes at the SESSION's price
--     (credits_per_minute, fixed at the start), granted only when the user's available credits cover it. Available is computed
--     as factcheck_start computes it, after private.credit_refresh: the wallet balance less every unsettled, unexpired,
--     non-shadow hold, this session's own included. On a grant, minutes_bought, credits_held and the session's own credit_holds
--     row (its credits, and its expiry to the new end + 30 minutes) rise together; on a refusal nothing changes. The answer
--     adds, for an open-ended session, open_ended, minutes_bought, credits_held and extend ('extended', 'insufficient',
--     'ceiling'; absent when no extension was due). seconds_left is counted from the end after any extension. A fixed session's
--     answer is unchanged. While credit writes are paused (55000 from the credit functions), or the credit epoch row is held
--     past the credit functions' 5 s lock timeout (55P03), the extension is refused as 'insufficient' and the piece is still
--     accepted; a later piece tries again. Any other error from the credit functions fails the call, as before.
--
-- Lock order. Settle and start take the wallet row (private.credit_refresh), then the session row, then the session's hold row.
-- An extension needs the wallet, so a transcribe touch that may extend (read first without a lock) takes the wallet first, then
-- the session row FOR UPDATE as before, then the rate row, then the hold row: the same order, so it cannot deadlock with
-- settle, start, a chat reservation (wallet, then holds) or another touch. A touch that cannot extend never takes the wallet,
-- as before. Two pieces at once: the second waits for the wallet, then for the session row, and reads the committed row; the
-- first's extension has moved the end, so the second finds none due. now() is fixed per transaction, so the unlocked read and
-- the locked one agree on the time; an extension only ever makes the end later.
--
-- Hold units. A hold's credits are in the unit of its inr_per_credit, the unit credits_per_minute was set in at the start. The
-- extension's price (minutes x credits_per_minute) is added to the hold in that unit and compared with the available credits
-- converted to the current unit (private.credit_current_amount), as settle converts the charge.
--
-- The drift guard refuses (55000) to run over a factcheck_start whose source is neither the one left by
-- 20261120090000_factcheck_session_lengths_20_30.sql (md5 3932b5a554b1da43590ecb3e712452e1, eight arguments) nor this
-- migration's own (md5 0d3f9498d7b6bea7b34488959d56476c, nine arguments), and over a factcheck_touch whose source is neither the one in
-- 20261116090000_factcheck.sql (md5 67d03d1e7190599508fee0a51ba6a294) nor this migration's own (md5 854032e0d93c38e0647566f5acf247e0). Applying it
-- twice is a no-op.
--
-- RELEASE ORDER: this migration BEFORE the factcheck Edge function that sends p_open_ended, and that before the browser that
-- offers "Until I stop". The current function (no p_open_ended) and browser keep working against the migrated database. The
-- file ends with notify pgrst, 'reload schema', so PostgREST drops the eight-argument signature from its cache at once.
--
-- OWNER: factcheck_start is dropped and created again, so after the apply it belongs to the role that applied it, while
-- factcheck_touch (replaced) keeps its owner. Apply as the role that owns factcheck_start now, and check before and after
-- that the owner is the same (the SECURITY DEFINER functions run as their owner):
--   select p.oid::regprocedure, p.proowner::regrole from pg_proc p
--   where p.pronamespace = 'public'::regnamespace and p.proname in ('factcheck_start', 'factcheck_touch');
--
-- Down (rollback), as the migrating role, in this order: the browser, then the Edge function, then (a), (b), then (c). The
-- steps are independent; none is wrapped around another. The column stays; nothing reads it once (a) and (b) are done, and an
-- open-ended session still running then simply ends at the end of the time it holds and is settled as before.
--   (a) factcheck_start. Always executable:
--         drop function public.factcheck_start(uuid, text, text, text, numeric, integer, boolean, numeric, boolean);
--       then run the CREATE OR REPLACE FUNCTION public.factcheck_start statement of 20261120090000_factcheck_session_lengths_20_30.sql
--       exactly (source md5 3932b5a554b1da43590ecb3e712452e1, which this migration's own guard accepts), then
--         revoke all on function public.factcheck_start(uuid, text, text, text, numeric, integer, boolean, numeric)
--           from public, anon, authenticated, service_role;
--         grant execute on function public.factcheck_start(uuid, text, text, text, numeric, integer, boolean, numeric) to service_role;
--   (b) factcheck_touch. Always executable: run the CREATE FUNCTION public.factcheck_touch statement of 20261116090000_factcheck.sql
--       exactly, as CREATE OR REPLACE FUNCTION (source md5 67d03d1e7190599508fee0a51ba6a294, which this migration's own guard
--       accepts). Its grants survive the replace.
--   (c) The CHECK. Only while this returns no row:
--         select 1 from public.factcheck_sessions where minutes_bought not in (1, 2, 5, 10, 15, 20, 30);
--       then: alter table public.factcheck_sessions drop constraint factcheck_sessions_minutes_bought_check,
--             add constraint factcheck_sessions_minutes_bought_check check (minutes_bought in (1, 2, 5, 10, 15, 20, 30));
--       Once such a row exists the wide CHECK stays (settled sessions are never deleted); it is harmless to the old functions.

BEGIN;
-- Fail fast instead of queueing behind a long transaction on these hot objects (the table and both functions).
SET LOCAL lock_timeout = '5s';

DO $guard$
DECLARE
  v_old text;
  v_new text;
  v_touch text;
BEGIN
  SELECT md5(p.prosrc) INTO v_old FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.factcheck_start(uuid,text,text,text,numeric,integer,boolean,numeric)');
  SELECT md5(p.prosrc) INTO v_new FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.factcheck_start(uuid,text,text,text,numeric,integer,boolean,numeric,boolean)');
  IF NOT ((v_old = '3932b5a554b1da43590ecb3e712452e1' AND v_new IS NULL) OR (v_old IS NULL AND v_new = '0d3f9498d7b6bea7b34488959d56476c')) THEN
    RAISE EXCEPTION 'factcheck_open_ended: public.factcheck_start differs from the version this migration was written against (source md5 %, %); review it before applying',
      coalesce(v_old, 'missing'), coalesce(v_new, 'missing') USING ERRCODE = '55000';
  END IF;
  SELECT md5(p.prosrc) INTO v_touch FROM pg_proc p WHERE p.oid = to_regprocedure('public.factcheck_touch(uuid,uuid,text)');
  IF v_touch IS NULL OR v_touch NOT IN ('67d03d1e7190599508fee0a51ba6a294', '854032e0d93c38e0647566f5acf247e0') THEN
    RAISE EXCEPTION 'factcheck_open_ended: public.factcheck_touch differs from the version this migration was written against (source md5 %); review it before applying',
      coalesce(v_touch, 'missing') USING ERRCODE = '55000';
  END IF;
END
$guard$;

-- F480: the column, then the CHECK that lets an open-ended session hold 5 to 180 minutes.
ALTER TABLE public.factcheck_sessions ADD COLUMN IF NOT EXISTS open_ended boolean NOT NULL DEFAULT false;

DO $swap$
DECLARE
  v_def text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c
  WHERE c.conrelid = 'public.factcheck_sessions'::regclass AND c.conname = 'factcheck_sessions_minutes_bought_check';
  IF v_def IS NULL OR v_def NOT IN ('CHECK ((minutes_bought = ANY (ARRAY[1, 2, 5, 10, 15, 20, 30])))', 'CHECK (((minutes_bought = ANY (ARRAY[1, 2, 5, 10, 15, 20, 30])) OR (open_ended AND ((minutes_bought >= 5) AND (minutes_bought <= 180)))))') THEN
    RAISE EXCEPTION 'factcheck_open_ended: expected factcheck_sessions_minutes_bought_check with the list 1, 2, 5, 10, 15, 20, 30 (or this migration''s own); found %; review it before applying',
      coalesce(v_def, 'none') USING ERRCODE = '55000';
  END IF;
  ALTER TABLE public.factcheck_sessions DROP CONSTRAINT factcheck_sessions_minutes_bought_check;
END
$swap$;

ALTER TABLE public.factcheck_sessions ADD CONSTRAINT factcheck_sessions_minutes_bought_check
  CHECK (minutes_bought IN (1, 2, 5, 10, 15, 20, 30) OR (open_ended AND minutes_bought BETWEEN 5 AND 180));

DROP FUNCTION IF EXISTS public.factcheck_start(uuid, text, text, text, numeric, integer, boolean, numeric);

CREATE OR REPLACE FUNCTION public.factcheck_start(p_user uuid, p_video_id text, p_channel_id text, p_video_kind text,
  p_start_position_s numeric, p_minutes integer, p_is_admin boolean, p_expected_cpm numeric DEFAULT NULL,
  p_open_ended boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE
  s public.credit_settings;
  fl jsonb;
  w public.credit_wallets;
  r record;
  v_open boolean := coalesce(p_open_ended, false);
  v_minutes integer;
  v_cpm numeric(14,4);
  v_needed numeric(14,4);
  v_held numeric;
  v_available numeric;
  v_id uuid := gen_random_uuid();
  v_key text := 'fc:' || gen_random_uuid();
  v_ends timestamptz;
  v_active uuid;
BEGIN
  IF p_user IS NULL OR p_video_id IS NULL OR char_length(p_video_id) NOT BETWEEN 1 AND 32
     OR p_channel_id IS NULL OR char_length(p_channel_id) NOT BETWEEN 1 AND 64
     OR p_video_kind IS NULL OR p_video_kind NOT IN ('live', 'recorded')
     OR (p_start_position_s IS NOT NULL AND NOT (p_start_position_s BETWEEN 0 AND 10000000))
     OR (p_expected_cpm IS NOT NULL AND NOT (p_expected_cpm BETWEEN 0 AND 5000)) THEN
    RAISE EXCEPTION 'A user, a video, a channel and a video kind are required' USING ERRCODE = '22023';
  END IF;

  fl := private.factcheck_flag();
  IF fl IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'off');
  END IF;
  IF fl ->> 'audience' = 'admin' AND NOT coalesce(p_is_admin, false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_allowed');
  END IF;
  -- F480: an open-ended session takes no length and starts with one block of 5 minutes.
  IF v_open THEN
    IF p_minutes IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'bad_minutes');
    END IF;
    v_minutes := 5;
  ELSIF p_minutes IS NULL OR p_minutes NOT IN (1, 2, 5, 10, 15, 20, 30) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_minutes');
  ELSE
    v_minutes := p_minutes;
  END IF;
  v_cpm := (fl ->> 'cpm')::numeric;
  IF p_expected_cpm IS NOT NULL AND round(p_expected_cpm, 4) <> v_cpm THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'price_changed', 'credits_per_minute', v_cpm);
  END IF;
  v_needed := round(v_minutes * v_cpm, 4);

  s := private.credit_config();
  PERFORM private.credit_refresh(p_user, now());

  -- Sessions of this user that have run out (the block and its grace are over, or the tab went quiet) are settled first.
  FOR r IN
    SELECT x.id FROM public.factcheck_sessions x
    WHERE x.user_id = p_user AND x.status = 'active'
      AND (now() > x.started_at + make_interval(mins => x.minutes_bought) + interval '15 seconds'
           OR x.last_activity_at < now() - interval '3 minutes')
    ORDER BY x.started_at, x.id
  LOOP
    PERFORM private.factcheck_settle_locked(p_user, r.id);
  END LOOP;

  SELECT x.id INTO v_active FROM public.factcheck_sessions x WHERE x.user_id = p_user AND x.status = 'active';
  IF FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_active', 'session_id', v_active);
  END IF;

  SELECT * INTO w FROM public.credit_wallets WHERE user_id = p_user;
  SELECT coalesce(sum(private.credit_current_amount(x.credits, x.inr_per_credit)), 0) INTO v_held
  FROM public.credit_holds x WHERE x.user_id = p_user AND x.settled_at IS NULL
    AND x.expires_at > now() AND NOT x.shadow_blocked;
  v_available := w.balance - v_held;
  IF v_available < v_needed THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'insufficient', 'needed', v_needed, 'available', v_available);
  END IF;

  v_ends := now() + make_interval(mins => v_minutes);
  BEGIN
    INSERT INTO public.factcheck_sessions (id, user_id, video_id, channel_id, video_kind, start_position_s,
      minutes_bought, credits_per_minute, credits_held, started_at, last_activity_at, open_ended)
    VALUES (v_id, p_user, p_video_id, p_channel_id, p_video_kind, p_start_position_s,
      v_minutes, v_cpm, v_needed, now(), now(), v_open);
  EXCEPTION WHEN unique_violation THEN
    SELECT x.id INTO v_active FROM public.factcheck_sessions x WHERE x.user_id = p_user AND x.status = 'active';
    RETURN jsonb_build_object('ok', false, 'reason', 'already_active', 'session_id', v_active);
  END;
  INSERT INTO private.factcheck_hold_keys (session_id, turn_key) VALUES (v_id, v_key);
  INSERT INTO public.credit_holds (user_id, turn_key, credits, inr_per_credit, expires_at, shadow_blocked)
  VALUES (p_user, v_key, v_needed, s.inr_per_credit, v_ends + interval '30 minutes', false);

  RETURN jsonb_build_object('ok', true, 'session_id', v_id, 'credits_per_minute', v_cpm,
                            'credits_held', v_needed, 'ends_at', v_ends,
                            'open_ended', v_open, 'minutes_bought', v_minutes, 'block_minutes', 5, 'max_minutes', 180);
END;
$$;

REVOKE ALL ON FUNCTION public.factcheck_start(uuid, text, text, text, numeric, integer, boolean, numeric, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.factcheck_start(uuid, text, text, text, numeric, integer, boolean, numeric, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.factcheck_touch(p_user uuid, p_session uuid, p_action text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE
  f public.factcheck_sessions;
  h public.credit_holds;
  v_limit integer;
  v_n integer;
  v_m integer;
  v_budget integer;
  v_block_end timestamptz;
  v_wallet boolean := false;
  v_key text;
  v_ext integer;
  v_price numeric(14,4);
  v_balance numeric;
  v_held numeric;
  v_extend text;
  v_answer jsonb;
BEGIN
  IF p_user IS NULL OR p_session IS NULL OR p_action IS NULL OR p_action NOT IN ('transcribe', 'extract', 'check') THEN
    RAISE EXCEPTION 'A user, a session and an action (transcribe, extract or check) are required' USING ERRCODE = '22023';
  END IF;
  IF private.factcheck_flag() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'off');
  END IF;

  IF p_action = 'transcribe' THEN
    -- F480: a piece that may extend an open-ended session needs the wallet. It is locked first (credit_refresh), before the
    -- session row, the order settle and start use; the session is read again under its lock below.
    SELECT * INTO f FROM public.factcheck_sessions WHERE id = p_session AND user_id = p_user;
    IF FOUND AND f.open_ended AND f.status = 'active' AND f.minutes_bought < 180
       AND f.started_at + make_interval(mins => f.minutes_bought) <= now() + interval '60 seconds'
       AND now() <= f.started_at + make_interval(mins => f.minutes_bought) + interval '15 seconds' THEN
      BEGIN
        PERFORM private.credit_config();
        PERFORM private.credit_refresh(p_user, now());
        v_wallet := true;
      EXCEPTION WHEN OTHERS THEN
        -- F480: credit writes paused (55000), or the credit epoch row held past the 5 s lock timeout (55P03, a conversion or
        -- factcheck_video_remove): no extension now, the piece is still accepted. A handler for SQLSTATE '55000' would match
        -- the whole class 55, so the two codes are tested exactly and anything else is raised again.
        IF SQLSTATE NOT IN ('55000', '55P03') THEN
          RAISE;
        END IF;
        v_wallet := false;
      END;
    END IF;
    SELECT * INTO f FROM public.factcheck_sessions WHERE id = p_session AND user_id = p_user FOR UPDATE;
  ELSE
    SELECT * INTO f FROM public.factcheck_sessions WHERE id = p_session AND user_id = p_user;
  END IF;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  v_block_end := f.started_at + make_interval(mins => f.minutes_bought);
  IF p_action = 'transcribe' THEN
    IF f.status <> 'active' THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'settled');
    END IF;
    IF now() > v_block_end + interval '15 seconds' THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'ended');
    END IF;
  ELSIF now() > coalesce(f.ended_at, least(v_block_end, f.last_activity_at + interval '15 seconds'))
                + interval '120 seconds' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'ended');
  END IF;

  IF p_action <> 'transcribe' THEN
    -- The session's whole-life budget, tied to the minutes that are (or will be) charged. Counted first, and given
    -- back below if the user's per-minute limit refuses the call.
    v_m := CASE WHEN f.status = 'settled' THEN f.minutes_used
                ELSE private.factcheck_charge_minutes(f.started_at, f.last_activity_at, f.minutes_bought, now()) END;
    -- F481: extract 6 x m + 4 (was 3 x m + 2): the browser extracts at most once per 10 s, 6 a minute, so one that keeps the
    -- gap never reaches it. Check is unchanged.
    v_budget := CASE p_action WHEN 'extract' THEN 6 * v_m + 4 ELSE 8 * v_m + 4 END;
    v_n := NULL;
    INSERT INTO private.factcheck_budget AS b (session_id, action, n) VALUES (f.id, p_action, 1)
    ON CONFLICT (session_id, action) DO UPDATE SET n = b.n + 1 WHERE b.n < v_budget
    RETURNING b.n INTO v_n;
    IF v_n IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'budget');
    END IF;
  END IF;

  v_limit := CASE p_action WHEN 'transcribe' THEN 10 WHEN 'extract' THEN 6 ELSE 20 END;
  v_n := NULL;
  INSERT INTO private.factcheck_rate AS c (user_id, action, minute, n)
  VALUES (p_user, p_action, date_trunc('minute', now()), 1)
  ON CONFLICT (user_id, action, minute) DO UPDATE SET n = c.n + 1 WHERE c.n < v_limit
  RETURNING c.n INTO v_n;
  IF v_n IS NULL THEN
    IF p_action <> 'transcribe' THEN
      UPDATE private.factcheck_budget SET n = n - 1 WHERE session_id = f.id AND action = p_action;
    END IF;
    RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited');
  END IF;

  -- F480: the extension comes after every refusal, so a refused piece never extends and a granted extension is never followed
  -- by a refusal. It is due within 60 s of the held end (the grace after it included: the 'ended' test above passed).
  IF p_action = 'transcribe' AND f.open_ended AND v_block_end <= now() + interval '60 seconds' THEN
    IF f.minutes_bought >= 180 THEN
      v_extend := 'ceiling';
    ELSIF NOT v_wallet THEN
      -- Credit writes are paused: nothing can be held now; a later piece tries again.
      v_extend := 'insufficient';
    ELSE
      v_ext := least(5, 180 - f.minutes_bought);
      v_price := round(v_ext * f.credits_per_minute, 4);
      SELECT k.turn_key INTO v_key FROM private.factcheck_hold_keys k WHERE k.session_id = f.id;
      SELECT * INTO h FROM public.credit_holds x
      WHERE x.user_id = p_user AND x.turn_key = v_key AND x.settled_at IS NULL FOR UPDATE;
      IF NOT FOUND THEN
        -- The session's hold is gone (never expected): nothing to raise, so nothing more is held.
        v_extend := 'insufficient';
      ELSE
        SELECT w.balance INTO v_balance FROM public.credit_wallets w WHERE w.user_id = p_user;
        SELECT coalesce(sum(private.credit_current_amount(x.credits, x.inr_per_credit)), 0) INTO v_held
        FROM public.credit_holds x WHERE x.user_id = p_user AND x.settled_at IS NULL
          AND x.expires_at > now() AND NOT x.shadow_blocked;
        IF v_balance - v_held < private.credit_current_amount(v_price, h.inr_per_credit) THEN
          v_extend := 'insufficient';
        ELSE
          UPDATE public.credit_holds
          SET credits = credits + v_price,
              expires_at = f.started_at + make_interval(mins => f.minutes_bought + v_ext) + interval '30 minutes'
          WHERE user_id = p_user AND turn_key = v_key;
          UPDATE public.factcheck_sessions
          SET minutes_bought = minutes_bought + v_ext, credits_held = credits_held + v_price
          WHERE id = f.id
          RETURNING * INTO f;
          v_block_end := f.started_at + make_interval(mins => f.minutes_bought);
          v_extend := 'extended';
        END IF;
      END IF;
    END IF;
  END IF;

  IF p_action = 'transcribe' THEN
    UPDATE public.factcheck_sessions SET last_activity_at = now() WHERE id = f.id;
  END IF;
  v_answer := jsonb_build_object('ok', true,
                'seconds_left', greatest(0, ceil(extract(epoch FROM (v_block_end - now()))))::integer);
  IF p_action = 'transcribe' AND f.open_ended THEN
    v_answer := v_answer || jsonb_build_object('open_ended', true, 'minutes_bought', f.minutes_bought,
                                               'credits_held', f.credits_held)
                         || CASE WHEN v_extend IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('extend', v_extend) END;
  END IF;
  RETURN v_answer;
END;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
