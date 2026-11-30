-- F482: the admin user directory's "today" preset (docs/specs/2026-12-01-admin-users-dates.md).
-- Replaces public.admin_user_directory(text, text, integer, integer, integer) as 20261201120000_admin_user_directory.sql left it.
-- No table, column, index, policy or other function changes.
--
-- Before: p_days is NULL, 7, 15 or 30 (rolling days from now()); anything else raises 22023.
-- After:  p_days may also be 1, meaning today in India: the chosen date (created_at with p_by 'signup', last_active_at with
--   'active') is at or after the start of the current calendar day in Asia/Kolkata,
--   date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'. It is the India calendar day, not a
--   rolling 24 hours. 7, 15 and 30 stay rolling days from now(), exactly as before. Anything else in p_days still raises 22023,
--   now with the message 'p_days must be null, 1, 7, 15 or 30'.
--   The statement below is 20261201120000's CREATE OR REPLACE FUNCTION in full, with only those two changes (the p_days check
--   with its message, and v_since for 1) and one comment. The signature is unchanged, so the owner stays; the REVOKE and GRANT
--   are repeated so a fresh build ends with the same grants: EXECUTE for service_role only.
--
-- Drift guard: the migration refuses (55000) unless the function's current source (md5 of prosrc) is the one
--   20261201120000 left (24ff8d8ae1062718de9c1ffb91444bc7) or this migration's own (dc731186d1838fe8200ea2a28d318cee, so a
--   re-run changes nothing), and unless it is SECURITY DEFINER with exactly the settings search_path '' and TimeZone UTC
--   (CREATE OR REPLACE replaces the whole settings list, so a setting added on the live database would be dropped silently).
--   The self-check at the end raises, and the transaction rolls back, unless the new source, settings and grants are as stated.
--
-- RELEASE: apply on the live database (by psql, in one transaction, with the history row 20261201130000; never supabase db
--   push), then merge. The API before this change never sends days=1.
-- Down (rollback), as the migrating role: run the CREATE OR REPLACE FUNCTION public.admin_user_directory statement of
--   20261201120000_admin_user_directory.sql exactly as written (its source md5 is 24ff8d8ae1062718de9c1ffb91444bc7; read it
--   back with select md5(prosrc) from pg_proc where oid = 'public.admin_user_directory(text,text,integer,integer,integer)'::regprocedure).
--   Owner and grants stay. The API must be rolled back first or with it, since the old function refuses p_days 1.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
DECLARE
  v_md5 text;
  v_secdef boolean;
  v_config text[];
BEGIN
  SELECT md5(p.prosrc), p.prosecdef, p.proconfig INTO v_md5, v_secdef, v_config FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.admin_user_directory(text,text,integer,integer,integer)');
  IF v_md5 IS DISTINCT FROM '24ff8d8ae1062718de9c1ffb91444bc7' AND v_md5 IS DISTINCT FROM 'dc731186d1838fe8200ea2a28d318cee' THEN
    RAISE EXCEPTION 'admin_user_directory_one_day: the body of public.admin_user_directory differs from the version this migration was written against (source md5 %); review it before applying',
      coalesce(v_md5, 'missing') USING ERRCODE = '55000';
  END IF;
  IF v_secdef IS DISTINCT FROM true
     OR v_config IS NULL OR cardinality(v_config) <> 2 OR NOT (v_config @> ARRAY['search_path=""', 'TimeZone=UTC']) THEN
    RAISE EXCEPTION 'admin_user_directory_one_day: the settings of public.admin_user_directory differ from the version this migration was written against (SECURITY DEFINER %, settings %; expected true and {search_path="",TimeZone=UTC}); review them before applying',
      coalesce(v_secdef::text, 'missing'), coalesce(v_config::text, 'none') USING ERRCODE = '55000';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.admin_user_directory(p_search text, p_by text, p_days integer, p_limit integer, p_offset integer)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC' AS $$
DECLARE
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_pattern text;
  v_since timestamptz;
  v_total bigint;
  v_users jsonb;
BEGIN
  IF p_by IS NULL OR p_by NOT IN ('signup', 'active') THEN
    RAISE EXCEPTION 'p_by must be signup or active' USING ERRCODE = '22023';
  END IF;
  IF p_days IS NOT NULL AND p_days NOT IN (1, 7, 15, 30) THEN
    RAISE EXCEPTION 'p_days must be null, 1, 7, 15 or 30' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'p_limit must be from 1 to 200' USING ERRCODE = '22023';
  END IF;
  IF p_offset IS NULL OR p_offset < 0 THEN
    RAISE EXCEPTION 'p_offset must be 0 or more' USING ERRCODE = '22023';
  END IF;

  -- F482: the backslash first, so the escapes added for % and _ are not escaped again.
  IF v_search IS NOT NULL THEN
    v_pattern := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  END IF;
  -- F482: 1 is today, the India calendar day (from midnight in Asia/Kolkata); 7, 15 and 30 are rolling days from now().
  IF p_days = 1 THEN
    v_since := date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata';
  ELSIF p_days IS NOT NULL THEN
    v_since := now() - make_interval(days => p_days);
  END IF;

  WITH matched AS (
    SELECT p.user_id, p.email, p.first_name, p.last_name, p.persona, p.role, p.plan, p.status, p.created_at,
           p.plan_status, p.plan_period_end, p.plan_source, u.last_sign_in_at
    FROM public.user_profiles p
    LEFT JOIN auth.users u ON u.id = p.user_id
    WHERE v_pattern IS NULL
       OR p.email ILIKE v_pattern ESCAPE '\'
       OR p.first_name ILIKE v_pattern ESCAPE '\'
       OR p.last_name ILIKE v_pattern ESCAPE '\'
  ), keyed AS (
    -- F482: with 'signup' the activity is not looked up here (CASE does not run the untaken branch).
    SELECT m.*,
           CASE WHEN p_by = 'active' THEN greatest(m.last_sign_in_at,
                  (SELECT max(e.created_at) FROM public.analytics_events e WHERE e.user_id = m.user_id),
                  (SELECT max(c.created_at) FROM public.model_call_logs c WHERE c.user_id = m.user_id))
                ELSE m.created_at END AS sort_at
    FROM matched m
  ), chosen AS (
    SELECT k.* FROM keyed k WHERE v_since IS NULL OR k.sort_at >= v_since
  ), page AS (
    SELECT ch.* FROM chosen ch ORDER BY ch.sort_at DESC NULLS LAST, ch.user_id LIMIT p_limit OFFSET p_offset
  )
  SELECT (SELECT count(*) FROM chosen),
         (SELECT coalesce(jsonb_agg(jsonb_build_object(
             'user_id', pg.user_id,
             'email', pg.email,
             'first_name', pg.first_name,
             'last_name', pg.last_name,
             'persona', pg.persona,
             'role', pg.role,
             'plan', pg.plan,
             'status', pg.status,
             'created_at', pg.created_at,
             'plan_status', pg.plan_status,
             'plan_period_end', pg.plan_period_end,
             'plan_source', pg.plan_source,
             'last_sign_in_at', pg.last_sign_in_at,
             'last_active_at', CASE WHEN p_by = 'active' THEN pg.sort_at ELSE greatest(pg.last_sign_in_at,
                  (SELECT max(e.created_at) FROM public.analytics_events e WHERE e.user_id = pg.user_id),
                  (SELECT max(c.created_at) FROM public.model_call_logs c WHERE c.user_id = pg.user_id)) END
           ) ORDER BY pg.sort_at DESC NULLS LAST, pg.user_id), '[]'::jsonb)
          FROM page pg)
  INTO v_total, v_users;

  RETURN jsonb_build_object('total', v_total, 'users', v_users);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_user_directory(text, text, integer, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_user_directory(text, text, integer, integer, integer) TO service_role;


-- Self-check: the new source, the settings and the grants.
DO $check$
DECLARE
  v_oid regprocedure := 'public.admin_user_directory(text,text,integer,integer,integer)'::regprocedure;
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM 'dc731186d1838fe8200ea2a28d318cee' THEN
    RAISE EXCEPTION 'admin_user_directory_one_day: self-check failed: the new source is not the one stated in the header';
  END IF;
  IF NOT (SELECT prosecdef AND provolatile = 's' AND cardinality(proconfig) = 2
            AND proconfig @> ARRAY['search_path=""', 'TimeZone=UTC'] FROM pg_proc WHERE oid = v_oid) THEN
    RAISE EXCEPTION 'admin_user_directory_one_day: self-check failed: the function is not STABLE SECURITY DEFINER with search_path '''' and TimeZone UTC';
  END IF;
  IF NOT has_function_privilege('service_role', v_oid, 'EXECUTE') OR has_function_privilege('anon', v_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR EXISTS (SELECT FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = v_oid AND a.grantee = 0) THEN
    RAISE EXCEPTION 'admin_user_directory_one_day: self-check failed: EXECUTE is not service_role only';
  END IF;
END
$check$;

COMMIT;
