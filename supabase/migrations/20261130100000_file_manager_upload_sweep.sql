-- F436: abandoned uploads are swept, behind a switch that is off.
--
-- Before: an upload reserves a pending_upload row in user_files (user_file_prepare_upload) and its object may then be
-- stored under it (F414). An upload that never completes keeps both. After 2 hours the row no longer counts against the
-- user's quota, so the object takes storage that nobody is charged for, and nothing ever removes it.
--
-- After: two service_role-only functions let ingest-worker sweep them when it is idle.
--   user_file_sweep_candidates(p_older_than_hours, p_limit): pending_upload rows older than p_older_than_hours (at least
--     24), oldest first, at most p_limit (1 to 500), with their storage paths. Nothing while the app_flags row
--     file_upload_sweep is not true.
--   user_file_sweep_forget(p_file_ids): deletes those of the given rows that are still pending_upload and older than 24
--     hours, and returns how many. The worker removes the objects through the Storage API first and forgets only the
--     rows whose object is gone, so a failed removal leaves the row for the next sweep, never an object without a row.
-- The switch: no file_upload_sweep row exists after this migration. Turning the sweep on is inserting it with value
-- true, its own decision; deleting the row turns it off.
--
-- DOWN (only to undo a fault this change caused): drop function public.user_file_sweep_candidates(integer, integer);
-- drop function public.user_file_sweep_forget(uuid[]). The worker treats the missing functions (PGRST202) as a sweep
-- with nothing to do.
--
-- APPLY on NTER: by the route used for F410 to F453 (the connector's SQL as postgres, one transaction), with the history
-- row inserted by hand under 20261130100000 (never `supabase db push`, F283).

CREATE OR REPLACE FUNCTION public.user_file_sweep_candidates(p_older_than_hours integer DEFAULT 24, p_limit integer DEFAULT 100)
 RETURNS TABLE(id uuid, storage_path text)
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_older_than_hours IS NULL OR p_older_than_hours < 24 THEN
    RAISE EXCEPTION 'invalid_age: a sweep takes uploads at least 24 hours old, not %', p_older_than_hours USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'invalid_limit: % (1 to 500)', p_limit USING ERRCODE = '22023';
  END IF;
  IF NOT COALESCE((SELECT (f.value = 'true'::jsonb) FROM public.app_flags f WHERE f.key = 'file_upload_sweep'), false) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT u.id, u.storage_path FROM public.user_files u
     WHERE u.upload_status = 'pending_upload'
       AND u.created_at < now() - make_interval(hours => p_older_than_hours)
     ORDER BY u.created_at, u.id
     LIMIT p_limit;
END
$function$;

CREATE OR REPLACE FUNCTION public.user_file_sweep_forget(p_file_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_count integer;
BEGIN
  IF NOT COALESCE((SELECT (f.value = 'true'::jsonb) FROM public.app_flags f WHERE f.key = 'file_upload_sweep'), false) THEN
    RETURN 0;
  END IF;
  IF p_file_ids IS NULL OR cardinality(p_file_ids) = 0 THEN
    RETURN 0;
  END IF;
  IF cardinality(p_file_ids) > 500 THEN
    RAISE EXCEPTION 'invalid_limit: % ids (at most 500)', cardinality(p_file_ids) USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.user_files u
   WHERE u.id = ANY (p_file_ids)
     AND u.upload_status = 'pending_upload'
     AND u.created_at < now() - interval '24 hours';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$function$;

revoke all on function public.user_file_sweep_candidates(integer, integer) from public, anon, authenticated;
revoke all on function public.user_file_sweep_forget(uuid[]) from public, anon, authenticated;
grant execute on function public.user_file_sweep_candidates(integer, integer) to service_role;
grant execute on function public.user_file_sweep_forget(uuid[]) to service_role;
