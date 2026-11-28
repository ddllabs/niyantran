-- Saved transcript lines of a Live TV fact-check session (migration 20261129100000; open-work F428, task D).
-- PostgreSQL assertions, no pgTAP. Run only in a disposable database, through run.sh, which applies the migration as a
-- non-superuser. Bootstrap: the factcheck_refund_usage chain (the whole fact-check chain), 20261120090000 (the 20 and 30 minute
-- lengths, which that chain does not include), then 20261129100000_factcheck_lines.sql. The vacuity check drops the last: the
-- first assertion fails.
-- Sessions are written directly (an active or settled row), so no credits or flag are needed.
--
-- Users (00000000-0000-4000-8000-0000000fd0NN): 01 A (owner), 02 B (another user), 03 C (a session that settles).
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
CREATE FUNCTION pg_temp.rejected(statement text, expected_state text, label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE statement;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> expected_state THEN
      RAISE EXCEPTION 'FAIL: % (expected %, got %: %)', label, expected_state, SQLSTATE, SQLERRM;
    END IF;
    RAISE NOTICE 'PASS: %', label;
    RETURN;
  END;
  RAISE EXCEPTION 'FAIL: % (statement was accepted)', label;
END;
$$;
CREATE FUNCTION pg_temp.u(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8000-0000000fd' || lpad(n::text, 3, '0'))::uuid;
$$;
-- A session row of the user: active, or settled (the settlement CHECK wants minutes_used, credits_charged and ended_at).
CREATE FUNCTION pg_temp.sess(p_user uuid, p_minutes integer DEFAULT 5, p_settled boolean DEFAULT false) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.factcheck_sessions (id, user_id, video_id, channel_id, video_kind, minutes_bought, credits_per_minute, credits_held,
    started_at, last_activity_at, ended_at, status, minutes_used, credits_charged)
  VALUES (v, p_user, 'VL', 'chan', 'recorded', p_minutes, 1, p_minutes, now() - interval '2 minutes', now() - interval '2 minutes',
    CASE WHEN p_settled THEN now() - interval '1 minute' END, CASE WHEN p_settled THEN 'settled' ELSE 'active' END,
    CASE WHEN p_settled THEN 1 END, CASE WHEN p_settled THEN 1 END);
  RETURN v;
END;
$$;
CREATE FUNCTION pg_temp.store(p_user uuid, p_session uuid, p_seq integer, p_text text DEFAULT 'hello', p_start integer DEFAULT 0,
                              p_overlap integer DEFAULT 0, p_video numeric DEFAULT NULL) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT public.factcheck_line_store(p_user, p_session, p_seq, p_start, p_overlap, p_video, p_text);
$$;
CREATE TEMP TABLE ids (k text PRIMARY KEY, id uuid NOT NULL);
GRANT ALL ON ids TO PUBLIC;

INSERT INTO auth.users (id, email, created_at) VALUES (pg_temp.u(1), 'a@example.invalid', now()), (pg_temp.u(2), 'b@example.invalid', now()), (pg_temp.u(3), 'c@example.invalid', now());

-- 1. Privileges -------------------------------------------------------------------------------------------------------
DO $$
DECLARE f text := 'public.factcheck_line_store(uuid,uuid,integer,integer,integer,numeric,text)';
BEGIN
  PERFORM pg_temp.assert_true(has_function_privilege('service_role', f, 'EXECUTE') AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
    AND NOT has_function_privilege('anon', f, 'EXECUTE') AND NOT has_function_privilege('public', f, 'EXECUTE'), 'the store function is service_role only');
  PERFORM pg_temp.assert_true((SELECT prosecdef AND proconfig @> ARRAY['search_path=""'] FROM pg_proc WHERE oid = f::regprocedure),
    'the store function is SECURITY DEFINER with an empty search_path');
  PERFORM pg_temp.assert_true((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.factcheck_lines'::regclass), 'row-level security is on');
  PERFORM pg_temp.assert_true(has_table_privilege('authenticated', 'public.factcheck_lines', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.factcheck_lines', 'INSERT')
    AND NOT has_table_privilege('authenticated', 'public.factcheck_lines', 'UPDATE') AND NOT has_table_privilege('authenticated', 'public.factcheck_lines', 'DELETE')
    AND NOT has_table_privilege('anon', 'public.factcheck_lines', 'SELECT') AND NOT has_table_privilege('anon', 'public.factcheck_lines', 'INSERT')
    AND NOT has_table_privilege('public', 'public.factcheck_lines', 'SELECT')
    AND has_table_privilege('service_role', 'public.factcheck_lines', 'SELECT') AND NOT has_table_privilege('service_role', 'public.factcheck_lines', 'INSERT')
    AND NOT has_table_privilege('service_role', 'public.factcheck_lines', 'UPDATE') AND NOT has_table_privilege('service_role', 'public.factcheck_lines', 'DELETE'),
    'authenticated and service_role can only read the table; anon and public nothing');
END;
$$;

-- 2. The store function: stores, idempotent, first text wins ------------------------------------------------------------
INSERT INTO ids VALUES ('a1', pg_temp.sess(pg_temp.u(1), 5)), ('b1', pg_temp.sess(pg_temp.u(2), 5));
DO $$
DECLARE a uuid := pg_temp.u(1); s uuid := (SELECT id FROM ids WHERE k = 'a1'); r jsonb;
BEGIN
  PERFORM pg_temp.assert_true(pg_temp.store(a, s, 0, 'first piece', 1500, 800, 12.5) = '{"ok": true}'::jsonb, 'a line is stored: {"ok": true}');
  PERFORM pg_temp.assert_true((SELECT l.user_id = a AND l.start_ms = 1500 AND l.overlap_ms = 800 AND l.video_s = 12.5 AND l.text = 'first piece' AND l.created_at IS NOT NULL
                               FROM public.factcheck_lines l WHERE l.session_id = s AND l.seq = 0), 'the row holds every value, with the session''s owner');
  r := pg_temp.store(a, s, 1, 'live piece', 9000, 0, NULL);
  PERFORM pg_temp.assert_true(r = '{"ok": true}'::jsonb AND (SELECT video_s IS NULL FROM public.factcheck_lines WHERE session_id = s AND seq = 1), 'video_s may be null (a live session)');
  r := pg_temp.store(a, s, 0, 'a different text', 7, 7, 7);
  PERFORM pg_temp.assert_true(r = '{"ok": true}'::jsonb, 'storing the same (session, seq) again is ok');
  PERFORM pg_temp.assert_true((SELECT count(*) = 2 AND bool_and(text IN ('first piece', 'live piece')) FROM public.factcheck_lines WHERE session_id = s)
    AND (SELECT text = 'first piece' AND start_ms = 1500 AND overlap_ms = 800 AND video_s = 12.5 FROM public.factcheck_lines WHERE session_id = s AND seq = 0),
    'the first text wins: the repeat changed nothing and added no row');
  PERFORM pg_temp.assert_true(pg_temp.store(a, s, 100000, 'x', 86400000, 60000, 10000000) = '{"ok": true}'::jsonb
    AND pg_temp.store(a, s, 2, 'x', 0, 0, 0) = '{"ok": true}'::jsonb, 'the limits themselves are accepted');
  PERFORM pg_temp.assert_true(pg_temp.store(a, s, 3, repeat('x', 5000)) = '{"ok": true}'::jsonb, 'a text of 5000 characters is accepted');
END;
$$;

-- 3. Refusals ---------------------------------------------------------------------------------------------------------
DO $$
DECLARE a uuid := pg_temp.u(1); b uuid := pg_temp.u(2); s uuid := (SELECT id FROM ids WHERE k = 'a1'); n integer;
  settled uuid := pg_temp.sess(pg_temp.u(1), 5, true);
BEGIN
  SELECT count(*) INTO n FROM public.factcheck_lines;
  PERFORM pg_temp.assert_true(pg_temp.store(b, s, 50) = '{"ok": false, "reason": "not_found"}'::jsonb, 'another user cannot store into a session that is not theirs');
  PERFORM pg_temp.assert_true(pg_temp.store(a, gen_random_uuid(), 50) = '{"ok": false, "reason": "not_found"}'::jsonb, 'an unknown session is not_found');
  PERFORM pg_temp.assert_true(pg_temp.store(a, settled, 0) = '{"ok": false, "reason": "settled"}'::jsonb, 'a settled session is refused');
  PERFORM pg_temp.assert_true(pg_temp.store(a, s, 50, '') ->> 'reason' = 'bad_line' AND pg_temp.store(a, s, 50, '   ') ->> 'reason' = 'bad_line'
    AND pg_temp.store(a, s, 50, E' \n\t') ->> 'reason' = 'bad_line' AND public.factcheck_line_store(a, s, 50, 0, 0, NULL, NULL) ->> 'reason' = 'bad_line', 'an empty, blank or null text is refused');
  PERFORM pg_temp.assert_true(pg_temp.store(a, s, 50, repeat('x', 5001)) ->> 'reason' = 'bad_line', 'a text of 5001 characters is refused');
  PERFORM pg_temp.assert_true(pg_temp.store(a, s, -1) ->> 'reason' = 'bad_line' AND pg_temp.store(a, s, 100001) ->> 'reason' = 'bad_line'
    AND public.factcheck_line_store(a, s, NULL, 0, 0, NULL, 'x') ->> 'reason' = 'bad_line', 'a seq out of 0..100000 or null is refused');
  PERFORM pg_temp.assert_true(pg_temp.store(a, s, 50, 'x', -1) ->> 'reason' = 'bad_line' AND pg_temp.store(a, s, 50, 'x', 86400001) ->> 'reason' = 'bad_line'
    AND public.factcheck_line_store(a, s, 50, NULL, 0, NULL, 'x') ->> 'reason' = 'bad_line', 'start_ms out of 0..86400000 or null is refused');
  PERFORM pg_temp.assert_true(pg_temp.store(a, s, 50, 'x', 0, -1) ->> 'reason' = 'bad_line' AND pg_temp.store(a, s, 50, 'x', 0, 60001) ->> 'reason' = 'bad_line'
    AND public.factcheck_line_store(a, s, 50, 0, NULL, NULL, 'x') ->> 'reason' = 'bad_line', 'overlap_ms out of 0..60000 or null is refused');
  PERFORM pg_temp.assert_true(pg_temp.store(a, s, 50, 'x', 0, 0, -0.5) ->> 'reason' = 'bad_line' AND pg_temp.store(a, s, 50, 'x', 0, 0, 10000001) ->> 'reason' = 'bad_line',
    'video_s out of 0..10000000 is refused');
  PERFORM pg_temp.assert_true((SELECT count(*) FROM public.factcheck_lines) = n, 'no refusal stored a row');
  PERFORM pg_temp.rejected('SELECT public.factcheck_line_store(NULL, NULL, 0, 0, 0, NULL, ''x'')', '22023', 'a null user and session raise 22023');
END;
$$;
-- A session that settles stops accepting lines, and keeps those it has.
DO $$
DECLARE c uuid := pg_temp.u(3); s uuid := pg_temp.sess(pg_temp.u(3), 5, false);
BEGIN
  PERFORM pg_temp.assert_true(pg_temp.store(c, s, 0, 'before') = '{"ok": true}'::jsonb, 'user C stores a line in their active session');
  UPDATE public.factcheck_sessions SET status = 'settled', minutes_used = 1, credits_charged = 1, ended_at = now() WHERE id = s;
  PERFORM pg_temp.assert_true(pg_temp.store(c, s, 1, 'after') ->> 'reason' = 'settled' AND (SELECT count(*) = 1 FROM public.factcheck_lines WHERE session_id = s),
    'once the session settles, no more lines; the stored one stays');
  PERFORM pg_temp.assert_true(pg_temp.store(c, s, 0, 'before') ->> 'reason' = 'settled', 'even a repeat of a stored seq is refused as settled');
END;
$$;

-- 4. The cap: 12 x minutes_bought + 20 lines ----------------------------------------------------------------------------------
DO $$
DECLARE a uuid := pg_temp.u(1); s uuid; s30 uuid; i integer; r jsonb;
BEGIN
  -- one minute bought: 32 lines
  UPDATE public.factcheck_sessions SET status = 'settled', minutes_used = 1, credits_charged = 1, ended_at = now() WHERE user_id = a AND status = 'active';
  s := pg_temp.sess(a, 1, false);
  FOR i IN 0..31 LOOP
    r := pg_temp.store(a, s, i, 'piece ' || i);
    IF r IS DISTINCT FROM '{"ok": true}'::jsonb THEN RAISE EXCEPTION 'FAIL: line % of the 1-minute session refused: %', i, r; END IF;
  END LOOP;
  PERFORM pg_temp.assert_true((SELECT count(*) = 32 FROM public.factcheck_lines WHERE session_id = s), 'a 1-minute session stores 32 lines (12 x 1 + 20)');
  PERFORM pg_temp.assert_true(pg_temp.store(a, s, 32, 'one too many') = '{"ok": false, "reason": "too_many"}'::jsonb, 'the 33rd is refused: too_many');
  PERFORM pg_temp.assert_true(pg_temp.store(a, s, 5, 'repeat at the cap') = '{"ok": true}'::jsonb AND (SELECT count(*) = 32 FROM public.factcheck_lines WHERE session_id = s),
    'a repeat of a stored seq at the cap is still ok, and adds nothing');
  -- thirty minutes bought: 380 lines
  UPDATE public.factcheck_sessions SET status = 'settled', minutes_used = 1, credits_charged = 1, ended_at = now() WHERE id = s;
  s30 := pg_temp.sess(a, 30, false);
  FOR i IN 0..379 LOOP
    r := pg_temp.store(a, s30, i, 'p');
    IF r IS DISTINCT FROM '{"ok": true}'::jsonb THEN RAISE EXCEPTION 'FAIL: line % of the 30-minute session refused: %', i, r; END IF;
  END LOOP;
  PERFORM pg_temp.assert_true(pg_temp.store(a, s30, 380, 'one too many') ->> 'reason' = 'too_many' AND (SELECT count(*) = 380 FROM public.factcheck_lines WHERE session_id = s30),
    'a 30-minute session stores 380 lines (12 x 30 + 20) and refuses the 381st');
  INSERT INTO ids VALUES ('a30', s30);
END;
$$;

-- 5. Row-level security: the owner reads their lines, nobody else ----------------------------------------------------------------
DO $$
DECLARE b1 uuid := (SELECT id FROM ids WHERE k = 'b1');
BEGIN
  PERFORM pg_temp.store(pg_temp.u(2), b1, 0, 'B''s line');
END;
$$;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '00000000-0000-4000-8000-0000000fd001';
SELECT pg_temp.assert_true((SELECT count(*) FROM public.factcheck_lines WHERE session_id = (SELECT id FROM ids WHERE k = 'a1')) = 5
  AND NOT EXISTS (SELECT FROM public.factcheck_lines WHERE user_id <> '00000000-0000-4000-8000-0000000fd001'),
  'the owner reads their own lines, and only theirs');
SELECT pg_temp.assert_true((SELECT count(*) FROM public.factcheck_lines WHERE session_id = (SELECT id FROM ids WHERE k = 'b1')) = 0, 'the owner cannot read another user''s lines');
SELECT pg_temp.rejected($q$INSERT INTO public.factcheck_lines (session_id, user_id, seq, start_ms, overlap_ms, text)
  SELECT id, user_id, 77, 0, 0, 'forged' FROM public.factcheck_sessions WHERE user_id = '00000000-0000-4000-8000-0000000fd001' LIMIT 1$q$, '42501', 'authenticated cannot insert a line');
SELECT pg_temp.rejected($q$UPDATE public.factcheck_lines SET text = 'edited'$q$, '42501', 'authenticated cannot update a line');
SELECT pg_temp.rejected($q$DELETE FROM public.factcheck_lines$q$, '42501', 'authenticated cannot delete a line');
SELECT pg_temp.rejected($q$SELECT public.factcheck_line_store('00000000-0000-4000-8000-0000000fd001', gen_random_uuid(), 0, 0, 0, NULL, 'x')$q$, '42501', 'authenticated cannot call the store function');
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '00000000-0000-4000-8000-0000000fd002';
SELECT pg_temp.assert_true((SELECT count(*) FROM public.factcheck_lines) = 1 AND (SELECT text FROM public.factcheck_lines) = 'B''s line',
  'another user reads only their own line, none of A''s');
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '00000000-0000-4000-8000-0000000fd0ff';
SELECT pg_temp.assert_true((SELECT count(*) FROM public.factcheck_lines) = 0, 'a user with no sessions reads nothing');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT pg_temp.rejected($q$SELECT count(*) FROM public.factcheck_lines$q$, '42501', 'anon cannot read the table');
SELECT pg_temp.rejected($q$INSERT INTO public.factcheck_lines (session_id, user_id, seq, start_ms, overlap_ms, text) VALUES (gen_random_uuid(), gen_random_uuid(), 0, 0, 0, 'x')$q$, '42501', 'anon cannot insert');
SELECT pg_temp.rejected($q$SELECT public.factcheck_line_store(gen_random_uuid(), gen_random_uuid(), 0, 0, 0, NULL, 'x')$q$, '42501', 'anon cannot call the store function');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT pg_temp.assert_true((SELECT count(*) FROM public.factcheck_lines) >= 0, 'service_role can read the table');
SELECT pg_temp.rejected($q$DELETE FROM public.factcheck_lines$q$, '42501', 'service_role cannot delete a line directly');
SELECT pg_temp.assert_true(public.factcheck_line_store(gen_random_uuid(), gen_random_uuid(), 0, 0, 0, NULL, 'x') ->> 'reason' = 'not_found', 'service_role can call the store function');
RESET ROLE;

-- 6. Cascade: deleting the session deletes its lines; the user's other sessions are untouched -----------------------------------
DO $$
DECLARE s30 uuid := (SELECT id FROM ids WHERE k = 'a30'); b1 uuid := (SELECT id FROM ids WHERE k = 'b1'); n_other integer;
BEGIN
  PERFORM pg_temp.assert_true((SELECT count(*) = 380 FROM public.factcheck_lines WHERE session_id = s30), 'before the delete the 30-minute session has its 380 lines');
  SELECT count(*) INTO n_other FROM public.factcheck_lines WHERE session_id <> s30;
  DELETE FROM public.factcheck_sessions WHERE id = s30;
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT FROM public.factcheck_lines WHERE session_id = s30), 'deleting the session deleted its lines');
  PERFORM pg_temp.assert_true((SELECT count(*) FROM public.factcheck_lines WHERE session_id <> s30) = n_other AND (SELECT count(*) = 1 FROM public.factcheck_lines WHERE session_id = b1),
    'other sessions'' lines are untouched');
  -- and deleting the user cascades through the session
  DELETE FROM auth.users WHERE id = pg_temp.u(2);
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT FROM public.factcheck_lines WHERE user_id = pg_temp.u(2)), 'deleting the user deleted their lines too');
END;
$$;
-- The table itself refuses a line whose user is not the session's owner (the composite foreign key), and bad values.
SELECT pg_temp.rejected(format($q$INSERT INTO public.factcheck_lines (session_id, user_id, seq, start_ms, overlap_ms, text) VALUES (%L, %L, 90, 0, 0, 'x')$q$,
  (SELECT id FROM ids WHERE k = 'a1'), pg_temp.u(2)), '23503', 'a line cannot name a user other than the session''s owner');
SELECT pg_temp.rejected(format($q$INSERT INTO public.factcheck_lines (session_id, user_id, seq, start_ms, overlap_ms, text) VALUES (%L, %L, 90, 0, 0, '')$q$,
  (SELECT id FROM ids WHERE k = 'a1'), pg_temp.u(1)), '23514', 'the table refuses an empty text on its own');
ROLLBACK;
