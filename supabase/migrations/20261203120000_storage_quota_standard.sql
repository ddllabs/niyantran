-- One storage allowance for every paid plan (F546). Spec: docs/specs/2026-12-03-phone-round-two.md.
--
-- public.user_storage_quota_bytes(uuid) gave Free 500 MB, Plus 2 GB, Pro 5 GB and Max 50 GB (20261126150000). The
-- developer decided on 2026-12-03: Free keeps 500 MB and every paid plan gets 2 GB. Read on NTER the same day: two
-- accounts hold files (116 kB and 288 kB), so no account is over its new allowance.
--
-- WHAT THIS CHANGES: the plan-to-quota mapping only. Pro, Professional, Max and Enterprise now return 2,147,483,648
-- bytes, like Plus. Everything else is 20261126150000's body unchanged: the same arguments and default, F410's owner
-- check (an end user reads only its own quota, else 42501), entitlement_from() when present, a lapsed plan falls back
-- to Free, STABLE SECURITY DEFINER with search_path public, pg_temp. CREATE OR REPLACE keeps the grants (authenticated
-- and service_role); a self-check at the end refuses if anon or PUBLIC can execute it. Reads and writes no table.
--
-- APPLY on NTER (only with the developer's approval): by psql as postgres, with the history row inserted by hand under
-- 20261203120000 (rollback-runbook.md; never `supabase db push`, F283). Then, as postgres:
--   select public.user_storage_quota_bytes(user_id), plan from public.user_profiles where plan in ('pro','max') limit 5;
-- returns 2147483648 for an active paid plan.
--
-- DOWN: re-run the CREATE OR REPLACE FUNCTION public.user_storage_quota_bytes statement in
-- 20261126150000_file_manager_schema.sql (section 7), which restores 5 GB Pro and 50 GB Max.

begin;

CREATE OR REPLACE FUNCTION public.user_storage_quota_bytes(p_user_id uuid DEFAULT NULL::uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  DECLARE
    v_uid uuid := COALESCE(p_user_id, (SELECT auth.uid()));
    v_caller uuid := (SELECT auth.uid());
    v_role text := (SELECT auth.role());
    v_ent jsonb;
    v_plan text;
    v_status text;
    v_lapsed boolean;
  BEGIN
    IF v_uid IS NULL THEN
      RETURN 524288000; -- 500 MB default
    END IF;

    -- F410: a request made for an end user reads only its own quota (and so its own plan).
    IF (v_caller IS NOT NULL OR v_role IN ('anon', 'authenticated')) AND v_caller IS DISTINCT FROM v_uid THEN
      RAISE EXCEPTION 'unauthorized: cannot inspect the storage quota of another user' USING ERRCODE = '42501';
    END IF;

    IF to_regproc('public.entitlement_from') IS NOT NULL THEN
      EXECUTE 'SELECT public.entitlement_from(p) FROM public.user_profiles p WHERE p.user_id = $1'
        INTO v_ent USING v_uid;
    ELSE
      SELECT jsonb_build_object('plan', p.plan, 'status', 'active', 'lapsed', false)
        INTO v_ent
        FROM public.user_profiles p
        WHERE p.user_id = v_uid;
    END IF;

    IF v_ent IS NULL THEN
      RETURN 524288000;
    END IF;

    v_plan := lower(COALESCE(v_ent->>'plan', 'free'));
    v_status := lower(COALESCE(v_ent->>'status', 'free'));
    v_lapsed := COALESCE((v_ent->>'lapsed')::boolean, false);

    IF v_lapsed IS TRUE OR v_status = 'free' OR v_plan IN ('free', 'explorer') THEN
      RETURN 524288000;    -- 500 MB Free
    ELSIF v_plan IN ('plus', 'pro', 'professional', 'max', 'enterprise') THEN
      RETURN 2147483648;   -- 2 GB, every paid plan (F546)
    ELSE
      RETURN 524288000;
    END IF;
  END;
  $function$;

do $check$
begin
  if has_function_privilege('anon', 'public.user_storage_quota_bytes(uuid)', 'execute') then
    raise exception 'F546: anon can execute public.user_storage_quota_bytes';
  end if;
  if exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
             where p.oid = 'public.user_storage_quota_bytes(uuid)'::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
    raise exception 'F546: PUBLIC can execute public.user_storage_quota_bytes';
  end if;
end
$check$;

commit;
