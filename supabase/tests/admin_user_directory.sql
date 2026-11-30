-- F482: the admin user directory with sign-up and last-active dates (migrations 20261201120000 and 20261201130000, the
-- "Last 24 hours" preset; docs/specs/2026-12-01-admin-users-dates.md). PostgreSQL assertions, no pgTAP. Run only in a
-- disposable database, through run.sh, which applies the migrations as a non-superuser (nter_migrator).
-- Bootstrap: the inr_plans chain (user_profiles with its plan columns; model_call_logs), analytics_events,
-- 20261201120000_admin_user_directory.sql, then 20261201130000_admin_user_directory_one_day.sql, both as a non-superuser.
-- Every section runs against the final function. The vacuity check drops the last: p_days 1 is refused and section 11 fails.
-- (20261201130000's drift guard refuses to run unless 20261201120000 left exactly its own source, so the chain also proves
-- that one.)
--
-- Users (00000000-0000-4000-8000-0000000ff0NN), dates relative to now() (fixed for the transaction):
--   n  signed up   last sign-in  newest event  newest AI call  -> last active
--   1  1 day       12 days       -             -                12 days (sign-in)
--   2  3 days      -             -             -                never
--   3  10 days     20 days       2 days        5 days           2 days (event)    first name Grace, last name Hopper
--   4  20 days     1 hour        3 days        1 day            1 hour (sign-in)
--   5  40 days     -             10 days       12 hours         12 hours (AI call)
--   6  3 days (=2) 2 days (=3)   -             -                2 days (sign-in; ties with 3)
--   7  100 days    25 days       -             -                25 days
--   8  200 days    -             -             -                never             e-mail pct%sign@...
--   9  201 days    -             -             -                never             e-mail a_b@...
--  10  202 days    -             -             -                never             e-mail axb@...
--  11  203 days    -             -             -                never             last name O\Brien
--  12  1 second after midnight today in India, and active then (added in section 11)
--  13  1 second before midnight today in India, and active then (added in section 11)
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL TimeZone = 'UTC';

-- F482: the stub auth.users has no last_sign_in_at; Supabase's has.
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS last_sign_in_at timestamptz;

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
  SELECT ('00000000-0000-4000-8000-0000000ff' || lpad(n::text, 3, '0'))::uuid;
$$;
-- A user: the sign-up trigger makes the profile; its sign-up time and names are set here.
CREATE FUNCTION pg_temp.mkuser(n integer, p_signup interval, p_signin interval, p_email text DEFAULT NULL,
  p_first text DEFAULT NULL, p_last text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO auth.users (id, email, last_sign_in_at)
  VALUES (pg_temp.u(n), coalesce(p_email, 'user' || n || '@example.invalid'), now() - p_signin);
  UPDATE public.user_profiles SET created_at = now() - p_signup, first_name = p_first, last_name = p_last
  WHERE user_id = pg_temp.u(n);
END;
$$;
CREATE FUNCTION pg_temp.event(p_user uuid, p_ago interval) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.analytics_events (name, user_id, created_at) VALUES ('home_open', p_user, now() - p_ago);
$$;
CREATE FUNCTION pg_temp.ai_call(p_user uuid, p_ago interval) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.model_call_logs (user_id, created_at, caller, purpose, status) VALUES (p_user, now() - p_ago, 'research-chat', 'chat_answer', 'success');
$$;
-- Calls the function as a role and puts the role back. A raised error ends the helper where it stands; the caller's
-- exception block (pg_temp.refused) undoes the role.
CREATE FUNCTION pg_temp.call_as(p_role text, p_search text, p_by text, p_days integer, p_limit integer, p_offset integer)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  v := public.admin_user_directory(p_search, p_by, p_days, p_limit, p_offset);
  EXECUTE 'RESET ROLE';
  RETURN v;
END;
$$;
CREATE FUNCTION pg_temp.dir(p_search text, p_by text, p_days integer, p_limit integer DEFAULT 200, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.call_as('service_role', p_search, p_by, p_days, p_limit, p_offset);
$$;
-- The user numbers of a result, in order.
CREATE FUNCTION pg_temp.ns(j jsonb) RETURNS integer[] LANGUAGE sql AS $$
  SELECT coalesce(array_agg(right(r ->> 'user_id', 3)::integer ORDER BY o), '{}')
  FROM jsonb_array_elements(j -> 'users') WITH ORDINALITY t(r, o);
$$;
CREATE FUNCTION pg_temp.row_of(j jsonb, n integer) RETURNS jsonb LANGUAGE sql AS $$
  SELECT r FROM jsonb_array_elements(j -> 'users') r WHERE r ->> 'user_id' = pg_temp.u(n)::text;
$$;
CREATE FUNCTION pg_temp.keys(j jsonb) RETURNS text[] LANGUAGE sql AS $$
  SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(j) k;
$$;
-- The call must raise state p_state; no data comes back.
CREATE FUNCTION pg_temp.refused(p_role text, p_by text, p_days integer, p_limit integer, p_offset integer, p_state text, p_label text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  BEGIN
    v := pg_temp.call_as(p_role, NULL, p_by, p_days, p_limit, p_offset);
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

-- 0. The function and who may call it (the first assertion fails while the migration is missing) --------------------------------
SELECT pg_temp.assert_true((SELECT count(*) = 1 FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.admin_user_directory(text,text,integer,integer,integer)')
      AND p.prosecdef AND p.provolatile = 's' AND p.proconfig @> ARRAY['search_path=""'] AND p.prorettype = 'jsonb'::regtype),
  'admin_user_directory exists, SECURITY DEFINER, STABLE, with search_path '''', returning jsonb');
SELECT pg_temp.assert_true(has_function_privilege('service_role', 'public.admin_user_directory(text,text,integer,integer,integer)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.admin_user_directory(text,text,integer,integer,integer)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.admin_user_directory(text,text,integer,integer,integer)', 'EXECUTE')
    AND NOT has_function_privilege('public', 'public.admin_user_directory(text,text,integer,integer,integer)', 'EXECUTE')
    AND (SELECT NOT EXISTS (SELECT FROM pg_proc p, aclexplode(p.proacl) a
         WHERE p.oid = 'public.admin_user_directory(text,text,integer,integer,integer)'::regprocedure AND a.grantee = 0)),
  'only service_role may execute it (not anon, authenticated or public)');
SELECT pg_temp.assert_true((SELECT md5(prosrc) = 'dc731186d1838fe8200ea2a28d318cee' FROM pg_proc
    WHERE oid = 'public.admin_user_directory(text,text,integer,integer,integer)'::regprocedure),
  'the function has the source of 20261201130000 (md5 dc731186d1838fe8200ea2a28d318cee)');

-- 1. Fixture data ---------------------------------------------------------------------------------------------------------------
SELECT pg_temp.mkuser(1, interval '1 day', interval '12 days');
SELECT pg_temp.mkuser(2, interval '3 days', NULL);
SELECT pg_temp.mkuser(3, interval '10 days', interval '20 days', NULL, 'Grace', 'Hopper');
SELECT pg_temp.mkuser(4, interval '20 days', interval '1 hour');
SELECT pg_temp.mkuser(5, interval '40 days', NULL);
SELECT pg_temp.mkuser(6, interval '3 days', interval '2 days');
SELECT pg_temp.mkuser(7, interval '100 days', interval '25 days');
SELECT pg_temp.mkuser(8, interval '200 days', NULL, 'pct%sign@example.invalid');
SELECT pg_temp.mkuser(9, interval '201 days', NULL, 'a_b@example.invalid');
SELECT pg_temp.mkuser(10, interval '202 days', NULL, 'axb@example.invalid');
SELECT pg_temp.mkuser(11, interval '203 days', NULL, NULL, NULL, 'O\Brien');
SELECT pg_temp.event(pg_temp.u(3), interval '2 days'), pg_temp.event(pg_temp.u(3), interval '30 days');
SELECT pg_temp.ai_call(pg_temp.u(3), interval '5 days');
SELECT pg_temp.event(pg_temp.u(4), interval '3 days'), pg_temp.ai_call(pg_temp.u(4), interval '1 day');
SELECT pg_temp.event(pg_temp.u(5), interval '10 days'), pg_temp.ai_call(pg_temp.u(5), interval '12 hours'), pg_temp.ai_call(pg_temp.u(5), interval '9 days');
-- Activity with no user is nobody's.
INSERT INTO public.analytics_events (name, user_id, created_at) VALUES ('home_open', NULL, now());
INSERT INTO public.model_call_logs (user_id, created_at, caller, purpose, status) VALUES (NULL, now(), 'ingest-documents', 'embedding', 'success');
SELECT pg_temp.assert_true((SELECT count(*) = 11 FROM public.user_profiles WHERE user_id::text LIKE '00000000-0000-4000-8000-0000000ff%')
    AND (SELECT count(*) = 11 FROM public.user_profiles), 'the fixture has eleven profiles and no others');

-- 2. The answer's shape ---------------------------------------------------------------------------------------------------------
CREATE TEMP TABLE got (j jsonb);
GRANT ALL ON got TO PUBLIC;
INSERT INTO got SELECT pg_temp.dir(NULL, 'signup', NULL);
SELECT pg_temp.assert_true((SELECT pg_temp.keys(j) = ARRAY['total', 'users'] AND (j ->> 'total')::int = 11 AND jsonb_array_length(j -> 'users') = 11 FROM got),
  'the answer is { total, users }, with all eleven users');
SELECT pg_temp.assert_true((SELECT bool_and(pg_temp.keys(r) = ARRAY['created_at', 'email', 'first_name', 'last_active_at', 'last_name', 'last_sign_in_at',
      'persona', 'plan', 'plan_period_end', 'plan_source', 'plan_status', 'role', 'status', 'user_id'])
    FROM got, jsonb_array_elements(j -> 'users') r),
  'every user has exactly the profile columns the API reads, plus last_sign_in_at and last_active_at');
SELECT pg_temp.assert_true((SELECT r ->> 'email' = p.email AND r ->> 'first_name' = 'Grace' AND r ->> 'last_name' = 'Hopper' AND r ->> 'role' = p.role::text
      AND r ->> 'plan' = p.plan::text AND r ->> 'status' = p.status::text AND (r ->> 'created_at')::timestamptz = p.created_at
      AND r ->> 'plan_status' = p.plan_status AND r -> 'plan_period_end' = 'null'::jsonb AND r -> 'persona' = coalesce(to_jsonb(p.persona), 'null'::jsonb)
    FROM got, jsonb_array_elements(j -> 'users') r JOIN public.user_profiles p ON p.user_id::text = r ->> 'user_id' WHERE p.user_id = pg_temp.u(3)),
  'the profile columns come back as stored');

-- 3. last_active_at is the latest of the sign-in, the newest event and the newest AI call ---------------------------------------------
SELECT pg_temp.assert_true((SELECT (pg_temp.row_of(j, 3) ->> 'last_active_at')::timestamptz = now() - interval '2 days'
      AND (pg_temp.row_of(j, 3) ->> 'last_sign_in_at')::timestamptz = now() - interval '20 days' FROM got),
  'user 3: the newest analytics event wins over an older sign-in and AI call');
SELECT pg_temp.assert_true((SELECT (pg_temp.row_of(j, 4) ->> 'last_active_at')::timestamptz = now() - interval '1 hour'
      AND (pg_temp.row_of(j, 4) ->> 'last_sign_in_at')::timestamptz = now() - interval '1 hour' FROM got),
  'user 4: the sign-in wins over an older event and AI call');
SELECT pg_temp.assert_true((SELECT (pg_temp.row_of(j, 5) ->> 'last_active_at')::timestamptz = now() - interval '12 hours'
      AND pg_temp.row_of(j, 5) -> 'last_sign_in_at' = 'null'::jsonb FROM got),
  'user 5: the newest AI call wins, with no sign-in at all');
SELECT pg_temp.assert_true((SELECT (pg_temp.row_of(j, 1) ->> 'last_active_at')::timestamptz = now() - interval '12 days' FROM got),
  'user 1: a sign-in alone is the last activity');
SELECT pg_temp.assert_true((SELECT pg_temp.row_of(j, 2) -> 'last_active_at' = 'null'::jsonb AND pg_temp.row_of(j, 2) -> 'last_sign_in_at' = 'null'::jsonb FROM got),
  'user 2: no sign-in, event or call is null (never), and activity with no user counts for nobody');

-- 4. Order: the chosen date, newest first, NULLs last, then user_id ------------------------------------------------------------------
SELECT pg_temp.assert_true(pg_temp.ns(pg_temp.dir(NULL, 'signup', NULL)) = ARRAY[1, 2, 6, 3, 4, 5, 7, 8, 9, 10, 11],
  'by sign-up: newest first, the two sign-ups at the same instant (2 and 6) in user_id order');
SELECT pg_temp.assert_true(pg_temp.ns(pg_temp.dir(NULL, 'active', NULL)) = ARRAY[4, 5, 3, 6, 1, 7, 2, 8, 9, 10, 11],
  'by last active: newest first, the tie at 2 days (3 and 6) in user_id order, the never-active last in user_id order');

-- 5. Presets on each date -----------------------------------------------------------------------------------------------------
SELECT pg_temp.assert_true((SELECT pg_temp.ns(j) = ARRAY[1, 2, 6] AND (j ->> 'total')::int = 3 FROM (SELECT pg_temp.dir(NULL, 'signup', 7) j) x),
  'signed up in the last 7 days: 1, 2, 6, total 3');
SELECT pg_temp.assert_true((SELECT pg_temp.ns(j) = ARRAY[1, 2, 6, 3] AND (j ->> 'total')::int = 4 FROM (SELECT pg_temp.dir(NULL, 'signup', 15) j) x),
  'signed up in the last 15 days: total 4');
SELECT pg_temp.assert_true((SELECT pg_temp.ns(j) = ARRAY[1, 2, 6, 3, 4] AND (j ->> 'total')::int = 5 FROM (SELECT pg_temp.dir(NULL, 'signup', 30) j) x),
  'signed up in the last 30 days: total 5');
SELECT pg_temp.assert_true((SELECT pg_temp.ns(j) = ARRAY[4, 5, 3, 6] AND (j ->> 'total')::int = 4 FROM (SELECT pg_temp.dir(NULL, 'active', 7) j) x),
  'active in the last 7 days: 4, 5, 3, 6; user 2 signed up 3 days ago but was never active and is left out');
SELECT pg_temp.assert_true((SELECT pg_temp.ns(j) = ARRAY[4, 5, 3, 6, 1] AND (j ->> 'total')::int = 5 FROM (SELECT pg_temp.dir(NULL, 'active', 15) j) x),
  'active in the last 15 days: total 5');
SELECT pg_temp.assert_true((SELECT pg_temp.ns(j) = ARRAY[4, 5, 3, 6, 1, 7] AND (j ->> 'total')::int = 6 FROM (SELECT pg_temp.dir(NULL, 'active', 30) j) x),
  'active in the last 30 days: total 6, no never-active user');

-- 6. Paging and the total -----------------------------------------------------------------------------------------------------
SELECT pg_temp.assert_true((SELECT pg_temp.ns(j) = ARRAY[2, 6] AND (j ->> 'total')::int = 11 FROM (SELECT pg_temp.dir(NULL, 'signup', NULL, 2, 1) j) x),
  'limit 2 offset 1 is the second and third user, and the total is all of them');
SELECT pg_temp.assert_true((SELECT pg_temp.ns(j) = ARRAY[6, 1] AND (j ->> 'total')::int = 6 FROM (SELECT pg_temp.dir(NULL, 'active', 30, 2, 3) j) x),
  'a page under a preset is a page of the filtered list, and the total is the filtered total');
SELECT pg_temp.assert_true(pg_temp.ns(pg_temp.dir(NULL, 'active', NULL, 2, 5)) = ARRAY[7, 2]
    AND pg_temp.ns(pg_temp.dir(NULL, 'active', NULL, 3, 8)) = ARRAY[9, 10, 11],
  'paging by last active keeps the never-active users last, across page boundaries');
SELECT pg_temp.assert_true((SELECT j -> 'users' = '[]'::jsonb AND (j ->> 'total')::int = 11 FROM (SELECT pg_temp.dir(NULL, 'signup', NULL, 100, 500) j) x),
  'an offset past the end: no users, the real total');
SELECT pg_temp.assert_true((SELECT j -> 'users' = '[]'::jsonb AND (j ->> 'total')::int = 3 FROM (SELECT pg_temp.dir(NULL, 'signup', 7, 100, 3) j) x),
  'an offset past the end under a preset: no users, the filtered total');
SELECT pg_temp.assert_true((SELECT pg_temp.ns(j) = ARRAY[1] FROM (SELECT pg_temp.dir(NULL, 'signup', NULL, 1, 0) j) x)
    AND jsonb_array_length(pg_temp.dir(NULL, 'signup', NULL, 200, 0) -> 'users') = 11,
  'limits 1 and 200 are accepted');

-- 7. Search: name and e-mail, any case, contains, with %, _ and \ literal ------------------------------------------------------------
SELECT pg_temp.assert_true(pg_temp.ns(pg_temp.dir('%', 'signup', NULL)) = ARRAY[8], 'a % matches only a literal %');
SELECT pg_temp.assert_true(pg_temp.ns(pg_temp.dir('t%s', 'signup', NULL)) = ARRAY[8] AND pg_temp.ns(pg_temp.dir('p%n', 'signup', NULL)) = '{}',
  'a % inside the text is not a wildcard');
SELECT pg_temp.assert_true(pg_temp.ns(pg_temp.dir('_', 'signup', NULL)) = ARRAY[9], 'an _ matches only a literal _');
SELECT pg_temp.assert_true(pg_temp.ns(pg_temp.dir('A_B', 'signup', NULL)) = ARRAY[9], 'a_b does not match axb, and case is ignored');
SELECT pg_temp.assert_true(pg_temp.ns(pg_temp.dir('\', 'signup', NULL)) = ARRAY[11] AND pg_temp.ns(pg_temp.dir('o\b', 'signup', NULL)) = ARRAY[11],
  'a backslash matches only a literal backslash, in the last name');
SELECT pg_temp.assert_true(pg_temp.ns(pg_temp.dir('gRAC', 'signup', NULL)) = ARRAY[3] AND pg_temp.ns(pg_temp.dir('hopp', 'signup', NULL)) = ARRAY[3],
  'the first and last names are searched, ignoring case');
SELECT pg_temp.assert_true(pg_temp.ns(pg_temp.dir('USER1', 'signup', NULL)) = ARRAY[1, 11]
    AND pg_temp.ns(pg_temp.dir('user1@', 'signup', NULL)) = ARRAY[1],
  'the e-mail is searched as contains');
SELECT pg_temp.assert_true((SELECT (j ->> 'total')::int = 4 AND pg_temp.ns(j) = ARRAY[4, 5, 3, 6] FROM (SELECT pg_temp.dir('example.invalid', 'active', 7) j) x),
  'search and a preset together: the total is of both');
SELECT pg_temp.assert_true((SELECT (j ->> 'total')::int = 0 AND j -> 'users' = '[]'::jsonb FROM (SELECT pg_temp.dir('nobody-by-this-name', 'signup', NULL) j) x),
  'a search with no match: total 0, no users');
SELECT pg_temp.assert_true((pg_temp.dir('', 'signup', NULL) ->> 'total')::int = 11 AND (pg_temp.dir('   ', 'signup', NULL) ->> 'total')::int = 11,
  'an empty or blank search is no search');
SELECT pg_temp.assert_true((pg_temp.dir(''') OR true OR (''', 'signup', NULL) ->> 'total')::int = 0
    AND (pg_temp.dir('x%'' OR email ILIKE ''%', 'signup', NULL) ->> 'total')::int = 0,
  'quotes in the search are data, never SQL');

-- 8. Bad arguments are refused with 22023 -------------------------------------------------------------------------------------
SELECT pg_temp.refused('service_role', 'newest', NULL, 100, 0, '22023', 'p_by other than signup or active');
SELECT pg_temp.refused('service_role', NULL, NULL, 100, 0, '22023', 'a null p_by');
SELECT pg_temp.refused('service_role', 'signup', 14, 100, 0, '22023', 'p_days 14');
SELECT pg_temp.refused('service_role', 'active', 0, 100, 0, '22023', 'p_days 0');
SELECT pg_temp.refused('service_role', 'signup', 2, 100, 0, '22023', 'p_days 2');
SELECT pg_temp.refused('service_role', 'active', 2, 100, 0, '22023', 'p_days 2 by last active');
SELECT pg_temp.refused('service_role', 'signup', -7, 100, 0, '22023', 'p_days -7');
SELECT pg_temp.refused('service_role', 'signup', 31, 100, 0, '22023', 'p_days 31');
SELECT pg_temp.refused('service_role', 'signup', NULL, 0, 0, '22023', 'p_limit 0');
SELECT pg_temp.refused('service_role', 'signup', NULL, 201, 0, '22023', 'p_limit 201');
SELECT pg_temp.refused('service_role', 'signup', NULL, NULL, 0, '22023', 'a null p_limit');
SELECT pg_temp.refused('service_role', 'signup', NULL, 100, -1, '22023', 'a negative p_offset');
SELECT pg_temp.refused('service_role', 'signup', NULL, 100, NULL, '22023', 'a null p_offset');

-- 9. Who is refused -------------------------------------------------------------------------------------------------------------
SELECT pg_temp.refused('anon', 'signup', NULL, 100, 0, '42501', 'anon cannot execute it');
SELECT pg_temp.refused('authenticated', 'signup', NULL, 100, 0, '42501', 'a signed-in user cannot execute it');
DO $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', pg_temp.u(4)::text, true);
  PERFORM pg_temp.refused('authenticated', 'active', 7, 100, 0, '42501', 'a signed-in user cannot execute it, even one that is listed');
END;
$$;

-- 10. Reading changes nothing -----------------------------------------------------------------------------------------------------
SELECT pg_temp.assert_true((SELECT count(*) = 5 FROM public.analytics_events) AND (SELECT count(*) = 5 FROM public.model_call_logs)
    AND (SELECT last_sign_in_at = now() - interval '1 hour' FROM auth.users WHERE id = pg_temp.u(4)),
  'listing wrote nothing');

-- 11. F482: today in India time (p_days 1): the chosen date is at or after the start of the current day in Asia/Kolkata ---
-- The start of today is read from now(), so the cases hold at any time of day: user 12 signed up and was last active one
-- second after it (in), user 13 one second before it (out). The other users' dates are fixed relative to now(), so whether
-- they fall in today depends on the hour; the expected lists are worked out here from the table of dates below, not from the
-- function.
CREATE TEMP TABLE today_start AS SELECT date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata' AS s;
SELECT pg_temp.assert_true((SELECT s <= now() AND s > now() - interval '24 hours'
      AND to_char(s AT TIME ZONE 'Asia/Kolkata', 'HH24:MI:SS') = '00:00:00' FROM today_start),
  'the start of today is midnight in India, within the last 24 hours');
SELECT pg_temp.mkuser(12, now() - ((SELECT s FROM today_start) + interval '1 second'), NULL);
SELECT pg_temp.mkuser(13, now() - ((SELECT s FROM today_start) - interval '1 second'), NULL);
SELECT pg_temp.event(pg_temp.u(12), now() - ((SELECT s FROM today_start) + interval '1 second')),
       pg_temp.event(pg_temp.u(13), now() - ((SELECT s FROM today_start) - interval '1 second'));
-- Each user's sign-up and last activity, as section 1 and this section set them.
CREATE TEMP TABLE dates (n integer PRIMARY KEY, signup timestamptz, active timestamptz);
INSERT INTO dates SELECT * FROM (VALUES
  (1, now() - interval '1 day', now() - interval '12 days'), (2, now() - interval '3 days', NULL),
  (3, now() - interval '10 days', now() - interval '2 days'), (4, now() - interval '20 days', now() - interval '1 hour'),
  (5, now() - interval '40 days', now() - interval '12 hours'), (6, now() - interval '3 days', now() - interval '2 days'),
  (7, now() - interval '100 days', now() - interval '25 days'), (8, now() - interval '200 days', NULL::timestamptz),
  (9, now() - interval '201 days', NULL), (10, now() - interval '202 days', NULL), (11, now() - interval '203 days', NULL),
  (12, (SELECT s FROM today_start) + interval '1 second', (SELECT s FROM today_start) + interval '1 second'),
  (13, (SELECT s FROM today_start) - interval '1 second', (SELECT s FROM today_start) - interval '1 second')) v;
SELECT pg_temp.assert_true((SELECT bool_and((r ->> 'created_at')::timestamptz = d.signup
      AND (r ->> 'last_active_at')::timestamptz IS NOT DISTINCT FROM d.active)
    FROM jsonb_array_elements(pg_temp.dir(NULL, 'signup', NULL) -> 'users') r JOIN dates d ON pg_temp.u(d.n)::text = r ->> 'user_id')
    AND (pg_temp.dir(NULL, 'signup', NULL) ->> 'total')::int = 13,
  'the table of dates matches what the function returns for all thirteen users');
SELECT pg_temp.assert_true((SELECT pg_temp.ns(j) = (SELECT array_agg(d.n ORDER BY d.signup DESC, d.n) FROM dates d, today_start t WHERE d.signup >= t.s)
      AND (j ->> 'total')::int = (SELECT count(*) FROM dates d, today_start t WHERE d.signup >= t.s)
      AND 12 = ANY (pg_temp.ns(j)) AND NOT 13 = ANY (pg_temp.ns(j))
    FROM (SELECT pg_temp.dir(NULL, 'signup', 1) j) x),
  'signed up today in India: one second after midnight is in, one second before is out, newest first');
SELECT pg_temp.assert_true((SELECT pg_temp.ns(j) = (SELECT array_agg(d.n ORDER BY d.active DESC, d.n) FROM dates d, today_start t WHERE d.active >= t.s)
      AND (j ->> 'total')::int = (SELECT count(*) FROM dates d, today_start t WHERE d.active >= t.s)
      AND 12 = ANY (pg_temp.ns(j)) AND NOT 13 = ANY (pg_temp.ns(j)) AND NOT 2 = ANY (pg_temp.ns(j))
    FROM (SELECT pg_temp.dir(NULL, 'active', 1) j) x),
  'active today in India: one second after midnight is in, one second before is out, never-active users are out');
SELECT pg_temp.assert_true((SELECT j -> 'users' = '[]'::jsonb AND (j ->> 'total')::int = (SELECT count(*) FROM dates d, today_start t WHERE d.signup >= t.s)
    FROM (SELECT pg_temp.dir(NULL, 'signup', 1, 100, 100) j) x),
  'past the end under the today preset: no users, the filtered total');
SELECT pg_temp.assert_true((SELECT (j ->> 'total')::int = 0 FROM (SELECT pg_temp.dir('user13@', 'signup', 1) j) x)
    AND (SELECT pg_temp.ns(j) = ARRAY[12] FROM (SELECT pg_temp.dir('user12@', 'active', 1) j) x),
  'search and the today preset together');
SELECT pg_temp.assert_true((SELECT pg_temp.ns(j) = (SELECT array_agg(d.n ORDER BY d.signup DESC, d.n) FROM dates d WHERE d.signup >= now() - interval '7 days')
      AND (j ->> 'total')::int = 5 FROM (SELECT pg_temp.dir(NULL, 'signup', 7) j) x)
    AND (SELECT (j ->> 'total')::int = 6 FROM (SELECT pg_temp.dir(NULL, 'active', 7) j) x),
  'the 7-day preset stays a rolling 7 days from now() beside it (12 and 13 are both in)');
SELECT pg_temp.refused('anon', 'signup', 1, 100, 0, '42501', 'anon cannot execute it with the today preset');
SELECT pg_temp.refused('authenticated', 'active', 1, 100, 0, '42501', 'a signed-in user cannot execute it with the today preset');

ROLLBACK;
