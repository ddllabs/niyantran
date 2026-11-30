-- F482: the admin user directory with sign-up and last-active dates (docs/specs/2026-12-01-admin-users-dates.md).
-- Additive only: one new read function. No table, column, index, policy or existing function changes.
--
-- Before: GET /api/users reads public.user_profiles through PostgREST with the secret key, oldest sign-up first. When a user
--   last signed in (auth.users.last_sign_in_at) is not exposed by PostgREST, and nothing computes a last-active date.
-- After:  public.admin_user_directory(p_search text, p_by text, p_days integer, p_limit integer, p_offset integer) returns jsonb
--   { "total": <users matching the search and the preset>,
--     "users": [ { user_id, email, first_name, last_name, persona, role, plan, status, created_at, plan_status,
--                  plan_period_end, plan_source, last_sign_in_at, last_active_at } ... ] }
--   * last_active_at is the latest of auth.users.last_sign_in_at, the user's newest public.analytics_events.created_at and
--     the user's newest public.model_call_logs.created_at; NULL when there is none.
--   * p_by 'signup' orders by created_at, 'active' by last_active_at: newest first, NULLs last, then user_id.
--   * p_days NULL is everyone; 7, 15 or 30 keeps users whose chosen date is within that many days of now(). Under a preset
--     with 'active', a user who was never active is left out.
--   * p_search (blank: no search) matches email, first_name or last_name, ignoring case, as "contains"; %, _ and \ in it
--     are escaped and match themselves.
--   * Anything else in p_by or p_days, p_limit outside 1..200, or a NULL or negative p_offset raises 22023.
--   * Execute: service_role only (the API calls it with the secret key after its own internal-admin check). Revoked from
--     public, anon and authenticated.
--   * Cost: with 'signup' the activity is looked up for the page's users only; with 'active' for every user the search
--     matches. model_call_logs is served by model_call_logs_user_time (user_id, created_at desc); analytics_events only by
--     the partial index analytics_events_user_id (user_id), which reads all of a user's events (retention 180 days).
--
-- RELEASE: apply on the live database first (one transaction, history row by hand), then merge. The API on main before the
--   merge does not call the function.
-- Down (rollback), as the migrating role; nothing else in the database depends on the function:
--   begin;
--   drop function if exists public.admin_user_directory(text, text, integer, integer, integer);
--   commit;

BEGIN;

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
  IF p_days IS NOT NULL AND p_days NOT IN (7, 15, 30) THEN
    RAISE EXCEPTION 'p_days must be null, 7, 15 or 30' USING ERRCODE = '22023';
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
  IF p_days IS NOT NULL THEN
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

COMMIT;
