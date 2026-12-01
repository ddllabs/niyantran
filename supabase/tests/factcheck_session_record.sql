-- F496: each fact-check session records its client platform and why it ended, and one administrator read summarises them
-- (migration 20261202120000). PostgreSQL assertions, no pgTAP. Run only in a disposable database, through run.sh, which applies
-- the migrations as a non-superuser (nter_migrator). Bootstrap: the factcheck_capture_route chain (the whole fact-check chain),
-- 20260928100100_analytics_events.sql, 20261201150000_admin_insights.sql (admin_insights_period_start), then
-- 20261202120000_factcheck_session_record.sql. The vacuity check drops the last: the columns are missing and section 0 fails.
-- The drift guard (section 9) is the migration's own guard block, which run.sh turns into pg_temp.drift_guard() in place of
-- the \i line below, so the fixture runs the very text that guards the live database.
-- Users (00000000-0000-4000-8000-0000000faNNN): one per active session, because a user may hold one active session.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL TimeZone = 'UTC';

ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

CREATE FUNCTION pg_temp.assert_true(actual boolean, label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FAIL: %', label;
  END IF;
  RAISE NOTICE 'PASS: %', label;
END;
$$;
-- The statement must raise expected_state. It runs as p_role (NULL: the current role) with request.jwt.claim.sub = p_sub.
-- Dynamic SQL throughout: a PL/pgSQL simple expression keeps its first execution state for the transaction, so a later call
-- as another role could skip the EXECUTE privilege check; EXECUTE plans each call afresh, as the role it runs as.
CREATE FUNCTION pg_temp.rejected(p_role text, p_sub uuid, statement text, expected_state text, label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    IF p_role IS NOT NULL THEN
      EXECUTE format('SET LOCAL ROLE %I', p_role);
    END IF;
    EXECUTE statement;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> expected_state THEN
      RAISE EXCEPTION 'FAIL: % (expected %, got %: %)', label, expected_state, SQLSTATE, SQLERRM;
    END IF;
    RAISE NOTICE 'PASS: % (%)', label, SQLERRM;
    RETURN;
  END;
  RAISE EXCEPTION 'FAIL: % (statement was accepted)', label;
END;
$$;
-- Runs a statement returning jsonb as a role and puts the role back.
CREATE FUNCTION pg_temp.as_role(p_role text, p_sub uuid, statement text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  EXECUTE statement INTO v;
  EXECUTE 'RESET ROLE';
  RETURN v;
END;
$$;
CREATE FUNCTION pg_temp.u(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8000-0000000fa' || lpad(n::text, 3, '0'))::uuid;
$$;
CREATE FUNCTION pg_temp.mkuser(n integer) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid := pg_temp.u(n);
BEGIN
  INSERT INTO auth.users (id, email, created_at) VALUES (v, v::text || '@example.invalid', now());
  PERFORM private.credit_wallet(v);
  PERFORM private.credit_mint(v, 'topup', 1000, now() - interval '1 minute', now() + interval '12 months',
    'fx:' || v, NULL, 'grant', NULL, NULL, NULL);
  RETURN v;
END;
$$;
-- A 5-minute start exactly as the deployed Edge function sends it (eight named arguments, no p_open_ended, no route).
CREATE FUNCTION pg_temp.restart(n integer) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  r := public.factcheck_start(p_user => pg_temp.u(n), p_video_id => 'vid' || n, p_channel_id => 'chan' || (n % 3), p_video_kind => 'recorded',
    p_start_position_s => NULL, p_minutes => 5, p_is_admin => true, p_expected_cpm => NULL);
  IF r ->> 'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'FAIL: start for user % refused: %', n, r;
  END IF;
  RETURN (r ->> 'session_id')::uuid;
END;
$$;
CREATE FUNCTION pg_temp.start(n integer) RETURNS uuid LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.mkuser(n);
  RETURN pg_temp.restart(n);
END;
$$;
CREATE FUNCTION pg_temp.setplat(p_sid uuid, p_user uuid, p_platform text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.as_role('service_role', NULL, format('SELECT public.factcheck_set_platform(%L::uuid, %L::uuid, %L)', p_sid, p_user, p_platform));
$$;
CREATE FUNCTION pg_temp.setcap(p_sid uuid, p_user uuid, p_capture text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.as_role('service_role', NULL, format('SELECT public.factcheck_set_capture(%L::uuid, %L::uuid, %L)', p_sid, p_user, p_capture));
$$;
CREATE FUNCTION pg_temp.stop(p_user uuid, p_sid uuid, p_detail text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.as_role('service_role', NULL, format('SELECT public.factcheck_stop(%L::uuid, %L::uuid, %L)', p_user, p_sid, p_detail));
$$;
CREATE FUNCTION pg_temp.settle(p_user uuid, p_sid uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.as_role('service_role', NULL, format('SELECT public.factcheck_settle(%L::uuid, %L::uuid)', p_user, p_sid));
$$;
CREATE FUNCTION pg_temp.report(p_period text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.as_role('service_role', NULL, format('SELECT public.admin_factcheck_sessions(%L)', p_period));
$$;
CREATE FUNCTION pg_temp.sess(p_sid uuid) RETURNS public.factcheck_sessions LANGUAGE sql AS $$
  SELECT * FROM public.factcheck_sessions WHERE id = p_sid;
$$;
-- Every object key at any depth of a JSON value.
CREATE FUNCTION pg_temp.all_keys(v jsonb) RETURNS text[] LANGUAGE sql AS $$
  SELECT coalesce(array_agg(DISTINCT k ORDER BY k), '{}') FROM jsonb_path_query(v, 'strict $.**') o,
    LATERAL jsonb_object_keys(CASE WHEN jsonb_typeof(o) = 'object' THEN o ELSE '{}'::jsonb END) k;
$$;
CREATE FUNCTION pg_temp.keys(v jsonb) RETURNS text[] LANGUAGE sql AS $$
  SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(v) k;
$$;

-- The flag row: on, every user, 2 credits a minute, sharing on.
INSERT INTO public.app_flags (key, value)
VALUES ('livetv_factcheck', '{"enabled":true,"audience":"all","credits_per_minute":2,"recheck_credits":100,"share_recorded":true,"unlock_credits_per_minute":100}');

-- 0. The columns and their CHECKs -------------------------------------------------------------------------------------------------
SELECT pg_temp.assert_true((SELECT count(*) FROM pg_attribute a WHERE a.attrelid = 'public.factcheck_sessions'::regclass
  AND a.attname IN ('client_platform', 'end_detail') AND a.atttypid = 'text'::regtype AND NOT a.attnotnull AND NOT a.atthasdef
  AND NOT a.attisdropped) = 2, 'client_platform and end_detail are nullable text columns without a default');
SELECT pg_temp.assert_true(
  (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conname = 'factcheck_sessions_client_platform_check' AND c.convalidated)
    = 'CHECK ((client_platform = ANY (ARRAY[''ios''::text, ''android''::text, ''desktop''::text])))'
  AND (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conname = 'factcheck_sessions_end_detail_check' AND c.convalidated)
    = 'CHECK ((end_detail = ANY (ARRAY[''user''::text, ''time_up''::text, ''no_speech''::text, ''no_sound''::text, ''silence''::text, ''interrupted''::text, ''stream_reloaded''::text, ''credits''::text, ''page_closed''::text, ''error''::text, ''sweep''::text, ''unrecorded''::text])))'
  AND (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conname = 'factcheck_sessions_end_detail_settled' AND c.convalidated)
    = 'CHECK (((end_detail IS NULL) OR (status = ''settled''::text)))',
  'the three CHECKs are as stated and validated');

-- 1. The platform is set once and never changed ---------------------------------------------------------------------------------
DO $$
DECLARE sid uuid := pg_temp.start(1); r jsonb;
BEGIN
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).client_platform IS NULL, 'a start stores no platform (unknown)');
  r := pg_temp.setplat(sid, pg_temp.u(1), 'ios');
  PERFORM pg_temp.assert_true(r = '{"ok": true, "client_platform": "ios"}'::jsonb, 'the platform is set: ' || r::text);
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).client_platform = 'ios', 'the row says ios');
END;
$$;
SELECT pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_platform(%L::uuid, %L::uuid, ''android'')',
  (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(1)), pg_temp.u(1)), '55000', 'a set platform cannot be changed');
SELECT pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_platform(%L::uuid, %L::uuid, ''ios'')',
  (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(1)), pg_temp.u(1)), '55000', 'a set platform cannot be set again, even to the same value');
SELECT pg_temp.assert_true((SELECT client_platform FROM public.factcheck_sessions WHERE user_id = pg_temp.u(1)) = 'ios',
  'the platform is still ios after the refusals');
DO $$
BEGIN
  PERFORM pg_temp.assert_true(pg_temp.setplat(pg_temp.start(2), pg_temp.u(2), 'android') = '{"ok": true, "client_platform": "android"}'::jsonb,
    'android is accepted');
  PERFORM pg_temp.assert_true(pg_temp.setplat(pg_temp.start(3), pg_temp.u(3), 'desktop') = '{"ok": true, "client_platform": "desktop"}'::jsonb,
    'desktop is accepted');
END;
$$;

-- 2. Wrong user, unknown session, ended session, bad values: refused, nothing changes --------------------------------------------
SELECT pg_temp.start(4);
SELECT pg_temp.mkuser(5);
SELECT pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_platform(%L::uuid, %L::uuid, ''ios'')',
  (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(4)), pg_temp.u(5)), 'P0002', 'another user cannot set the platform');
SELECT pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_platform(%L::uuid, %L::uuid, ''ios'')',
  gen_random_uuid(), pg_temp.u(4)), 'P0002', 'an unknown session is refused');
DO $$
DECLARE v text; sid uuid := (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(4));
BEGIN
  FOREACH v IN ARRAY ARRAY['iOS', 'IOS', 'mac', 'windows', '', 'ios ', 'unknown'] LOOP
    PERFORM pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_platform(%L::uuid, %L::uuid, %L)', sid, pg_temp.u(4), v),
      '22023', format('the platform %L is refused', v));
  END LOOP;
  PERFORM pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_platform(%L::uuid, %L::uuid, NULL)', sid, pg_temp.u(4)),
    '22023', 'a NULL platform is refused');
  PERFORM pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_platform(NULL, %L::uuid, ''ios'')', pg_temp.u(4)),
    '22023', 'a NULL session is refused');
  PERFORM pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_platform(%L::uuid, NULL, ''ios'')', sid),
    '22023', 'a NULL user is refused');
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).client_platform IS NULL, 'after the refusals the platform is still unknown');
  PERFORM pg_temp.settle(pg_temp.u(4), sid);
  PERFORM pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_platform(%L::uuid, %L::uuid, ''ios'')', sid, pg_temp.u(4)),
    '55000', 'an ended session is refused');
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).client_platform IS NULL AND (pg_temp.sess(sid)).status = 'settled',
    'the ended session keeps its unknown platform');
END;
$$;

-- 3. No API role writes either column directly, and the table refuses a bad value -------------------------------------------------
DO $$
DECLARE sid1 uuid := (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(1));
        sid4 uuid := (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(4));
BEGIN
  PERFORM pg_temp.rejected('authenticated', pg_temp.u(1), format('UPDATE public.factcheck_sessions SET client_platform = ''desktop'' WHERE id = %L', sid1),
    '42501', 'the owner (authenticated) cannot rewrite the platform');
  PERFORM pg_temp.rejected('authenticated', pg_temp.u(4), format('UPDATE public.factcheck_sessions SET end_detail = ''user'' WHERE id = %L', sid4),
    '42501', 'the owner (authenticated) cannot rewrite the end detail');
  PERFORM pg_temp.rejected('anon', NULL, 'UPDATE public.factcheck_sessions SET client_platform = ''ios''', '42501', 'anon cannot write the platform');
  PERFORM pg_temp.rejected('anon', NULL, 'UPDATE public.factcheck_sessions SET end_detail = ''user''', '42501', 'anon cannot write the end detail');
  PERFORM pg_temp.rejected('service_role', NULL, 'UPDATE public.factcheck_sessions SET client_platform = ''ios''', '42501',
    'service_role cannot write the platform except through the function');
  PERFORM pg_temp.rejected('service_role', NULL, 'UPDATE public.factcheck_sessions SET end_detail = ''user''', '42501',
    'service_role cannot write the end detail except through a settle');
  PERFORM pg_temp.rejected(NULL, NULL, format('UPDATE public.factcheck_sessions SET client_platform = ''mac'' WHERE id = %L', sid1),
    '23514', 'the table refuses a platform outside the three');
  PERFORM pg_temp.rejected(NULL, NULL, format('UPDATE public.factcheck_sessions SET end_detail = ''closed'' WHERE id = %L', sid4),
    '23514', 'the table refuses an end detail outside the twelve');
  PERFORM pg_temp.rejected(NULL, NULL, format('UPDATE public.factcheck_sessions SET end_detail = ''user'' WHERE id = %L', sid1),
    '23514', 'the table refuses an end detail on a session that is still active');
END;
$$;

-- 4. Only service_role executes the new public functions; no API role executes the private settle -------------------------------
DO $$
DECLARE v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    PERFORM pg_temp.rejected(v_role, pg_temp.u(1), format('SELECT public.factcheck_set_platform(%L::uuid, %L::uuid, ''ios'')',
      gen_random_uuid(), pg_temp.u(1)), '42501', v_role || ' cannot execute factcheck_set_platform');
    PERFORM pg_temp.rejected(v_role, pg_temp.u(1), format('SELECT public.factcheck_stop(%L::uuid, %L::uuid, ''user'')',
      pg_temp.u(1), gen_random_uuid()), '42501', v_role || ' cannot execute factcheck_stop');
    PERFORM pg_temp.rejected(v_role, pg_temp.u(1), 'SELECT public.admin_factcheck_sessions(''30d'')', '42501',
      v_role || ' cannot execute admin_factcheck_sessions');
    PERFORM pg_temp.rejected(v_role, pg_temp.u(1), format('SELECT public.factcheck_settle(%L::uuid, %L::uuid)',
      pg_temp.u(1), gen_random_uuid()), '42501', v_role || ' still cannot execute factcheck_settle');
  END LOOP;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    PERFORM pg_temp.rejected(v_role, NULL, format('SELECT private.factcheck_settle_locked(%L::uuid, %L::uuid, ''user'')',
      pg_temp.u(1), gen_random_uuid()), '42501', v_role || ' cannot execute the private three-argument settle');
  END LOOP;
END;
$$;

-- 5. The end detail is written when the session is settled, and never changed --------------------------------------------------
DO $$
DECLARE v text; n integer := 10; sid uuid; r jsonb;
BEGIN
  FOREACH v IN ARRAY ARRAY['user', 'time_up', 'no_speech', 'no_sound', 'silence', 'interrupted', 'stream_reloaded', 'credits',
                           'page_closed', 'error', 'unrecorded'] LOOP
    n := n + 1;
    sid := pg_temp.start(n);
    r := pg_temp.stop(pg_temp.u(n), sid, v);
    PERFORM pg_temp.assert_true(pg_temp.keys(r) = ARRAY['balance', 'credits_charged', 'minutes_used', 'ok', 'repeated']
      AND r ->> 'ok' = 'true' AND r ->> 'repeated' = 'false' AND (r ->> 'minutes_used')::int = 1,
      format('a stop with %L settles and answers as factcheck_settle does: %s', v, r));
    PERFORM pg_temp.assert_true((pg_temp.sess(sid)).status = 'settled' AND (pg_temp.sess(sid)).end_detail = v,
      format('the session is settled with end_detail %L', v));
  END LOOP;
  -- User 11 ended with 'user'. A repeated stop with another value, the old stop and a sweep change nothing.
  r := pg_temp.stop(pg_temp.u(11), (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(11)), 'error');
  PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND r ->> 'repeated' = 'true', 'a second stop is a repeat: ' || r::text);
  r := pg_temp.settle(pg_temp.u(11), (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(11)));
  PERFORM pg_temp.assert_true(r ->> 'repeated' = 'true', 'the old stop after it is a repeat');
  PERFORM public.factcheck_settle_expired();
  PERFORM pg_temp.assert_true((SELECT end_detail FROM public.factcheck_sessions WHERE user_id = pg_temp.u(11)) = 'user',
    'the end detail written at settle is never changed (a repeated stop, the old stop and the sweep leave it)');
END;
$$;
-- Unknown values and the server's own 'sweep' are stored as NULL, and the stop still succeeds.
DO $$
DECLARE v text; n integer := 30; sid uuid; r jsonb;
BEGIN
  FOREACH v IN ARRAY ARRAY['sweep', 'USER', 'closed', '', ' user', 'x'] LOOP
    n := n + 1;
    sid := pg_temp.start(n);
    r := pg_temp.stop(pg_temp.u(n), sid, v);
    PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND (pg_temp.sess(sid)).status = 'settled' AND (pg_temp.sess(sid)).end_detail IS NULL,
      format('a stop with %L succeeds and stores no end detail', v));
  END LOOP;
  sid := pg_temp.start(37);
  r := pg_temp.as_role('service_role', NULL, format('SELECT public.factcheck_stop(%L::uuid, %L::uuid, NULL)', pg_temp.u(37), sid));
  PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND (pg_temp.sess(sid)).end_detail IS NULL, 'a stop with a NULL end detail succeeds and stores none');
  -- Another user's stop finds nothing and changes nothing.
  sid := pg_temp.start(38);
  r := pg_temp.stop(pg_temp.u(37), sid, 'user');
  PERFORM pg_temp.assert_true(r = '{"ok": false, "reason": "not_found"}'::jsonb AND (pg_temp.sess(sid)).status = 'active'
    AND (pg_temp.sess(sid)).end_detail IS NULL, 'a stop by another user is not_found and the session is untouched');
  PERFORM pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_stop(NULL, %L::uuid, ''user'')', sid), '22023',
    'a stop without a user is refused as before');
END;
$$;

-- 5b. The charge on the new paths: factcheck_stop and the sweep charge exactly as before, once ---------------------------------
-- What a settle writes (20261116090000, through private.credit_entry): one public.credit_ledger row of kind 'charge' with credits
-- = minus the charge and turn_key = the session's private.factcheck_hold_keys key; the same amount off
-- public.credit_wallets.balance; and settled_at (and swept_at) on the session's public.credit_holds row, set only when empty.
CREATE FUNCTION pg_temp.charge_state(p_user uuid, p_sid uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'balance', (SELECT w.balance FROM public.credit_wallets w WHERE w.user_id = p_user),
    'rows', (SELECT count(*) FROM public.credit_ledger l WHERE l.user_id = p_user AND l.kind = 'charge'),
    'session_rows', (SELECT coalesce(jsonb_agg(jsonb_build_object('credits', l.credits, 'note', l.note)), '[]'::jsonb)
                     FROM public.credit_ledger l
                     WHERE l.user_id = p_user AND l.kind = 'charge'
                       AND l.turn_key = (SELECT k.turn_key FROM private.factcheck_hold_keys k WHERE k.session_id = p_sid)),
    'hold_settled', (SELECT h.settled_at FROM public.credit_holds h
                     WHERE h.user_id = p_user AND h.turn_key = (SELECT k.turn_key FROM private.factcheck_hold_keys k WHERE k.session_id = p_sid)),
    'hold_swept', (SELECT h.swept_at FROM public.credit_holds h
                   WHERE h.user_id = p_user AND h.turn_key = (SELECT k.turn_key FROM private.factcheck_hold_keys k WHERE k.session_id = p_sid)));
$$;
DO $$
DECLARE sid uuid; b jsonb; a jsonb; r jsonb; v_mark timestamptz := now() - interval '1 hour';
BEGIN
  -- factcheck_stop: 2 min 30 s since the start, the last piece just now: 3 whole minutes at the flag's 2 credits a minute.
  sid := pg_temp.start(60);
  UPDATE public.factcheck_sessions SET started_at = now() - interval '150 seconds' WHERE id = sid;
  b := pg_temp.charge_state(pg_temp.u(60), sid);
  PERFORM pg_temp.assert_true(b ->> 'balance' = '1000.0000' AND b ->> 'rows' = '0' AND b -> 'session_rows' = '[]'::jsonb
    AND b -> 'hold_settled' = 'null'::jsonb, 'before the stop: balance 1000, no charge row, the hold open: ' || b::text);
  r := pg_temp.stop(pg_temp.u(60), sid, 'user');
  a := pg_temp.charge_state(pg_temp.u(60), sid);
  PERFORM pg_temp.assert_true(a ->> 'balance' = '994.0000' AND a ->> 'rows' = '1'
    AND a -> 'session_rows' = '[{"credits": -6.0000, "note": "live tv fact-check"}]'::jsonb,
    'factcheck_stop writes exactly one ledger charge of -6 under the session''s hold key and takes 6 off the balance: ' || a::text);
  PERFORM pg_temp.assert_true((r ->> 'minutes_used')::int = 3 AND (r ->> 'credits_charged')::numeric = 6 AND (r ->> 'balance')::numeric = 994
    AND (pg_temp.sess(sid)).minutes_used = 3 AND (pg_temp.sess(sid)).credits_charged = 6,
    'factcheck_stop charges exactly 3 minutes x 2 credits = 6: ' || r::text);
  PERFORM pg_temp.assert_true((a ->> 'hold_settled')::timestamptz = now() AND (a ->> 'hold_swept')::timestamptz = now(),
    'factcheck_stop releases the session''s hold (settled_at and swept_at set)');
  -- A marker the repeat must not overwrite: the hold is settled once.
  UPDATE public.credit_holds SET settled_at = v_mark, swept_at = v_mark
  WHERE user_id = pg_temp.u(60) AND turn_key = (SELECT k.turn_key FROM private.factcheck_hold_keys k WHERE k.session_id = sid);
  r := pg_temp.stop(pg_temp.u(60), sid, 'error');
  a := pg_temp.charge_state(pg_temp.u(60), sid);
  PERFORM pg_temp.assert_true(r ->> 'repeated' = 'true' AND (r ->> 'credits_charged')::numeric = 6 AND a ->> 'balance' = '994.0000'
    AND a ->> 'rows' = '1' AND (a ->> 'hold_settled')::timestamptz = v_mark AND (a ->> 'hold_swept')::timestamptz = v_mark,
    'a repeated factcheck_stop adds no ledger row, changes no balance and leaves the hold''s settled marker: ' || a::text);

  -- The sweep: started 10 minutes ago, last piece 8 minutes ago, so charged to 15 s after it: 2 min 15 s, 3 whole minutes.
  sid := pg_temp.start(61);
  UPDATE public.factcheck_sessions SET started_at = now() - interval '10 minutes', last_activity_at = now() - interval '8 minutes'
  WHERE id = sid;
  b := pg_temp.charge_state(pg_temp.u(61), sid);
  PERFORM pg_temp.assert_true(b ->> 'balance' = '1000.0000' AND b ->> 'rows' = '0', 'before the sweep: balance 1000, no charge row');
  PERFORM public.factcheck_settle_expired();
  a := pg_temp.charge_state(pg_temp.u(61), sid);
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).end_detail = 'sweep' AND (pg_temp.sess(sid)).minutes_used = 3
    AND (pg_temp.sess(sid)).credits_charged = 6 AND a ->> 'balance' = '994.0000' AND a ->> 'rows' = '1'
    AND a -> 'session_rows' = '[{"credits": -6.0000, "note": "live tv fact-check"}]'::jsonb
    AND (a ->> 'hold_settled')::timestamptz = now(),
    'the sweep charges exactly 3 minutes x 2 = 6 in one ledger row, takes 6 off the balance and releases the hold: ' || a::text);
  UPDATE public.credit_holds SET settled_at = v_mark, swept_at = v_mark
  WHERE user_id = pg_temp.u(61) AND turn_key = (SELECT k.turn_key FROM private.factcheck_hold_keys k WHERE k.session_id = sid);
  PERFORM public.factcheck_settle_expired();
  r := pg_temp.stop(pg_temp.u(61), sid, 'user');
  a := pg_temp.charge_state(pg_temp.u(61), sid);
  PERFORM pg_temp.assert_true(r ->> 'repeated' = 'true' AND a ->> 'balance' = '994.0000' AND a ->> 'rows' = '1'
    AND (a ->> 'hold_settled')::timestamptz = v_mark AND (pg_temp.sess(sid)).end_detail = 'sweep',
    'a second sweep and a later factcheck_stop add no ledger row, change no balance and leave the hold''s marker: ' || a::text);
END;
$$;

-- 6. The sweep writes 'sweep': the 5-minute job, and a start that settles the caller's own quiet session ---------------------------
DO $$
DECLARE a uuid := pg_temp.start(40); b uuid := pg_temp.start(41); c uuid; r jsonb;
BEGIN
  UPDATE public.factcheck_sessions SET started_at = now() - interval '10 minutes', last_activity_at = now() - interval '10 minutes'
  WHERE id IN (a, b);
  PERFORM pg_temp.assert_true(public.factcheck_settle_expired() >= 1, 'the sweep settles the quiet session');
  PERFORM pg_temp.assert_true((pg_temp.sess(a)).status = 'settled' AND (pg_temp.sess(a)).end_detail = 'sweep',
    'a session settled by the sweep says sweep');
  r := pg_temp.stop(pg_temp.u(40), a, 'user');
  PERFORM pg_temp.assert_true(r ->> 'repeated' = 'true' AND (pg_temp.sess(a)).end_detail = 'sweep',
    'a stop arriving after the sweep is a repeat and leaves sweep');
  -- b was settled by the same run; a start of the same user finds nothing left to settle and starts again.
  PERFORM pg_temp.assert_true((pg_temp.sess(b)).end_detail = 'sweep', 'every swept session says sweep');
  c := pg_temp.restart(41);
  UPDATE public.factcheck_sessions SET started_at = now() - interval '10 minutes', last_activity_at = now() - interval '10 minutes'
  WHERE id = c;
  PERFORM pg_temp.restart(41);
  PERFORM pg_temp.assert_true((pg_temp.sess(c)).status = 'settled' AND (pg_temp.sess(c)).end_detail = 'sweep',
    'a quiet session settled by the same user''s next start says sweep');
END;
$$;

-- 7. The deployed Edge function on the new schema: start, route, share, touch and the old stop, all unchanged ---------------------
DO $$
DECLARE sid uuid := pg_temp.start(50); r jsonb; r2 jsonb;
BEGIN
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).client_platform IS NULL AND (pg_temp.sess(sid)).end_detail IS NULL
    AND (pg_temp.sess(sid)).status = 'active', 'the old start path creates an active session with unknown platform and end');
  PERFORM pg_temp.assert_true(pg_temp.setcap(sid, pg_temp.u(50), 'tab') = '{"ok": true, "capture_route": "tab"}'::jsonb,
    'the capture route is recorded as before');
  PERFORM pg_temp.assert_true(pg_temp.as_role('service_role', NULL, format('SELECT public.factcheck_mark_shareable(%L::uuid, %L::uuid)',
    pg_temp.u(50), sid)) = '{"ok": true}'::jsonb, 'the old sharing step still shares it');
  PERFORM pg_temp.assert_true((public.factcheck_touch(pg_temp.u(50), sid, 'transcribe')) ->> 'ok' = 'true', 'a touch still works');
  r := pg_temp.settle(pg_temp.u(50), sid);
  PERFORM pg_temp.assert_true(pg_temp.keys(r) = ARRAY['balance', 'credits_charged', 'minutes_used', 'ok', 'repeated']
    AND r ->> 'ok' = 'true' AND r ->> 'repeated' = 'false' AND (r ->> 'minutes_used')::int = 1 AND (r ->> 'credits_charged')::numeric = 2
    AND (pg_temp.sess(sid)).status = 'settled'
    AND (SELECT count(*) = 0 FROM public.credit_holds h WHERE h.user_id = pg_temp.u(50) AND h.settled_at IS NULL),
    'the old stop settles it with the same answer and leaves no open hold: ' || r::text);
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).end_detail IS NULL, 'the old stop stores no end detail (unknown), not sweep');
  r2 := pg_temp.settle(pg_temp.u(50), sid);
  PERFORM pg_temp.assert_true(r2 = r || '{"repeated": true}'::jsonb, 'the old stop repeated answers the same figures');
  -- The owner reads the two new columns through the existing SELECT.
  r := pg_temp.as_role('authenticated', pg_temp.u(1), 'SELECT jsonb_agg(jsonb_build_object(''p'', client_platform, ''e'', end_detail)) FROM public.factcheck_sessions');
  PERFORM pg_temp.assert_true(r = '[{"e": null, "p": "ios"}]'::jsonb, 'the owner reads their own session''s platform and end, and no other: ' || r::text);
END;
$$;

-- 8. The administrator read ------------------------------------------------------------------------------------------------------
-- Every earlier session is moved 60 days back, out of every period; the sessions below are then the whole content of '7d'.
UPDATE public.factcheck_sessions SET started_at = started_at - interval '60 days';
CREATE TEMP TABLE period AS SELECT public.admin_insights_period_start('7d', now()) AS f7, public.admin_insights_period_start('30d', now()) AS f30;
-- One session: started (as the deployed start does), platform and route set through the functions, claims (with one re-check
-- row that must not count), settled through factcheck_stop (or factcheck_settle when p_end is NULL, or left running), then
-- moved to p_at and given p_minutes.
CREATE FUNCTION pg_temp.mk(n integer, p_new boolean, p_platform text, p_route text, p_end text, p_claims integer,
  p_at timestamptz, p_minutes integer, p_settle boolean DEFAULT true) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE sid uuid; c uuid; i integer;
BEGIN
  sid := CASE WHEN p_new THEN pg_temp.start(n) ELSE pg_temp.restart(n) END;
  IF p_platform IS NOT NULL THEN PERFORM pg_temp.setplat(sid, pg_temp.u(n), p_platform); END IF;
  IF p_route IS NOT NULL THEN PERFORM pg_temp.setcap(sid, pg_temp.u(n), p_route); END IF;
  FOR i IN 1 .. p_claims LOOP
    INSERT INTO public.factcheck_claims (session_id, user_id, video_id, video_kind, spoken_at, quote, claim_en, kind, status)
    VALUES (sid, pg_temp.u(n), 'vid' || n, 'recorded', now(), 'q', 'A claim', 'claim', 'checked') RETURNING id INTO c;
  END LOOP;
  IF p_claims > 0 THEN
    INSERT INTO public.factcheck_claims (session_id, user_id, video_id, video_kind, spoken_at, quote, claim_en, kind, status, supersedes)
    VALUES (sid, pg_temp.u(n), 'vid' || n, 'recorded', now(), 'q', 'A claim', 'claim', 'checked', c);
  END IF;
  IF p_settle THEN
    IF p_end = 'sweep' THEN
      UPDATE public.factcheck_sessions SET started_at = now() - interval '10 minutes', last_activity_at = now() - interval '10 minutes' WHERE id = sid;
      PERFORM public.factcheck_settle_expired();
    ELSIF p_end IS NULL THEN
      PERFORM pg_temp.settle(pg_temp.u(n), sid);
    ELSE
      PERFORM pg_temp.stop(pg_temp.u(n), sid, p_end);
    END IF;
    PERFORM pg_temp.assert_true((pg_temp.sess(sid)).status = 'settled' AND (pg_temp.sess(sid)).end_detail IS NOT DISTINCT FROM p_end,
      format('session of user %s settled with end %s', n, coalesce(p_end, 'NULL')));
    UPDATE public.factcheck_sessions SET started_at = p_at, last_activity_at = p_at, ended_at = p_at + interval '90 seconds',
      minutes_used = p_minutes WHERE id = sid;
  ELSE
    UPDATE public.factcheck_sessions SET started_at = p_at, last_activity_at = p_at WHERE id = sid;
  END IF;
  RETURN sid;
END;
$$;
SELECT pg_temp.mk(101, true, 'ios', 'microphone', 'no_speech', 0, (SELECT f7 FROM period) + interval '1 hour', 2);
SELECT pg_temp.mk(102, true, 'ios', 'microphone', 'no_speech', 3, (SELECT f7 FROM period) + interval '2 hours', 4);
SELECT pg_temp.mk(101, false, 'ios', 'microphone', 'user', 1, (SELECT f7 FROM period) + interval '3 hours', 1);
SELECT pg_temp.mk(103, true, NULL, NULL, NULL, 0, (SELECT f7 FROM period), 1);                          -- the period's first instant
SELECT pg_temp.mk(104, true, 'android', 'element', 'time_up', 2, now(), 5);                             -- its last instant
SELECT pg_temp.mk(105, true, 'desktop', 'tab', NULL, 0, now() - interval '30.5 seconds', NULL, false);  -- still running
SELECT pg_temp.mk(108, true, 'desktop', 'element', 'sweep', 0, (SELECT f7 FROM period) + interval '4 hours', 1);
SELECT pg_temp.mk(106, true, 'ios', 'tab', 'user', 1, (SELECT f7 FROM period) - interval '1 microsecond', 1);  -- just before: out
SELECT pg_temp.mk(107, true, 'ios', 'tab', 'user', 1, now() + interval '1 second', 1);                -- after now(): out
SELECT pg_temp.mk(109, true, 'android', 'tab', 'credits', 1, (SELECT f30 FROM period), 3);             -- 30d only

DO $$
DECLARE v jsonb; p text; t jsonb;
BEGIN
  v := pg_temp.report('7d');
  PERFORM pg_temp.assert_true(pg_temp.keys(v) = ARRAY['from', 'groups', 'period', 'recent', 'to', 'totals'],
    'the answer has period, from, to, totals, groups and recent: ' || pg_temp.keys(v)::text);
  PERFORM pg_temp.assert_true(v ->> 'period' = '7d' AND (v ->> 'from')::timestamptz = (SELECT f7 FROM period)
    AND (v ->> 'to')::timestamptz = now(), 'from is the shared helper''s 7d start and to is now()');
  PERFORM pg_temp.assert_true(v -> 'totals' = '{"sessions": 7, "minutes": 14, "claims": 6, "users": 6}'::jsonb,
    'totals count the seven sessions of the period (edges included, the one before and the one after left out), minutes, original claims and distinct users: ' || (v -> 'totals')::text);
  PERFORM pg_temp.assert_true(v -> 'groups' = '[
      {"platform": "ios", "route": "microphone", "end": "no_speech", "sessions": 2, "minutes": 6, "claims": 3, "no_claims": 1},
      {"platform": "android", "route": "element", "end": "time_up", "sessions": 1, "minutes": 5, "claims": 2, "no_claims": 0},
      {"platform": "desktop", "route": "element", "end": "sweep", "sessions": 1, "minutes": 1, "claims": 0, "no_claims": 1},
      {"platform": "desktop", "route": "tab", "end": "unknown", "sessions": 1, "minutes": 0, "claims": 0, "no_claims": 1},
      {"platform": "ios", "route": "microphone", "end": "user", "sessions": 1, "minutes": 1, "claims": 1, "no_claims": 0},
      {"platform": "unknown", "route": "unknown", "end": "unknown", "sessions": 1, "minutes": 1, "claims": 0, "no_claims": 1}]'::jsonb,
    'groups: by sessions desc, then platform, route and end; unknown buckets for NULLs; no_claims counts sessions without a claim: ' || (v -> 'groups')::text);
  PERFORM pg_temp.assert_true(
    (SELECT jsonb_agg(jsonb_build_array(e ->> 'platform', e ->> 'end', e -> 'claims', e -> 'seconds', e ->> 'status', e -> 'minutes_used') ORDER BY i)
     FROM jsonb_array_elements(v -> 'recent') WITH ORDINALITY x(e, i)) = '[
      ["android", "time_up", 2, 90, "settled", 5],
      ["desktop", "unknown", 0, null, "active", null],
      ["desktop", "sweep", 0, 90, "settled", 1],
      ["ios", "user", 1, 90, "settled", 1],
      ["ios", "no_speech", 3, 90, "settled", 4],
      ["ios", "no_speech", 0, 90, "settled", 2],
      ["unknown", "unknown", 0, 90, "settled", 1]]'::jsonb,
    'recent: newest first, with seconds, status and minutes_used (NULL while running): ' || (v -> 'recent')::text);
  PERFORM pg_temp.assert_true(pg_temp.keys(v -> 'recent' -> 0) = ARRAY['channel_id', 'claims', 'end', 'ended_at', 'minutes_used',
      'platform', 'route', 'seconds', 'started_at', 'status', 'video_kind']
    AND pg_temp.keys(v -> 'groups' -> 0) = ARRAY['claims', 'end', 'minutes', 'no_claims', 'platform', 'route', 'sessions']
    AND pg_temp.keys(v -> 'totals') = ARRAY['claims', 'minutes', 'sessions', 'users']
    AND v -> 'recent' -> 0 ->> 'channel_id' = 'chan2' AND v -> 'recent' -> 0 ->> 'video_kind' = 'recorded'
    AND v -> 'recent' -> 0 ->> 'route' = 'element',
    'each group, recent row and the totals carry exactly the stated keys');
  -- No user id, email or video id anywhere: no such key at any depth, and no user's id, email or video id as a value.
  FOREACH p IN ARRAY ARRAY['today', '7d', '30d'] LOOP
    t := pg_temp.report(p);
    PERFORM pg_temp.assert_true(NOT (pg_temp.all_keys(t) && ARRAY['user_id', 'user', 'users_list', 'email', 'video_id', 'id', 'session_id']),
      p || ': no user id, email, video id or session id key at any depth: ' || pg_temp.all_keys(t)::text);
    PERFORM pg_temp.assert_true(NOT EXISTS (SELECT FROM auth.users a WHERE strpos(t::text, a.id::text) > 0 OR strpos(t::text, a.email) > 0)
      AND t::text !~ '"vid[0-9]', p || ': no user id, email or video id appears as a value');
  END LOOP;
  -- The other periods go through the same helper.
  v := pg_temp.report('30d');
  PERFORM pg_temp.assert_true((v ->> 'from')::timestamptz = (SELECT f30 FROM period) AND (v -> 'totals' ->> 'sessions')::int = 9,
    '30d starts at the helper''s 30d start and adds the session on its first instant and the one just before 7d: ' || (v -> 'totals')::text);
  v := pg_temp.report('today');
  PERFORM pg_temp.assert_true((v ->> 'from')::timestamptz = public.admin_insights_period_start('today', now())
    AND (v -> 'totals' ->> 'sessions')::int = (SELECT count(*) FROM public.factcheck_sessions s
                                              WHERE s.started_at >= public.admin_insights_period_start('today', now()) AND s.started_at <= now()),
    'today starts at the helper''s today start and counts the sessions since: ' || (v -> 'totals')::text);
END;
$$;
SELECT pg_temp.rejected('service_role', NULL, 'SELECT public.admin_factcheck_sessions(''week'')', '22023', 'a period other than today, 7d or 30d is refused');
SELECT pg_temp.rejected('service_role', NULL, 'SELECT public.admin_factcheck_sessions('''')', '22023', 'an empty period is refused');
SELECT pg_temp.rejected('service_role', NULL, 'SELECT public.admin_factcheck_sessions(NULL)', '22023', 'a NULL period is refused');

-- Limits: 70 more settled sessions, each its own group, all newer than the ones above: groups stop at 60, recent at 50.
INSERT INTO public.factcheck_sessions (user_id, video_id, channel_id, video_kind, minutes_bought, credits_per_minute, credits_held,
  credits_charged, minutes_used, started_at, last_activity_at, ended_at, status, client_platform, capture_route, end_detail)
SELECT pg_temp.u(101), 'vidx', 'chanx', 'live', 5, 2, 10, 2, 1, now() - make_interval(secs => g), now() - make_interval(secs => g),
       now() - make_interval(secs => g) + interval '1 minute', 'settled',
       (ARRAY['ios', 'android', 'desktop'])[g % 3 + 1], (ARRAY['tab', 'element', 'microphone'])[(g / 3) % 3 + 1],
       (ARRAY['user', 'time_up', 'no_speech', 'no_sound', 'silence', 'interrupted', 'stream_reloaded', 'credits', 'page_closed',
              'error', 'unrecorded'])[(g / 9) % 11 + 1]
FROM generate_series(1, 70) g;
DO $$
DECLARE v jsonb := pg_temp.report('7d');
BEGIN
  PERFORM pg_temp.assert_true(jsonb_array_length(v -> 'groups') = 60 AND jsonb_array_length(v -> 'recent') = 50
    AND (v -> 'totals' ->> 'sessions')::int = 77, 'groups stop at 60 and recent at 50; the totals count every session');
  PERFORM pg_temp.assert_true((SELECT bool_and((a.e ->> 'sessions')::int > (b.e ->> 'sessions')::int
                         OR ((a.e ->> 'sessions')::int = (b.e ->> 'sessions')::int
                             AND (a.e ->> 'platform', a.e ->> 'route', a.e ->> 'end') < (b.e ->> 'platform', b.e ->> 'route', b.e ->> 'end')))
         FROM jsonb_array_elements(v -> 'groups') WITH ORDINALITY a(e, i)
         JOIN jsonb_array_elements(v -> 'groups') WITH ORDINALITY b(e, j) ON j = i + 1),
    'the 60 groups keep their order');
  PERFORM pg_temp.assert_true((SELECT bool_and((a.e ->> 'started_at')::timestamptz > (b.e ->> 'started_at')::timestamptz)
         FROM jsonb_array_elements(v -> 'recent') WITH ORDINALITY a(e, i)
         JOIN jsonb_array_elements(v -> 'recent') WITH ORDINALITY b(e, j) ON j = i + 1)
    AND (v -> 'recent' -> 0 ->> 'started_at')::timestamptz = now()
    AND (v -> 'recent' -> 49 ->> 'started_at')::timestamptz = now() - interval '48 seconds',
    'recent holds the 50 newest, newest first (the running session at -30.5 s is among them)');
END;
$$;

-- 9. The migration's drift guard --------------------------------------------------------------------------------------------------
\i supabase/migrations/20261202120000_factcheck_session_record.sql
CREATE FUNCTION pg_temp.guard_refuses(p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    PERFORM pg_temp.drift_guard();
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> '55000' THEN
      RAISE EXCEPTION 'FAIL: % (expected 55000, got %: %)', p_label, SQLSTATE, SQLERRM;
    END IF;
    RAISE NOTICE 'PASS: % (%)', p_label, SQLERRM;
    RETURN;
  END;
  RAISE EXCEPTION 'FAIL: % (the guard let it through)', p_label;
END;
$$;
SELECT pg_temp.drift_guard();
SELECT pg_temp.assert_true(true, 'the guard lets this migration''s own sources through (a re-run changes nothing)');
-- Each guarded function in turn: its body changed by a trailing comment is refused, then put back.
CREATE TEMP TABLE kept AS
SELECT p.oid::regprocedure AS fn, p.prosrc,
       format('CREATE OR REPLACE FUNCTION %s(%s) RETURNS jsonb LANGUAGE plpgsql %s SECURITY DEFINER SET search_path = '''' SET TimeZone = ''UTC'' AS ',
              p.oid::regproc, pg_get_function_arguments(p.oid), CASE p.provolatile WHEN 's' THEN 'STABLE' ELSE '' END) AS head
FROM pg_proc p
WHERE p.oid IN ('private.factcheck_settle_locked(uuid,uuid)'::regprocedure, 'public.factcheck_settle(uuid,uuid)'::regprocedure,
                'private.factcheck_settle_locked(uuid,uuid,text)'::regprocedure, 'public.factcheck_stop(uuid,uuid,text)'::regprocedure,
                'public.factcheck_set_platform(uuid,uuid,text)'::regprocedure, 'public.admin_factcheck_sessions(text)'::regprocedure);
SELECT pg_temp.assert_true((SELECT count(*) FROM kept) = 6, 'the six guarded functions exist');
DO $$
DECLARE k record;
BEGIN
  FOR k IN SELECT * FROM kept ORDER BY fn::text LOOP
    EXECUTE k.head || quote_literal(k.prosrc || '-- changed');
    PERFORM pg_temp.guard_refuses('the guard refuses a changed ' || k.fn::text);
    EXECUTE k.head || quote_literal(k.prosrc);
    PERFORM pg_temp.drift_guard();
  END LOOP;
END;
$$;
SELECT pg_temp.assert_true(true, 'each function put back passes the guard again');
ALTER FUNCTION public.factcheck_stop(uuid, uuid, text) SET work_mem = '64MB';
SELECT pg_temp.guard_refuses('the guard refuses an added setting');
ALTER FUNCTION public.factcheck_stop(uuid, uuid, text) RESET work_mem;
ALTER FUNCTION public.factcheck_settle(uuid, uuid) SECURITY INVOKER;
SELECT pg_temp.guard_refuses('the guard refuses SECURITY INVOKER');
ALTER FUNCTION public.factcheck_settle(uuid, uuid) SECURITY DEFINER;
SELECT pg_temp.drift_guard();
DROP FUNCTION public.admin_insights_period_start(text, timestamptz);
SELECT pg_temp.guard_refuses('the guard refuses when the shared period helper is missing');

ROLLBACK;
