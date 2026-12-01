-- F485: the admin Insights reads (migration 20261201150000; docs/specs/2026-12-01-admin-insights.md, sections 2 and 6).
-- PostgreSQL assertions, no pgTAP. Run only in a disposable database, through run.sh, which applies the migration as a
-- non-superuser (nter_migrator).
-- Bootstrap: billing_purchases' chain (user_profiles, model_call_logs, private.billing_orders), then
-- 20260928100100_analytics_events.sql, then 20261201150000_admin_insights.sql as a non-superuser. The vacuity check drops
-- the last: the functions are missing and section 0 fails.
--
-- Every row is seeded at a fixed offset from now() (fixed for the transaction). The functions read the whole table, so each
-- section empties public.analytics_events first. The India day edge (section 2) is placed from the start of today in India,
-- read from now(): one view one minute before it (18:29 UTC) and one at min(one minute after it, now()) (18:31 UTC, or now()
-- in the first minute of the India day), so both cases hold at any time of day. Every other section uses the 7d or 30d
-- period, which always covers the last six days whatever the hour.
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
  SELECT ('00000000-0000-4000-8000-0000000f5' || lpad(n::text, 3, '0'))::uuid;
$$;
-- A user whose profile was created p_signup ago (the sign-up trigger makes the profile).
CREATE FUNCTION pg_temp.mkuser(n integer, p_signup interval) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO auth.users (id, email) VALUES (pg_temp.u(n), 'insights' || n || '@example.invalid');
  UPDATE public.user_profiles SET created_at = now() - p_signup WHERE user_id = pg_temp.u(n);
END;
$$;
-- A page view: props { page } plus p_extra.
CREATE FUNCTION pg_temp.pv(p_session text, p_page text, p_at timestamptz, p_extra jsonb DEFAULT '{}', p_user uuid DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.analytics_events (name, props, session_id, user_id, created_at)
  VALUES ('page_view', jsonb_build_object('page', p_page) || p_extra, p_session, p_user, p_at);
$$;
-- Any other event.
CREATE FUNCTION pg_temp.ev(p_session text, p_at timestamptz, p_user uuid DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.analytics_events (name, session_id, user_id, created_at) VALUES ('home_open', p_session, p_user, p_at);
$$;
-- Calls a function as a role and puts the role back. A raised error ends the helper where it stands; the caller's exception
-- block (pg_temp.refused) undoes the role. The call is dynamic SQL: a PL/pgSQL simple expression keeps its first
-- execution state for the transaction, so a later call as another role would skip the EXECUTE privilege check.
CREATE FUNCTION pg_temp.call_as(p_role text, p_fn text, p_period text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  IF p_fn = 'realtime' THEN
    EXECUTE 'SELECT public.admin_insights_realtime()' INTO v;
  ELSE
    EXECUTE format('SELECT public.%I($1)', 'admin_insights_' || p_fn) INTO v USING p_period;
  END IF;
  EXECUTE 'RESET ROLE';
  RETURN v;
END;
$$;
CREATE FUNCTION pg_temp.rt() RETURNS jsonb LANGUAGE sql AS $$ SELECT pg_temp.call_as('service_role', 'realtime', NULL); $$;
CREATE FUNCTION pg_temp.tr(p text) RETURNS jsonb LANGUAGE sql AS $$ SELECT pg_temp.call_as('service_role', 'traffic', p); $$;
CREATE FUNCTION pg_temp.fl(p text) RETURNS jsonb LANGUAGE sql AS $$ SELECT pg_temp.call_as('service_role', 'flows', p); $$;
CREATE FUNCTION pg_temp.fu(p text) RETURNS jsonb LANGUAGE sql AS $$ SELECT pg_temp.call_as('service_role', 'funnel', p); $$;
CREATE FUNCTION pg_temp.keys(j jsonb) RETURNS text[] LANGUAGE sql AS $$
  SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(j) k;
$$;
-- The call must raise state p_state; no data comes back.
CREATE FUNCTION pg_temp.refused(p_role text, p_fn text, p_period text, p_state text, p_label text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  BEGIN
    v := pg_temp.call_as(p_role, p_fn, p_period);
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

-- 0. The functions, who may call them, and the index (the first assertion fails while the migration is missing) ------------
SELECT pg_temp.assert_true((SELECT count(*) = 4 FROM pg_proc p
    WHERE p.oid IN (to_regprocedure('public.admin_insights_realtime()'), to_regprocedure('public.admin_insights_traffic(text)'),
                    to_regprocedure('public.admin_insights_flows(text)'), to_regprocedure('public.admin_insights_funnel(text)'))
      AND p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'jsonb'::regtype AND cardinality(p.proconfig) = 2
      AND p.proconfig @> ARRAY['search_path=""', 'TimeZone=UTC']),
  'the four functions exist: STABLE SECURITY DEFINER, search_path '''' and TimeZone UTC, returning jsonb');
SELECT pg_temp.assert_true((SELECT count(*) = 1 FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.admin_insights_period_start(text,timestamptz)')
      AND NOT p.prosecdef AND p.provolatile = 'i' AND p.prorettype = 'timestamptz'::regtype AND cardinality(p.proconfig) = 2
      AND p.proconfig @> ARRAY['search_path=""', 'TimeZone=UTC']
      AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(p.proacl) a WHERE a.grantee = 0)),
  'the period helper exists: IMMUTABLE SECURITY INVOKER, search_path '''' and TimeZone UTC, EXECUTE for service_role only');
SELECT pg_temp.assert_true((SELECT bool_and(has_function_privilege('service_role', f, 'EXECUTE')
      AND NOT has_function_privilege('anon', f, 'EXECUTE') AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND NOT has_function_privilege('public', f, 'EXECUTE')
      AND NOT EXISTS (SELECT FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = f AND a.grantee = 0))
    FROM unnest(ARRAY['public.admin_insights_realtime()'::regprocedure, 'public.admin_insights_traffic(text)'::regprocedure,
                      'public.admin_insights_flows(text)'::regprocedure, 'public.admin_insights_funnel(text)'::regprocedure]) f),
  'only service_role may execute them (not anon, authenticated or public)');
SELECT pg_temp.assert_true((SELECT pg_get_indexdef('public.analytics_events_page_view_session'::regclass)
    = 'CREATE INDEX analytics_events_page_view_session ON public.analytics_events USING btree (session_id, id) WHERE (name = ''page_view''::text)'),
  'the partial index analytics_events_page_view_session (session_id, id) WHERE name = ''page_view'' exists');

SELECT pg_temp.mkuser(1, interval '60 days'), pg_temp.mkuser(2, interval '60 days');

-- 1. Realtime: windows of 5 and 30 minutes (4 and 6 minutes, 29 and 31 minutes) ---------------------------------------------
--   r1  home_open 4 min (user 1); views /a 20 min, /b 10 min            active in 5 and 30; on /b
--   r2  view /a 4 min                                                    active in 5 and 30; on /a
--   r3  view /c 6 min                                                    active in 30 only
--   r4  view /d 29 min (user 2)                                          active in 30 only
--   r5  view /e 31 min                                                   not active
--   r6  view /f 31 min, home_open 1 min                                  active in 5; no view in 30 minutes, so on no page
--   r7  views /z 3 min, /a 2 min                                         active in 5; on /a (latest by id)
--   r8  view /0 1 min                                                    active in 5; on /0
DELETE FROM public.analytics_events;
SELECT pg_temp.ev('r1', now() - interval '4 minutes', pg_temp.u(1)),
       pg_temp.pv('r1', '/a', now() - interval '20 minutes'), pg_temp.pv('r1', '/b', now() - interval '10 minutes');
SELECT pg_temp.pv('r2', '/a', now() - interval '4 minutes');
SELECT pg_temp.pv('r3', '/c', now() - interval '6 minutes');
SELECT pg_temp.pv('r4', '/d', now() - interval '29 minutes', '{}', pg_temp.u(2));
SELECT pg_temp.pv('r5', '/e', now() - interval '31 minutes');
SELECT pg_temp.pv('r6', '/f', now() - interval '31 minutes'), pg_temp.ev('r6', now() - interval '1 minute');
SELECT pg_temp.pv('r7', '/z', now() - interval '3 minutes');
SELECT pg_temp.pv('r7', '/a', now() - interval '2 minutes');
SELECT pg_temp.pv('r8', '/0', now() - interval '1 minute');
SELECT pg_temp.assert_true((SELECT pg_temp.keys(j) = ARRAY['at', 'last30', 'last5', 'pages']
      AND pg_temp.keys(j -> 'last5') = ARRAY['sessions', 'users'] AND pg_temp.keys(j -> 'last30') = ARRAY['sessions', 'users']
      AND (j ->> 'at')::timestamptz = now() FROM (SELECT pg_temp.rt() j) x),
  'realtime is { at, last5: { sessions, users }, last30: { sessions, users }, pages }, at now()');
SELECT pg_temp.assert_true((SELECT j -> 'last5' = '{"sessions": 5, "users": 1}'::jsonb FROM (SELECT pg_temp.rt() j) x),
  'last 5 minutes: events at 1 to 4 minutes count (r1, r2, r6, r7, r8), 6 minutes does not (r3); one signed-in user');
SELECT pg_temp.assert_true((SELECT j -> 'last30' = '{"sessions": 7, "users": 2}'::jsonb FROM (SELECT pg_temp.rt() j) x),
  'last 30 minutes: 29 minutes counts, 31 minutes does not (r5 out); two signed-in users');
SELECT pg_temp.assert_true((SELECT j -> 'pages' = '[{"page": "/a", "sessions": 2}, {"page": "/0", "sessions": 1}, {"page": "/b", "sessions": 1}]'::jsonb
    FROM (SELECT pg_temp.rt() j) x),
  'pages: sessions active in 5 minutes at their latest view of 30 minutes, by sessions then page; r6 (view at 31 minutes) on none');

-- 2. The India day edge: today starts at 18:30 UTC; a view at 18:29 is yesterday, one at 18:31 today ------------------------
DELETE FROM public.analytics_events;
CREATE TEMP TABLE edge AS
  SELECT date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata' AS s,
         (now() AT TIME ZONE 'Asia/Kolkata')::date AS today;
SELECT pg_temp.assert_true((SELECT s <= now() AND s > now() - interval '24 hours'
      AND to_char(s, 'HH24:MI:SS') = '18:30:00' FROM edge),
  'the start of today in India is 18:30 UTC, within the last 24 hours');
SELECT pg_temp.pv('d1', '/x', (SELECT s - interval '1 minute' FROM edge));
SELECT pg_temp.pv('d2', '/y', (SELECT s + least(interval '1 minute', now() - s) FROM edge));
SELECT pg_temp.assert_true((SELECT pg_temp.keys(j) = ARRAY['days', 'from', 'period', 'sessions', 'to', 'top_landings', 'top_pages', 'users', 'views']
      AND j ->> 'period' = 'today' AND (j ->> 'from')::timestamptz = (SELECT s FROM edge) AND (j ->> 'to')::timestamptz = now()
      FROM (SELECT pg_temp.tr('today') j) x),
  'traffic is { period, from, to, views, sessions, users, days, top_pages, top_landings }; today runs from India midnight to now()');
SELECT pg_temp.assert_true((SELECT (j ->> 'views')::int = 1 AND (j ->> 'sessions')::int = 1
      AND j -> 'top_pages' = '[{"page": "/y", "views": 1, "sessions": 1}]'::jsonb
      AND j -> 'days' = jsonb_build_array(jsonb_build_object('day', (SELECT to_char(today, 'YYYY-MM-DD') FROM edge), 'views', 1, 'sessions', 1))
      FROM (SELECT pg_temp.tr('today') j) x),
  'today: the view at 18:31 UTC counts, the one at 18:29 UTC does not; one day, India date');
SELECT pg_temp.assert_true((SELECT (j ->> 'from')::timestamptz = (SELECT s - interval '6 days' FROM edge) AND (j ->> 'views')::int = 2
      AND jsonb_array_length(j -> 'days') = 7
      AND j -> 'days' = (SELECT jsonb_agg(jsonb_build_object('day', to_char(today - g, 'YYYY-MM-DD'),
                                                            'views', CASE WHEN g IN (0, 1) THEN 1 ELSE 0 END,
                                                            'sessions', CASE WHEN g IN (0, 1) THEN 1 ELSE 0 END) ORDER BY g DESC)
                         FROM edge, generate_series(0, 6) g)
      FROM (SELECT pg_temp.tr('7d') j) x),
  '7d: from India midnight 6 days ago; seven days zero-filled, oldest first; 18:29 UTC is yesterday, 18:31 UTC today');
SELECT pg_temp.assert_true((SELECT (j ->> 'from')::timestamptz = (SELECT s - interval '29 days' FROM edge)
      AND jsonb_array_length(j -> 'days') = 30
      AND j -> 'days' -> 0 ->> 'day' = (SELECT to_char(today - 29, 'YYYY-MM-DD') FROM edge)
      AND j -> 'days' -> 29 ->> 'day' = (SELECT to_char(today, 'YYYY-MM-DD') FROM edge)
      AND (SELECT sum((d ->> 'views')::int) FROM jsonb_array_elements(j -> 'days') d) = 2
      FROM (SELECT pg_temp.tr('30d') j) x),
  '30d: from India midnight 29 days ago; thirty days, oldest first');
SELECT pg_temp.assert_true((SELECT (j ->> 'from')::timestamptz = (SELECT s FROM edge) AND j -> 'transitions' = '[]'::jsonb
      FROM (SELECT pg_temp.fl('today') j) x)
    AND (SELECT (j ->> 'from')::timestamptz = (SELECT s - interval '6 days' FROM edge) FROM (SELECT pg_temp.fu('7d') j) x),
  'flows and funnel use the same period start');

-- 3. Traffic tops and their order (7d) --------------------------------------------------------------------------------------
--   t1  /home (landing, user 1), /home, /b       t2  /b (landing), /home       t4  /home (landing)
--   t3  /home (landing) 10 days ago, then /b (landing) in the period: t3's landing is out of the period, /b is not a landing
--   s01..s22  /p01../p22 (landing)               one /home view without a session; one home_open
DELETE FROM public.analytics_events;
SELECT pg_temp.pv('t1', '/home', now() - interval '3 hours', '{"landing": true}', pg_temp.u(1));
SELECT pg_temp.pv('t1', '/home', now() - interval '170 minutes', '{}', pg_temp.u(1));
SELECT pg_temp.pv('t1', '/b', now() - interval '160 minutes', '{}', pg_temp.u(1));
SELECT pg_temp.pv('t2', '/b', now() - interval '150 minutes', '{"landing": true}');
SELECT pg_temp.pv('t2', '/home', now() - interval '140 minutes');
SELECT pg_temp.pv('t3', '/home', now() - interval '10 days', '{"landing": true}');
SELECT pg_temp.pv('t3', '/b', now() - interval '130 minutes', '{"landing": true}');
SELECT pg_temp.pv('t4', '/home', now() - interval '120 minutes', '{"landing": true}');
SELECT pg_temp.pv('s' || lpad(g::text, 2, '0'), '/p' || lpad(g::text, 2, '0'), now() - interval '100 minutes', '{"landing": true}')
FROM generate_series(1, 22) g;
SELECT pg_temp.pv(NULL, '/home', now() - interval '1 hour');
SELECT pg_temp.ev('t1', now() - interval '1 hour', pg_temp.u(1));
SELECT pg_temp.assert_true((SELECT (j ->> 'views')::int = 30 AND (j ->> 'sessions')::int = 26 AND (j ->> 'users')::int = 1
      AND (SELECT sum((d ->> 'views')::int) FROM jsonb_array_elements(j -> 'days') d) = 30
      FROM (SELECT pg_temp.tr('7d') j) x),
  'views count page views of the period only (not home_open, not 10 days ago); sessions and users are distinct non-null');
SELECT pg_temp.assert_true((SELECT jsonb_array_length(j -> 'top_pages') = 20
      AND j -> 'top_pages' -> 0 = '{"page": "/home", "views": 5, "sessions": 3}'::jsonb
      AND j -> 'top_pages' -> 1 = '{"page": "/b", "views": 3, "sessions": 3}'::jsonb
      AND j -> 'top_pages' -> 2 = '{"page": "/p01", "views": 1, "sessions": 1}'::jsonb
      AND j -> 'top_pages' -> 19 = '{"page": "/p18", "views": 1, "sessions": 1}'::jsonb
      FROM (SELECT pg_temp.tr('7d') j) x),
  'top_pages: 20, by views then page');
SELECT pg_temp.assert_true((SELECT jsonb_array_length(j -> 'top_landings') = 20
      AND j -> 'top_landings' -> 0 = '{"page": "/home", "sessions": 2}'::jsonb
      AND j -> 'top_landings' -> 1 = '{"page": "/b", "sessions": 1}'::jsonb
      AND j -> 'top_landings' -> 2 = '{"page": "/p01", "sessions": 1}'::jsonb
      AND j -> 'top_landings' -> 19 = '{"page": "/p18", "sessions": 1}'::jsonb
      FROM (SELECT pg_temp.tr('7d') j) x),
  'top_landings: 20, by sessions then page; a session''s landing is its earliest landing view (t3''s is out of the period)');

-- 4. Flows (7d) -------------------------------------------------------------------------------------------------------------
--   f1  /a 200 min, /b 171 min (29 min later: a transition), /c 140 min (31 min later: none; /b and /c are exits)
--   f2  /a 60 min, /a 50 min (same page: neither), /b 45 min (a transition); /b is an exit
--   f3  /a 20 min: no next view but under 30 minutes old, so no exit
--   f4  /a 10 min, /c 5 min: a transition; /c is too young to be an exit
--   no session: /n1 90 min, /n2 89 min: views without a session make no transition and no exit
DELETE FROM public.analytics_events;
SELECT pg_temp.pv(NULL, '/n1', now() - interval '90 minutes');
SELECT pg_temp.pv(NULL, '/n2', now() - interval '89 minutes');
SELECT pg_temp.pv('f1', '/a', now() - interval '200 minutes');
SELECT pg_temp.pv('f1', '/b', now() - interval '171 minutes');
SELECT pg_temp.pv('f1', '/c', now() - interval '140 minutes');
SELECT pg_temp.pv('f2', '/a', now() - interval '60 minutes');
SELECT pg_temp.pv('f2', '/a', now() - interval '50 minutes');
SELECT pg_temp.pv('f2', '/b', now() - interval '45 minutes');
SELECT pg_temp.pv('f3', '/a', now() - interval '20 minutes');
SELECT pg_temp.pv('f4', '/a', now() - interval '10 minutes');
SELECT pg_temp.pv('f4', '/c', now() - interval '5 minutes');
SELECT pg_temp.assert_true((SELECT pg_temp.keys(j) = ARRAY['exits', 'from', 'period', 'to', 'transitions'] AND j ->> 'period' = '7d'
      AND j -> 'transitions' = '[{"from": "/a", "to": "/b", "n": 2}, {"from": "/a", "to": "/c", "n": 1}]'::jsonb
      FROM (SELECT pg_temp.fl('7d') j) x),
  'flows is { period, from, to, transitions, exits }; a transition at 29 minutes, none at 31, none to the same page');
SELECT pg_temp.assert_true((SELECT j -> 'exits' = '[{"page": "/b", "n": 2}, {"page": "/c", "n": 1}]'::jsonb FROM (SELECT pg_temp.fl('7d') j) x),
  'exits: a view with no next view within 30 minutes, older than 30 minutes; none for a view under 30 minutes old');
-- Limits: 26 more transitions (young, so no exits) and 21 more exits.
SELECT pg_temp.pv('tx' || lpad(g::text, 2, '0'), '/x' || lpad(g::text, 2, '0'), now() - interval '3 minutes') FROM generate_series(1, 26) g;
SELECT pg_temp.pv('tx' || lpad(g::text, 2, '0'), '/y' || lpad(g::text, 2, '0'), now() - interval '2 minutes') FROM generate_series(1, 26) g;
SELECT pg_temp.pv('ex' || lpad(g::text, 2, '0'), '/e' || lpad(g::text, 2, '0'), now() - interval '2 hours') FROM generate_series(1, 21) g;
SELECT pg_temp.assert_true((SELECT jsonb_array_length(j -> 'transitions') = 25
      AND j -> 'transitions' -> 0 = '{"from": "/a", "to": "/b", "n": 2}'::jsonb
      AND j -> 'transitions' -> 1 = '{"from": "/a", "to": "/c", "n": 1}'::jsonb
      AND j -> 'transitions' -> 24 = '{"from": "/x23", "to": "/y23", "n": 1}'::jsonb
      AND jsonb_array_length(j -> 'exits') = 20
      AND j -> 'exits' -> 0 = '{"page": "/b", "n": 2}'::jsonb AND j -> 'exits' -> 1 = '{"page": "/c", "n": 1}'::jsonb
      AND j -> 'exits' -> 19 = '{"page": "/e18", "n": 1}'::jsonb
      FROM (SELECT pg_temp.fl('7d') j) x),
  'top 25 transitions by n, from, to; top 20 exits by n, page');

-- 5. Funnel (30d) -----------------------------------------------------------------------------------------------------------
-- Landings (sessions):
--   u1  utm source Instagram, campaign reel1, click fbclid -> instagram / reel1 (utm first, lower-cased)
--   u2  click fbclid, no utm                               -> meta / (none)
--   u3  ref www.google.com                                 -> www.google.com / (none)
--   u4  nothing                                            -> (direct) / (none)
--   u5  click gclid, utm campaign brand                    -> google / brand
--   c2  ref mail.google.com, first u2 (a confirmation tab) -> mail.google.com / (none)
--   c7  ref x.com, first zz (zz has no landing)            -> x.com / (none)
--   u6  40 days ago                                        -> out of the period
-- Sign-ups (profiles created 1 day ago unless stated):
--   11 A  earliest event in u1 (a later one in u4)          instagram / reel1    asked (research-chat) and paid (live, fulfilled)
--   12 B  earliest event in c2, whose landing has first u2  meta / (none)        a desk_brief call only; test-mode and unfulfilled orders
--   13 C  no events                                         (unknown) / (none)
--   14 D  earliest event in c4, which has no landing        (unknown) / (none)
--   15 E  signed up 40 days ago                             out of the period
--   16 G  earliest event in c7                              x.com / (none)       paid without asking
--   17 H  earliest event in u3                              www.google.com / (none)  asked; an embedding call too
DELETE FROM public.analytics_events;
UPDATE public.user_profiles SET created_at = now() - interval '60 days';
SELECT pg_temp.mkuser(11, interval '1 day'), pg_temp.mkuser(12, interval '1 day'), pg_temp.mkuser(13, interval '1 day'),
       pg_temp.mkuser(14, interval '1 day'), pg_temp.mkuser(15, interval '40 days'), pg_temp.mkuser(16, interval '1 day'),
       pg_temp.mkuser(17, interval '1 day');
SELECT pg_temp.pv('u6', '/', now() - interval '40 days', '{"landing": true, "utm": {"source": "instagram"}}');
SELECT pg_temp.pv('u1', '/', now() - interval '2 days', '{"landing": true, "utm": {"source": "Instagram", "campaign": "reel1"}, "click": "fbclid"}');
SELECT pg_temp.ev('u1', now() - interval '2 days', pg_temp.u(11));
SELECT pg_temp.pv('u2', '/pricing', now() - interval '2 days', '{"landing": true, "click": "fbclid"}');
SELECT pg_temp.pv('u3', '/', now() - interval '2 days', '{"landing": true, "ref": "www.google.com"}');
SELECT pg_temp.ev('u3', now() - interval '2 days', pg_temp.u(17));
SELECT pg_temp.pv('u4', '/', now() - interval '2 days', '{"landing": true}');
SELECT pg_temp.ev('u4', now() - interval '2 days', pg_temp.u(11));
SELECT pg_temp.ev('u4', now() - interval '2 days', pg_temp.u(15));
SELECT pg_temp.pv('u5', '/', now() - interval '2 days', '{"landing": true, "click": "gclid", "utm": {"campaign": "brand"}}');
SELECT pg_temp.pv('c2', '/login', now() - interval '1 day', '{"landing": true, "ref": "mail.google.com", "first": "u2"}');
SELECT pg_temp.ev('c2', now() - interval '1 day', pg_temp.u(12));
SELECT pg_temp.ev('c4', now() - interval '1 day', pg_temp.u(14));
SELECT pg_temp.pv('c4', '/home', now() - interval '1 day');
SELECT pg_temp.pv('c7', '/', now() - interval '1 day', '{"landing": true, "ref": "x.com", "first": "zz"}');
SELECT pg_temp.ev('c7', now() - interval '1 day', pg_temp.u(16));
INSERT INTO public.model_call_logs (user_id, created_at, caller, purpose, status) VALUES
  (pg_temp.u(11), now() - interval '20 hours', 'research-chat', 'chat_answer', 'success'),
  (pg_temp.u(12), now() - interval '20 hours', 'desk-brief', 'desk_brief', 'success'),
  (pg_temp.u(17), now() - interval '20 hours', 'research-chat', 'chat_answer', 'success'),
  (pg_temp.u(17), now() - interval '20 hours', 'ingest-documents', 'embedding', 'success');
INSERT INTO private.billing_orders (user_id, customer_id, request_id, request_hash, account, mode, snapshot, amount_paise, currency, state, fulfilled_at)
VALUES (pg_temp.u(11), pg_temp.u(11), gen_random_uuid(), 'f485-a', 'acc_fixture', 'live', '{}', 39900, 'INR', 'fulfilled', now() - interval '10 hours'),
       (pg_temp.u(12), pg_temp.u(12), gen_random_uuid(), 'f485-b1', 'acc_fixture', 'test', '{}', 39900, 'INR', 'fulfilled', now() - interval '10 hours'),
       (pg_temp.u(12), pg_temp.u(12), gen_random_uuid(), 'f485-b2', 'acc_fixture', 'live', '{}', 39900, 'INR', 'ready', NULL),
       (pg_temp.u(16), pg_temp.u(16), gen_random_uuid(), 'f485-g', 'acc_fixture', 'live', '{}', 99900, 'INR', 'fulfilled', now() - interval '10 hours');
SELECT pg_temp.assert_true((SELECT pg_temp.keys(j) = ARRAY['from', 'period', 'rows', 'to', 'totals', 'truncated'] AND j ->> 'period' = '30d'
      AND pg_temp.keys(j -> 'totals') = ARRAY['asked', 'paid', 'sessions', 'signups']
      AND (SELECT bool_and(pg_temp.keys(r) = ARRAY['asked', 'campaign', 'paid', 'sessions', 'signups', 'source'])
           FROM jsonb_array_elements(j -> 'rows') r)
      FROM (SELECT pg_temp.fu('30d') j) x),
  'funnel is { period, from, to, rows: [ { source, campaign, sessions, signups, asked, paid } ], totals, truncated }');
SELECT pg_temp.assert_true((SELECT j -> 'rows' = '[
      {"source": "instagram", "campaign": "reel1", "sessions": 1, "signups": 1, "asked": 1, "paid": 1},
      {"source": "meta", "campaign": "(none)", "sessions": 1, "signups": 1, "asked": 0, "paid": 0},
      {"source": "www.google.com", "campaign": "(none)", "sessions": 1, "signups": 1, "asked": 1, "paid": 0},
      {"source": "x.com", "campaign": "(none)", "sessions": 1, "signups": 1, "asked": 0, "paid": 1},
      {"source": "(direct)", "campaign": "(none)", "sessions": 1, "signups": 0, "asked": 0, "paid": 0},
      {"source": "google", "campaign": "brand", "sessions": 1, "signups": 0, "asked": 0, "paid": 0},
      {"source": "mail.google.com", "campaign": "(none)", "sessions": 1, "signups": 0, "asked": 0, "paid": 0},
      {"source": "(unknown)", "campaign": "(none)", "sessions": 0, "signups": 2, "asked": 0, "paid": 0}]'::jsonb
    FROM (SELECT pg_temp.fu('30d') j) x),
  'funnel rows: utm before click id before referrer before direct; first touch through first; (unknown) without an event or landing; asked ignores desk_brief and embedding calls; paid ignores test-mode and unfulfilled orders; ordered by sessions, sign-ups, source, campaign');
SELECT pg_temp.assert_true((SELECT j -> 'totals' = '{"sessions": 7, "signups": 6, "asked": 2, "paid": 2}'::jsonb
      AND j -> 'truncated' = 'false'::jsonb FROM (SELECT pg_temp.fu('30d') j) x),
  'funnel totals; not truncated');
-- More landings:
--   w1  two landing views: source firstsrc, then secondsrc       only the earliest counts: firstsrc / (none)
--   (no session) landing with utm source nullsrc                  in no row
--   k1  ref own.example, first k0; k0's landing comes LATER       18 K's earliest event is in k1: K stays with own.example
--   k0  ref later.example (landing after k1's)                    later.example / (none), a session only
SELECT pg_temp.mkuser(18, interval '1 day');
SELECT pg_temp.pv('w1', '/', now() - interval '5 hours', '{"landing": true, "utm": {"source": "firstsrc"}}');
SELECT pg_temp.pv('w1', '/', now() - interval '4 hours', '{"landing": true, "utm": {"source": "secondsrc"}}');
SELECT pg_temp.pv(NULL, '/', now() - interval '4 hours', '{"landing": true, "utm": {"source": "nullsrc"}}');
SELECT pg_temp.pv('k1', '/', now() - interval '6 hours', '{"landing": true, "ref": "own.example", "first": "k0"}');
SELECT pg_temp.ev('k1', now() - interval '6 hours', pg_temp.u(18));
SELECT pg_temp.pv('k0', '/', now() - interval '5 hours', '{"landing": true, "ref": "later.example"}');
CREATE TEMP TABLE more_rows AS SELECT r FROM jsonb_array_elements(pg_temp.fu('30d') -> 'rows') r;
SELECT pg_temp.assert_true((SELECT count(*) = 1 FROM more_rows WHERE r = '{"source": "firstsrc", "campaign": "(none)", "sessions": 1, "signups": 0, "asked": 0, "paid": 0}'::jsonb)
    AND NOT EXISTS (SELECT FROM more_rows WHERE r ->> 'source' = 'secondsrc'),
  'a session with two landing views counts once, by its earliest landing''s source');
SELECT pg_temp.assert_true(NOT EXISTS (SELECT FROM more_rows WHERE r ->> 'source' = 'nullsrc'),
  'a landing view without a session is in no funnel row');
SELECT pg_temp.assert_true((SELECT count(*) = 1 FROM more_rows WHERE r = '{"source": "own.example", "campaign": "(none)", "sessions": 1, "signups": 1, "asked": 0, "paid": 0}'::jsonb)
    AND (SELECT count(*) = 1 FROM more_rows WHERE r = '{"source": "later.example", "campaign": "(none)", "sessions": 1, "signups": 0, "asked": 0, "paid": 0}'::jsonb),
  'first naming a session whose landing came later: the sign-up stays with its own, earlier landing');
SELECT pg_temp.assert_true((SELECT j -> 'totals' = '{"sessions": 10, "signups": 7, "asked": 2, "paid": 2}'::jsonb
      AND j -> 'truncated' = 'false'::jsonb FROM (SELECT pg_temp.fu('30d') j) x),
  'funnel totals with the extra landings; not truncated');
-- 50 more groups: 61 in all, 50 shown.
SELECT pg_temp.pv('m' || lpad(g::text, 2, '0'), '/', now() - interval '3 hours',
                  jsonb_build_object('landing', true, 'utm', jsonb_build_object('source', 'src' || lpad(g::text, 2, '0'))))
FROM generate_series(1, 50) g;
SELECT pg_temp.assert_true((SELECT jsonb_array_length(j -> 'rows') = 50 AND j -> 'truncated' = 'true'::jsonb
      AND j -> 'totals' = '{"sessions": 60, "signups": 7, "asked": 2, "paid": 2}'::jsonb
      AND j -> 'rows' -> 0 ->> 'source' = 'instagram'
      AND NOT EXISTS (SELECT FROM jsonb_array_elements(j -> 'rows') r WHERE r ->> 'source' = '(unknown)')
      FROM (SELECT pg_temp.fu('30d') j) x),
  'funnel with 61 groups: 50 rows, truncated true, totals over all groups');

-- 6. Bad periods ------------------------------------------------------------------------------------------------------------
SELECT pg_temp.refused('service_role', f, p, '22023', f || ' refuses period ' || coalesce(quote_literal(p), 'NULL'))
FROM unnest(ARRAY['traffic', 'flows', 'funnel']) f, unnest(ARRAY[NULL, '', '1d', 'TODAY', '7D', '90d', ' 7d']) p;

-- 7. Who may call them ------------------------------------------------------------------------------------------------------
SELECT pg_temp.refused(r, f, CASE WHEN f = 'realtime' THEN NULL ELSE '7d' END, '42501', r || ' cannot execute ' || f)
FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['realtime', 'traffic', 'flows', 'funnel']) f;
SELECT pg_temp.assert_true(pg_temp.rt() IS NOT NULL AND pg_temp.tr('today') IS NOT NULL AND pg_temp.fl('30d') IS NOT NULL
    AND pg_temp.fu('7d') IS NOT NULL,
  'service_role executes all four');

-- 8. The period helper at fixed instants (India midnight is 18:30 UTC; at 20:00 UTC on 1 December India is on 2 December) ---
CREATE FUNCTION pg_temp.ps_as(p_role text, p_period text, p_now timestamptz) RETURNS timestamptz LANGUAGE plpgsql AS $$
DECLARE v timestamptz;
BEGIN
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  EXECUTE 'SELECT public.admin_insights_period_start($1, $2)' INTO v USING p_period, p_now;
  EXECUTE 'RESET ROLE';
  RETURN v;
END;
$$;
CREATE FUNCTION pg_temp.ps_refused(p_role text, p_period text, p_now timestamptz, p_state text, p_label text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE v timestamptz;
BEGIN
  BEGIN
    v := pg_temp.ps_as(p_role, p_period, p_now);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> p_state THEN
      RAISE EXCEPTION 'FAIL: % (expected %, got %: %)', p_label, p_state, SQLSTATE, SQLERRM;
    END IF;
    RAISE NOTICE 'PASS: % (%)', p_label, SQLERRM;
    RETURN;
  END;
  RAISE EXCEPTION 'FAIL: % (the call was accepted and returned %)', p_label, v;
END;
$$;
SELECT pg_temp.assert_true(pg_temp.ps_as('service_role', c.period, c.at) = c.expected,
  format('period_start(%s, %s) = %s', c.period, c.at, c.expected))
FROM (VALUES
  ('today', timestamptz '2026-12-01 20:00Z', timestamptz '2026-12-01 18:30Z'),
  ('7d',    timestamptz '2026-12-01 20:00Z', timestamptz '2026-11-25 18:30Z'),
  ('30d',   timestamptz '2026-12-01 20:00Z', timestamptz '2026-11-02 18:30Z'),
  ('today', timestamptz '2026-12-01 18:31Z', timestamptz '2026-12-01 18:30Z'),
  ('7d',    timestamptz '2026-12-01 18:31Z', timestamptz '2026-11-25 18:30Z'),
  ('30d',   timestamptz '2026-12-01 18:31Z', timestamptz '2026-11-02 18:30Z'),
  ('today', timestamptz '2026-12-01 18:30Z', timestamptz '2026-12-01 18:30Z'),
  ('today', timestamptz '2026-12-01 18:29Z', timestamptz '2026-11-30 18:30Z'),
  ('7d',    timestamptz '2026-12-01 18:29Z', timestamptz '2026-11-24 18:30Z'),
  ('30d',   timestamptz '2026-12-01 18:29Z', timestamptz '2026-11-01 18:30Z'),
  ('today', timestamptz '2026-12-01 05:00Z', timestamptz '2026-11-30 18:30Z')) c(period, at, expected);
SELECT pg_temp.ps_refused('service_role', p, timestamptz '2026-12-01 20:00Z', '22023', 'period_start refuses period ' || coalesce(quote_literal(p), 'NULL'))
FROM unnest(ARRAY[NULL, '', '1d', 'TODAY', '7D']) p;
SELECT pg_temp.ps_refused('service_role', '7d', NULL, '22023', 'period_start refuses a null p_now');
SELECT pg_temp.ps_refused(r, '7d', now(), '42501', r || ' cannot execute period_start')
FROM unnest(ARRAY['anon', 'authenticated']) r;

ROLLBACK;
