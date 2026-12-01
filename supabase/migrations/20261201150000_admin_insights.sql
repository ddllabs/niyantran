-- F485: the admin Insights reads (docs/specs/2026-12-01-admin-insights.md, section 2).
-- Additive only: four new read functions and one partial index. No table, column, policy or existing function changes.
--
-- Before: public.analytics_events holds page_view events (props { page, landing?, ref?, utm?, click?, first? }) but nothing
--   reads them; the admin API has no traffic, path or funnel figures.
-- After:
--   * public.admin_insights_realtime() returns jsonb
--     { at, last5: { sessions, users }, last30: { sessions, users }, pages: [ { page, sessions } ] }.
--     A session is active when it has any event in the window (5 or 30 minutes up to now()); users are the distinct non-null
--     user_id of those events. pages: for each session active in the last 5 minutes, its latest page_view (by id) of the last
--     30 minutes, grouped by page; top 20 by sessions, then page.
--   * public.admin_insights_traffic(p_period text) returns jsonb
--     { period, from, to, views, sessions, users, days: [ { day, views, sessions } ], top_pages: [ { page, views, sessions } ],
--       top_landings: [ { page, sessions } ] }.
--     views, sessions and users count the page_view events of the period (sessions and users: distinct non-null values).
--     days has one entry per India day of the period, zero-filled, oldest first. top_pages: 20, by views, then page.
--     top_landings: sessions whose landing (the session's earliest page_view with landing true, by id) is in the period,
--     by the landing's page; 20, by sessions, then page.
--   * public.admin_insights_flows(p_period text) returns jsonb
--     { period, from, to, transitions: [ { from, to, n } ], exits: [ { page, n } ] }.
--     The period's page views in session order (id). A transition: the next view of the same session, at most 30 minutes
--     later, on a different page. An exit: a view with no next view within 30 minutes, itself more than 30 minutes old.
--     Top 25 transitions (n, then from, then to) and top 20 exits (n, then page).
--   * public.admin_insights_funnel(p_period text) returns jsonb
--     { period, from, to, rows: [ { source, campaign, sessions, signups, asked, paid } ],
--       totals: { sessions, signups, asked, paid }, truncated }.
--     Source of a landing: lower-cased utm.source; else from the click id name (fbclid meta; gclid, gbraid, wbraid, dclid
--     google; msclkid microsoft; ttclid tiktok; li_fat_id linkedin); else ref; else (direct). Campaign: utm.campaign, else
--     (none). sessions: landings in the period by their own source and campaign. signups: profiles created in the period, by
--     first touch (the landing of the session of the account's earliest event by id; when that landing has first and the
--     first session has a landing, the earlier of the two by id); no event or no landing is (unknown) / (none). asked: of
--     those, accounts with a model_call_logs row caller 'research-chat', purpose 'chat_answer' up to now(). paid: of those,
--     accounts with a private.billing_orders row mode 'live', state 'fulfilled' with fulfilled_at up to now(). rows: every
--     group with a count, by sessions, signups, source, campaign; at most 50, truncated true when cut. totals: all groups.
--   * p_period is 'today', '7d' or '30d': from India midnight (Asia/Kolkata) of today, of 6 days ago or of 29 days ago, to
--     now(). Anything else, NULL included, raises 22023. Page views without a session_id count as views but in no session,
--     landing, transition, exit or funnel row.
--   * public.admin_insights_period_start(p_period text, p_now timestamptz) returns timestamptz: the start of a period, the
--     one rule traffic, flows and funnel share. IMMUTABLE (it reads no table), SECURITY INVOKER.
--   * The four reads: LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC'. All five
--     functions: EXECUTE for service_role only (the API calls the reads with the secret key after its own internal-admin
--     check; the reads call the helper as their owner).
--   * Index analytics_events_page_view_session ON public.analytics_events (session_id, id) WHERE name = 'page_view', for the
--     landing lookups (a session's earliest landing view).
--
-- Cost: every read is bounded by the period (at most 30 days) through analytics_events_name_created_at (name, created_at);
--   realtime reads 30 minutes through analytics_events_created_at. Per-session landing lookups use the new partial index;
--   per-account lookups use analytics_events_user_id, model_call_logs_user_time and billing_orders_user. The index is built
--   last, just before the self-check, so its SHARE lock on analytics_events (inserts wait, reads do not) is held only from
--   then to COMMIT: on about 1,300 rows, milliseconds.
--
-- RELEASE: apply on the live database first, then merge; never supabase db push. Send this file as ONE batch, with the
--   supabase_migrations.schema_migrations row 20261201150000 inserted inside the same transaction (before COMMIT), so the
--   objects and their history row land or fail together. Before the merge nothing calls the functions; if the front end
--   ships first the Insights routes answer 503 until this is applied. Applied by a role that is not a superuser.
--   The self-check runs each read once and refuses unless the reads' owner owns (or is a member of the owner of) each table
--   they read, or has BYPASSRLS: the tables have row level security and no policy for that role, so a reader without one of
--   those would silently see no rows.
-- Down (rollback), as the migrating role; nothing else in the database depends on these objects:
--   begin;
--   set local lock_timeout = '3s';
--   drop function if exists public.admin_insights_realtime();
--   drop function if exists public.admin_insights_traffic(text);
--   drop function if exists public.admin_insights_flows(text);
--   drop function if exists public.admin_insights_funnel(text);
--   drop function if exists public.admin_insights_period_start(text, timestamptz);
--   drop index if exists public.analytics_events_page_view_session;
--   commit;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.admin_insights_period_start(p_period text, p_now timestamptz)
RETURNS timestamptz
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = '' SET TimeZone = 'UTC' AS $$
BEGIN
  IF p_period IS NULL OR p_period NOT IN ('today', '7d', '30d') THEN
    RAISE EXCEPTION 'p_period must be today, 7d or 30d' USING ERRCODE = '22023';
  END IF;
  IF p_now IS NULL THEN
    RAISE EXCEPTION 'p_now must not be null' USING ERRCODE = '22023';
  END IF;
  -- F485: a period starts at India midnight (Asia/Kolkata) of today, of 6 days ago or of 29 days ago, today being the India
  -- date of p_now.
  RETURN ((p_now AT TIME ZONE 'Asia/Kolkata')::date - CASE p_period WHEN 'today' THEN 0 WHEN '7d' THEN 6 ELSE 29 END)::timestamp
         AT TIME ZONE 'Asia/Kolkata';
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_insights_realtime()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE
  v_now timestamptz := now();
  v_result jsonb;
BEGIN
  WITH ev AS (
    SELECT e.id, e.name, e.session_id, e.user_id, e.created_at, e.props ->> 'page' AS page
    FROM public.analytics_events e
    WHERE e.created_at >= v_now - interval '30 minutes' AND e.created_at <= v_now
  ), active AS (
    SELECT DISTINCT ev.session_id FROM ev
    WHERE ev.created_at >= v_now - interval '5 minutes' AND ev.session_id IS NOT NULL
  ), latest AS (
    -- F485: each session active in the last 5 minutes, at its latest page view of the last 30 minutes.
    SELECT DISTINCT ON (ev.session_id) ev.session_id, ev.page
    FROM ev JOIN active a ON a.session_id = ev.session_id
    WHERE ev.name = 'page_view'
    ORDER BY ev.session_id, ev.id DESC
  ), pages AS (
    SELECT l.page, count(*) AS sessions FROM latest l WHERE l.page IS NOT NULL
    GROUP BY l.page ORDER BY count(*) DESC, l.page LIMIT 20
  )
  SELECT jsonb_build_object(
    'at', v_now,
    'last5', jsonb_build_object(
      'sessions', (SELECT count(DISTINCT ev.session_id) FROM ev WHERE ev.created_at >= v_now - interval '5 minutes'),
      'users', (SELECT count(DISTINCT ev.user_id) FROM ev WHERE ev.created_at >= v_now - interval '5 minutes')),
    'last30', jsonb_build_object(
      'sessions', (SELECT count(DISTINCT ev.session_id) FROM ev),
      'users', (SELECT count(DISTINCT ev.user_id) FROM ev)),
    'pages', coalesce((SELECT jsonb_agg(jsonb_build_object('page', p.page, 'sessions', p.sessions)
                                        ORDER BY p.sessions DESC, p.page) FROM pages p), '[]'::jsonb))
  INTO v_result;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_insights_traffic(p_period text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE
  v_now timestamptz := now();
  v_from timestamptz := public.admin_insights_period_start(p_period, now());
  v_first date;
  v_today date;
  v_result jsonb;
BEGIN
  -- F485: the days of the period are the India dates from its start to now(), so they agree with the helper.
  v_first := (v_from AT TIME ZONE 'Asia/Kolkata')::date;
  v_today := (v_now AT TIME ZONE 'Asia/Kolkata')::date;

  WITH v AS (
    SELECT e.id, e.session_id, e.user_id, e.created_at, e.props ->> 'page' AS page,
           (e.created_at AT TIME ZONE 'Asia/Kolkata')::date AS day, e.props -> 'landing' = 'true'::jsonb AS landing
    FROM public.analytics_events e
    WHERE e.name = 'page_view' AND e.created_at >= v_from AND e.created_at <= v_now
  ), days AS (
    SELECT v_first + g AS day FROM generate_series(0, v_today - v_first) g
  ), by_day AS (
    SELECT v.day, count(*) AS views, count(DISTINCT v.session_id) AS sessions FROM v GROUP BY v.day
  ), top_pages AS (
    SELECT v.page, count(*) AS views, count(DISTINCT v.session_id) AS sessions FROM v WHERE v.page IS NOT NULL
    GROUP BY v.page ORDER BY count(*) DESC, v.page LIMIT 20
  ), landings AS (
    -- F485: a session's landing is its earliest page view with landing true (by id), whenever it was.
    SELECT v.session_id, v.page FROM v
    WHERE v.session_id IS NOT NULL AND v.landing
      AND NOT EXISTS (SELECT FROM public.analytics_events x
                      WHERE x.name = 'page_view' AND x.session_id = v.session_id AND x.id < v.id
                        AND x.props -> 'landing' = 'true'::jsonb)
  ), top_landings AS (
    SELECT l.page, count(*) AS sessions FROM landings l WHERE l.page IS NOT NULL
    GROUP BY l.page ORDER BY count(*) DESC, l.page LIMIT 20
  )
  SELECT jsonb_build_object(
    'period', p_period,
    'from', v_from,
    'to', v_now,
    'views', (SELECT count(*) FROM v),
    'sessions', (SELECT count(DISTINCT v.session_id) FROM v),
    'users', (SELECT count(DISTINCT v.user_id) FROM v),
    'days', (SELECT jsonb_agg(jsonb_build_object('day', to_char(d.day, 'YYYY-MM-DD'),
                                                 'views', coalesce(b.views, 0), 'sessions', coalesce(b.sessions, 0))
                              ORDER BY d.day)
             FROM days d LEFT JOIN by_day b ON b.day = d.day),
    'top_pages', coalesce((SELECT jsonb_agg(jsonb_build_object('page', t.page, 'views', t.views, 'sessions', t.sessions)
                                            ORDER BY t.views DESC, t.page) FROM top_pages t), '[]'::jsonb),
    'top_landings', coalesce((SELECT jsonb_agg(jsonb_build_object('page', t.page, 'sessions', t.sessions)
                                               ORDER BY t.sessions DESC, t.page) FROM top_landings t), '[]'::jsonb))
  INTO v_result;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_insights_flows(p_period text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE
  v_now timestamptz := now();
  v_from timestamptz := public.admin_insights_period_start(p_period, now());
  v_result jsonb;
BEGIN

  WITH v AS (
    SELECT e.id, e.session_id, e.created_at, e.props ->> 'page' AS page
    FROM public.analytics_events e
    WHERE e.name = 'page_view' AND e.created_at >= v_from AND e.created_at <= v_now AND e.session_id IS NOT NULL
  ), nx AS (
    SELECT v.page, v.created_at,
           lead(v.page) OVER w AS next_page, lead(v.created_at) OVER w AS next_at
    FROM v WINDOW w AS (PARTITION BY v.session_id ORDER BY v.id)
  ), transitions AS (
    -- F485: the next view of the same session within 30 minutes, on a different page.
    SELECT nx.page AS from_page, nx.next_page AS to_page, count(*) AS n FROM nx
    WHERE nx.next_at IS NOT NULL AND nx.next_at <= nx.created_at + interval '30 minutes'
      AND nx.page IS NOT NULL AND nx.next_page IS NOT NULL AND nx.next_page <> nx.page
    GROUP BY nx.page, nx.next_page ORDER BY count(*) DESC, nx.page, nx.next_page LIMIT 25
  ), exits AS (
    -- F485: no next view within 30 minutes, and the view itself is more than 30 minutes old (the visit may still go on).
    SELECT nx.page, count(*) AS n FROM nx
    WHERE (nx.next_at IS NULL OR nx.next_at > nx.created_at + interval '30 minutes')
      AND nx.created_at < v_now - interval '30 minutes' AND nx.page IS NOT NULL
    GROUP BY nx.page ORDER BY count(*) DESC, nx.page LIMIT 20
  )
  SELECT jsonb_build_object(
    'period', p_period,
    'from', v_from,
    'to', v_now,
    'transitions', coalesce((SELECT jsonb_agg(jsonb_build_object('from', t.from_page, 'to', t.to_page, 'n', t.n)
                                              ORDER BY t.n DESC, t.from_page, t.to_page) FROM transitions t), '[]'::jsonb),
    'exits', coalesce((SELECT jsonb_agg(jsonb_build_object('page', x.page, 'n', x.n) ORDER BY x.n DESC, x.page)
                       FROM exits x), '[]'::jsonb))
  INTO v_result;
  RETURN v_result;
END;
$$;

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
                                                          'signups', r.signups, 'asked', r.asked, 'paid', r.paid)
                                       ORDER BY r.sessions DESC, r.signups DESC, r.source, r.campaign) FROM shown r), '[]'::jsonb),
    'totals', (SELECT jsonb_build_object('sessions', coalesce(sum(c.sessions), 0)::bigint,
                                         'signups', coalesce(sum(c.signups), 0)::bigint,
                                         'asked', coalesce(sum(c.asked), 0)::bigint,
                                         'paid', coalesce(sum(c.paid), 0)::bigint) FROM counted c),
    'truncated', (SELECT count(*) > 50 FROM counted))
  INTO v_result;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_insights_realtime() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_insights_traffic(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_insights_flows(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_insights_funnel(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_insights_realtime() TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_insights_traffic(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_insights_flows(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_insights_funnel(text) TO service_role;
REVOKE ALL ON FUNCTION public.admin_insights_period_start(text, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_insights_period_start(text, timestamptz) TO service_role;

-- F485: built last, so its SHARE lock on analytics_events is held only from here to COMMIT.
CREATE INDEX IF NOT EXISTS analytics_events_page_view_session
  ON public.analytics_events (session_id, id) WHERE name = 'page_view';

-- Self-check: the five functions' settings and grants, the reads' access to their tables, one run of each read, and the
-- index.
DO $check$
DECLARE
  v_oid regprocedure;
  v_helper regprocedure := 'public.admin_insights_period_start(text,timestamptz)'::regprocedure;
  v_table regclass;
BEGIN
  IF NOT (SELECT NOT p.prosecdef AND p.provolatile = 'i' AND p.prorettype = 'timestamptz'::regtype AND cardinality(p.proconfig) = 2
            AND p.proconfig @> ARRAY['search_path=""', 'TimeZone=UTC'] FROM pg_proc p WHERE p.oid = v_helper) THEN
    RAISE EXCEPTION 'admin_insights: self-check failed: % is not IMMUTABLE SECURITY INVOKER returning timestamptz with search_path '''' and TimeZone UTC', v_helper;
  END IF;
  FOREACH v_oid IN ARRAY ARRAY['public.admin_insights_realtime()'::regprocedure, 'public.admin_insights_traffic(text)'::regprocedure,
                               'public.admin_insights_flows(text)'::regprocedure, 'public.admin_insights_funnel(text)'::regprocedure,
                               v_helper] LOOP
    IF v_oid <> v_helper AND NOT (SELECT p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'jsonb'::regtype
              AND cardinality(p.proconfig) = 2 AND p.proconfig @> ARRAY['search_path=""', 'TimeZone=UTC']
              FROM pg_proc p WHERE p.oid = v_oid) THEN
      RAISE EXCEPTION 'admin_insights: self-check failed: % is not STABLE SECURITY DEFINER returning jsonb with search_path '''' and TimeZone UTC', v_oid;
    END IF;
    IF NOT has_function_privilege('service_role', v_oid, 'EXECUTE') OR has_function_privilege('anon', v_oid, 'EXECUTE')
       OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
       OR EXISTS (SELECT FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = v_oid AND a.grantee = 0) THEN
      RAISE EXCEPTION 'admin_insights: self-check failed: EXECUTE on % is not service_role only', v_oid;
    END IF;
    -- F485: the tables have row level security and no policy for the reads' owner, so the owner must own them (directly or
    -- through membership in the owning role) or have BYPASSRLS; otherwise the reads would see no rows and raise nothing.
    IF v_oid <> v_helper THEN
      FOREACH v_table IN ARRAY ARRAY['public.analytics_events'::regclass, 'public.user_profiles'::regclass,
                                     'public.model_call_logs'::regclass, 'private.billing_orders'::regclass] LOOP
        IF NOT (SELECT pg_has_role(p.proowner, c.relowner, 'USAGE') OR r.rolbypassrls
                FROM pg_proc p, pg_class c, pg_roles r
                WHERE p.oid = v_oid AND c.oid = v_table AND r.oid = p.proowner) THEN
          RAISE EXCEPTION 'admin_insights: self-check failed: the owner of % neither owns % nor has BYPASSRLS, so it would read no rows',
            v_oid, v_table;
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  PERFORM public.admin_insights_realtime();
  PERFORM public.admin_insights_traffic('30d');
  PERFORM public.admin_insights_flows('30d');
  PERFORM public.admin_insights_funnel('30d');
  IF (SELECT pg_get_indexdef(i.indexrelid) FROM pg_index i
      WHERE i.indexrelid = to_regclass('public.analytics_events_page_view_session'))
     IS DISTINCT FROM 'CREATE INDEX analytics_events_page_view_session ON public.analytics_events USING btree (session_id, id) WHERE (name = ''page_view''::text)' THEN
    RAISE EXCEPTION 'admin_insights: self-check failed: index analytics_events_page_view_session is missing or not (session_id, id) WHERE name = ''page_view''';
  END IF;
END
$check$;

COMMIT;
