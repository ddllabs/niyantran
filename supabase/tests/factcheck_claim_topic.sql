-- Each claim keeps the topic of the programme (migration 20261130090000; open-work F445, task T1;
-- docs/plans/2026-11-29-f445-fact-check-topic-context.md). PostgreSQL assertions, no pgTAP. Run only in a disposable database,
-- through run.sh, which applies the migration as a non-superuser (nter_migrator).
-- Bootstrap: the factcheck_lines chain (the whole fact-check chain, the re-check migration included), then
-- 20261130090000_factcheck_claim_topic.sql as a non-superuser. The vacuity check drops the last: the first assertion fails.
--
-- What it proves: the length rule on the column (characters, not bytes); a re-check copies the original's topic, or NULL;
-- the re-check is held and charged exactly as factcheck_recheck.sql expects for the same flow (price 100, the same refusal
-- reasons, nothing moved by a refusal); the functions that hold a claim row variable (factcheck_recheck_charge, through
-- factcheck_recheck_charge_locked, and factcheck_report) still run with the column in place.
-- The set-up helpers are those of factcheck_recheck.sql, with a topic argument on pg_temp.claim.
--
-- Users (00000000-0000-4000-8000-0000000faNNN): 001 main; 002 a claim with no topic; 003 too poor; 004 refusals; 005 report.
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
CREATE FUNCTION pg_temp.invariants(label text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE bad text;
BEGIN
  SELECT string_agg(w.user_id::text, ', ') INTO bad FROM public.credit_wallets w
  WHERE w.balance <> coalesce((SELECT sum(l.credits) FROM public.credit_ledger l WHERE l.user_id = w.user_id), 0);
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'FAIL: % - balance is not the ledger sum for %', label, bad; END IF;
  SELECT string_agg(w.user_id::text, ', ') INTO bad FROM public.credit_wallets w
  WHERE w.balance <> coalesce((SELECT sum(o.remaining) FROM public.credit_lots o
                               WHERE o.user_id = w.user_id AND o.closed_at IS NULL), 0) - w.debt;
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'FAIL: % - balance is not open lots minus debt for %', label, bad; END IF;
  RAISE NOTICE 'PASS: % - invariants hold over % wallets', label, (SELECT count(*) FROM public.credit_wallets);
END;
$$;

-- 0. The column and the function as the migration states them ---------------------------------------------------------------------
SELECT pg_temp.assert_true(EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = 'public.factcheck_claims'::regclass
  AND a.attname = 'topic' AND NOT a.attisdropped AND a.atttypid = 'text'::regtype AND NOT a.attnotnull AND NOT a.atthasdef),
  'public.factcheck_claims.topic is a nullable text column without a default');
SELECT pg_temp.assert_true(EXISTS (SELECT FROM pg_constraint k WHERE k.conrelid = 'public.factcheck_claims'::regclass
  AND k.conname = 'factcheck_claims_topic_length' AND k.contype = 'c'), 'the length constraint factcheck_claims_topic_length exists');
SELECT pg_temp.assert_true((SELECT p.prosecdef AND p.proconfig @> ARRAY['search_path=""', 'TimeZone=UTC'] AND cardinality(p.proconfig) = 2
  AND md5(p.prosrc) = 'd60cc1805c488ea393017c37863d9654'
  FROM pg_proc p WHERE p.oid = 'public.factcheck_recheck_begin(uuid,uuid,boolean,numeric)'::regprocedure),
  'factcheck_recheck_begin is SECURITY DEFINER with search_path '''' and TimeZone UTC, and has the migration''s source');
DO $$
DECLARE actor text;
BEGIN
  FOREACH actor IN ARRAY ARRAY['anon', 'authenticated', 'public'] LOOP
    PERFORM pg_temp.assert_true(NOT has_function_privilege(actor, 'public.factcheck_recheck_begin(uuid,uuid,boolean,numeric)', 'EXECUTE'),
      actor || ' still cannot call begin (the grants survived the replace)');
  END LOOP;
  PERFORM pg_temp.assert_true(has_function_privilege('service_role', 'public.factcheck_recheck_begin(uuid,uuid,boolean,numeric)', 'EXECUTE'),
    'service_role can still call begin');
END;
$$;

-- The set-up helpers. pg_temp.claim names topic, so it can only be created once the column exists.
CREATE FUNCTION pg_temp.u(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8000-0000000fa' || lpad(n::text, 3, '0'))::uuid;
$$;
CREATE FUNCTION pg_temp.mkuser(n integer, credits numeric) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid := pg_temp.u(n);
BEGIN
  INSERT INTO auth.users (id, email, created_at) VALUES (v, v::text || '@example.invalid', now());
  PERFORM private.credit_wallet(v);
  PERFORM private.credit_mint(v, 'topup', credits, now() - interval '1 minute', now() + interval '12 months',
    'fx:' || v, NULL, 'grant', NULL, NULL, NULL);
  RETURN v;
END;
$$;
CREATE FUNCTION pg_temp.setflag(v jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public.app_flags WHERE key = 'livetv_factcheck';
  IF v IS NOT NULL THEN
    INSERT INTO public.app_flags (key, value) VALUES ('livetv_factcheck', v);
  END IF;
END;
$$;
-- A settled session of the user (charged 1 minute at the flag's price), for claims to hang on.
CREATE FUNCTION pg_temp.session(p_user uuid, p_settle boolean DEFAULT true) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE r jsonb := public.factcheck_start(p_user, 'vid1', 'chan1', 'live', NULL, 5, true); sid uuid;
BEGIN
  IF r ->> 'ok' <> 'true' THEN RAISE EXCEPTION 'FAIL: start refused: %', r; END IF;
  sid := (r ->> 'session_id')::uuid;
  IF p_settle THEN PERFORM public.factcheck_settle(p_user, sid); END IF;
  RETURN sid;
END;
$$;
CREATE FUNCTION pg_temp.claim(p_session uuid, p_user uuid, p_status text, p_text text, p_topic text) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.factcheck_claims (session_id, user_id, video_id, video_kind, position_s, spoken_at, quote, claim_en,
    claimant, reported_by, kind, status, verdict, reason, sources, checked_at, topic)
  VALUES (p_session, p_user, 'vid1', 'live', 12.5, now() - interval '5 minutes', 'Quote ' || p_text, p_text,
    'The Speaker', 'The Channel', 'claim', p_status,
    CASE WHEN p_status = 'checked' THEN 'supported' END, CASE WHEN p_status IN ('checked', 'error') THEN 'Because.' END,
    CASE WHEN p_status = 'checked' THEN '[{"url":"https://example.invalid/a","title":"A"}]'::jsonb ELSE '[]'::jsonb END,
    CASE WHEN p_status = 'checked' THEN now() - interval '4 minutes' END, p_topic)
  RETURNING id;
$$;
-- Ends a begun re-check row the way the Edge Function does: with a saved verdict (or an error).
CREATE FUNCTION pg_temp.finish(p_claim uuid, p_status text) RETURNS void LANGUAGE sql AS $$
  UPDATE public.factcheck_claims SET status = p_status,
    verdict = CASE WHEN p_status = 'checked' THEN 'partly_true' END, reason = 'New reason.',
    sources = CASE WHEN p_status = 'checked' THEN '[{"url":"https://example.invalid/b","title":"B"}]'::jsonb ELSE '[]'::jsonb END,
    checked_at = CASE WHEN p_status = 'checked' THEN now() END
  WHERE id = p_claim;
$$;
-- What a refused begin must leave alone: claims, state rows, ledger entries, the minute's count, the balance, the holds.
CREATE FUNCTION pg_temp.snap(p_user uuid) RETURNS text LANGUAGE sql AS $$
  SELECT (SELECT count(*) FROM public.factcheck_claims WHERE user_id = p_user) || '|'
      || (SELECT count(*) FROM private.factcheck_recheck_state s JOIN public.factcheck_claims c ON c.id = s.claim_id WHERE c.user_id = p_user) || '|'
      || (SELECT count(*) FROM public.credit_ledger WHERE user_id = p_user) || '|'
      || coalesce((SELECT sum(n) FROM private.factcheck_recheck_rate WHERE user_id = p_user), 0) || '|'
      || (SELECT balance FROM public.credit_wallets WHERE user_id = p_user) || '|'
      || (SELECT count(*) FROM public.credit_holds WHERE user_id = p_user);
$$;
CREATE FUNCTION pg_temp.refused(p_user uuid, p_claim uuid, p_admin boolean, p_expected numeric, p_reason text, p_label text) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE snap_before text; r jsonb;
BEGIN
  PERFORM public.factcheck_recheck_collect();
  snap_before := pg_temp.snap(p_user);
  r := public.factcheck_recheck_begin(p_user, p_claim, p_admin, p_expected);
  IF r ->> 'ok' <> 'false' OR r ->> 'reason' <> p_reason OR pg_temp.snap(p_user) <> snap_before THEN
    RAISE EXCEPTION 'FAIL: % (wanted %, got % ; state % -> %)', p_label, p_reason, r, snap_before, pg_temp.snap(p_user);
  END IF;
  RAISE NOTICE 'PASS: %', p_label;
  RETURN r;
END;
$$;

-- 1. The length rule: NULL or 1 to 200 characters (not bytes) ---------------------------------------------------------------------
SELECT pg_temp.mkuser(1, 5000);
SELECT pg_temp.setflag('{"enabled":true,"audience":"admin","credits_per_minute":2,"recheck_credits":100}');
SELECT pg_temp.session(pg_temp.u(1));
DO $$
DECLARE
  u uuid := pg_temp.u(1); sid uuid := (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(1)); c uuid;
BEGIN
  c := pg_temp.claim(sid, u, 'checked', 'Length rule', NULL);
  PERFORM pg_temp.assert_true((SELECT topic IS NULL FROM public.factcheck_claims WHERE id = c), 'a claim may have no topic (NULL)');
  PERFORM pg_temp.rejected(format('UPDATE public.factcheck_claims SET topic = %L WHERE id = %L', '', c), '23514', 'an empty topic is refused');
  PERFORM pg_temp.rejected(format('UPDATE public.factcheck_claims SET topic = %L WHERE id = %L', repeat('x', 201), c), '23514', 'a topic of 201 characters is refused');
  PERFORM pg_temp.rejected(format('UPDATE public.factcheck_claims SET topic = %L WHERE id = %L', repeat('क', 201), c), '23514', 'a Devanagari topic of 201 characters is refused');
  PERFORM pg_temp.rejected(format('SELECT pg_temp.claim(%L, %L, %L, %L, %L)', sid, u, 'checked', 'Insert too long', repeat('y', 201)), '23514', 'an insert with a topic of 201 characters is refused');
  UPDATE public.factcheck_claims SET topic = repeat('x', 200) WHERE id = c;
  PERFORM pg_temp.assert_true((SELECT char_length(topic) = 200 FROM public.factcheck_claims WHERE id = c), 'a topic of exactly 200 characters is accepted');
  UPDATE public.factcheck_claims SET topic = repeat('क', 200) WHERE id = c;
  PERFORM pg_temp.assert_true((SELECT char_length(topic) = 200 AND octet_length(topic) = 600 FROM public.factcheck_claims WHERE id = c),
    'a Devanagari topic of 200 characters (600 bytes) is accepted: characters are counted, not bytes');
  UPDATE public.factcheck_claims SET topic = 'x' WHERE id = c;
  PERFORM pg_temp.assert_true((SELECT topic = 'x' FROM public.factcheck_claims WHERE id = c), 'a topic of 1 character is accepted');
  UPDATE public.factcheck_claims SET topic = NULL WHERE id = c;
  PERFORM pg_temp.assert_true((SELECT topic IS NULL FROM public.factcheck_claims WHERE id = c), 'a topic can be set back to NULL');
END;
$$;

-- 2. A re-check copies the topic, and is held and charged as before ----------------------------------------------------------------
DO $$
DECLARE
  u uuid := pg_temp.u(1); sid uuid := (SELECT id FROM public.factcheck_sessions WHERE user_id = pg_temp.u(1));
  v_topic text := 'Balakot air strike of 26 February 2019, as described by Narendra Modi in an interview';
  a uuid; b uuid; c uuid; r jsonb; n record; p record; bal numeric; led bigint; holds bigint;
BEGIN
  a := pg_temp.claim(sid, u, 'checked', 'Copy my topic', v_topic);
  SELECT balance INTO bal FROM public.credit_wallets WHERE user_id = u;
  SELECT count(*) INTO led FROM public.credit_ledger WHERE user_id = u;
  SELECT count(*) INTO holds FROM public.credit_holds WHERE user_id = u;
  r := public.factcheck_recheck_begin(u, a, true, 100);
  PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND (r ->> 'recheck_credits')::numeric = 100 AND (SELECT count(*) FROM jsonb_object_keys(r)) = 3,
    'begin returns exactly ok, claim_id and recheck_credits 100: ' || r::text);
  b := (r ->> 'claim_id')::uuid;
  SELECT * INTO n FROM public.factcheck_claims WHERE id = b;
  SELECT * INTO p FROM public.factcheck_claims WHERE id = a;
  PERFORM pg_temp.assert_true(n.topic = p.topic AND n.topic = v_topic, 'the re-check row''s topic equals the original''s: ' || coalesce(n.topic, 'NULL'));
  PERFORM pg_temp.assert_true(n.session_id = p.session_id AND n.quote = p.quote AND n.claim_en = p.claim_en AND n.claimant = p.claimant
    AND n.status = 'pending' AND n.supersedes = a AND n.verdict IS NULL AND n.recheck_credits = 100, 'and everything else is copied or set as before');
  PERFORM pg_temp.assert_true((SELECT balance FROM public.credit_wallets WHERE user_id = u) = bal
    AND (SELECT count(*) FROM public.credit_ledger WHERE user_id = u) = led
    AND (SELECT count(*) FROM public.credit_holds WHERE user_id = u) = holds, 'begin charges nothing and holds nothing');
  PERFORM pg_temp.assert_true((SELECT price = 100 AND turn_key IS NULL AND credits_charged IS NULL FROM private.factcheck_recheck_state WHERE claim_id = b),
    'the private record holds the price 100 and no charge');
  r := pg_temp.refused(u, a, true, 100, 'in_progress', 'a second re-check while the first is pending is in_progress');
  PERFORM pg_temp.assert_true(public.factcheck_recheck_charge(u, b) = '{"ok": false, "reason": "not_chargeable"}'::jsonb, 'a row still pending is not_chargeable');

  -- factcheck_recheck_charge (a claim row variable, through factcheck_recheck_charge_locked) runs with the column in place.
  PERFORM pg_temp.finish(b, 'checked');
  r := public.factcheck_recheck_charge(u, b);
  PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND (r ->> 'credits_charged')::numeric = 100 AND (r ->> 'balance')::numeric = bal - 100
    AND r ->> 'repeated' = 'false', 'the charge is 100 and the balance falls by 100: ' || r::text);
  PERFORM pg_temp.assert_true((SELECT count(*) FROM public.credit_ledger WHERE user_id = u AND kind = 'charge' AND note = 'live tv fact-check'
    AND turn_key LIKE 'fcr:%' AND credits = -100) = 1, 'one ledger charge of 100, note live tv fact-check, an fcr: key');
  r := public.factcheck_recheck_charge(u, b);
  PERFORM pg_temp.assert_true(r ->> 'repeated' = 'true' AND (r ->> 'credits_charged')::numeric = 100 AND (r ->> 'balance')::numeric = bal - 100,
    'charging again charges nothing more');
  PERFORM pg_temp.assert_true((SELECT topic = v_topic FROM public.factcheck_claims WHERE id = b), 'the charge leaves the topic alone');
  r := pg_temp.refused(u, a, true, 100, 'not_recheckable', 'once the re-check holds a verdict the original is superseded');

  -- The chain: a re-check of the re-check copies the same topic.
  r := public.factcheck_recheck_begin(u, b, true, 100);
  c := (r ->> 'claim_id')::uuid;
  PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND (SELECT topic = v_topic AND supersedes = b FROM public.factcheck_claims WHERE id = c),
    'a re-check of the re-check carries the same topic');
  -- Begin collects an uncharged re-check that holds a verdict (factcheck_recheck_charge_locked inside begin).
  PERFORM pg_temp.finish(c, 'checked');
  bal := (SELECT balance FROM public.credit_wallets WHERE user_id = u);
  r := public.factcheck_recheck_begin(u, pg_temp.claim(sid, u, 'checked', 'Another', 'Another topic'), true, 100);
  PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND (SELECT topic = 'Another topic' FROM public.factcheck_claims WHERE id = (r ->> 'claim_id')::uuid)
    AND (SELECT credits_charged = 100 FROM private.factcheck_recheck_state WHERE claim_id = c)
    AND (SELECT balance FROM public.credit_wallets WHERE user_id = u) = bal - 100,
    'begin charges the owed re-check (100) before it inserts, and the new row carries its own original''s topic');

  -- A 200-character Devanagari topic is copied unchanged.
  a := pg_temp.claim(sid, u, 'checked', 'Devanagari', repeat('क', 200));
  r := public.factcheck_recheck_begin(u, a, true, 100);
  PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND (SELECT topic = repeat('क', 200) FROM public.factcheck_claims WHERE id = (r ->> 'claim_id')::uuid),
    'a 200-character Devanagari topic is copied unchanged');
  PERFORM pg_temp.invariants('after re-checks with a topic');
END;
$$;

-- 3. A claim with no topic gives a re-check with no topic, at the same price -------------------------------------------------------
SELECT pg_temp.mkuser(2, 1000);
DO $$
DECLARE u uuid := pg_temp.u(2); sid uuid := pg_temp.session(pg_temp.u(2)); a uuid; b uuid; r jsonb; bal numeric;
BEGIN
  a := pg_temp.claim(sid, u, 'checked', 'No topic', NULL);
  bal := (SELECT balance FROM public.credit_wallets WHERE user_id = u);
  r := public.factcheck_recheck_begin(u, a, true, 100);
  b := (r ->> 'claim_id')::uuid;
  PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND (SELECT topic IS NULL AND supersedes = a FROM public.factcheck_claims WHERE id = b),
    'a re-check of a claim with no topic has no topic (NULL)');
  PERFORM pg_temp.finish(b, 'checked');
  r := public.factcheck_recheck_charge(u, b);
  PERFORM pg_temp.assert_true((r ->> 'credits_charged')::numeric = 100 AND (r ->> 'balance')::numeric = bal - 100, 'and it is charged 100: ' || r::text);
  -- An error original (no topic) can be re-checked, and a re-check that ends in error is never charged.
  a := pg_temp.claim(sid, u, 'error', 'Was an error', NULL);
  r := public.factcheck_recheck_begin(u, a, true, 100);
  b := (r ->> 'claim_id')::uuid;
  PERFORM pg_temp.assert_true(r ->> 'ok' = 'true' AND (SELECT topic IS NULL FROM public.factcheck_claims WHERE id = b), 'an error row can be re-checked');
  PERFORM pg_temp.finish(b, 'error');
  bal := (SELECT balance FROM public.credit_wallets WHERE user_id = u);
  PERFORM pg_temp.assert_true(public.factcheck_recheck_charge(u, b) ->> 'reason' = 'not_chargeable' AND (SELECT balance FROM public.credit_wallets WHERE user_id = u) = bal,
    'a re-check that ended in error is never charged');
  PERFORM pg_temp.invariants('after re-checks without a topic');
END;
$$;

-- 4. The refusals are the same, and move nothing, for a claim with a topic ----------------------------------------------------------
SELECT pg_temp.mkuser(3, 50);
SELECT pg_temp.mkuser(4, 5000);
DO $$
DECLARE
  u uuid := pg_temp.u(4); poor uuid := pg_temp.u(3); sid uuid := pg_temp.session(pg_temp.u(4)); c uuid; r jsonb;
BEGIN
  c := pg_temp.claim(sid, u, 'checked', 'Refusals', 'A topic');
  r := pg_temp.refused(u, c, false, 100, 'not_allowed', 'audience admin: a non-admin is refused');
  r := pg_temp.refused(u, gen_random_uuid(), true, 100, 'not_found', 'an unknown claim is not_found');
  r := pg_temp.refused(u, pg_temp.claim(sid, u, 'pending', 'P', 'A topic'), true, 100, 'not_recheckable', 'a pending claim is not_recheckable');
  r := pg_temp.refused(u, pg_temp.claim(sid, u, 'needs_context', 'N', 'A topic'), true, 100, 'not_recheckable', 'a needs_context claim is not_recheckable');
  r := pg_temp.refused(u, c, true, 99, 'price_changed', 'a different expected price is price_changed');
  PERFORM pg_temp.assert_true((r ->> 'recheck_credits')::numeric = 100, 'and names the current price 100: ' || r::text);
  r := pg_temp.refused(poor, pg_temp.claim(pg_temp.session(poor, false), poor, 'checked', 'Poor', 'A topic'), true, 100, 'insufficient', 'too few credits is insufficient');
  PERFORM pg_temp.assert_true((r ->> 'needed')::numeric = 100 AND (r ->> 'available')::numeric = 50 - 10,
    'and names what is needed (100) and what is available (50 less the running session''s hold of 10): ' || r::text);
  PERFORM pg_temp.setflag(NULL);
  r := pg_temp.refused(u, c, true, 100, 'off', 'no flag row is off');
  PERFORM pg_temp.setflag('{"enabled":true,"audience":"admin","credits_per_minute":2,"recheck_credits":100}');
  PERFORM pg_temp.rejected($q$SELECT public.factcheck_recheck_begin(NULL, gen_random_uuid(), true, 100)$q$, '22023', 'a missing user raises');
END;
$$;

-- 5. factcheck_report (a claim row variable) still runs ------------------------------------------------------------------------------
SELECT pg_temp.mkuser(5, 5000);
DO $$
DECLARE u uuid := pg_temp.u(5); sid uuid := pg_temp.session(pg_temp.u(5)); c uuid; r jsonb;
BEGIN
  PERFORM pg_temp.setflag('{"enabled":true,"audience":"admin","credits_per_minute":2,"recheck_credits":100,"share_recorded":true,"unlock_credits_per_minute":100}');
  c := pg_temp.claim(sid, u, 'checked', 'Report me', 'A reported topic');
  r := public.factcheck_report(u, c, 'wrong event');
  PERFORM pg_temp.assert_true(r = '{"ok": true}'::jsonb AND EXISTS (SELECT FROM public.factcheck_reports WHERE claim_id = c AND user_id = u),
    'the owner can report a claim that has a topic: ' || r::text);
  PERFORM pg_temp.assert_true(public.factcheck_report(u, c, '') = '{"ok": false, "reason": "already"}'::jsonb, 'a second report is already');
  PERFORM pg_temp.assert_true(public.factcheck_report(u, gen_random_uuid(), '') = '{"ok": false, "reason": "not_found"}'::jsonb, 'an unknown claim is not_found');
  PERFORM pg_temp.assert_true(public.factcheck_recheck_collect() >= 0, 'factcheck_recheck_collect runs');
  PERFORM pg_temp.invariants('at the end');
END;
$$;

ROLLBACK;
