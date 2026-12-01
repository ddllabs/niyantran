-- F493: each fact-check session records how it heard its audio, and a session heard through the microphone is never shared
-- (docs/specs/2026-11-15-live-tv-fact-check.md, "Capture route (F493)"). A microphone can mishear words or pick up people near
-- the device, so its claims are less reliable than a direct feed: the route must survive reloads and the refusal must not
-- depend on the page.
--
-- Before: public.factcheck_sessions has no record of the audio route. Any active recorded session can be marked shareable by
--   public.factcheck_mark_shareable (service_role only, called by the factcheck Edge function during start).
-- After:
--   * public.factcheck_sessions.capture_route text, nullable, no default, CHECK (capture_route IN ('tab', 'element',
--     'microphone')) named factcheck_sessions_capture_route_check. NULL means unknown: every existing row, and every session
--     started by a page that does not send the route.
--   * CHECK factcheck_sessions_microphone_not_shareable: NOT (shareable AND capture_route = 'microphone'). It holds on every
--     path that writes the table (functions, an administrator, a future function), not only on the paths below.
--   * public.factcheck_set_capture(p_session_id uuid, p_user_id uuid, p_capture text) RETURNS jsonb, new. Sets capture_route
--     once, on the caller's own active session whose route is still NULL, and answers {ok:true, capture_route}. Raises
--     otherwise and changes nothing: 22023 for a NULL argument or a value other than the three; P0002 when no session has
--     that id AND that user; 55000 when the session has ended, when its route is already set (even to the same value: the
--     route is set once and never changed), or when the route is microphone and the session is already shareable. SECURITY
--     DEFINER, search_path '' and TimeZone UTC; EXECUTE for service_role only.
--   * public.factcheck_mark_shareable, same signature and grants: after its existing refusals, a session whose capture_route
--     is 'microphone' answers {ok:false, reason:'capture_not_shareable'} and stays private. Otherwise unchanged.
--   * public.factcheck_reports_admin, same signature and grants: each row gains capture_route (the claim's session's). Nothing
--     else changes.
--   No other function, policy or grant changes. authenticated keeps SELECT and DELETE on factcheck_sessions (the existing
--   policies: own rows; delete own settled live rows) and has no INSERT or UPDATE, so a user cannot relabel a session; the
--   self-check below refuses the migration if UPDATE or INSERT on the column is open to anon, authenticated or service_role.
--   The browser reads the new column through its existing SELECT (table-level, so it covers new columns).
--
-- Order in the Edge function (start): factcheck_start, then factcheck_set_capture, then the sharing step. A microphone
--   session never reaches the sharing step; the new CHECK and the refusal in factcheck_mark_shareable hold even if it did.
--
-- Locks and cost: ADD COLUMN of a nullable column without a default is a catalog change (no table rewrite). ADD CONSTRAINT
--   CHECK scans the table once. Both take ACCESS EXCLUSIVE on public.factcheck_sessions, held until COMMIT: the whole
--   migration, a few milliseconds at this table's size (one row per started session). NOT VALID followed by VALIDATE would not
--   shorten that lock inside one transaction (ADD COLUMN already holds ACCESS EXCLUSIVE), so the constraints are added
--   directly. lock_timeout 2s: the migration fails rather than queue behind a long transaction. Starts, touches and settles
--   wait for those milliseconds.
--
-- Drift guard: refuses (55000) unless
--   factcheck_mark_shareable's source is 20261117090000's (md5 54130dcac4adc4349e5df5fb6303ad80) or this migration's own
--     (md5 fe527d22cf1a4f33c3a48382860c9a06),
--   factcheck_reports_admin's source is 20261121090000's (md5 8faf66eb2e8586c8a8c1eb2517da2b9c) or this migration's own
--     (md5 5a741f0373a396d2699228ad2f9d1ab1),
--   factcheck_set_capture is missing or this migration's own (md5 5728314d8a2f98152300099f02409b57),
--   and each existing one is SECURITY DEFINER with exactly the settings search_path '' and TimeZone UTC (CREATE OR REPLACE
--   replaces the settings list, so a setting added on the live database would be dropped silently). Applying it twice is a
--   no-op. md5 values were computed on the local test database (supabase/tests/run.sh factcheck_capture_route).
-- Self-check: raises, and the transaction rolls back, unless the column, both CHECKs, the three sources, their settings and
--   volatility, their grants, the closed column writes and the owners' access to the tables they read and write are as stated.
--
-- RELEASE (migration first): apply at low traffic. If the batch stops on the lock timeout (55P03), nothing is left behind (one
--   transaction, rolled back): simply run the same batch again. Apply on the live database first, as ONE batch, with the
--   supabase_migrations.schema_migrations row 20261202090000 inserted inside the same transaction (before COMMIT), by a role
--   that is not a superuser (the role that owns the fact-check functions now; check owners before and after with
--     select p.oid::regprocedure, p.proowner::regrole from pg_proc p where p.pronamespace = 'public'::regnamespace
--     and p.proname in ('factcheck_mark_shareable', 'factcheck_reports_admin', 'factcheck_set_capture');).
--   Then deploy the factcheck Edge function; then merge. Never supabase db push. The file ends with notify pgrst so PostgREST
--   sees the new function at once.
--   Between the apply and the deploy the deployed function keeps working unchanged: it never sends a route, never calls
--   factcheck_set_capture, its sessions are stored with capture_route NULL, and factcheck_mark_shareable treats NULL exactly as
--   before. The new Edge function must NOT be deployed first: its start would call a function that does not exist yet, so a
--   microphone start would be settled (one minute charged, as every settle) and refused with 503, and a tab or element start
--   would run unlabelled.
--
-- Down (rollback), as the migrating role. First redeploy the previous factcheck Edge function (the new one calls
--   factcheck_set_capture). Then:
--   begin;
--   -- (a) run the CREATE OR REPLACE FUNCTION public.factcheck_reports_admin statement of 20261121090000_factcheck_reports_admin.sql
--   --     exactly as written (source md5 8faf66eb2e8586c8a8c1eb2517da2b9c); its grants survive the replace.
--   -- (b) run the CREATE FUNCTION public.factcheck_mark_shareable statement of 20261117090000_factcheck_sharing.sql exactly, as
--   --     CREATE OR REPLACE FUNCTION (source md5 54130dcac4adc4349e5df5fb6303ad80); its grants survive the replace.
--   drop function public.factcheck_set_capture(uuid, uuid, text);
--   alter table public.factcheck_sessions drop constraint factcheck_sessions_microphone_not_shareable,
--     drop constraint factcheck_sessions_capture_route_check, drop column capture_route;
--   notify pgrst, 'reload schema';
--   commit;
--   Dropping the column loses the recorded routes; microphone sessions then look like unknown ones (and stay unshared: a
--   settled session cannot be marked shareable).

BEGIN;
SET LOCAL lock_timeout = '2s';

-- drift guard begin
DO $guard$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.factcheck_mark_shareable(uuid,uuid)', '54130dcac4adc4349e5df5fb6303ad80', 'fe527d22cf1a4f33c3a48382860c9a06', false),
      ('public.factcheck_reports_admin(integer,integer)', '8faf66eb2e8586c8a8c1eb2517da2b9c', '5a741f0373a396d2699228ad2f9d1ab1', false),
      ('public.factcheck_set_capture(uuid,uuid,text)', NULL, '5728314d8a2f98152300099f02409b57', true)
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
        RAISE EXCEPTION 'factcheck_capture_route: the body of % differs from the version this migration was written against (source md5 %); review it before applying',
          r.sig, coalesce(v_md5, 'missing') USING ERRCODE = '55000';
      END IF;
      IF v_secdef IS DISTINCT FROM true
         OR v_config IS NULL OR cardinality(v_config) <> 2 OR NOT (v_config @> ARRAY['search_path=""', 'TimeZone=UTC']) THEN
        RAISE EXCEPTION 'factcheck_capture_route: the settings of % differ from the version this migration was written against (SECURITY DEFINER %, settings %; expected true and {search_path="",TimeZone=UTC}); review them before applying',
          r.sig, coalesce(v_secdef::text, 'missing'), coalesce(v_config::text, 'none') USING ERRCODE = '55000';
      END IF;
    END;
  END LOOP;
END
$guard$;
-- drift guard end

-- F493: the column and its two CHECKs. Re-runnable: each is added only when absent.
ALTER TABLE public.factcheck_sessions ADD COLUMN IF NOT EXISTS capture_route text;

DO $constraints$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.factcheck_sessions'::regclass
                   AND conname = 'factcheck_sessions_capture_route_check') THEN
    ALTER TABLE public.factcheck_sessions ADD CONSTRAINT factcheck_sessions_capture_route_check
      CHECK (capture_route IN ('tab', 'element', 'microphone'));
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.factcheck_sessions'::regclass
                   AND conname = 'factcheck_sessions_microphone_not_shareable') THEN
    ALTER TABLE public.factcheck_sessions ADD CONSTRAINT factcheck_sessions_microphone_not_shareable
      CHECK (NOT (shareable AND capture_route = 'microphone'));
  END IF;
END
$constraints$;

-- F493: sets the route once, on the caller's own active session. Raises on anything else; see the header.
CREATE OR REPLACE FUNCTION public.factcheck_set_capture(p_session_id uuid, p_user_id uuid, p_capture text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE s public.factcheck_sessions;
BEGIN
  IF p_session_id IS NULL OR p_user_id IS NULL OR p_capture IS NULL OR p_capture NOT IN ('tab', 'element', 'microphone') THEN
    RAISE EXCEPTION 'A session, a user and a capture route of tab, element or microphone are required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO s FROM public.factcheck_sessions WHERE id = p_session_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session not found' USING ERRCODE = 'P0002';
  END IF;
  IF s.status <> 'active' THEN
    RAISE EXCEPTION 'The session has ended' USING ERRCODE = '55000';
  END IF;
  -- F493: set once; never changed afterwards, not even to the same value.
  IF s.capture_route IS NOT NULL THEN
    RAISE EXCEPTION 'The capture route is already set' USING ERRCODE = '55000';
  END IF;
  -- F493: a shared session cannot become a microphone one (the table CHECK says the same; this names the reason).
  IF p_capture = 'microphone' AND s.shareable THEN
    RAISE EXCEPTION 'A shareable session cannot be heard through the microphone' USING ERRCODE = '55000';
  END IF;
  UPDATE public.factcheck_sessions SET capture_route = p_capture WHERE id = s.id;
  RETURN jsonb_build_object('ok', true, 'capture_route', p_capture);
END;
$$;

CREATE OR REPLACE FUNCTION public.factcheck_mark_shareable(p_user uuid, p_session uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE s public.factcheck_sessions;
BEGIN
  IF p_user IS NULL OR p_session IS NULL THEN
    RAISE EXCEPTION 'A user and a session are required' USING ERRCODE = '22023';
  END IF;
  IF private.factcheck_share_flag() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'off');
  END IF;
  SELECT * INTO s FROM public.factcheck_sessions WHERE id = p_session AND user_id = p_user AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  IF s.video_kind <> 'recorded' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_recorded');
  END IF;
  -- F493: a session heard through the microphone is never shared.
  IF s.capture_route = 'microphone' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'capture_not_shareable');
  END IF;
  UPDATE public.factcheck_sessions SET shareable = true WHERE id = s.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.factcheck_reports_admin(p_offset integer, p_limit integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 50);
  v_total integer;
  v_rows jsonb;
BEGIN
  IF NOT coalesce(public.is_platform_admin(), false) THEN
    RAISE EXCEPTION 'Platform administrators only' USING ERRCODE = '42501';
  END IF;

  SELECT count(DISTINCT r.claim_id) INTO v_total FROM public.factcheck_reports r WHERE r.handled_at IS NULL;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'claim_id', g.claim_id,
      'video_id', c.video_id,
      'channel_id', s.channel_id,
      'video_kind', c.video_kind,
      'capture_route', s.capture_route,
      'claim_en', c.claim_en,
      'status', c.status,
      'verdict', c.verdict,
      'verdict_reason', c.reason,
      'sources', c.sources,
      'shared', c.shared,
      'hidden_at', c.hidden_at,
      'report_count', g.report_count,
      'newest_report_at', g.newest_report_at,
      'report_reasons', (SELECT coalesce(jsonb_agg(t.reason ORDER BY t.created_at DESC, t.id), '[]'::jsonb)
                         FROM (SELECT x.reason, x.created_at, x.id FROM public.factcheck_reports x
                               WHERE x.claim_id = g.claim_id AND x.handled_at IS NULL
                               ORDER BY x.created_at DESC, x.id LIMIT 10) t)
    ) ORDER BY g.newest_report_at DESC, g.claim_id), '[]'::jsonb)
  INTO v_rows
  FROM (SELECT o.claim_id, count(*)::integer AS report_count, max(o.created_at) AS newest_report_at
        FROM public.factcheck_reports o WHERE o.handled_at IS NULL
        GROUP BY o.claim_id
        ORDER BY max(o.created_at) DESC, o.claim_id
        LIMIT v_limit OFFSET v_offset) g
  JOIN public.factcheck_claims c ON c.id = g.claim_id
  JOIN public.factcheck_sessions s ON s.id = c.session_id;

  RETURN jsonb_build_object('total', v_total, 'rows', v_rows);
END;
$$;

REVOKE ALL ON FUNCTION public.factcheck_set_capture(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.factcheck_set_capture(uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.factcheck_mark_shareable(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.factcheck_mark_shareable(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.factcheck_reports_admin(integer, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.factcheck_reports_admin(integer, integer) TO authenticated;

-- Self-check: the column, the CHECKs, the sources, settings and grants, the closed writes and the owners' table access.
DO $check$
DECLARE
  r record;
  v_table regclass;
  v_role text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = 'public.factcheck_sessions'::regclass AND a.attname = 'capture_route'
                   AND a.atttypid = 'text'::regtype AND NOT a.attnotnull AND NOT a.atthasdef AND NOT a.attisdropped) THEN
    RAISE EXCEPTION 'factcheck_capture_route: self-check failed: capture_route is not a nullable text column without a default';
  END IF;
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conrelid = 'public.factcheck_sessions'::regclass
        AND c.conname = 'factcheck_sessions_capture_route_check' AND c.convalidated)
     IS DISTINCT FROM 'CHECK ((capture_route = ANY (ARRAY[''tab''::text, ''element''::text, ''microphone''::text])))' THEN
    RAISE EXCEPTION 'factcheck_capture_route: self-check failed: factcheck_sessions_capture_route_check is not the stated, validated CHECK';
  END IF;
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conrelid = 'public.factcheck_sessions'::regclass
        AND c.conname = 'factcheck_sessions_microphone_not_shareable' AND c.convalidated)
     IS DISTINCT FROM 'CHECK ((NOT (shareable AND (capture_route = ''microphone''::text))))' THEN
    RAISE EXCEPTION 'factcheck_capture_route: self-check failed: factcheck_sessions_microphone_not_shareable is not the stated, validated CHECK';
  END IF;

  FOR r IN
    SELECT * FROM (VALUES
      ('public.factcheck_set_capture(uuid,uuid,text)'::regprocedure, '5728314d8a2f98152300099f02409b57', 'v', 'service_role'),
      ('public.factcheck_mark_shareable(uuid,uuid)'::regprocedure, 'fe527d22cf1a4f33c3a48382860c9a06', 'v', 'service_role'),
      ('public.factcheck_reports_admin(integer,integer)'::regprocedure, '5a741f0373a396d2699228ad2f9d1ab1', 's', 'authenticated')
    ) AS t(fn, md5, volatility, grantee)
  LOOP
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = r.fn) IS DISTINCT FROM r.md5 THEN
      RAISE EXCEPTION 'factcheck_capture_route: self-check failed: the source of % is not the one stated in the header', r.fn;
    END IF;
    IF NOT (SELECT prosecdef AND provolatile = r.volatility AND prorettype = 'jsonb'::regtype AND cardinality(proconfig) = 2
              AND proconfig @> ARRAY['search_path=""', 'TimeZone=UTC'] FROM pg_proc WHERE oid = r.fn) THEN
      RAISE EXCEPTION 'factcheck_capture_route: self-check failed: % is not SECURITY DEFINER returning jsonb with search_path '''' and TimeZone UTC', r.fn;
    END IF;
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(v_role, r.fn, 'EXECUTE') IS DISTINCT FROM (v_role = r.grantee) THEN
        RAISE EXCEPTION 'factcheck_capture_route: self-check failed: EXECUTE on % is not % only (%)', r.fn, r.grantee, v_role;
      END IF;
    END LOOP;
    IF EXISTS (SELECT FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = r.fn AND a.grantee = 0) THEN
      RAISE EXCEPTION 'factcheck_capture_route: self-check failed: PUBLIC may execute %', r.fn;
    END IF;
    -- The functions run as their owner, and the fact-check tables have row level security without a policy for it, so the
    -- owner must own each table (directly or through membership in the owning role) or have BYPASSRLS; otherwise the
    -- functions would find no rows and raise nothing.
    FOREACH v_table IN ARRAY ARRAY['public.factcheck_sessions'::regclass, 'public.factcheck_claims'::regclass,
                                   'public.factcheck_reports'::regclass] LOOP
      IF NOT (SELECT pg_has_role(p.proowner, c.relowner, 'USAGE') OR ro.rolbypassrls
              FROM pg_proc p, pg_class c, pg_roles ro
              WHERE p.oid = r.fn AND c.oid = v_table AND ro.oid = p.proowner) THEN
        RAISE EXCEPTION 'factcheck_capture_route: self-check failed: the owner of % neither owns % nor has BYPASSRLS', r.fn, v_table;
      END IF;
    END LOOP;
  END LOOP;

  -- F493: no API role may write the route (or insert a session) directly: only factcheck_set_capture writes it.
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_column_privilege(v_role, 'public.factcheck_sessions', 'capture_route', 'UPDATE')
       OR has_column_privilege(v_role, 'public.factcheck_sessions', 'capture_route', 'INSERT')
       OR has_column_privilege(v_role, 'public.factcheck_sessions', 'shareable', 'UPDATE') THEN
      RAISE EXCEPTION 'factcheck_capture_route: self-check failed: % may write capture_route or shareable directly', v_role;
    END IF;
  END LOOP;
END
$check$;

NOTIFY pgrst, 'reload schema';

COMMIT;
