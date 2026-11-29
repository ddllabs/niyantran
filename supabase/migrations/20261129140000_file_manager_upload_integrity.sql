-- F414: the file manager records the stored object's real size, and the client cannot write size or status itself.
--
-- Before:
--   * `user_file_prepare_upload` reserved quota with the size the client stated, and `user_file_complete_upload` marked
--     the upload done without looking at the stored object: a client could state 1 byte, upload 50 MB, and the quota
--     (`user_storage_used_bytes`, F410) and the indexing hold (F413) both counted 1 byte.
--   * Both functions were SECURITY INVOKER, so `authenticated` needed INSERT and UPDATE on `user_files`; through the API
--     a signed-in user could therefore insert a row with any size, or set `size_bytes`, `upload_status` or the index
--     fields of their own rows directly.
--   * The website itself fell back to a direct insert when prepare failed for any reason, quota_exceeded included, and to
--     a direct "uploaded" update when completion failed.
--
-- After (this migration, with the website change in the same pull request):
--   * `user_file_complete_upload` is SECURITY DEFINER. Under the user's advisory lock (the one prepare takes) it requires
--     the file to be the caller's and pending, reads the stored object in the `user-files` bucket, refuses a missing
--     object (`object_missing`), one over 50 MB (`file_too_large`) or one that would pass the quota with its real size
--     (`quota_exceeded`), then records the real size. A second call on an uploaded file returns it unchanged.
--   * `user_file_prepare_upload` and `user_file_verify_index_validity` become SECURITY DEFINER with their bodies
--     unchanged; both already act only on the caller's (`auth.uid()`) rows.
--   * `authenticated` loses INSERT on `user_files`, and UPDATE on it except the columns the website edits: `name`,
--     `folder_id`, `deleted_at`, `deleted_by_folder_id`, `updated_at` and `artifact_meta` (its clean-up notes). Rows are
--     created by prepare, sizes and status are set by completion, and index fields by the definer functions and the
--     worker (`service_role`). SELECT and DELETE stay; `user_folders` is unchanged.
-- Grants on the three functions are unchanged (F412: `authenticated` and `service_role`).
--
-- DOWN (only to undo a fault this change caused): re-run 20261126150000_file_manager_schema.sql's
-- `user_file_complete_upload`; `alter function public.user_file_prepare_upload(text, bigint, text, uuid) security
-- invoker;` and the same for `public.user_file_verify_index_validity(uuid)`; `grant insert, update on table
-- public.user_files to authenticated;`.

alter function public.user_file_prepare_upload(text, bigint, text, uuid) security definer;
alter function public.user_file_verify_index_validity(uuid) security definer;

CREATE OR REPLACE FUNCTION public.user_file_complete_upload(p_file_id uuid, p_sha256 text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid := (SELECT auth.uid());
  v_file RECORD;
  v_size bigint;
  v_quota bigint;
  v_used bigint;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'unauthorized: session missing' USING ERRCODE = '42501';
  END IF;

  -- The same per-user lock user_file_prepare_upload takes, so two completions cannot both fit under the quota.
  PERFORM pg_advisory_xact_lock(hashtext(v_user_id::text));

  SELECT * INTO v_file
  FROM public.user_files
  WHERE id = p_file_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'file_not_found: reservation % does not exist or access denied', p_file_id USING ERRCODE = 'P0002';
  END IF;

  IF v_file.upload_status = 'uploaded' THEN
    RETURN jsonb_build_object('ok', true, 'file_id', p_file_id, 'status', 'uploaded', 'size_bytes', v_file.size_bytes);
  END IF;

  IF v_file.upload_status <> 'pending_upload' THEN
    RAISE EXCEPTION 'upload_not_pending: file % is %', p_file_id, v_file.upload_status USING ERRCODE = 'P0001';
  END IF;

  -- The real size is the stored object's, not the size the client stated at prepare.
  SELECT (o.metadata ->> 'size')::bigint INTO v_size
  FROM storage.objects o
  WHERE o.bucket_id = 'user-files' AND o.name = v_file.storage_path;

  IF v_size IS NULL THEN
    RAISE EXCEPTION 'object_missing: no stored object for this upload' USING ERRCODE = 'P0002';
  END IF;

  IF v_size <= 0 OR v_size > 52428800 THEN
    RAISE EXCEPTION 'file_too_large: individual file size cannot exceed 50 MB (52,428,800 bytes)' USING ERRCODE = '22023';
  END IF;

  v_quota := public.user_storage_quota_bytes(v_user_id);

  SELECT COALESCE(SUM(size_bytes), 0) INTO v_used
  FROM public.user_files
  WHERE user_id = v_user_id
    AND id <> p_file_id
    AND upload_status <> 'upload_failed'
    AND NOT (upload_status = 'pending_upload' AND created_at < (now() - interval '2 hours'));

  IF v_used + v_size > v_quota THEN
    RAISE EXCEPTION 'quota_exceeded: upload of % bytes exceeds account storage quota of % bytes (current usage: % bytes)',
      v_size, v_quota, v_used USING ERRCODE = '54000';
  END IF;

  UPDATE public.user_files
  SET upload_status = 'uploaded',
      size_bytes = v_size,
      sha256 = COALESCE(p_sha256, sha256),
      updated_at = now()
  WHERE id = p_file_id;

  RETURN jsonb_build_object('ok', true, 'file_id', p_file_id, 'status', 'uploaded', 'size_bytes', v_size);
END;
$function$;

revoke insert, update on table public.user_files from authenticated;
grant update (name, folder_id, deleted_at, deleted_by_folder_id, updated_at, artifact_meta) on table public.user_files
  to authenticated;

-- Self-check: the migration raises, and so undoes everything, unless the end state is as stated.
do $$
declare
  c text;
begin
  if has_table_privilege('authenticated', 'public.user_files', 'insert') then
    raise exception 'F414 self-check: authenticated can still insert user_files';
  end if;
  foreach c in array array['size_bytes', 'upload_status', 'storage_path', 'user_id', 'sha256', 'index_status',
                           'index_error', 'indexed_at', 'page_count', 'extract_hash', 'mime_type'] loop
    if has_column_privilege('authenticated', 'public.user_files', c, 'update') then
      raise exception 'F414 self-check: authenticated can still update user_files.%', c;
    end if;
  end loop;
  foreach c in array array['name', 'folder_id', 'deleted_at', 'deleted_by_folder_id', 'updated_at', 'artifact_meta'] loop
    if not has_column_privilege('authenticated', 'public.user_files', c, 'update') then
      raise exception 'F414 self-check: authenticated lost update on user_files.%, which the website edits', c;
    end if;
  end loop;
  if not (has_table_privilege('authenticated', 'public.user_files', 'select')
          and has_table_privilege('authenticated', 'public.user_files', 'delete')) then
    raise exception 'F414 self-check: authenticated lost select or delete on user_files';
  end if;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
             and p.proname in ('user_file_prepare_upload', 'user_file_complete_upload', 'user_file_verify_index_validity')
             and not p.prosecdef) then
    raise exception 'F414 self-check: prepare, complete and verify must all be SECURITY DEFINER';
  end if;
  if not has_function_privilege('authenticated', 'public.user_file_complete_upload(uuid, text)', 'execute')
     or has_function_privilege('anon', 'public.user_file_complete_upload(uuid, text)', 'execute') then
    raise exception 'F414 self-check: the grants on user_file_complete_upload changed';
  end if;
end $$;
