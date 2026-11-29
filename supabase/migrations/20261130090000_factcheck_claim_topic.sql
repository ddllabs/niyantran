-- Live TV fact-check: each claim keeps the topic of the programme it was taken from (open-work F445; spec
-- docs/specs/2026-11-29-fact-check-topic-context.md D5; plan docs/plans/2026-11-29-f445-fact-check-topic-context.md, task T1).
--
-- Before: public.factcheck_claims has no topic. The checker receives one claim sentence, the date and the claimant, so a claim
--   that does not name its event is checked against another event.
-- After:  public.factcheck_claims.topic text (new, nullable, no default): one line saying what this part of the programme is
--   about, written by the Edge Function's extraction step and sent to the checker with the claim.
--
--   * The length rule: NULL, or 1 to 200 characters (char_length, so characters, not bytes), as the named constraint
--     factcheck_claims_topic_length. Existing rows are all NULL and satisfy it; adding a nullable column with no default
--     rewrites nothing.
--   * public.factcheck_recheck_begin(uuid, uuid, boolean, numeric) copies topic from the original claim into the re-check row
--     it inserts, as it copies the claim text. It is the only SQL that inserts a claim, and 20261116110000_factcheck_recheck.sql
--     is its only definition. The statement below is that migration's statement in full, header included (RETURNS jsonb
--     LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC'), with CREATE OR REPLACE and one change: the
--     INSERT INTO public.factcheck_claims names topic in its column list and c.topic in its VALUES. Nothing else in the body
--     changes: no price, no refusal, no hold, no charge, no lock order.
--   * No grant changes. The signature is unchanged, so CREATE OR REPLACE keeps the owner and the grants (service_role only).
--     The table's grants and row-level security cover the new column: a claim's owner can read its topic, as they can read
--     the claim. factcheck_video_view and factcheck_reports_admin list their columns and do not return it.
--   * Functions that hold a claim row variable (public.factcheck_claims%ROWTYPE: factcheck_recheck_charge_locked,
--     factcheck_report and this one) pick up the new column when they next run; they select * and read named fields only.
--
-- The migration refuses (55000) to run over a public.factcheck_recheck_begin whose source is not the one created by
-- 20261116110000_factcheck_recheck.sql (md5 of prosrc 1bd62877a2040fba658814643ddce8ee, read on NTER on 2026-11-29 and
-- produced by the local fixture chain), or whose settings are not exactly SECURITY DEFINER with search_path '' and TimeZone
-- UTC (CREATE OR REPLACE replaces the whole settings list, so a setting added by ALTER FUNCTION ... SET would otherwise be
-- dropped silently), so a hot fix to the body or the settings is never overwritten. It is applied once: applying it again is
-- refused (55000) with a message that it appears to be applied already, because the function then carries this migration's
-- source (md5 d60cc1805c488ea393017c37863d9654), and nothing changes. The self-check at the end raises, and the transaction rolls back, unless the column, the constraint, the
-- function's settings and its new source are all as stated here.
--
-- RELEASE ORDER: apply this migration (by psql, in one transaction, with the history row 20261130090000; never supabase db
-- push), then deploy the factcheck Edge Function that writes and sends the topic. The new function needs the column; the old
-- function ignores it. Not applied to the live database by this change.
--
-- Down (rollback), as the migrating role, after the Edge Function has been rolled back (the old function ignores the column):
--   (a) The function. Run CREATE OR REPLACE FUNCTION public.factcheck_recheck_begin with the exact text of the CREATE FUNCTION
--       public.factcheck_recheck_begin statement in 20261116110000_factcheck_recheck.sql (source md5
--       1bd62877a2040fba658814643ddce8ee; read it back with
--       select md5(prosrc) from pg_proc where oid = 'public.factcheck_recheck_begin(uuid,uuid,boolean,numeric)'::regprocedure).
--       Owner and grants stay. Re-check rows begun after this migration keep the topic they copied.
--   (b) The column is harmless to leave. To drop it, only after (a) and when nothing reads it:
--       alter table public.factcheck_claims drop constraint factcheck_claims_topic_length, drop column topic;
--       (this loses every claim's topic).

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
DECLARE
  v_md5 text;
  v_secdef boolean;
  v_config text[];
BEGIN
  SELECT md5(p.prosrc), p.prosecdef, p.proconfig INTO v_md5, v_secdef, v_config FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.factcheck_recheck_begin(uuid,uuid,boolean,numeric)');
  IF v_md5 = 'd60cc1805c488ea393017c37863d9654' THEN
    RAISE EXCEPTION 'factcheck_claim_topic: public.factcheck_recheck_begin already has this migration''s source (md5 %); the migration appears to be applied already, and nothing was changed',
      v_md5 USING ERRCODE = '55000';
  END IF;
  IF v_md5 IS DISTINCT FROM '1bd62877a2040fba658814643ddce8ee' THEN
    RAISE EXCEPTION 'factcheck_claim_topic: the body of public.factcheck_recheck_begin differs from the version this migration was written against (source md5 %); review it before applying',
      coalesce(v_md5, 'missing') USING ERRCODE = '55000';
  END IF;
  -- CREATE OR REPLACE replaces the whole settings list, so a setting added on the live database (ALTER FUNCTION ... SET) would
  -- be dropped silently: refuse unless the function is SECURITY DEFINER with exactly the two settings it was created with.
  IF v_secdef IS DISTINCT FROM true
     OR v_config IS NULL OR cardinality(v_config) <> 2 OR NOT (v_config @> ARRAY['search_path=""', 'TimeZone=UTC']) THEN
    RAISE EXCEPTION 'factcheck_claim_topic: the settings of public.factcheck_recheck_begin differ from the version this migration was written against (SECURITY DEFINER %, settings %; expected true and {search_path="",TimeZone=UTC}); review them before applying',
      coalesce(v_secdef::text, 'missing'), coalesce(v_config::text, 'none') USING ERRCODE = '55000';
  END IF;
END
$guard$;

ALTER TABLE public.factcheck_claims ADD COLUMN topic text;
ALTER TABLE public.factcheck_claims
  ADD CONSTRAINT factcheck_claims_topic_length CHECK (topic IS NULL OR char_length(topic) BETWEEN 1 AND 200);

CREATE OR REPLACE FUNCTION public.factcheck_recheck_begin(p_user uuid, p_claim uuid, p_is_admin boolean, p_expected_credits numeric)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE
  rf jsonb;
  v_price numeric(14,4);
  c public.factcheck_claims;
  w public.credit_wallets;
  v_held numeric;
  v_available numeric;
  v_n integer;
  v_new uuid := gen_random_uuid();
  v_inflight numeric;
  v_successor uuid;
  v_unit numeric;
  uc record;
BEGIN
  IF p_user IS NULL OR p_claim IS NULL THEN
    RAISE EXCEPTION 'A user and a claim are required' USING ERRCODE = '22023';
  END IF;
  -- Before anything else, and whatever the flag says: the user's re-checks that hold a verdict and were never charged. The
  -- same lock order as a session settle: the wallet, then the claim rows.
  PERFORM private.credit_config();
  PERFORM private.credit_refresh(p_user, now());
  FOR uc IN
    SELECT x.id FROM public.factcheck_claims x JOIN private.factcheck_recheck_state s ON s.claim_id = x.id
    WHERE x.user_id = p_user AND x.status = 'checked' AND x.supersedes IS NOT NULL AND s.credits_charged IS NULL
    ORDER BY x.id
  LOOP
    PERFORM private.factcheck_recheck_charge_locked(p_user, uc.id);
  END LOOP;

  rf := private.factcheck_recheck_flag();
  IF rf IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'off');
  END IF;
  IF rf ->> 'audience' = 'admin' AND NOT coalesce(p_is_admin, false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_allowed');
  END IF;
  v_price := (rf ->> 'price')::numeric;

  SELECT * INTO c FROM public.factcheck_claims WHERE id = p_claim AND user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  -- The newest successful successor, following the chain to its end, so that a paid result stays reachable.
  WITH RECURSIVE chain(id, depth) AS (
    SELECT x.id, 1 FROM public.factcheck_claims x WHERE x.supersedes = c.id AND x.status = 'checked'
    UNION ALL
    SELECT y.id, ch.depth + 1 FROM chain ch JOIN public.factcheck_claims y ON y.supersedes = ch.id AND y.status = 'checked'
    WHERE ch.depth < 100
  )
  SELECT ch.id INTO v_successor FROM chain ch JOIN public.factcheck_claims z ON z.id = ch.id
  ORDER BY ch.depth DESC, z.checked_at DESC NULLS LAST, z.id LIMIT 1;
  IF v_successor IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_recheckable', 'newer_claim_id', v_successor);
  END IF;
  IF NOT (c.status = 'checked' OR (c.status = 'error' AND c.supersedes IS NULL)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_recheckable');
  END IF;
  IF p_expected_credits IS DISTINCT FROM v_price THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'price_changed', 'recheck_credits', v_price);
  END IF;

  -- Available as the research chat and factcheck_start count it: the balance less the holds that are live.
  SELECT * INTO w FROM public.credit_wallets WHERE user_id = p_user;
  SELECT coalesce(sum(private.credit_current_amount(x.credits, x.inr_per_credit)), 0) INTO v_held
  FROM public.credit_holds x WHERE x.user_id = p_user AND x.settled_at IS NULL
    AND x.expires_at > now() AND NOT x.shadow_blocked;
  -- Re-checks begun and not yet settled are owed too: pending, uncharged and younger than 90 seconds, at their own unit.
  SELECT coalesce(sum(private.credit_current_amount(s.price, s.inr_per_credit)), 0) INTO v_inflight
  FROM private.factcheck_recheck_state s JOIN public.factcheck_claims x ON x.id = s.claim_id
  WHERE x.user_id = p_user AND x.status = 'pending' AND s.credits_charged IS NULL AND s.begun_at > now() - interval '90 seconds';
  v_available := w.balance - v_held - v_inflight;
  IF v_available < v_price THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'insufficient', 'needed', v_price, 'available', v_available);
  END IF;

  -- Provider calls that end without a charge are free, so they are capped: 10 failed re-checks of the user in 24 hours, or 3
  -- of the same claim. A failure is a re-check row in error, or one still pending after 90 seconds (its request died).
  IF (SELECT count(*) FROM public.factcheck_claims x JOIN private.factcheck_recheck_state s ON s.claim_id = x.id
      WHERE x.user_id = p_user AND x.supersedes IS NOT NULL AND s.begun_at > now() - interval '24 hours'
        AND (x.status = 'error' OR (x.status = 'pending' AND s.begun_at <= now() - interval '90 seconds'))) >= 10
     OR (SELECT count(*) FROM public.factcheck_claims x JOIN private.factcheck_recheck_state s ON s.claim_id = x.id
      WHERE x.user_id = p_user AND x.supersedes = c.id AND s.begun_at > now() - interval '24 hours'
        AND (x.status = 'error' OR (x.status = 'pending' AND s.begun_at <= now() - interval '90 seconds'))) >= 3 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'too_many_failures');
  END IF;

  SELECT r.n INTO v_n FROM private.factcheck_recheck_rate r
  WHERE r.user_id = p_user AND r.minute = date_trunc('minute', now());
  IF coalesce(v_n, 0) >= 6 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited');
  END IF;
  IF EXISTS (SELECT FROM public.factcheck_claims x JOIN private.factcheck_recheck_state s ON s.claim_id = x.id
             WHERE x.supersedes = c.id AND x.status = 'pending' AND s.begun_at > now() - interval '90 seconds') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'in_progress');
  END IF;

  INSERT INTO public.factcheck_claims (id, session_id, user_id, video_id, video_kind, position_s, spoken_at, quote, claim_en,
    claimant, reported_by, kind, status, supersedes, recheck_credits, topic)
  VALUES (v_new, c.session_id, c.user_id, c.video_id, c.video_kind, c.position_s, c.spoken_at, c.quote, c.claim_en,
    c.claimant, c.reported_by, c.kind, 'pending', c.id, v_price, c.topic);
  SELECT cs.inr_per_credit INTO v_unit FROM public.credit_settings cs WHERE cs.id;
  INSERT INTO private.factcheck_recheck_state (claim_id, price, inr_per_credit, begun_at) VALUES (v_new, v_price, v_unit, now());
  INSERT INTO private.factcheck_recheck_rate (user_id, minute, n) VALUES (p_user, date_trunc('minute', now()), 1)
  ON CONFLICT (user_id, minute) DO UPDATE SET n = private.factcheck_recheck_rate.n + 1;
  DELETE FROM private.factcheck_recheck_rate WHERE user_id = p_user AND minute < now() - interval '1 hour';

  RETURN jsonb_build_object('ok', true, 'claim_id', v_new, 'recheck_credits', v_price);
END;
$$;

-- Self-check: everything above is as stated, or nothing is applied.
DO $selfcheck$
DECLARE
  v_col record;
  v_fn record;
BEGIN
  SELECT a.atttypid = 'text'::regtype AS is_text, NOT a.attnotnull AS nullable, a.atthasdef AS has_default INTO v_col
  FROM pg_attribute a
  WHERE a.attrelid = 'public.factcheck_claims'::regclass AND a.attname = 'topic' AND NOT a.attisdropped;
  IF NOT FOUND OR NOT v_col.is_text OR NOT v_col.nullable OR v_col.has_default THEN
    RAISE EXCEPTION 'factcheck_claim_topic: self-check failed: public.factcheck_claims.topic is not a nullable text column without a default';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint k
                 WHERE k.conrelid = 'public.factcheck_claims'::regclass AND k.conname = 'factcheck_claims_topic_length'
                   AND k.contype = 'c' AND k.convalidated
                   AND pg_get_constraintdef(k.oid) = 'CHECK (((topic IS NULL) OR ((char_length(topic) >= 1) AND (char_length(topic) <= 200))))') THEN
    RAISE EXCEPTION 'factcheck_claim_topic: self-check failed: the constraint factcheck_claims_topic_length is missing or differs';
  END IF;
  SELECT p.prosecdef, p.proconfig, md5(p.prosrc) AS src INTO v_fn
  FROM pg_proc p WHERE p.oid = to_regprocedure('public.factcheck_recheck_begin(uuid,uuid,boolean,numeric)');
  IF NOT FOUND OR NOT v_fn.prosecdef
     OR v_fn.proconfig IS NULL OR NOT (v_fn.proconfig @> ARRAY['search_path=""', 'TimeZone=UTC'])
     OR cardinality(v_fn.proconfig) <> 2
     OR v_fn.src IS DISTINCT FROM 'd60cc1805c488ea393017c37863d9654' THEN
    RAISE EXCEPTION 'factcheck_claim_topic: self-check failed: public.factcheck_recheck_begin is not SECURITY DEFINER with search_path '''' and TimeZone UTC, or its source md5 is % (expected d60cc1805c488ea393017c37863d9654)',
      coalesce(v_fn.src, 'missing');
  END IF;
END
$selfcheck$;

COMMIT;
