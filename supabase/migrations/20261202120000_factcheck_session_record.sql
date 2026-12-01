-- F496: every fact-check session records the client platform and exactly why it ended, and one administrator read
-- summarises sessions per platform, capture route and end (docs/specs/2026-11-15-live-tv-fact-check.md, "Session record
-- (F496)"). Fact-check went public on phones on 2026-12-01; nobody can see how sessions end per platform, because the session
-- row stores neither the platform nor a precise end reason (the browser's end_reason is only logged by the Edge function).
--
-- Before: public.factcheck_sessions has capture_route (F493) but no platform and no end reason. private.factcheck_settle_locked
--   (uuid, uuid) settles a session for every caller: public.factcheck_settle (the Edge function's stop, and its
--   capture_unrecorded path), the abandoned-session settles inside public.factcheck_start, and public.factcheck_settle_expired
--   (the 5-minute sweep).
-- After:
--   * public.factcheck_sessions.client_platform text, nullable, no default, CHECK factcheck_sessions_client_platform_check
--     (client_platform IN ('ios', 'android', 'desktop')). NULL: every existing row and every session started by the deployed
--     Edge function before this release.
--   * public.factcheck_sessions.end_detail text, nullable, no default, CHECK factcheck_sessions_end_detail_check (end_detail IN
--     ('user', 'time_up', 'no_speech', 'no_sound', 'silence', 'interrupted', 'stream_reloaded', 'credits', 'page_closed',
--     'error', 'sweep', 'unrecorded')) and CHECK factcheck_sessions_end_detail_settled (end_detail IS NULL OR status =
--     'settled'): only a settled session has one.
--   * public.factcheck_set_platform(p_session_id uuid, p_user_id uuid, p_platform text) RETURNS jsonb, new, the sibling of
--     factcheck_set_capture with the same rules: sets client_platform once, on the caller's own active session whose platform
--     is still NULL, and answers {ok:true, client_platform}. Raises otherwise and changes nothing: 22023 for a NULL argument or
--     a value other than the three; P0002 when no session has that id AND that user; 55000 when the session has ended or its
--     platform is already set (even to the same value). A sibling, not an overload of factcheck_set_capture: the Edge function
--     calls it on its own and ignores its failure, so the capture route's call, answer and failure handling stay exactly as
--     they are, and a start that sends no capture route still records its platform.
--   * private.factcheck_settle_locked(p_user uuid, p_session uuid, p_end_detail text) RETURNS jsonb, new: the body of the
--     two-argument function (20261116090000) with one change: the UPDATE that settles the session also writes end_detail
--     (p_end_detail when it is one of the twelve values, else NULL). A session that is already settled is answered as before
--     ('repeated') and nothing is written, so end_detail is written once, when the session is settled, and never changed.
--   * private.factcheck_settle_locked(p_user uuid, p_session uuid), same signature, owner and grants: now only calls the
--     three-argument function with 'sweep'. Its callers are factcheck_settle_expired (the sweep) and factcheck_start (which
--     settles the caller's own run-out or quiet sessions before starting another), both settling an abandoned session, so
--     neither of those functions changes.
--   * public.factcheck_settle(p_user uuid, p_session uuid), same signature and grants: calls the three-argument function with
--     NULL, so a stop by the deployed Edge function (which sends no end_detail) is stored as unknown, not as 'sweep'. Its
--     answer is unchanged.
--   * public.factcheck_stop(p_user uuid, p_session uuid, p_end_detail text) RETURNS jsonb, new: factcheck_settle with an end
--     detail. p_end_detail is one of the ten browser values or 'unrecorded' (the Edge function's capture_unrecorded path);
--     any other value, NULL and 'sweep' included, is stored as NULL, never an error: an end must always succeed. A distinct
--     name, not a third overload of factcheck_settle, so no PostgREST call can be ambiguous between the two.
--   * public.admin_factcheck_sessions(p_period text) RETURNS jsonb, new:
--     { period, from, to, totals: { sessions, minutes, claims, users },
--       groups: [ { platform, route, end, sessions, minutes, claims, no_claims } ],
--       recent: [ { started_at, ended_at, seconds, channel_id, video_kind, route, platform, end, status, minutes_used,
--                   claims } ] }.
--     Sessions: started_at in [from, to], from = public.admin_insights_period_start(p_period, now()) (the Insights rule:
--     'today', '7d' or '30d' from India midnight; anything else, NULL included, raises 22023), to = now(). platform is
--     client_platform or 'unknown'; route is capture_route or 'unknown'; end is end_detail or 'unknown' (the table stores no
--     other end reason: the browser's end_reason is only logged); a running session's end is 'unknown' and its status
--     'active'. minutes: the sum of minutes_used (NULL, for a running session, counts 0). claims: the session's original claim
--     rows (supersedes IS NULL; a re-check is the same claim again), whatever their kind or status. users: distinct users, a
--     count only. no_claims: sessions with zero claims. groups: by (platform, route, end), ordered by sessions desc, then
--     platform, route, end; at most 60. recent: newest first (started_at desc, then id desc), at most 50; seconds is ended_at
--     - started_at rounded to whole seconds, NULL while running; minutes_used is NULL while running. No user id, email or
--     video id appears anywhere in the answer (channel ids do).
--   * The four public functions and the new private one: SECURITY DEFINER, search_path '' and TimeZone UTC; EXECUTE for
--     service_role only (the admin read: the API calls it with the secret key after its own administrator check, as for the
--     Insights reads). No policy or grant on the table changes: authenticated keeps SELECT and DELETE (own rows), service_role
--     SELECT; no API role may INSERT or UPDATE either column (the self-check refuses the migration otherwise), so the two
--     columns are written only by the functions above. The browser reads them through its existing table-level SELECT.
--
-- Order in the Edge function. Start: factcheck_start, then factcheck_set_platform (a failure is logged and the start goes on),
--   then factcheck_set_capture as before, then the sharing step. Stop: factcheck_stop when the request carries a known
--   end_detail, else factcheck_settle exactly as before. capture_unrecorded: factcheck_stop with 'unrecorded'.
--
-- Locks and cost: two ADD COLUMNs of a nullable column without a default (catalog changes, no rewrite) and three ADD
--   CONSTRAINT CHECKs (one scan of the table each) take ACCESS EXCLUSIVE on public.factcheck_sessions until COMMIT: a few
--   milliseconds at about 120 rows. lock_timeout 2s: the migration fails rather than queue behind a long transaction; starts,
--   touches and settles wait for those milliseconds. The function replacements lock only their own catalog rows.
-- The admin read: sessions are filtered on started_at, which no index leads (factcheck_sessions_user_time leads with
--   user_id), so every read scans public.factcheck_sessions once; acceptable at about 120 rows (one row per started session),
--   and worth an index on started_at only at tens of thousands. Each session's claims are counted through
--   factcheck_claims_session_time (session_id, spoken_at).
--
-- Drift guard: refuses (55000) unless
--   private.factcheck_settle_locked(uuid,uuid) is 20261116090000's (md5 8d99ee1d876d2b99dbd4c83ef520f898) or this
--     migration's own (md5 a66d2973540cb022a1597a2697adbef7),
--   public.factcheck_settle(uuid,uuid) is 20261116090000's (md5 c51a73e874628c87e7d0d2532758b759) or this migration's own
--     (md5 446d7cc273549c98592814eaa3d5da0e),
--   private.factcheck_settle_locked(uuid,uuid,text) is missing or this migration's own (md5 d695971be782216186aafe29ee9082d9),
--   public.factcheck_stop(uuid,uuid,text) is missing or this migration's own (md5 78bf09fcd84b1f85e4c52526ad79c7b4),
--   public.factcheck_set_platform(uuid,uuid,text) is missing or this migration's own (md5 96700ccd6d8f849e2b328a2735da714d),
--   public.admin_factcheck_sessions(text) is missing or this migration's own (md5 e5c50ca201bcb5cca8505ab0d8353168),
--   each existing one is SECURITY DEFINER with exactly the settings search_path '' and TimeZone UTC (CREATE OR REPLACE replaces
--   the settings list, so a setting added on the live database would be dropped silently), and
--   public.admin_insights_period_start(text,timestamptz) exists (20261201150000).
--   Applying it twice is a no-op. md5 values were computed on the local test database (supabase/tests/run.sh
--   factcheck_session_record).
-- Self-check: raises, and the transaction rolls back, unless the columns, the three CHECKs, the six sources, their settings,
--   volatility and grants, the closed column writes and the owners' access to the tables they read and write are as stated,
--   and the admin read runs once.
--
-- RELEASE (migration first): apply at low traffic. If the batch stops on the lock timeout (55P03), nothing is left behind (one
--   transaction, rolled back): simply run the same batch again. Apply on the live database first, as ONE batch, with the
--   supabase_migrations.schema_migrations row 20261202120000 inserted inside the same transaction (before COMMIT), by a role
--   that is not a superuser (the role that owns the fact-check functions now; check owners before and after with
--     select p.oid::regprocedure, p.proowner::regrole from pg_proc p where p.pronamespace in ('public'::regnamespace,
--     'private'::regnamespace) and p.proname in ('factcheck_settle_locked', 'factcheck_settle', 'factcheck_stop',
--     'factcheck_set_platform', 'admin_factcheck_sessions');).
--   Then deploy the factcheck Edge function; then merge (the browser and the admin page). Never supabase db push. The file ends
--   with notify pgrst so PostgREST sees the new functions at once.
--   Between the apply and the deploy the deployed function keeps working unchanged: its calls (factcheck_start,
--   factcheck_set_capture, factcheck_mark_shareable, factcheck_touch, factcheck_settle) keep their signatures and answers; its
--   sessions are stored with client_platform NULL and its stops with end_detail NULL; sweeps write 'sweep'. The new Edge
--   function must NOT be deployed first: its stop with an end_detail would call factcheck_stop, which would not exist yet, and
--   fail with a 500 (the session would then be settled by the sweep).
--
-- Down (rollback), as the migrating role. First redeploy the previous factcheck Edge function (the new one calls
--   factcheck_stop and factcheck_set_platform). Then:
--   begin;
--   set local lock_timeout = '2s';
--   -- (a) run the CREATE FUNCTION private.factcheck_settle_locked and CREATE FUNCTION public.factcheck_settle statements of
--   --     20261116090000_factcheck.sql exactly, each as CREATE OR REPLACE FUNCTION (source md5 8d99ee1d876d2b99dbd4c83ef520f898
--   --     and c51a73e874628c87e7d0d2532758b759); their grants survive the replace.
--   drop function public.admin_factcheck_sessions(text);
--   drop function public.factcheck_stop(uuid, uuid, text);
--   drop function public.factcheck_set_platform(uuid, uuid, text);
--   drop function private.factcheck_settle_locked(uuid, uuid, text);
--   alter table public.factcheck_sessions drop constraint factcheck_sessions_end_detail_settled,
--     drop constraint factcheck_sessions_end_detail_check, drop constraint factcheck_sessions_client_platform_check,
--     drop column end_detail, drop column client_platform;
--   notify pgrst, 'reload schema';
--   commit;
--   Step (a) must come before the drops: the two-argument functions call the three-argument one until they are restored.
--   Dropping the columns loses the recorded platforms and end details.

BEGIN;
SET LOCAL lock_timeout = '2s';

-- drift guard begin
DO $guard$
DECLARE
  r record;
BEGIN
  IF to_regprocedure('public.admin_insights_period_start(text,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'factcheck_session_record: public.admin_insights_period_start(text, timestamptz) is missing; apply 20261201150000 first'
      USING ERRCODE = '55000';
  END IF;
  FOR r IN
    SELECT * FROM (VALUES
      ('private.factcheck_settle_locked(uuid,uuid)', '8d99ee1d876d2b99dbd4c83ef520f898', 'a66d2973540cb022a1597a2697adbef7', false),
      ('public.factcheck_settle(uuid,uuid)', 'c51a73e874628c87e7d0d2532758b759', '446d7cc273549c98592814eaa3d5da0e', false),
      ('private.factcheck_settle_locked(uuid,uuid,text)', NULL, 'd695971be782216186aafe29ee9082d9', true),
      ('public.factcheck_stop(uuid,uuid,text)', NULL, '78bf09fcd84b1f85e4c52526ad79c7b4', true),
      ('public.factcheck_set_platform(uuid,uuid,text)', NULL, '96700ccd6d8f849e2b328a2735da714d', true),
      ('public.admin_factcheck_sessions(text)', NULL, 'e5c50ca201bcb5cca8505ab0d8353168', true)
    ) AS t(sig, old_md5, new_md5, may_be_missing)
  LOOP
    DECLARE
      v_md5 text;
      v_secdef boolean;
      v_config text[];
    BEGIN
      SELECT md5(p.prosrc), p.prosecdef, p.proconfig INTO v_md5, v_secdef, v_config FROM pg_proc p
      WHERE p.oid = to_regprocedure(r.sig);
      IF v_md5 IS NULL AND r.may_be_missing THEN
        CONTINUE;
      END IF;
      IF v_md5 IS NULL OR (v_md5 IS DISTINCT FROM r.old_md5 AND v_md5 IS DISTINCT FROM r.new_md5) THEN
        RAISE EXCEPTION 'factcheck_session_record: the body of % differs from the version this migration was written against (source md5 %); review it before applying',
          r.sig, coalesce(v_md5, 'missing') USING ERRCODE = '55000';
      END IF;
      IF v_secdef IS DISTINCT FROM true
         OR v_config IS NULL OR cardinality(v_config) <> 2 OR NOT (v_config @> ARRAY['search_path=""', 'TimeZone=UTC']) THEN
        RAISE EXCEPTION 'factcheck_session_record: the settings of % differ from the version this migration was written against (SECURITY DEFINER %, settings %; expected true and {search_path="",TimeZone=UTC}); review them before applying',
          r.sig, coalesce(v_secdef::text, 'missing'), coalesce(v_config::text, 'none') USING ERRCODE = '55000';
      END IF;
    END;
  END LOOP;
END
$guard$;
-- drift guard end

-- F496: the two columns and their CHECKs. Re-runnable: each is added only when absent.
ALTER TABLE public.factcheck_sessions ADD COLUMN IF NOT EXISTS client_platform text;
ALTER TABLE public.factcheck_sessions ADD COLUMN IF NOT EXISTS end_detail text;

DO $constraints$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.factcheck_sessions'::regclass
                   AND conname = 'factcheck_sessions_client_platform_check') THEN
    ALTER TABLE public.factcheck_sessions ADD CONSTRAINT factcheck_sessions_client_platform_check
      CHECK (client_platform IN ('ios', 'android', 'desktop'));
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.factcheck_sessions'::regclass
                   AND conname = 'factcheck_sessions_end_detail_check') THEN
    ALTER TABLE public.factcheck_sessions ADD CONSTRAINT factcheck_sessions_end_detail_check
      CHECK (end_detail IN ('user', 'time_up', 'no_speech', 'no_sound', 'silence', 'interrupted', 'stream_reloaded', 'credits',
                            'page_closed', 'error', 'sweep', 'unrecorded'));
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.factcheck_sessions'::regclass
                   AND conname = 'factcheck_sessions_end_detail_settled') THEN
    ALTER TABLE public.factcheck_sessions ADD CONSTRAINT factcheck_sessions_end_detail_settled
      CHECK (end_detail IS NULL OR status = 'settled');
  END IF;
END
$constraints$;

-- F496: settles one session and records why it ended. The caller holds the wallet lock (private.credit_refresh). The body of
-- 20261116090000's two-argument function, plus end_detail in the settling UPDATE.
CREATE OR REPLACE FUNCTION private.factcheck_settle_locked(p_user uuid, p_session uuid, p_end_detail text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE
  s public.credit_settings := private.credit_config();
  f public.factcheck_sessions;
  h public.credit_holds;
  v_key text;
  v_has_hold boolean;
  v_end timestamptz;
  v_min integer;
  v_amount numeric(14,4);
  v_ledger uuid;
  v_balance numeric;
  -- F496: a value outside the table CHECK is stored as NULL, so a settle never fails on its end detail.
  v_detail text := CASE WHEN p_end_detail IN ('user', 'time_up', 'no_speech', 'no_sound', 'silence', 'interrupted',
                                              'stream_reloaded', 'credits', 'page_closed', 'error', 'sweep', 'unrecorded')
                        THEN p_end_detail END;
BEGIN
  SELECT * INTO f FROM public.factcheck_sessions WHERE id = p_session AND user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  -- F496: a settled session keeps the end detail it was settled with; nothing is written here.
  IF f.status = 'settled' THEN
    SELECT w.balance INTO v_balance FROM public.credit_wallets w WHERE w.user_id = p_user;
    RETURN jsonb_build_object('ok', true, 'repeated', true, 'minutes_used', f.minutes_used,
                              'credits_charged', f.credits_charged, 'balance', v_balance);
  END IF;

  v_end := least(now(), f.last_activity_at + interval '15 seconds');
  v_min := private.factcheck_charge_minutes(f.started_at, f.last_activity_at, f.minutes_bought, now());

  SELECT k.turn_key INTO v_key FROM private.factcheck_hold_keys k WHERE k.session_id = f.id;
  IF v_key IS NULL THEN
    -- The private key row is gone (it is never written elsewhere): the session is still charged and settled, under a
    -- fresh key, so it cannot stay active. Its hold, which is only found by that key, expires by itself.
    v_key := 'fc:' || gen_random_uuid();
  END IF;
  SELECT * INTO h FROM public.credit_holds x WHERE x.user_id = p_user AND x.turn_key = v_key FOR UPDATE;
  v_has_hold := FOUND;

  v_amount := round(v_min * f.credits_per_minute, 4);
  IF v_has_hold THEN
    -- The price was set in the unit the hold was made in; the ledger is in the current one. After a unit conversion
    -- credits_charged is therefore in the current unit and need not equal minutes_used * credits_per_minute.
    v_amount := private.credit_current_amount(v_amount, h.inr_per_credit);
  END IF;

  v_ledger := private.credit_entry(p_user, 'charge', -v_amount, NULL, v_key, NULL,
                                   s.usd_to_inr, s.inr_per_credit, NULL, 'live tv fact-check');
  PERFORM private.credit_draw(p_user, v_amount, v_ledger, 'charge', now());

  IF v_has_hold THEN
    UPDATE public.credit_holds SET settled_at = coalesce(settled_at, now()), swept_at = coalesce(swept_at, now())
    WHERE user_id = p_user AND turn_key = v_key;
  END IF;
  UPDATE public.factcheck_sessions
  SET status = 'settled', minutes_used = v_min, credits_charged = v_amount, ended_at = v_end, end_detail = v_detail
  WHERE id = f.id;

  SELECT w.balance INTO v_balance FROM public.credit_wallets w WHERE w.user_id = p_user;
  RETURN jsonb_build_object('ok', true, 'repeated', false, 'minutes_used', v_min, 'credits_charged', v_amount,
                            'balance', v_balance);
END;
$$;

-- F496: the abandoned-session settle (factcheck_settle_expired, and factcheck_start for the caller's own run-out or quiet
-- sessions). Only its callers' meaning is recorded: 'sweep'.
CREATE OR REPLACE FUNCTION private.factcheck_settle_locked(p_user uuid, p_session uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
BEGIN
  RETURN private.factcheck_settle_locked(p_user, p_session, 'sweep');
END;
$$;

-- F496: the stop of a caller that sends no end detail (the Edge function before this release): stored as unknown (NULL).
CREATE OR REPLACE FUNCTION public.factcheck_settle(p_user uuid, p_session uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
BEGIN
  IF p_user IS NULL OR p_session IS NULL THEN
    RAISE EXCEPTION 'A user and a session are required' USING ERRCODE = '22023';
  END IF;
  PERFORM private.credit_config();
  PERFORM private.credit_refresh(p_user, now());
  RETURN private.factcheck_settle_locked(p_user, p_session, NULL);
END;
$$;

-- F496: a stop with an end detail. Any value but the ten browser ones and 'unrecorded' is stored as NULL, never an error.
CREATE OR REPLACE FUNCTION public.factcheck_stop(p_user uuid, p_session uuid, p_end_detail text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
BEGIN
  IF p_user IS NULL OR p_session IS NULL THEN
    RAISE EXCEPTION 'A user and a session are required' USING ERRCODE = '22023';
  END IF;
  PERFORM private.credit_config();
  PERFORM private.credit_refresh(p_user, now());
  -- F496: 'sweep' is the server's own; a stop request never claims it.
  RETURN private.factcheck_settle_locked(p_user, p_session,
    CASE WHEN p_end_detail IN ('user', 'time_up', 'no_speech', 'no_sound', 'silence', 'interrupted', 'stream_reloaded',
                               'credits', 'page_closed', 'error', 'unrecorded')
         THEN p_end_detail END);
END;
$$;

-- F496: sets the platform once, on the caller's own active session. Raises on anything else; see the header.
CREATE OR REPLACE FUNCTION public.factcheck_set_platform(p_session_id uuid, p_user_id uuid, p_platform text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE s public.factcheck_sessions;
BEGIN
  IF p_session_id IS NULL OR p_user_id IS NULL OR p_platform IS NULL OR p_platform NOT IN ('ios', 'android', 'desktop') THEN
    RAISE EXCEPTION 'A session, a user and a platform of ios, android or desktop are required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO s FROM public.factcheck_sessions WHERE id = p_session_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session not found' USING ERRCODE = 'P0002';
  END IF;
  IF s.status <> 'active' THEN
    RAISE EXCEPTION 'The session has ended' USING ERRCODE = '55000';
  END IF;
  -- F496: set once; never changed afterwards, not even to the same value.
  IF s.client_platform IS NOT NULL THEN
    RAISE EXCEPTION 'The platform is already set' USING ERRCODE = '55000';
  END IF;
  UPDATE public.factcheck_sessions SET client_platform = p_platform WHERE id = s.id;
  RETURN jsonb_build_object('ok', true, 'client_platform', p_platform);
END;
$$;

-- F496: how sessions end, per platform and route. No user id, email or video id in the answer; see the header.
CREATE OR REPLACE FUNCTION public.admin_factcheck_sessions(p_period text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE
  v_now timestamptz := now();
  v_from timestamptz := public.admin_insights_period_start(p_period, now());
  v_result jsonb;
BEGIN
  WITH s AS (
    SELECT x.id, x.user_id, x.started_at, x.ended_at, x.channel_id, x.video_kind, x.status, x.minutes_used,
           coalesce(x.client_platform, 'unknown') AS platform,
           coalesce(x.capture_route, 'unknown') AS route,
           coalesce(x.end_detail, 'unknown') AS end_of,
           -- F496: original claims only; a re-check row is the same claim checked again.
           (SELECT count(*) FROM public.factcheck_claims c WHERE c.session_id = x.id AND c.supersedes IS NULL) AS claims
    FROM public.factcheck_sessions x
    WHERE x.started_at >= v_from AND x.started_at <= v_now
  ), g AS (
    SELECT s.platform, s.route, s.end_of, count(*) AS sessions, coalesce(sum(s.minutes_used), 0)::bigint AS minutes,
           coalesce(sum(s.claims), 0)::bigint AS claims, count(*) FILTER (WHERE s.claims = 0) AS no_claims
    FROM s
    GROUP BY s.platform, s.route, s.end_of
    ORDER BY count(*) DESC, s.platform, s.route, s.end_of
    LIMIT 60
  ), r AS (
    SELECT s.* FROM s ORDER BY s.started_at DESC, s.id DESC LIMIT 50
  )
  SELECT jsonb_build_object(
    'period', p_period,
    'from', v_from,
    'to', v_now,
    'totals', (SELECT jsonb_build_object('sessions', count(*), 'minutes', coalesce(sum(s.minutes_used), 0)::bigint,
                                         'claims', coalesce(sum(s.claims), 0)::bigint, 'users', count(DISTINCT s.user_id))
               FROM s),
    'groups', coalesce((SELECT jsonb_agg(jsonb_build_object('platform', g.platform, 'route', g.route, 'end', g.end_of,
                                                            'sessions', g.sessions, 'minutes', g.minutes, 'claims', g.claims,
                                                            'no_claims', g.no_claims)
                                         ORDER BY g.sessions DESC, g.platform, g.route, g.end_of) FROM g), '[]'::jsonb),
    'recent', coalesce((SELECT jsonb_agg(jsonb_build_object(
                                 'started_at', r.started_at,
                                 'ended_at', r.ended_at,
                                 'seconds', round(extract(epoch FROM r.ended_at - r.started_at))::integer,
                                 'channel_id', r.channel_id,
                                 'video_kind', r.video_kind,
                                 'route', r.route,
                                 'platform', r.platform,
                                 'end', r.end_of,
                                 'status', r.status,
                                 'minutes_used', r.minutes_used,
                                 'claims', r.claims)
                               ORDER BY r.started_at DESC, r.id DESC) FROM r), '[]'::jsonb))
  INTO v_result;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION private.factcheck_settle_locked(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.factcheck_settle_locked(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.factcheck_settle(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.factcheck_settle(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.factcheck_stop(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.factcheck_stop(uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.factcheck_set_platform(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.factcheck_set_platform(uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.admin_factcheck_sessions(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_factcheck_sessions(text) TO service_role;

-- self-check begin
DO $check$
DECLARE
  r record;
  v_table regclass;
  v_role text;
  v_col text;
BEGIN
  FOREACH v_col IN ARRAY ARRAY['client_platform', 'end_detail'] LOOP
    IF NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = 'public.factcheck_sessions'::regclass AND a.attname = v_col
                     AND a.atttypid = 'text'::regtype AND NOT a.attnotnull AND NOT a.atthasdef AND NOT a.attisdropped) THEN
      RAISE EXCEPTION 'factcheck_session_record: self-check failed: % is not a nullable text column without a default', v_col;
    END IF;
  END LOOP;
  FOR r IN
    SELECT * FROM (VALUES
      ('factcheck_sessions_client_platform_check',
       'CHECK ((client_platform = ANY (ARRAY[''ios''::text, ''android''::text, ''desktop''::text])))'),
      ('factcheck_sessions_end_detail_check',
       'CHECK ((end_detail = ANY (ARRAY[''user''::text, ''time_up''::text, ''no_speech''::text, ''no_sound''::text, ''silence''::text, ''interrupted''::text, ''stream_reloaded''::text, ''credits''::text, ''page_closed''::text, ''error''::text, ''sweep''::text, ''unrecorded''::text])))'),
      ('factcheck_sessions_end_detail_settled',
       'CHECK (((end_detail IS NULL) OR (status = ''settled''::text)))')
    ) AS t(name, def)
  LOOP
    IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conrelid = 'public.factcheck_sessions'::regclass
          AND c.conname = r.name AND c.convalidated) IS DISTINCT FROM r.def THEN
      RAISE EXCEPTION 'factcheck_session_record: self-check failed: % is not the stated, validated CHECK', r.name;
    END IF;
  END LOOP;

  FOR r IN
    SELECT * FROM (VALUES
      ('private.factcheck_settle_locked(uuid,uuid,text)'::regprocedure, 'd695971be782216186aafe29ee9082d9', 'v', NULL),
      ('private.factcheck_settle_locked(uuid,uuid)'::regprocedure, 'a66d2973540cb022a1597a2697adbef7', 'v', NULL),
      ('public.factcheck_settle(uuid,uuid)'::regprocedure, '446d7cc273549c98592814eaa3d5da0e', 'v', 'service_role'),
      ('public.factcheck_stop(uuid,uuid,text)'::regprocedure, '78bf09fcd84b1f85e4c52526ad79c7b4', 'v', 'service_role'),
      ('public.factcheck_set_platform(uuid,uuid,text)'::regprocedure, '96700ccd6d8f849e2b328a2735da714d', 'v', 'service_role'),
      ('public.admin_factcheck_sessions(text)'::regprocedure, 'e5c50ca201bcb5cca8505ab0d8353168', 's', 'service_role')
    ) AS t(fn, md5, volatility, grantee)
  LOOP
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = r.fn) IS DISTINCT FROM r.md5 THEN
      RAISE EXCEPTION 'factcheck_session_record: self-check failed: the source of % is not the one stated in the header', r.fn;
    END IF;
    IF NOT (SELECT prosecdef AND provolatile = r.volatility AND prorettype = 'jsonb'::regtype AND cardinality(proconfig) = 2
              AND proconfig @> ARRAY['search_path=""', 'TimeZone=UTC'] FROM pg_proc WHERE oid = r.fn) THEN
      RAISE EXCEPTION 'factcheck_session_record: self-check failed: % is not SECURITY DEFINER returning jsonb with search_path '''' and TimeZone UTC', r.fn;
    END IF;
    -- F496: the public functions for service_role only; the private ones for no API role.
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(v_role, r.fn, 'EXECUTE') <> coalesce(v_role = r.grantee, false) THEN
        RAISE EXCEPTION 'factcheck_session_record: self-check failed: EXECUTE on % is not % only (%)', r.fn, coalesce(r.grantee, 'no API role'), v_role;
      END IF;
    END LOOP;
    IF EXISTS (SELECT FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = r.fn AND a.grantee = 0) THEN
      RAISE EXCEPTION 'factcheck_session_record: self-check failed: PUBLIC may execute %', r.fn;
    END IF;
    -- The functions run as their owner, and these tables have row level security without a policy for it, so the owner must
    -- own each table (directly or through membership in the owning role) or have BYPASSRLS; otherwise the functions would
    -- find no rows and raise nothing.
    FOREACH v_table IN ARRAY ARRAY['public.factcheck_sessions'::regclass, 'public.factcheck_claims'::regclass,
                                   'public.credit_holds'::regclass, 'public.credit_wallets'::regclass,
                                   'private.factcheck_hold_keys'::regclass] LOOP
      IF NOT (SELECT pg_has_role(p.proowner, c.relowner, 'USAGE') OR ro.rolbypassrls
              FROM pg_proc p, pg_class c, pg_roles ro
              WHERE p.oid = r.fn AND c.oid = v_table AND ro.oid = p.proowner) THEN
        RAISE EXCEPTION 'factcheck_session_record: self-check failed: the owner of % neither owns % nor has BYPASSRLS', r.fn, v_table;
      END IF;
    END LOOP;
  END LOOP;

  -- F496: no API role may write either column (or insert a session) directly: only the functions above write them.
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    FOREACH v_col IN ARRAY ARRAY['client_platform', 'end_detail'] LOOP
      IF has_column_privilege(v_role, 'public.factcheck_sessions', v_col, 'UPDATE')
         OR has_column_privilege(v_role, 'public.factcheck_sessions', v_col, 'INSERT') THEN
        RAISE EXCEPTION 'factcheck_session_record: self-check failed: % may write % directly', v_role, v_col;
      END IF;
    END LOOP;
  END LOOP;

  PERFORM public.admin_factcheck_sessions('30d');
END
$check$;
-- self-check end

NOTIFY pgrst, 'reload schema';

COMMIT;
