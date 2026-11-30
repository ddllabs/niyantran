-- F480: a fact-check session that runs until the user stops it (migration 20261201090000).
-- PostgreSQL assertions, no pgTAP. Run only in a disposable database, through run.sh, which applies the migration as a
-- non-superuser (nter_migrator). Bootstrap: the factcheck_claim_topic chain, then 20261201090000_factcheck_open_ended.sql.
-- The vacuity check drops the last: factcheck_start has no p_open_ended and the first assertion fails.
-- Time is moved by setting started_at and last_activity_at; now() is fixed for the whole transaction.
-- Users (00000000-0000-4000-8000-0000000f0NNN): one per session, because a user may hold one active session.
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
  SELECT ('00000000-0000-4000-8000-0000000f0' || lpad(n::text, 3, '0'))::uuid;
$$;
CREATE FUNCTION pg_temp.mkuser(n integer, credits numeric) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid := pg_temp.u(n);
BEGIN
  INSERT INTO auth.users (id, email, created_at) VALUES (v, v::text || '@example.invalid', now());
  PERFORM private.credit_wallet(v);
  IF credits > 0 THEN
    PERFORM private.credit_mint(v, 'topup', credits, now() - interval '1 minute', now() + interval '12 months',
      'fx:' || v, NULL, 'grant', NULL, NULL, NULL);
  END IF;
  RETURN v;
END;
$$;
-- An open-ended start, and a fixed one through the same new signature.
CREATE FUNCTION pg_temp.so(p_user uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.factcheck_start(p_user, 'vid1', 'chan1', 'live', NULL, NULL, true, NULL, true);
$$;
CREATE FUNCTION pg_temp.sf(p_user uuid, p_minutes integer) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.factcheck_start(p_user, 'vid1', 'chan1', 'live', NULL, p_minutes, true, NULL, false);
$$;
-- Puts a session p_left seconds before the end of the time it holds (negative: past it), with a piece just now.
CREATE FUNCTION pg_temp.at(p_sid uuid, p_left numeric) RETURNS void LANGUAGE sql AS $$
  UPDATE public.factcheck_sessions
  SET started_at = now() + make_interval(secs => p_left) - make_interval(mins => minutes_bought), last_activity_at = now()
  WHERE id = p_sid;
$$;
CREATE FUNCTION pg_temp.tt(p_user uuid, p_sid uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.factcheck_touch(p_user, p_sid, 'transcribe');
$$;
CREATE FUNCTION pg_temp.hold(p_user uuid) RETURNS public.credit_holds LANGUAGE sql AS $$
  SELECT h.* FROM public.credit_holds h JOIN private.factcheck_hold_keys k ON k.turn_key = h.turn_key
  JOIN public.factcheck_sessions s ON s.id = k.session_id WHERE s.user_id = p_user AND h.user_id = p_user
  ORDER BY s.started_at DESC LIMIT 1;
$$;
CREATE FUNCTION pg_temp.sess(p_sid uuid) RETURNS public.factcheck_sessions LANGUAGE sql AS $$
  SELECT * FROM public.factcheck_sessions WHERE id = p_sid;
$$;

-- The flag row: on, admins only, 2 credits a minute. A block of 5 minutes holds 10 credits.
INSERT INTO public.app_flags (key, value) VALUES ('livetv_factcheck', '{"enabled":true,"audience":"admin","credits_per_minute":2}');

-- 1. An open-ended start holds exactly one block of 5 minutes ---------------------------------------------------------------------
SELECT pg_temp.mkuser(1, 1000);
DO $$
DECLARE u uuid := pg_temp.u(1); r jsonb; s public.factcheck_sessions; h public.credit_holds;
BEGIN
  r := pg_temp.so(u);
  PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND r -> 'open_ended' = 'true'::jsonb AND (r ->> 'minutes_bought')::int = 5
    AND (r ->> 'block_minutes')::int = 5 AND (r ->> 'max_minutes')::int = 180 AND (r ->> 'credits_held')::numeric = 10
    AND (r ->> 'credits_per_minute')::numeric = 2 AND (r ->> 'ends_at')::timestamptz = now() + interval '5 minutes',
    'an open-ended start answers one block of 5 minutes, 10 credits held, a ceiling of 180: ' || r::text);
  s := pg_temp.sess((r ->> 'session_id')::uuid);
  PERFORM pg_temp.assert_true(s.open_ended AND s.minutes_bought = 5 AND s.credits_held = 10 AND s.credits_per_minute = 2,
    'the session row is open-ended, 5 minutes bought, 10 credits held');
  h := pg_temp.hold(u);
  PERFORM pg_temp.assert_true(h.credits = 10 AND h.settled_at IS NULL AND h.expires_at = now() + interval '35 minutes'
    AND (SELECT count(*) = 1 FROM public.credit_holds x WHERE x.user_id = u AND x.settled_at IS NULL),
    'one hold of 10 credits, expiring 30 minutes after the block');
END;
$$;

-- 2. Refused starts: open_ended with minutes, too few credits for one block, and NULL open_ended without minutes -------------------
SELECT pg_temp.mkuser(2, 1000);
SELECT pg_temp.mkuser(3, 9);
DO $$
DECLARE u uuid := pg_temp.u(2); r jsonb; m integer;
BEGIN
  FOREACH m IN ARRAY ARRAY[1, 5, 10, 30, 0, 180] LOOP
    r := public.factcheck_start(u, 'vid1', 'chan1', 'live', NULL, m, true, NULL, true);
    PERFORM pg_temp.assert_true(r = '{"ok": false, "reason": "bad_minutes"}'::jsonb, format('open_ended with p_minutes %s is bad_minutes: %s', m, r));
  END LOOP;
  r := public.factcheck_start(u, 'vid1', 'chan1', 'live', NULL, NULL, true, NULL, NULL);
  PERFORM pg_temp.assert_true(r = '{"ok": false, "reason": "bad_minutes"}'::jsonb, 'NULL open_ended without minutes is bad_minutes: ' || r::text);
  r := public.factcheck_start(u, 'vid1', 'chan1', 'live', NULL, NULL, true, NULL, false);
  PERFORM pg_temp.assert_true(r = '{"ok": false, "reason": "bad_minutes"}'::jsonb, 'neither minutes nor open_ended is bad_minutes: ' || r::text);
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT FROM public.factcheck_sessions WHERE user_id = u)
    AND NOT EXISTS (SELECT FROM public.credit_holds WHERE user_id = u), 'a refused start creates no session and no hold');
  r := pg_temp.so(pg_temp.u(3));
  PERFORM pg_temp.assert_true(r ->> 'reason' = 'insufficient' AND (r ->> 'needed')::numeric = 10 AND (r ->> 'available')::numeric = 9,
    '9 credits cannot start an open-ended session; needed is the price of one block: ' || r::text);
  r := public.factcheck_start(pg_temp.u(2), 'vid1', 'chan1', 'live', NULL, NULL, true, 3, true);
  PERFORM pg_temp.assert_true(r ->> 'reason' = 'price_changed', 'an open-ended start still checks the expected price: ' || r::text);
END;
$$;

-- 3. A piece with more than 60 seconds left does not extend; the answer carries the open-ended fields -------------------------------
SELECT pg_temp.mkuser(4, 1000);
DO $$
DECLARE u uuid := pg_temp.u(4); sid uuid := (pg_temp.so(pg_temp.u(4)) ->> 'session_id')::uuid; r jsonb; h0 public.credit_holds;
BEGIN
  h0 := pg_temp.hold(u);
  PERFORM pg_temp.at(sid, 120);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r = '{"ok": true, "seconds_left": 120, "open_ended": true, "minutes_bought": 5, "credits_held": 10}'::jsonb,
    '120 s left: no extension, no extend field: ' || r::text);
  PERFORM pg_temp.at(sid, 61);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(NOT r ? 'extend' AND (r ->> 'seconds_left')::int = 61, '61 s left: still no extension: ' || r::text);
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).minutes_bought = 5 AND (pg_temp.sess(sid)).credits_held = 10
    AND (pg_temp.hold(u)).credits = 10 AND (pg_temp.hold(u)).expires_at = h0.expires_at, 'the session and its hold are unchanged');
END;
$$;

-- 4. A piece inside the last 60 seconds extends by 5 minutes; the hold equals the new total and its expiry moves --------------------
SELECT pg_temp.mkuser(5, 1000);
DO $$
DECLARE u uuid := pg_temp.u(5); sid uuid := (pg_temp.so(pg_temp.u(5)) ->> 'session_id')::uuid; r jsonb; s public.factcheck_sessions;
  h public.credit_holds;
BEGIN
  PERFORM pg_temp.at(sid, 60);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r = '{"ok": true, "seconds_left": 360, "open_ended": true, "minutes_bought": 10, "credits_held": 20, "extend": "extended"}'::jsonb,
    'exactly 60 s left: extended by 5 minutes, seconds_left is the new block: ' || r::text);
  s := pg_temp.sess(sid); h := pg_temp.hold(u);
  PERFORM pg_temp.assert_true(s.minutes_bought = 10 AND s.credits_held = 20 AND h.credits = 20 AND h.settled_at IS NULL
    AND h.expires_at = s.started_at + interval '40 minutes',
    format('session 10 minutes / 20 credits, hold 20 credits expiring 30 minutes after the new end: %s %s', row_to_json(s), row_to_json(h)));
  -- The very next piece has 360 s left: nothing more.
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(NOT r ? 'extend' AND (r ->> 'minutes_bought')::int = 10, 'the next piece does not extend again: ' || r::text);
  -- Inside the last minute again: a second extension, to 15 minutes and 30 credits.
  PERFORM pg_temp.at(sid, 5);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r ->> 'extend' = 'extended' AND (r ->> 'minutes_bought')::int = 15 AND (r ->> 'credits_held')::numeric = 30
    AND (r ->> 'seconds_left')::int = 305 AND (pg_temp.hold(u)).credits = 30, 'a second extension: 15 minutes, 30 credits: ' || r::text);
  PERFORM pg_temp.assert_true((SELECT count(*) = 1 FROM public.credit_holds x WHERE x.user_id = u AND x.settled_at IS NULL),
    'still one hold: the session''s own row was raised, none added');
END;
$$;

-- 5. A piece in the 15-second grace after the held end extends; after the grace the piece is refused and nothing changes ----------
SELECT pg_temp.mkuser(6, 1000);
SELECT pg_temp.mkuser(7, 1000);
DO $$
DECLARE r jsonb; sid uuid;
BEGIN
  sid := (pg_temp.so(pg_temp.u(6)) ->> 'session_id')::uuid;
  PERFORM pg_temp.at(sid, -10);
  r := pg_temp.tt(pg_temp.u(6), sid);
  PERFORM pg_temp.assert_true(r ->> 'extend' = 'extended' AND (r ->> 'seconds_left')::int = 290, '10 s past the end, inside the grace: extended: ' || r::text);
  sid := (pg_temp.so(pg_temp.u(7)) ->> 'session_id')::uuid;
  PERFORM pg_temp.at(sid, -16);
  r := pg_temp.tt(pg_temp.u(7), sid);
  PERFORM pg_temp.assert_true(r = '{"ok": false, "reason": "ended"}'::jsonb AND (pg_temp.sess(sid)).minutes_bought = 5
    AND (pg_temp.hold(pg_temp.u(7))).credits = 10, '16 s past the end: ended, not extended: ' || r::text);
END;
$$;

-- 6. Refused with 'insufficient' when the available credits do not cover the extension; the session and hold are unchanged ---------
-- Available is the balance less every open hold, this session's own included.
SELECT pg_temp.mkuser(10, 19);   -- 19 - 10 held = 9 < 10
SELECT pg_temp.mkuser(11, 20);   -- 20 - 10 held = 10: exactly enough
SELECT pg_temp.mkuser(12, 40);   -- 40 - 10 held - 25 in a chat hold = 5
SELECT pg_temp.mkuser(13, 40);   -- the other hold is settled or expired: 40 - 10 = 30
DO $$
DECLARE r jsonb; sid uuid; u uuid; h0 public.credit_holds;
BEGIN
  u := pg_temp.u(10); sid := (pg_temp.so(u) ->> 'session_id')::uuid; h0 := pg_temp.hold(u);
  PERFORM pg_temp.at(sid, 30);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r = '{"ok": true, "seconds_left": 30, "open_ended": true, "minutes_bought": 5, "credits_held": 10, "extend": "insufficient"}'::jsonb,
    '9 credits available: insufficient, the piece is still accepted: ' || r::text);
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).minutes_bought = 5 AND (pg_temp.sess(sid)).credits_held = 10
    AND (pg_temp.hold(u)).credits = 10 AND (pg_temp.hold(u)).expires_at = h0.expires_at
    AND (SELECT balance = 19 FROM public.credit_wallets WHERE user_id = u), 'insufficient changes neither the session, the hold nor the balance');
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).last_activity_at = now(), 'the refused extension still counted the piece as activity');

  u := pg_temp.u(11); sid := (pg_temp.so(u) ->> 'session_id')::uuid;
  PERFORM pg_temp.at(sid, 30);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r ->> 'extend' = 'extended' AND (pg_temp.hold(u)).credits = 20, 'exactly 10 available: extended: ' || r::text);
  -- Now 20 are held of 20: the next block cannot be held.
  PERFORM pg_temp.at(sid, 30);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r ->> 'extend' = 'insufficient' AND (r ->> 'minutes_bought')::int = 10 AND (pg_temp.hold(u)).credits = 20,
    'its own larger hold now counts against it: insufficient: ' || r::text);

  u := pg_temp.u(12); sid := (pg_temp.so(u) ->> 'session_id')::uuid;
  INSERT INTO public.credit_holds (user_id, turn_key, credits, inr_per_credit, expires_at)
  VALUES (u, 'chat-turn-1', 25, (SELECT inr_per_credit FROM public.credit_settings WHERE id), now() + interval '10 minutes');
  PERFORM pg_temp.at(sid, 30);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r ->> 'extend' = 'insufficient' AND (pg_temp.hold(u)).credits = 10, 'another open hold counts: insufficient: ' || r::text);

  u := pg_temp.u(13); sid := (pg_temp.so(u) ->> 'session_id')::uuid;
  INSERT INTO public.credit_holds (user_id, turn_key, credits, inr_per_credit, expires_at, settled_at)
  VALUES (u, 'chat-turn-2', 25, (SELECT inr_per_credit FROM public.credit_settings WHERE id), now() + interval '10 minutes', now());
  INSERT INTO public.credit_holds (user_id, turn_key, credits, inr_per_credit, expires_at, shadow_blocked)
  VALUES (u, 'chat-turn-3', 25, (SELECT inr_per_credit FROM public.credit_settings WHERE id), now() + interval '10 minutes', true);
  PERFORM pg_temp.at(sid, 30);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r ->> 'extend' = 'extended', 'a settled and a shadow-blocked hold do not count: extended: ' || r::text);
END;
$$;

-- 7. The extension is priced at the session's own price, not the flag's current one ---------------------------------------------
SELECT pg_temp.mkuser(14, 1000);
DO $$
DECLARE u uuid := pg_temp.u(14); sid uuid := (pg_temp.so(pg_temp.u(14)) ->> 'session_id')::uuid; r jsonb;
BEGIN
  UPDATE public.app_flags SET value = '{"enabled":true,"audience":"admin","credits_per_minute":3}' WHERE key = 'livetv_factcheck';
  PERFORM pg_temp.at(sid, 30);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r ->> 'extend' = 'extended' AND (r ->> 'credits_held')::numeric = 20 AND (pg_temp.hold(u)).credits = 20
    AND (pg_temp.sess(sid)).credits_per_minute = 2, 'the price changed to 3, the extension still costs 5 x 2: ' || r::text);
  UPDATE public.app_flags SET value = '{"enabled":true,"audience":"admin","credits_per_minute":2}' WHERE key = 'livetv_factcheck';
END;
$$;

-- 8. A rate-limited piece is refused before any extension: nothing changes -------------------------------------------------------
SELECT pg_temp.mkuser(15, 1000);
DO $$
DECLARE u uuid := pg_temp.u(15); sid uuid := (pg_temp.so(pg_temp.u(15)) ->> 'session_id')::uuid; r jsonb;
BEGIN
  INSERT INTO private.factcheck_rate (user_id, action, minute, n) VALUES (u, 'transcribe', date_trunc('minute', now()), 10);
  PERFORM pg_temp.at(sid, 30);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r = '{"ok": false, "reason": "rate_limited"}'::jsonb AND (pg_temp.sess(sid)).minutes_bought = 5
    AND (pg_temp.hold(u)).credits = 10, 'rate limited: refused and not extended: ' || r::text);
END;
$$;

-- 9. The ceiling: never above 180 minutes ------------------------------------------------------------------------------------------
-- The session is put near the ceiling directly (minutes, credits and the hold raised together) rather than by 35 extensions.
SELECT pg_temp.mkuser(20, 1000);
SELECT pg_temp.mkuser(21, 1000);
DO $$
DECLARE u uuid; sid uuid; r jsonb;
BEGIN
  u := pg_temp.u(20); sid := (pg_temp.so(u) ->> 'session_id')::uuid;
  UPDATE public.factcheck_sessions SET minutes_bought = 175, credits_held = 350 WHERE id = sid;
  UPDATE public.credit_holds SET credits = 350 WHERE user_id = u AND turn_key = (SELECT turn_key FROM private.factcheck_hold_keys WHERE session_id = sid);
  PERFORM pg_temp.at(sid, 30);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r ->> 'extend' = 'extended' AND (r ->> 'minutes_bought')::int = 180 AND (r ->> 'credits_held')::numeric = 360
    AND (pg_temp.hold(u)).credits = 360, '175 minutes: extended to 180: ' || r::text);
  PERFORM pg_temp.at(sid, 30);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r = '{"ok": true, "seconds_left": 30, "open_ended": true, "minutes_bought": 180, "credits_held": 360, "extend": "ceiling"}'::jsonb
    AND (pg_temp.sess(sid)).minutes_bought = 180 AND (pg_temp.hold(u)).credits = 360, '180 minutes: ceiling, unchanged: ' || r::text);

  -- A session at 178 (not reachable in 5-minute steps, set directly) gets only the 2 minutes left.
  u := pg_temp.u(21); sid := (pg_temp.so(u) ->> 'session_id')::uuid;
  UPDATE public.factcheck_sessions SET minutes_bought = 178, credits_held = 356 WHERE id = sid;
  UPDATE public.credit_holds SET credits = 356 WHERE user_id = u AND turn_key = (SELECT turn_key FROM private.factcheck_hold_keys WHERE session_id = sid);
  PERFORM pg_temp.at(sid, 30);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r ->> 'extend' = 'extended' AND (r ->> 'minutes_bought')::int = 180 AND (r ->> 'credits_held')::numeric = 360
    AND (r ->> 'seconds_left')::int = 150 AND (pg_temp.hold(u)).credits = 360, '178 minutes: extended by 2, to 180: ' || r::text);

  -- The table itself refuses more than 180 for an open-ended session, and any open-ended length for a fixed one.
  PERFORM pg_temp.rejected(format('UPDATE public.factcheck_sessions SET minutes_bought = 181 WHERE id = %L', sid), '23514',
    'the table refuses 181 minutes for an open-ended session');
  PERFORM pg_temp.rejected(format('INSERT INTO public.factcheck_sessions (user_id, video_id, channel_id, video_kind, minutes_bought, credits_per_minute, credits_held) VALUES (%L, ''v'', ''c'', ''live'', 25, 2, 50)', pg_temp.u(2)),
    '23514', 'the table still refuses 25 minutes for a fixed session');
END;
$$;

-- 10. Stop charges whole minutes used and releases the rest of the (larger) hold ---------------------------------------------------
SELECT pg_temp.mkuser(30, 1000);
SELECT pg_temp.mkuser(31, 1000);
DO $$
DECLARE u uuid; sid uuid; r jsonb;
BEGIN
  u := pg_temp.u(30); sid := (pg_temp.so(u) ->> 'session_id')::uuid;
  PERFORM pg_temp.at(sid, 30);
  PERFORM pg_temp.assert_true(pg_temp.tt(u, sid) ->> 'extend' = 'extended', 'extended to 10 minutes');
  -- 7.5 minutes in, still sending, then Stop: 8 minutes, 16 credits; the hold of 20 is released.
  UPDATE public.factcheck_sessions SET started_at = now() - interval '7 minutes 30 seconds', last_activity_at = now() WHERE id = sid;
  r := public.factcheck_settle(u, sid);
  PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND (r ->> 'minutes_used')::int = 8 AND (r ->> 'credits_charged')::numeric = 16
    AND (r ->> 'balance')::numeric = 984, 'stopped 7.5 minutes in: 8 minutes, 16 credits: ' || r::text);
  PERFORM pg_temp.assert_true((pg_temp.hold(u)).settled_at IS NOT NULL
    AND NOT EXISTS (SELECT FROM public.credit_holds x WHERE x.user_id = u AND x.settled_at IS NULL),
    'the hold of 20 is released: nothing stays held');
  PERFORM pg_temp.assert_true((SELECT -sum(credits) = 16 FROM public.credit_ledger WHERE user_id = u AND kind = 'charge'), 'one charge of 16 in the ledger');

  -- Still sending past the held end (the extension refused): never charged more than the minutes bought.
  u := pg_temp.u(31); sid := (pg_temp.so(u) ->> 'session_id')::uuid;
  UPDATE public.factcheck_sessions SET started_at = now() - interval '9 minutes', last_activity_at = now() WHERE id = sid;
  r := public.factcheck_settle(u, sid);
  PERFORM pg_temp.assert_true((r ->> 'minutes_used')::int = 5 AND (r ->> 'credits_charged')::numeric = 10, 'never more than the 5 minutes held: ' || r::text);
END;
$$;

-- 11. The sweep waits for the extended block, then settles it -------------------------------------------------------------------
SELECT pg_temp.mkuser(32, 1000);
DO $$
DECLARE u uuid := pg_temp.u(32); sid uuid := (pg_temp.so(pg_temp.u(32)) ->> 'session_id')::uuid;
BEGIN
  PERFORM pg_temp.at(sid, 30);
  PERFORM pg_temp.tt(u, sid);
  -- 6.5 minutes in, still sending: past the first block + 1 minute, inside the extended one.
  UPDATE public.factcheck_sessions SET started_at = now() - interval '6 minutes 30 seconds', last_activity_at = now() WHERE id = sid;
  PERFORM public.factcheck_settle_expired();
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).status = 'active', 'an extended session is not swept at the first block''s end');
  UPDATE public.factcheck_sessions SET started_at = now() - interval '11 minutes 10 seconds', last_activity_at = now() WHERE id = sid;
  PERFORM public.factcheck_settle_expired();
  PERFORM pg_temp.assert_true((pg_temp.sess(sid)).status = 'settled' AND (pg_temp.sess(sid)).minutes_used = 10
    AND (pg_temp.sess(sid)).credits_charged = 20, 'past the extended end plus a minute: swept and charged 10 minutes');
END;
$$;

-- 12. Fixed sessions never extend and answer exactly as before ---------------------------------------------------------------------
SELECT pg_temp.mkuser(n, 1000) FROM generate_series(40, 56) n;
DO $$
DECLARE r jsonb; m integer; n integer := 40; sid uuid;
BEGIN
  FOREACH m IN ARRAY ARRAY[1, 2, 5, 10, 15, 20, 30] LOOP
    r := pg_temp.sf(pg_temp.u(n), m);
    sid := (r ->> 'session_id')::uuid;
    PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND r -> 'open_ended' = 'false'::jsonb AND (r ->> 'minutes_bought')::int = m
      AND (r ->> 'credits_held')::numeric = m * 2 AND (r ->> 'ends_at')::timestamptz = now() + make_interval(mins => m)
      AND NOT (pg_temp.sess(sid)).open_ended AND (pg_temp.hold(pg_temp.u(n))).credits = m * 2,
      format('fixed %s minutes starts and holds %s credits: %s', m, m * 2, r));
    PERFORM pg_temp.at(sid, 30);
    r := pg_temp.tt(pg_temp.u(n), sid);
    PERFORM pg_temp.assert_true(r = '{"ok": true, "seconds_left": 30}'::jsonb AND (pg_temp.sess(sid)).minutes_bought = m
      AND (pg_temp.hold(pg_temp.u(n))).credits = m * 2, format('fixed %s minutes, 30 s left: the answer is unchanged and nothing extends: %s', m, r));
    n := n + 1;
  END LOOP;
  FOREACH m IN ARRAY ARRAY[0, 3, 4, 25, 31, 45, 60, 180] LOOP
    r := pg_temp.sf(pg_temp.u(n), m);
    PERFORM pg_temp.assert_true(r = '{"ok": false, "reason": "bad_minutes"}'::jsonb, format('fixed %s minutes is still bad_minutes: %s', m, r));
  END LOOP;
  -- Called without the new last argument (as the current Edge function does), a fixed start is what it was.
  r := public.factcheck_start(pg_temp.u(n), 'vid1', 'chan1', 'live', NULL, 10, true);
  PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND r -> 'open_ended' = 'false'::jsonb AND (r ->> 'credits_held')::numeric = 20,
    'a start without p_open_ended is a fixed start: ' || r::text);
END;
$$;
SELECT pg_temp.rejected(format('UPDATE public.factcheck_sessions SET minutes_bought = 25 WHERE user_id = %L', pg_temp.u(41)),
  '23514', 'a fixed session cannot hold an open-ended length');

-- 12b. Credit writes paused: the piece is accepted, the extension refused as 'insufficient', nothing changes; once writes
--      resume, the next piece extends. (The 55P03 lock timeout on the credit epoch row is the same path; it needs a second
--      session, so factcheck_open_ended_concurrency.sh covers it.)
SELECT pg_temp.mkuser(60, 1000);
DO $$
DECLARE u uuid := pg_temp.u(60); sid uuid := (pg_temp.so(pg_temp.u(60)) ->> 'session_id')::uuid; r jsonb;
BEGIN
  UPDATE private.credit_epoch SET paused = true WHERE id;
  PERFORM pg_temp.at(sid, 30);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r = '{"ok": true, "seconds_left": 30, "open_ended": true, "minutes_bought": 5, "credits_held": 10, "extend": "insufficient"}'::jsonb
    AND (pg_temp.sess(sid)).minutes_bought = 5 AND (pg_temp.hold(u)).credits = 10 AND (pg_temp.sess(sid)).last_activity_at = now(),
    'credit writes paused: the piece is accepted and not extended: ' || r::text);
  UPDATE private.credit_epoch SET paused = false WHERE id;
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r ->> 'extend' = 'extended' AND (pg_temp.hold(u)).credits = 20, 'writes resumed: the next piece extends: ' || r::text);
END;
$$;

-- 12c. A hold in another credit unit: the price is added in the hold's unit and compared in the current one. With the hold's
--      inr_per_credit at twice the current, its 10 credits count as 20 now and the extension's 10 cost 20 now.
SELECT pg_temp.mkuser(61, 35);   -- 35 - 20 held = 15 < 20
SELECT pg_temp.mkuser(62, 40);   -- 40 - 20 held = 20: enough
DO $$
DECLARE u uuid; sid uuid; r jsonb; v_rate numeric := (SELECT inr_per_credit FROM public.credit_settings WHERE id);
BEGIN
  u := pg_temp.u(61); sid := (pg_temp.so(u) ->> 'session_id')::uuid;
  UPDATE public.credit_holds SET inr_per_credit = 2 * v_rate WHERE user_id = u;
  PERFORM pg_temp.at(sid, 30);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r ->> 'extend' = 'insufficient' AND (pg_temp.hold(u)).credits = 10,
    'hold in a unit worth double: 15 available now does not cover 20 now: ' || r::text);
  u := pg_temp.u(62); sid := (pg_temp.so(u) ->> 'session_id')::uuid;
  UPDATE public.credit_holds SET inr_per_credit = 2 * v_rate WHERE user_id = u;
  PERFORM pg_temp.at(sid, 30);
  r := pg_temp.tt(u, sid);
  PERFORM pg_temp.assert_true(r ->> 'extend' = 'extended' AND (r ->> 'credits_held')::numeric = 20 AND (pg_temp.hold(u)).credits = 20
    AND (pg_temp.hold(u)).inr_per_credit = 2 * v_rate, 'hold in a unit worth double: 20 available now covers it; 10 added in the hold''s unit: ' || r::text);
  UPDATE public.factcheck_sessions SET started_at = now() - interval '7 minutes 30 seconds', last_activity_at = now() WHERE id = sid;
  r := public.factcheck_settle(u, sid);
  PERFORM pg_temp.assert_true((r ->> 'minutes_used')::int = 8 AND (r ->> 'credits_charged')::numeric = 32 AND (r ->> 'balance')::numeric = 8,
    'settled in the current unit: 8 minutes x 2 in the hold''s unit = 32 now: ' || r::text);
END;
$$;

-- 12d. F481: the extract budget is 6 x m + 4 (m the minutes charged so far), so a browser that keeps one extract per 10 s
--      never reaches it; the check budget stays 8 x m + 4. The per-user rate rows are cleared between calls so that only the
--      budget is under test.
SELECT pg_temp.mkuser(63, 1000);
SELECT pg_temp.mkuser(64, 1000);
DO $$
DECLARE u uuid; sid uuid; r jsonb; i integer; okn integer;
BEGIN
  u := pg_temp.u(63); sid := (pg_temp.so(u) ->> 'session_id')::uuid;
  -- One charged minute: 6 x 1 + 4 = 10 extracts.
  okn := 0;
  FOR i IN 1..12 LOOP
    DELETE FROM private.factcheck_rate WHERE user_id = u;
    r := public.factcheck_touch(u, sid, 'extract');
    IF r ->> 'ok' = 'true' THEN okn := okn + 1; ELSE EXIT; END IF;
  END LOOP;
  PERFORM pg_temp.assert_true(okn = 10 AND r = '{"ok": false, "reason": "budget"}'::jsonb,
    format('at one charged minute the 10th extract is allowed and the 11th is budget: accepted %s, last %s', okn, r));
  -- Five charged minutes: 6 x 5 + 4 = 34 in all, so 24 more.
  UPDATE public.factcheck_sessions SET started_at = now() - interval '4 minutes 30 seconds', last_activity_at = now() WHERE id = sid;
  okn := 0;
  FOR i IN 1..30 LOOP
    DELETE FROM private.factcheck_rate WHERE user_id = u;
    r := public.factcheck_touch(u, sid, 'extract');
    IF r ->> 'ok' = 'true' THEN okn := okn + 1; ELSE EXIT; END IF;
  END LOOP;
  PERFORM pg_temp.assert_true(okn = 24 AND r ->> 'reason' = 'budget',
    format('the allowance grows with the minutes charged: 34 at five minutes (24 more): accepted %s, last %s', okn, r));
  -- The check budget is unchanged: 8 x 5 + 4 = 44 at five charged minutes.
  okn := 0;
  FOR i IN 1..50 LOOP
    DELETE FROM private.factcheck_rate WHERE user_id = u;
    r := public.factcheck_touch(u, sid, 'check');
    IF r ->> 'ok' = 'true' THEN okn := okn + 1; ELSE EXIT; END IF;
  END LOOP;
  PERFORM pg_temp.assert_true(okn = 44 AND r ->> 'reason' = 'budget',
    format('the check budget is still 8 x m + 4: 44 at five minutes: accepted %s, last %s', okn, r));
  -- The per-user rate limit is unchanged: 6 extracts a calendar minute.
  u := pg_temp.u(64); sid := (pg_temp.so(u) ->> 'session_id')::uuid;
  okn := 0;
  FOR i IN 1..8 LOOP
    r := public.factcheck_touch(u, sid, 'extract');
    IF r ->> 'ok' = 'true' THEN okn := okn + 1; END IF;
  END LOOP;
  PERFORM pg_temp.assert_true(okn = 6 AND r = '{"ok": false, "reason": "rate_limited"}'::jsonb,
    format('still at most 6 extracts a minute per user: accepted %s, last %s', okn, r));
END;
$$;

-- 13. The functions' shape and grants ----------------------------------------------------------------------------------------------
SELECT pg_temp.assert_true(to_regprocedure('public.factcheck_start(uuid,text,text,text,numeric,integer,boolean,numeric)') IS NULL,
  'the old eight-argument factcheck_start is gone (no ambiguous overload)');
SELECT pg_temp.assert_true((SELECT p.prosecdef AND p.proconfig @> ARRAY['search_path=""', 'TimeZone=UTC'] AND p.pronargs = 9 AND p.pronargdefaults = 2
  AND p.prorettype = 'jsonb'::regtype AND l.lanname = 'plpgsql'
  FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
  WHERE p.oid = 'public.factcheck_start(uuid,text,text,text,numeric,integer,boolean,numeric,boolean)'::regprocedure),
  'factcheck_start is SECURITY DEFINER, plpgsql, jsonb, both SET clauses, two defaults');
SELECT pg_temp.assert_true((SELECT p.prosecdef AND p.proconfig @> ARRAY['search_path=""', 'TimeZone=UTC'] AND p.pronargs = 3
  AND p.prorettype = 'jsonb'::regtype FROM pg_proc p WHERE p.oid = 'public.factcheck_touch(uuid,uuid,text)'::regprocedure),
  'factcheck_touch keeps its signature, SECURITY DEFINER and both SET clauses');
DO $$
DECLARE actor text; fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.factcheck_start(uuid,text,text,text,numeric,integer,boolean,numeric,boolean)', 'public.factcheck_touch(uuid,uuid,text)'] LOOP
    FOREACH actor IN ARRAY ARRAY['anon', 'authenticated', 'public'] LOOP
      PERFORM pg_temp.assert_true(NOT has_function_privilege(actor, fn, 'EXECUTE'), actor || ' cannot execute ' || fn);
    END LOOP;
    PERFORM pg_temp.assert_true(has_function_privilege('service_role', fn, 'EXECUTE'), 'service_role can execute ' || fn);
  END LOOP;
  PERFORM pg_temp.assert_true((SELECT array_agg(a.grantee::regrole::text ORDER BY 1) = ARRAY['nter_migrator', 'service_role']
      OR array_agg(a.grantee::regrole::text ORDER BY 1) = ARRAY['postgres', 'service_role']
    FROM pg_proc p, aclexplode(p.proacl) a
    WHERE p.oid = 'public.factcheck_start(uuid,text,text,text,numeric,integer,boolean,numeric,boolean)'::regprocedure AND a.privilege_type = 'EXECUTE'),
    'factcheck_start: EXECUTE only for its owner and service_role');
END;
$$;

-- 14. The function sources are the ones whose md5 the migration records as its own (its second run, and the rollback, pass the guard)
SELECT pg_temp.assert_true((SELECT md5(p.prosrc) = '0d3f9498d7b6bea7b34488959d56476c' FROM pg_proc p
  WHERE p.oid = 'public.factcheck_start(uuid,text,text,text,numeric,integer,boolean,numeric,boolean)'::regprocedure),
  'factcheck_start source is the one whose md5 the migration records');
SELECT pg_temp.assert_true((SELECT md5(p.prosrc) = '854032e0d93c38e0647566f5acf247e0' FROM pg_proc p
  WHERE p.oid = 'public.factcheck_touch(uuid,uuid,text)'::regprocedure),
  'factcheck_touch source is the one whose md5 the migration records');
ROLLBACK;
