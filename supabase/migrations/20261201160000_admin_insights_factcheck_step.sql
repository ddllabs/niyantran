-- F489: the admin Insights funnel gains a step, "started a fact-check" (docs/specs/2026-12-01-admin-insights.md, sections 2
-- and 4). Replaces public.admin_insights_funnel(text) as 20261201150000_admin_insights.sql left it. No table, column, index,
-- policy or other function changes.
--
-- Before: each row is { source, campaign, sessions, signups, asked, paid } and totals is { sessions, signups, asked, paid }.
-- After:  each row is { source, campaign, sessions, signups, asked, factchecked, paid } and totals is
--   { sessions, signups, asked, factchecked, paid }. factchecked: of the period's sign-ups in the group, the accounts with at
--   least one public.factcheck_sessions row (user_id = the account) whose started_at is at or before now(). factcheck_start
--   inserts the row when a session starts, so a row is a started session; both statuses ('active' and 'settled') count, and a
--   session counts whatever became of it afterwards. An account counts once however many sessions it has. Like asked and
--   paid, it is not nested under asked. One limit of the schema: the factcheck_sessions policy lets a user delete their own
--   settled live sessions, and deleting the account cascades; a session deleted that way no longer counts.
--   The statement below is 20261201150000's CREATE OR REPLACE FUNCTION public.admin_insights_funnel in full, with only those
--   three changes (the factchecked count, its key in each row and its key in totals) and one comment. Row inclusion (every
--   group with a count), the order of rows, the limit of 50, truncated and the period rule are unchanged. The signature is
--   unchanged, so the owner stays; the REVOKE and GRANT are repeated so a fresh build ends with the same grants: EXECUTE for
--   service_role only.
--
-- Cost: the new lookup is one EXISTS per sign-up of the period (at most 30 days of sign-ups), through
--   factcheck_sessions_user_time (user_id, started_at DESC) from 20261116090000_factcheck.sql: equality on user_id, a range on
--   started_at. No new index is needed.
--
-- Drift guard: the migration refuses (55000) unless the function's current source (md5 of prosrc) is the one
--   20261201150000 left (f873a262db5d68c017adc367e9d6ccb4) or this migration's own (a934898cbdb2c66b33867df363a41fca, so a
--   re-run changes nothing), and unless it is SECURITY DEFINER with exactly the settings search_path '' and TimeZone UTC
--   (CREATE OR REPLACE replaces the whole settings list, so a setting added on the live database would be dropped silently).
--   The self-check at the end raises, and the transaction rolls back, unless the new source, settings and grants are as
--   stated, the function's owner owns (or is a member of the owner of) each table it reads, or has BYPASSRLS, and one call
--   succeeds.
--
-- RELEASE: apply on the live database first, then merge; never supabase db push. Send this file as ONE batch, with the
--   supabase_migrations.schema_migrations row 20261201160000 inserted inside the same transaction (before COMMIT), so the
--   function and its history row land or fail together. Applied by a role that is not a superuser. While the API answers
--   the old shape the admin page shows a dash in the new column, so either release order leaves the page working.
-- Down (rollback), as the migrating role: run the CREATE OR REPLACE FUNCTION public.admin_insights_funnel statement of
--   20261201150000_admin_insights.sql exactly as written (its source md5 is f873a262db5d68c017adc367e9d6ccb4; read it back with
--   select md5(prosrc) from pg_proc where oid = 'public.admin_insights_funnel(text)'::regprocedure). Owner and grants stay.
--   The page needs no rollback: without factchecked it shows a dash.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- drift guard begin
DO $guard$
DECLARE
  v_md5 text;
  v_secdef boolean;
  v_config text[];
BEGIN
  SELECT md5(p.prosrc), p.prosecdef, p.proconfig INTO v_md5, v_secdef, v_config FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.admin_insights_funnel(text)');
  IF v_md5 IS DISTINCT FROM 'f873a262db5d68c017adc367e9d6ccb4' AND v_md5 IS DISTINCT FROM 'a934898cbdb2c66b33867df363a41fca' THEN
    RAISE EXCEPTION 'admin_insights_factcheck_step: the body of public.admin_insights_funnel differs from the version this migration was written against (source md5 %); review it before applying',
      coalesce(v_md5, 'missing') USING ERRCODE = '55000';
  END IF;
  IF v_secdef IS DISTINCT FROM true
     OR v_config IS NULL OR cardinality(v_config) <> 2 OR NOT (v_config @> ARRAY['search_path=""', 'TimeZone=UTC']) THEN
    RAISE EXCEPTION 'admin_insights_factcheck_step: the settings of public.admin_insights_funnel differ from the version this migration was written against (SECURITY DEFINER %, settings %; expected true and {search_path="",TimeZone=UTC}); review them before applying',
      coalesce(v_secdef::text, 'missing'), coalesce(v_config::text, 'none') USING ERRCODE = '55000';
  END IF;
END
$guard$;
-- drift guard end

CREATE OR REPLACE FUNCTION public.admin_insights_funnel(p_period text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE
  v_now timestamptz := now();
  v_from timestamptz := public.admin_insights_period_start(p_period, now());
  v_result jsonb;
BEGIN

  WITH landings AS (
    -- F485: the landings of the period: each session's earliest page view with landing true (by id).
    SELECT l.props FROM public.analytics_events l
    WHERE l.name = 'page_view' AND l.created_at >= v_from AND l.created_at <= v_now
      AND l.session_id IS NOT NULL AND l.props -> 'landing' = 'true'::jsonb
      AND NOT EXISTS (SELECT FROM public.analytics_events x
                      WHERE x.name = 'page_view' AND x.session_id = l.session_id AND x.id < l.id
                        AND x.props -> 'landing' = 'true'::jsonb)
  ), signups AS (
    SELECT up.user_id FROM public.user_profiles up WHERE up.created_at >= v_from AND up.created_at <= v_now
  ), first_event AS MATERIALIZED (
    -- F485: the account's earliest event (by id), through the user_id index.
    SELECT DISTINCT ON (e.user_id) e.user_id, e.session_id
    FROM public.analytics_events e
    WHERE e.user_id IN (SELECT s.user_id FROM signups s)
    ORDER BY e.user_id, e.id
  ), touch AS (
    -- F485: first touch: that session's landing; when it carries first and the first session has a landing, the earlier.
    SELECT s.user_id,
           CASE WHEN l2.id IS NOT NULL AND l2.id < l1.id THEN l2.props ELSE l1.props END AS props
    FROM signups s
    LEFT JOIN first_event fe ON fe.user_id = s.user_id
    LEFT JOIN LATERAL (SELECT x.id, x.props FROM public.analytics_events x
                       WHERE x.name = 'page_view' AND x.session_id = fe.session_id AND x.props -> 'landing' = 'true'::jsonb
                       ORDER BY x.id LIMIT 1) l1 ON true
    LEFT JOIN LATERAL (SELECT x.id, x.props FROM public.analytics_events x
                       WHERE x.name = 'page_view' AND x.session_id = l1.props ->> 'first'
                         AND x.props -> 'landing' = 'true'::jsonb
                       ORDER BY x.id LIMIT 1) l2 ON true
  ), tagged AS (
    -- F485: source and campaign of a landing; one rule for sessions and sign-ups.
    SELECT 'session' AS kind, NULL::uuid AS user_id, l.props FROM landings l
    UNION ALL
    SELECT 'signup', t.user_id, t.props FROM touch t
  ), sourced AS (
    SELECT tg.kind, tg.user_id,
           CASE WHEN tg.props IS NULL THEN '(unknown)'
                ELSE coalesce(
                  nullif(lower(btrim(tg.props -> 'utm' ->> 'source')), ''),
                  CASE tg.props ->> 'click'
                    WHEN 'fbclid' THEN 'meta'
                    WHEN 'gclid' THEN 'google' WHEN 'gbraid' THEN 'google' WHEN 'wbraid' THEN 'google' WHEN 'dclid' THEN 'google'
                    WHEN 'msclkid' THEN 'microsoft'
                    WHEN 'ttclid' THEN 'tiktok'
                    WHEN 'li_fat_id' THEN 'linkedin'
                  END,
                  nullif(tg.props ->> 'ref', ''),
                  '(direct)') END AS source,
           CASE WHEN tg.props IS NULL THEN '(none)'
                ELSE coalesce(nullif(btrim(tg.props -> 'utm' ->> 'campaign'), ''), '(none)') END AS campaign
    FROM tagged tg
  ), counted AS (
    SELECT s.source, s.campaign,
           count(*) FILTER (WHERE s.kind = 'session') AS sessions,
           count(*) FILTER (WHERE s.kind = 'signup') AS signups,
           count(*) FILTER (WHERE s.kind = 'signup' AND EXISTS (
             SELECT FROM public.model_call_logs c
             WHERE c.user_id = s.user_id AND c.caller = 'research-chat' AND c.purpose = 'chat_answer'
               AND c.created_at <= v_now)) AS asked,
           -- F489: of those, accounts with a fact-check session started up to now(), whatever became of it.
           count(*) FILTER (WHERE s.kind = 'signup' AND EXISTS (
             SELECT FROM public.factcheck_sessions f
             WHERE f.user_id = s.user_id AND f.started_at <= v_now)) AS factchecked,
           count(*) FILTER (WHERE s.kind = 'signup' AND EXISTS (
             SELECT FROM private.billing_orders o
             WHERE o.user_id = s.user_id AND o.mode = 'live' AND o.state = 'fulfilled'
               AND o.fulfilled_at <= v_now)) AS paid
    FROM sourced s
    GROUP BY s.source, s.campaign
  ), shown AS (
    SELECT c.* FROM counted c
    ORDER BY c.sessions DESC, c.signups DESC, c.source, c.campaign LIMIT 50
  )
  SELECT jsonb_build_object(
    'period', p_period,
    'from', v_from,
    'to', v_now,
    'rows', coalesce((SELECT jsonb_agg(jsonb_build_object('source', r.source, 'campaign', r.campaign, 'sessions', r.sessions,
                                                          'signups', r.signups, 'asked', r.asked,
                                                          'factchecked', r.factchecked, 'paid', r.paid)
                                       ORDER BY r.sessions DESC, r.signups DESC, r.source, r.campaign) FROM shown r), '[]'::jsonb),
    'totals', (SELECT jsonb_build_object('sessions', coalesce(sum(c.sessions), 0)::bigint,
                                         'signups', coalesce(sum(c.signups), 0)::bigint,
                                         'asked', coalesce(sum(c.asked), 0)::bigint,
                                         'factchecked', coalesce(sum(c.factchecked), 0)::bigint,
                                         'paid', coalesce(sum(c.paid), 0)::bigint) FROM counted c),
    'truncated', (SELECT count(*) > 50 FROM counted))
  INTO v_result;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_insights_funnel(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_insights_funnel(text) TO service_role;

-- Self-check: the new source, the settings, the grants, the owner's access to the tables the function reads, and one call.
DO $check$
DECLARE
  v_oid regprocedure := 'public.admin_insights_funnel(text)'::regprocedure;
  v_table regclass;
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM 'a934898cbdb2c66b33867df363a41fca' THEN
    RAISE EXCEPTION 'admin_insights_factcheck_step: self-check failed: the new source is not the one stated in the header';
  END IF;
  IF NOT (SELECT prosecdef AND provolatile = 's' AND prorettype = 'jsonb'::regtype AND cardinality(proconfig) = 2
            AND proconfig @> ARRAY['search_path=""', 'TimeZone=UTC'] FROM pg_proc WHERE oid = v_oid) THEN
    RAISE EXCEPTION 'admin_insights_factcheck_step: self-check failed: the function is not STABLE SECURITY DEFINER returning jsonb with search_path '''' and TimeZone UTC';
  END IF;
  IF NOT has_function_privilege('service_role', v_oid, 'EXECUTE') OR has_function_privilege('anon', v_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR EXISTS (SELECT FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = v_oid AND a.grantee = 0) THEN
    RAISE EXCEPTION 'admin_insights_factcheck_step: self-check failed: EXECUTE is not service_role only';
  END IF;
  -- F489: factcheck_sessions has row level security and no policy for the function's owner, so the owner must own it
  -- (directly or through membership in the owning role) or have BYPASSRLS; otherwise factchecked would read 0 and raise
  -- nothing. The four tables 20261201150000 checked are checked again.
  FOREACH v_table IN ARRAY ARRAY['public.factcheck_sessions'::regclass, 'public.analytics_events'::regclass,
                                 'public.user_profiles'::regclass, 'public.model_call_logs'::regclass,
                                 'private.billing_orders'::regclass] LOOP
    IF NOT (SELECT pg_has_role(p.proowner, c.relowner, 'USAGE') OR r.rolbypassrls
            FROM pg_proc p, pg_class c, pg_roles r
            WHERE p.oid = v_oid AND c.oid = v_table AND r.oid = p.proowner) THEN
      RAISE EXCEPTION 'admin_insights_factcheck_step: self-check failed: the owner of % neither owns % nor has BYPASSRLS, so it would read no rows',
        v_oid, v_table;
    END IF;
  END LOOP;
  PERFORM public.admin_insights_funnel('30d');
END
$check$;

COMMIT;
