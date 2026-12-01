-- F489: the fact-check step of the admin Insights funnel (migration 20261201160000; docs/specs/2026-12-01-admin-insights.md,
-- sections 2 and 6). PostgreSQL assertions, no pgTAP. Run only in a disposable database, through run.sh, which applies the
-- migrations as a non-superuser (nter_migrator).
-- Bootstrap: the factcheck chain (billing_manual_grace's, with user_profiles, model_call_logs and private.billing_orders, then
-- 20261116090000_factcheck.sql, which creates public.factcheck_sessions), then 20260928100100_analytics_events.sql, then
-- 20261201150000_admin_insights.sql and 20261201160000_admin_insights_factcheck_step.sql as a non-superuser. The vacuity check
-- drops the last: the funnel has no factchecked and section 0 fails.
--
-- The drift guard (section 5) is the migration's own guard block, which run.sh turns into pg_temp.drift_guard() in place of
-- the \i line below, so the fixture runs the very text that guards the live database.
-- Every row is seeded at a fixed offset from now() (fixed for the transaction). The funnel uses the 30d period, which always
-- covers the last day.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL TimeZone = 'UTC';

CREATE FUNCTION pg_temp.assert_true(actual boolean, label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FAIL: %', label;
  END IF;
  RAISE NOTICE 'PASS: %', label;
END;
$$;
CREATE FUNCTION pg_temp.u(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8000-0000000f8' || lpad(n::text, 3, '0'))::uuid;
$$;
-- A user whose profile was created p_signup ago (the sign-up trigger makes the profile).
CREATE FUNCTION pg_temp.mkuser(n integer, p_signup interval) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO auth.users (id, email) VALUES (pg_temp.u(n), 'factstep' || n || '@example.invalid');
  UPDATE public.user_profiles SET created_at = now() - p_signup WHERE user_id = pg_temp.u(n);
END;
$$;
-- A fact-check session started p_ago ago: settled (one minute charged) or, when p_active, still running.
CREATE FUNCTION pg_temp.session(p_user uuid, p_ago interval, p_active boolean DEFAULT false) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.factcheck_sessions (user_id, video_id, channel_id, video_kind, minutes_bought, credits_per_minute,
                                         credits_held, credits_charged, minutes_used, started_at, last_activity_at, ended_at,
                                         status)
  VALUES (p_user, 'vid' || left(md5(random()::text), 8), 'chan', 'live', 5, 10, 50,
          CASE WHEN p_active THEN NULL ELSE 10 END, CASE WHEN p_active THEN NULL ELSE 1 END,
          now() - p_ago, now() - p_ago, CASE WHEN p_active THEN NULL ELSE now() - p_ago + interval '1 minute' END,
          CASE WHEN p_active THEN 'active' ELSE 'settled' END);
$$;
-- Calls the funnel as a role and puts the role back. The call is dynamic SQL: a PL/pgSQL simple expression keeps its first
-- execution state for the transaction, so a later call as another role would skip the EXECUTE privilege check and the
-- 42501 cases below would pass or fail by the order of the calls rather than by the grants.
CREATE FUNCTION pg_temp.fu_as(p_role text, p_period text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  EXECUTE 'SELECT public.admin_insights_funnel($1)' INTO v USING p_period;
  EXECUTE 'RESET ROLE';
  RETURN v;
END;
$$;
CREATE FUNCTION pg_temp.fu(p text) RETURNS jsonb LANGUAGE sql AS $$ SELECT pg_temp.fu_as('service_role', p); $$;
CREATE FUNCTION pg_temp.keys(j jsonb) RETURNS text[] LANGUAGE sql AS $$
  SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(j) k;
$$;
-- The call must raise state p_state; no data comes back.
CREATE FUNCTION pg_temp.refused(p_role text, p_state text, p_label text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  BEGIN
    v := pg_temp.fu_as(p_role, '30d');
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> p_state THEN
      RAISE EXCEPTION 'FAIL: % (expected %, got %: %)', p_label, p_state, SQLSTATE, SQLERRM;
    END IF;
    RAISE NOTICE 'PASS: % (%)', p_label, SQLERRM;
    RETURN;
  END;
  RAISE EXCEPTION 'FAIL: % (the call was accepted and returned %)', p_label, left(v::text, 200);
END;
$$;

-- 0. The shape (the first assertion fails while the migration is missing) --------------------------------------------------
UPDATE public.user_profiles SET created_at = now() - interval '60 days';
SELECT pg_temp.assert_true((SELECT pg_temp.keys(j) = ARRAY['from', 'period', 'rows', 'to', 'totals', 'truncated']
      AND pg_temp.keys(j -> 'totals') = ARRAY['asked', 'factchecked', 'paid', 'sessions', 'signups']
      FROM (SELECT pg_temp.fu('30d') j) x),
  'funnel totals are { sessions, signups, asked, factchecked, paid }; the top-level keys are unchanged');
SELECT pg_temp.assert_true((SELECT md5(p.prosrc) = 'a934898cbdb2c66b33867df363a41fca' AND p.prosecdef AND p.provolatile = 's'
      AND cardinality(p.proconfig) = 2 AND p.proconfig @> ARRAY['search_path=""', 'TimeZone=UTC']
      AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
      FROM pg_proc p WHERE p.oid = 'public.admin_insights_funnel(text)'::regprocedure),
  'the funnel has the source stated in the migration, STABLE SECURITY DEFINER, search_path '''' and TimeZone UTC, EXECUTE for service_role only');

-- 1. Seeds (sign-ups 1 day ago unless stated) --------------------------------------------------------------------------------
--   21 A  landing u1 (instagram / reel1)  three sessions: two settled, one running   asked, paid    factchecked once
--   22 B  landing u1b (instagram / reel1) no session                                                not factchecked
--   23 C  no events                       one settled session                                       (unknown), factchecked
--   24 D  signed up 40 days ago            two sessions in the period                               not a sign-up: nowhere
--   25 E  no events                       one session that starts after now()                       (unknown), not factchecked
--   26 F  no events, never signed up in the period (60 days); a session 1 hour ago                  nowhere
DELETE FROM public.analytics_events;
SELECT pg_temp.mkuser(21, interval '1 day'), pg_temp.mkuser(22, interval '1 day'), pg_temp.mkuser(23, interval '1 day'),
       pg_temp.mkuser(24, interval '40 days'), pg_temp.mkuser(25, interval '1 day'), pg_temp.mkuser(26, interval '60 days');
INSERT INTO public.analytics_events (name, props, session_id, user_id, created_at) VALUES
  ('page_view', '{"page": "/", "landing": true, "utm": {"source": "Instagram", "campaign": "reel1"}}', 'u1', NULL, now() - interval '2 days'),
  ('home_open', '{}', 'u1', pg_temp.u(21), now() - interval '2 days'),
  ('page_view', '{"page": "/", "landing": true, "utm": {"source": "instagram", "campaign": "reel1"}}', 'u1b', NULL, now() - interval '2 days'),
  ('home_open', '{}', 'u1b', pg_temp.u(22), now() - interval '2 days');
SELECT pg_temp.session(pg_temp.u(21), interval '20 hours'), pg_temp.session(pg_temp.u(21), interval '10 hours'),
       pg_temp.session(pg_temp.u(21), interval '5 minutes', true);
SELECT pg_temp.session(pg_temp.u(23), interval '3 hours');
SELECT pg_temp.session(pg_temp.u(24), interval '2 days'), pg_temp.session(pg_temp.u(24), interval '3 hours');
SELECT pg_temp.session(pg_temp.u(25), interval '-1 hour');
SELECT pg_temp.session(pg_temp.u(26), interval '1 hour');
INSERT INTO public.model_call_logs (user_id, created_at, caller, purpose, status) VALUES
  (pg_temp.u(21), now() - interval '20 hours', 'research-chat', 'chat_answer', 'success');
INSERT INTO private.billing_orders (user_id, customer_id, request_id, request_hash, account, mode, snapshot, amount_paise, currency, state, fulfilled_at)
VALUES (pg_temp.u(21), pg_temp.u(21), gen_random_uuid(), 'f489-a', 'acc_fixture', 'live', '{}', 39900, 'INR', 'fulfilled', now() - interval '10 hours');
SELECT pg_temp.assert_true((SELECT count(*) = 8 FROM public.factcheck_sessions),
  'eight sessions seeded (A three, C one, D two, E one, F one)');

-- 2. The step ---------------------------------------------------------------------------------------------------------------
SELECT pg_temp.assert_true((SELECT bool_and(pg_temp.keys(r) = ARRAY['asked', 'campaign', 'factchecked', 'paid', 'sessions', 'signups', 'source'])
      FROM jsonb_array_elements(pg_temp.fu('30d') -> 'rows') r),
  'every row is { source, campaign, sessions, signups, asked, factchecked, paid }');
SELECT pg_temp.assert_true((SELECT j -> 'rows' = '[
      {"source": "instagram", "campaign": "reel1", "sessions": 2, "signups": 2, "asked": 1, "factchecked": 1, "paid": 1},
      {"source": "(unknown)", "campaign": "(none)", "sessions": 0, "signups": 2, "asked": 0, "factchecked": 1, "paid": 0}]'::jsonb
    FROM (SELECT pg_temp.fu('30d') j) x),
  'rows: A (three sessions, one still running) counts once and B (none) not at all; C counts in (unknown); E''s session after now() does not; D and F are not sign-ups of the period');
SELECT pg_temp.assert_true((SELECT j -> 'totals' = '{"sessions": 2, "signups": 4, "asked": 1, "factchecked": 2, "paid": 1}'::jsonb
      AND j -> 'truncated' = 'false'::jsonb FROM (SELECT pg_temp.fu('30d') j) x),
  'totals: factchecked 2, accounts and not sessions (A has three), sign-ups of the period only (D''s and F''s sessions are out)');

-- 3. The old keys are unchanged for the seeded case: the rows and totals without factchecked are what 20261201150000 gives ---
SELECT pg_temp.assert_true((SELECT jsonb_agg(r - 'factchecked' ORDER BY o) = '[
      {"source": "instagram", "campaign": "reel1", "sessions": 2, "signups": 2, "asked": 1, "paid": 1},
      {"source": "(unknown)", "campaign": "(none)", "sessions": 0, "signups": 2, "asked": 0, "paid": 0}]'::jsonb
    FROM jsonb_array_elements(pg_temp.fu('30d') -> 'rows') WITH ORDINALITY e(r, o)),
  'rows without factchecked: source, campaign, sessions, signups, asked and paid as before, in the same order');
SELECT pg_temp.assert_true((SELECT (j -> 'totals') - 'factchecked' = '{"sessions": 2, "signups": 4, "asked": 1, "paid": 1}'::jsonb
      AND j ->> 'period' = '30d' AND (j ->> 'to')::timestamptz = now()
      AND (j ->> 'from')::timestamptz = public.admin_insights_period_start('30d', now())
      FROM (SELECT pg_temp.fu('30d') j) x),
  'totals without factchecked, period, from and to as before');

-- 4. Who may call it --------------------------------------------------------------------------------------------------------
SELECT pg_temp.refused(r, '42501', r || ' cannot execute admin_insights_funnel') FROM unnest(ARRAY['anon', 'authenticated']) r;
SELECT pg_temp.assert_true(pg_temp.fu('7d') IS NOT NULL, 'service_role executes it');

-- 5. The migration's drift guard --------------------------------------------------------------------------------------------
\i supabase/migrations/20261201160000_admin_insights_factcheck_step.sql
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
SELECT pg_temp.assert_true(true, 'the guard lets this migration''s own source through (a re-run changes nothing)');
CREATE TEMP TABLE kept AS SELECT p.prosrc FROM pg_proc p WHERE p.oid = 'public.admin_insights_funnel(text)'::regprocedure;
-- A changed body, same settings.
DO $$ BEGIN
  EXECUTE format('CREATE OR REPLACE FUNCTION public.admin_insights_funnel(p_period text) RETURNS jsonb LANGUAGE plpgsql STABLE '
                 'SECURITY DEFINER SET search_path = '''' SET TimeZone = ''UTC'' AS %L', (SELECT prosrc FROM kept) || '-- changed');
END $$;
SELECT pg_temp.guard_refuses('the guard refuses a changed body');
-- The body put back: the guard passes again; then the settings are changed one way at a time.
DO $$ BEGIN
  EXECUTE format('CREATE OR REPLACE FUNCTION public.admin_insights_funnel(p_period text) RETURNS jsonb LANGUAGE plpgsql STABLE '
                 'SECURITY DEFINER SET search_path = '''' SET TimeZone = ''UTC'' AS %L', (SELECT prosrc FROM kept));
END $$;
SELECT pg_temp.drift_guard();
ALTER FUNCTION public.admin_insights_funnel(text) SET work_mem = '64MB';
SELECT pg_temp.guard_refuses('the guard refuses an added setting');
ALTER FUNCTION public.admin_insights_funnel(text) RESET work_mem;
SELECT pg_temp.drift_guard();
ALTER FUNCTION public.admin_insights_funnel(text) SECURITY INVOKER;
SELECT pg_temp.guard_refuses('the guard refuses SECURITY INVOKER');

ROLLBACK;
