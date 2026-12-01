-- F493: each fact-check session records how it heard its audio, and a microphone session is never shared
-- (migration 20261202090000). PostgreSQL assertions, no pgTAP. Run only in a disposable database, through run.sh, which applies
-- the migration as a non-superuser (nter_migrator). Bootstrap: the factcheck_open_ended chain (the whole fact-check chain), then
-- 20261202090000_factcheck_capture_route.sql. The vacuity check drops the last: the column is missing and section 0 fails.
-- The drift guard (section 8) is the migration's own guard block, which run.sh turns into pg_temp.drift_guard() in place of the
-- \i line below, so the fixture runs the very text that guards the live database.
-- Users (00000000-0000-4000-8000-0000000f9NNN): one per session, because a user may hold one active session; 90 is an
-- administrator.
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
  SELECT ('00000000-0000-4000-8000-0000000f9' || lpad(n::text, 3, '0'))::uuid;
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
CREATE FUNCTION pg_temp.start(n integer, p_kind text DEFAULT 'recorded') RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.mkuser(n);
  r := public.factcheck_start(p_user => pg_temp.u(n), p_video_id => 'vid' || n, p_channel_id => 'chan1', p_video_kind => p_kind,
    p_start_position_s => NULL, p_minutes => 5, p_is_admin => true, p_expected_cpm => NULL);
  IF r ->> 'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'FAIL: start for user % refused: %', n, r;
  END IF;
  RETURN (r ->> 'session_id')::uuid;
END;
$$;
CREATE FUNCTION pg_temp.setcap(p_sid uuid, p_user uuid, p_capture text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.as_role('service_role', NULL, format('SELECT public.factcheck_set_capture(%L::uuid, %L::uuid, %L)', p_sid, p_user, p_capture));
$$;
CREATE FUNCTION pg_temp.mark(p_user uuid, p_sid uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.as_role('service_role', NULL, format('SELECT public.factcheck_mark_shareable(%L::uuid, %L::uuid)', p_user, p_sid));
$$;
CREATE FUNCTION pg_temp.sess(p_sid uuid) RETURNS public.factcheck_sessions LANGUAGE sql AS $$
  SELECT * FROM public.factcheck_sessions WHERE id = p_sid;
$$;

-- The flag row: on, every user, 2 credits a minute, sharing on.
INSERT INTO public.app_flags (key, value)
VALUES ('livetv_factcheck', '{"enabled":true,"audience":"all","credits_per_minute":2,"recheck_credits":100,"share_recorded":true,"unlock_credits_per_minute":100}');

-- 0. The column and its CHECKs --------------------------------------------------------------------------------------------------
SELECT pg_temp.assert_true(EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = 'public.factcheck_sessions'::regclass
  AND a.attname = 'capture_route' AND a.atttypid = 'text'::regtype AND NOT a.attnotnull AND NOT a.atthasdef),
  'factcheck_sessions.capture_route is a nullable text column without a default');
SELECT pg_temp.assert_true(
  (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conname = 'factcheck_sessions_capture_route_check' AND c.convalidated)
    = 'CHECK ((capture_route = ANY (ARRAY[''tab''::text, ''element''::text, ''microphone''::text])))'
  AND (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conname = 'factcheck_sessions_microphone_not_shareable' AND c.convalidated)
    = 'CHECK ((NOT (shareable AND (capture_route = ''microphone''::text))))',
  'the route CHECK allows tab, element and microphone; a microphone session cannot be shareable; both validated');

-- 1. Set once, never changed --------------------------------------------------------------------------------------------------
DO $$
DECLARE sid uuid := pg_temp.start(1); r jsonb;
BEGIN
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).capture_route IS NULL, 'a start stores no route (unknown)');
  r := pg_temp.setcap(sid, pg_temp.u(1), 'tab');
  PERFORM pg_temp.assert_true(r = '{"ok": true, "capture_route": "tab"}'::jsonb, 'the route is set: ' || r::text);
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).capture_route = 'tab', 'the row says tab');
END;
$$;
SELECT pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_capture(%L::uuid, %L::uuid, ''microphone'')',
  (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(1)), pg_temp.u(1)), '55000', 'a set route cannot be changed');
SELECT pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_capture(%L::uuid, %L::uuid, ''tab'')',
  (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(1)), pg_temp.u(1)), '55000', 'a set route cannot be set again, even to the same value');
SELECT pg_temp.assert_true((SELECT capture_route FROM public.factcheck_sessions WHERE user_id = pg_temp.u(1)) = 'tab',
  'the route is still tab after the refusals');
DO $$
DECLARE c text;
BEGIN
  FOREACH c IN ARRAY ARRAY['element', 'microphone'] LOOP
    PERFORM pg_temp.assert_true(pg_temp.setcap(pg_temp.start(CASE c WHEN 'element' THEN 2 ELSE 3 END), pg_temp.u(CASE c WHEN 'element' THEN 2 ELSE 3 END), c)
      = jsonb_build_object('ok', true, 'capture_route', c), c || ' is accepted');
  END LOOP;
END;
$$;

-- 2. Wrong user, unknown session, ended session, bad values: refused, nothing changes ------------------------------------------
SELECT pg_temp.start(4);
SELECT pg_temp.mkuser(5);
SELECT pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_capture(%L::uuid, %L::uuid, ''tab'')',
  (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(4)), pg_temp.u(5)), 'P0002', 'another user cannot set the route');
SELECT pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_capture(%L::uuid, %L::uuid, ''tab'')',
  gen_random_uuid(), pg_temp.u(4)), 'P0002', 'an unknown session is refused');
DO $$
DECLARE v text; sid uuid := (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(4));
BEGIN
  FOREACH v IN ARRAY ARRAY['Tab', 'screen', '', 'microphone ', 'MICROPHONE'] LOOP
    PERFORM pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_capture(%L::uuid, %L::uuid, %L)', sid, pg_temp.u(4), v),
      '22023', format('the value %L is refused', v));
  END LOOP;
  PERFORM pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_capture(%L::uuid, %L::uuid, NULL)', sid, pg_temp.u(4)),
    '22023', 'a NULL route is refused');
  PERFORM pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_capture(NULL, %L::uuid, ''tab'')', pg_temp.u(4)),
    '22023', 'a NULL session is refused');
  PERFORM pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_capture(%L::uuid, NULL, ''tab'')', sid),
    '22023', 'a NULL user is refused');
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).capture_route IS NULL, 'after the refusals the route is still unknown');
  PERFORM public.factcheck_settle(pg_temp.u(4), sid);
  PERFORM pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_capture(%L::uuid, %L::uuid, ''tab'')', sid, pg_temp.u(4)),
    '55000', 'an ended session is refused');
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).capture_route IS NULL AND (pg_temp.sess(sid)).status = 'settled',
    'the ended session keeps its unknown route');
END;
$$;

-- 3. No API role writes the route directly, and the table refuses a bad value or a shared microphone session ------------------
SELECT pg_temp.rejected('authenticated', pg_temp.u(1), format('UPDATE public.factcheck_sessions SET capture_route = ''element'' WHERE id = %L',
  (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(1))), '42501', 'the owner (authenticated) cannot relabel the route');
SELECT pg_temp.rejected('authenticated', pg_temp.u(3), format('UPDATE public.factcheck_sessions SET capture_route = NULL WHERE id = %L',
  (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(3))), '42501', 'the owner (authenticated) cannot clear a microphone route');
SELECT pg_temp.rejected('authenticated', pg_temp.u(3), format('UPDATE public.factcheck_sessions SET shareable = true WHERE id = %L',
  (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(3))), '42501', 'the owner (authenticated) cannot mark a session shareable');
SELECT pg_temp.rejected('anon', NULL, 'UPDATE public.factcheck_sessions SET capture_route = ''tab''', '42501', 'anon cannot write the route');
SELECT pg_temp.rejected('service_role', NULL, 'UPDATE public.factcheck_sessions SET capture_route = ''tab''', '42501',
  'service_role cannot write the route except through the function');
SELECT pg_temp.rejected(NULL, NULL, format('UPDATE public.factcheck_sessions SET shareable = true WHERE id = %L',
  (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(3))), '23514', 'the table refuses a shareable microphone session, whoever writes it');
SELECT pg_temp.rejected(NULL, NULL, format('UPDATE public.factcheck_sessions SET capture_route = ''screen'' WHERE id = %L',
  (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(1))), '23514', 'the table refuses a route outside the three');
SELECT pg_temp.assert_true(NOT EXISTS (SELECT FROM pg_policies WHERE schemaname = 'public' AND tablename = 'factcheck_sessions'
  AND cmd IN ('UPDATE', 'INSERT', 'ALL')), 'no policy on factcheck_sessions admits an update or insert');

-- 4. Only service_role executes factcheck_set_capture -------------------------------------------------------------------------
SELECT pg_temp.rejected('authenticated', pg_temp.u(4), format('SELECT public.factcheck_set_capture(%L::uuid, %L::uuid, ''tab'')',
  gen_random_uuid(), pg_temp.u(4)), '42501', 'authenticated cannot execute factcheck_set_capture');
SELECT pg_temp.rejected('anon', NULL, format('SELECT public.factcheck_set_capture(%L::uuid, %L::uuid, ''tab'')',
  gen_random_uuid(), pg_temp.u(4)), '42501', 'anon cannot execute factcheck_set_capture');
SELECT pg_temp.rejected('authenticated', pg_temp.u(3), format('SELECT public.factcheck_mark_shareable(%L::uuid, %L::uuid)',
  pg_temp.u(3), gen_random_uuid()), '42501', 'authenticated still cannot execute factcheck_mark_shareable');

-- 5. Sharing: a microphone session is refused at the database; tab, element and unknown are shared as before ------------------
DO $$
DECLARE r jsonb; sid uuid := (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(3));
BEGIN
  r := pg_temp.mark(pg_temp.u(3), sid);
  PERFORM pg_temp.assert_true(r = '{"ok": false, "reason": "capture_not_shareable"}'::jsonb, 'a microphone session is not shared: ' || r::text);
  PERFORM pg_temp.assert_true(NOT (pg_temp.sess(sid)).shareable, 'the microphone session stays private');
  r := pg_temp.mark(pg_temp.u(1), (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(1)));
  PERFORM pg_temp.assert_true(r = '{"ok": true}'::jsonb, 'a tab session is shared: ' || r::text);
  r := pg_temp.mark(pg_temp.u(2), (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(2)));
  PERFORM pg_temp.assert_true(r = '{"ok": true}'::jsonb, 'an element session is shared: ' || r::text);
  PERFORM pg_temp.assert_true((SELECT bool_and(shareable) FROM public.factcheck_sessions WHERE user_id IN (pg_temp.u(1), pg_temp.u(2))),
    'the tab and element sessions are shareable');
  -- A shared session cannot then be labelled microphone (the Edge function sets the route before it shares).
  sid := pg_temp.start(6);
  PERFORM pg_temp.assert_true(pg_temp.mark(pg_temp.u(6), sid) = '{"ok": true}'::jsonb, 'an unknown-route session is shared, as before');
  PERFORM pg_temp.rejected('service_role', NULL, format('SELECT public.factcheck_set_capture(%L::uuid, %L::uuid, ''microphone'')', sid, pg_temp.u(6)),
    '55000', 'a shareable session cannot be labelled microphone');
  PERFORM pg_temp.assert_true(pg_temp.setcap(sid, pg_temp.u(6), 'element') = '{"ok": true, "capture_route": "element"}'::jsonb,
    'a shareable session can still be labelled element');
  -- The other refusals keep their order: a live microphone session is not_recorded; sharing off is off.
  sid := pg_temp.start(7, 'live');
  PERFORM pg_temp.setcap(sid, pg_temp.u(7), 'microphone');
  PERFORM pg_temp.assert_true(pg_temp.mark(pg_temp.u(7), sid) = '{"ok": false, "reason": "not_recorded"}'::jsonb, 'a live microphone session is not_recorded');
END;
$$;

-- 6. The deployed start path on the new schema: a session without a route starts, is shared, stops and settles ----------------
DO $$
DECLARE sid uuid := pg_temp.start(8); r jsonb;
BEGIN
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).capture_route IS NULL AND (pg_temp.sess(sid)).status = 'active',
    'the old start path creates an active session with an unknown route');
  PERFORM pg_temp.assert_true(pg_temp.mark(pg_temp.u(8), sid) = '{"ok": true}'::jsonb, 'the old sharing step still shares it');
  PERFORM pg_temp.assert_true((public.factcheck_touch(pg_temp.u(8), sid, 'transcribe')) ->> 'ok' = 'true', 'a touch still works');
  r := public.factcheck_settle(pg_temp.u(8), sid);
  PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND (r ->> 'minutes_used')::int = 1 AND (pg_temp.sess(sid)).status = 'settled'
    AND (SELECT count(*) = 0 FROM public.credit_holds h WHERE h.user_id = pg_temp.u(8) AND h.settled_at IS NULL),
    'the old stop settles it and leaves no open hold: ' || r::text);
END;
$$;

-- 7. Reads: the owner reads the route through the existing SELECT; the admin report rows carry it ------------------------------
DO $$
DECLARE v jsonb; c uuid; sid uuid := (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(3));
BEGIN
  v := pg_temp.as_role('authenticated', pg_temp.u(3), 'SELECT jsonb_agg(jsonb_build_object(''id'', id, ''capture_route'', capture_route)) FROM public.factcheck_sessions');
  PERFORM pg_temp.assert_true(v = jsonb_build_array(jsonb_build_object('id', sid, 'capture_route', 'microphone')),
    'the owner reads their own session with its route, and no other: ' || v::text);
  -- A report on the owner's own claim of the microphone session, listed to an administrator.
  INSERT INTO public.factcheck_claims (session_id, user_id, video_id, video_kind, spoken_at, quote, claim_en, kind, status)
  VALUES (sid, pg_temp.u(3), 'vid3', 'recorded', now(), 'q', 'A claim', 'claim', 'checked') RETURNING id INTO c;
  PERFORM pg_temp.assert_true(public.factcheck_report(pg_temp.u(3), c, 'misheard') = '{"ok": true}'::jsonb, 'the owner reports their claim');
  PERFORM pg_temp.mkuser(90);
  UPDATE public.user_profiles SET role = 'admin', status = 'active' WHERE user_id = pg_temp.u(90);
  v := pg_temp.as_role('authenticated', pg_temp.u(90), 'SELECT public.factcheck_reports_admin(0, 50)');
  PERFORM pg_temp.assert_true(v -> 'rows' -> 0 ->> 'claim_id' = c::text AND v -> 'rows' -> 0 ->> 'capture_route' = 'microphone'
    AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(v -> 'rows' -> 0) k) = ARRAY['capture_route', 'channel_id', 'claim_en',
      'claim_id', 'hidden_at', 'newest_report_at', 'report_count', 'report_reasons', 'shared', 'sources', 'status', 'verdict',
      'verdict_reason', 'video_id', 'video_kind'],
    'an admin report row carries capture_route and keeps every earlier key: ' || (v -> 'rows' -> 0)::text);
  PERFORM pg_temp.rejected('authenticated', pg_temp.u(3), 'SELECT public.factcheck_reports_admin(0, 50)', '42501',
    'a non-administrator still cannot list reports');
END;
$$;

-- 8. The migration's drift guard ------------------------------------------------------------------------------------------------
\i supabase/migrations/20261202090000_factcheck_capture_route.sql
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
CREATE TEMP TABLE kept AS SELECT p.oid::regprocedure::text AS fn, p.prosrc FROM pg_proc p
WHERE p.oid IN ('public.factcheck_mark_shareable(uuid,uuid)'::regprocedure, 'public.factcheck_reports_admin(integer,integer)'::regprocedure,
                'public.factcheck_set_capture(uuid,uuid,text)'::regprocedure);
DO $$ BEGIN
  EXECUTE format('CREATE OR REPLACE FUNCTION public.factcheck_mark_shareable(p_user uuid, p_session uuid) RETURNS jsonb LANGUAGE plpgsql '
                 'SECURITY DEFINER SET search_path = '''' SET TimeZone = ''UTC'' AS %L',
                 (SELECT prosrc FROM kept WHERE fn LIKE 'factcheck_mark_shareable%') || '-- changed');
END $$;
SELECT pg_temp.guard_refuses('the guard refuses a changed factcheck_mark_shareable');
DO $$ BEGIN
  EXECUTE format('CREATE OR REPLACE FUNCTION public.factcheck_mark_shareable(p_user uuid, p_session uuid) RETURNS jsonb LANGUAGE plpgsql '
                 'SECURITY DEFINER SET search_path = '''' SET TimeZone = ''UTC'' AS %L', (SELECT prosrc FROM kept WHERE fn LIKE 'factcheck_mark_shareable%'));
  EXECUTE format('CREATE OR REPLACE FUNCTION public.factcheck_reports_admin(p_offset integer, p_limit integer) RETURNS jsonb LANGUAGE plpgsql STABLE '
                 'SECURITY DEFINER SET search_path = '''' SET TimeZone = ''UTC'' AS %L',
                 (SELECT prosrc FROM kept WHERE fn LIKE 'factcheck_reports_admin%') || '-- changed');
END $$;
SELECT pg_temp.guard_refuses('the guard refuses a changed factcheck_reports_admin');
DO $$ BEGIN
  EXECUTE format('CREATE OR REPLACE FUNCTION public.factcheck_reports_admin(p_offset integer, p_limit integer) RETURNS jsonb LANGUAGE plpgsql STABLE '
                 'SECURITY DEFINER SET search_path = '''' SET TimeZone = ''UTC'' AS %L', (SELECT prosrc FROM kept WHERE fn LIKE 'factcheck_reports_admin%'));
  EXECUTE format('CREATE OR REPLACE FUNCTION public.factcheck_set_capture(p_session_id uuid, p_user_id uuid, p_capture text) RETURNS jsonb LANGUAGE plpgsql '
                 'SECURITY DEFINER SET search_path = '''' SET TimeZone = ''UTC'' AS %L',
                 (SELECT prosrc FROM kept WHERE fn LIKE 'factcheck_set_capture%') || '-- changed');
END $$;
SELECT pg_temp.guard_refuses('the guard refuses a changed factcheck_set_capture');
DO $$ BEGIN
  EXECUTE format('CREATE OR REPLACE FUNCTION public.factcheck_set_capture(p_session_id uuid, p_user_id uuid, p_capture text) RETURNS jsonb LANGUAGE plpgsql '
                 'SECURITY DEFINER SET search_path = '''' SET TimeZone = ''UTC'' AS %L', (SELECT prosrc FROM kept WHERE fn LIKE 'factcheck_set_capture%'));
END $$;
SELECT pg_temp.drift_guard();
ALTER FUNCTION public.factcheck_mark_shareable(uuid, uuid) SET work_mem = '64MB';
SELECT pg_temp.guard_refuses('the guard refuses an added setting');
ALTER FUNCTION public.factcheck_mark_shareable(uuid, uuid) RESET work_mem;
ALTER FUNCTION public.factcheck_reports_admin(integer, integer) SECURITY INVOKER;
SELECT pg_temp.guard_refuses('the guard refuses SECURITY INVOKER');

ROLLBACK;
