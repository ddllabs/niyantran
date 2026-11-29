-- F453: the file manager stores only files the indexing worker can read.
--
-- Before: user_file_prepare_upload took any name and stored the MIME type the browser declared; the user-files bucket
-- has no allowed_mime_types. Any file could be uploaded, though only PDF, Word (.docx), Excel (.xlsx, .xls, .xlsm),
-- CSV, text and Markdown can be indexed (ingest-worker's user-file-step.ts, and the website's INDEXABLE_EXTENSIONS).
-- The developer, 2026-11-29: "If something can't be indexed, OCR'd, and embedded, there is no point in allowing the
-- upload."
--
-- After: user_file_prepare_upload refuses any other extension (SQLSTATE 22023, 'unsupported_file_type: ...') and stores
-- the canonical MIME type for the extension. Since F414 an object can be stored only under a pending row this function
-- made, so this is the gate; a bucket MIME list would only check the Content-Type the client sends. Files already
-- stored are unchanged. Otherwise the function is 20261126150000's, with F414's SECURITY DEFINER kept (a CREATE OR
-- REPLACE without it would drop it). Grants are kept by CREATE OR REPLACE.
--
-- DOWN (only to undo a fault this change caused): re-run the function from 20261126150000_file_manager_schema.sql, then
-- alter function public.user_file_prepare_upload(text, bigint, text, uuid) security definer.
--
-- APPLY on NTER: by the route used for F410 to F451 (the connector's SQL as postgres, one transaction), with the history
-- row inserted by hand under 20261129220000 (never `supabase db push`, F283).

CREATE OR REPLACE FUNCTION public.user_file_prepare_upload(p_name text, p_size_bytes bigint, p_mime_type text, p_folder_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid := (SELECT auth.uid());
  v_allowed_quota bigint;
  v_current_used bigint;
  v_file_id uuid := gen_random_uuid();
  v_storage_path text;
  v_clean_name text;
  v_ext text;
  v_mime text;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'unauthorized: session missing' USING ERRCODE = '42501';
  END IF;

  v_clean_name := trim(p_name);
  IF length(v_clean_name) = 0 OR length(v_clean_name) > 255 OR v_clean_name LIKE '%/%' THEN
    RAISE EXCEPTION 'invalid_file_name: file name must be 1-255 characters without slashes' USING ERRCODE = '22023';
  END IF;

  -- F453: only files the indexing worker can read are stored (the developer's decision: what AI cannot read is not
  -- uploaded). The type is taken from the name's extension, and the stored MIME type is the canonical one for it, not
  -- what the browser declared.
  v_ext := lower(substring(v_clean_name from '\.([^./]+)$'));
  v_mime := CASE v_ext
    WHEN 'pdf'  THEN 'application/pdf'
    WHEN 'docx' THEN 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    WHEN 'xlsx' THEN 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    WHEN 'xlsm' THEN 'application/vnd.ms-excel.sheet.macroEnabled.12'
    WHEN 'xls'  THEN 'application/vnd.ms-excel'
    WHEN 'csv'  THEN 'text/csv'
    WHEN 'txt'  THEN 'text/plain'
    WHEN 'md'   THEN 'text/markdown'
  END;
  IF v_mime IS NULL THEN
    RAISE EXCEPTION 'unsupported_file_type: only files AI can read can be uploaded (PDF, .docx, .xlsx, .xls, .xlsm, .csv, .txt, .md)'
      USING ERRCODE = '22023';
  END IF;

  IF p_size_bytes <= 0 OR p_size_bytes > 52428800 THEN
    RAISE EXCEPTION 'file_too_large: individual file size cannot exceed 50 MB (52,428,800 bytes)' USING ERRCODE = '22023';
  END IF;

  IF p_folder_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.user_folders
      WHERE id = p_folder_id AND user_id = v_user_id AND deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'folder_not_found: parent folder does not exist or is in trash' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(v_user_id::text));

  v_allowed_quota := public.user_storage_quota_bytes(v_user_id);

  SELECT COALESCE(SUM(size_bytes), 0) INTO v_current_used
  FROM public.user_files
  WHERE user_id = v_user_id
    AND upload_status <> 'upload_failed'
    AND NOT (upload_status = 'pending_upload' AND created_at < (now() - interval '2 hours'));

  IF v_current_used + p_size_bytes > v_allowed_quota THEN
    RAISE EXCEPTION 'quota_exceeded: upload of % bytes exceeds account storage quota of % bytes (current usage: % bytes)',
      p_size_bytes, v_allowed_quota, v_current_used USING ERRCODE = '54000';
  END IF;

  v_storage_path := v_user_id::text || '/' || v_file_id::text || '/' || v_clean_name;

  INSERT INTO public.user_files (
    id, user_id, folder_id, name, storage_path, mime_type, size_bytes,
    upload_status, index_status, created_at, updated_at
  ) VALUES (
    v_file_id, v_user_id, p_folder_id, v_clean_name, v_storage_path, v_mime, p_size_bytes,
    'pending_upload', 'not_indexed', now(), now()
  );

  RETURN jsonb_build_object(
    'ok', true,
    'file_id', v_file_id,
    'storage_path', v_storage_path,
    'quota_bytes', v_allowed_quota,
    'used_bytes', v_current_used + p_size_bytes
  );
END;
$function$;

-- Self-check: the migration raises, and so undoes everything, unless the end state is as stated.
do $$
begin
  if not (select prosecdef from pg_proc where oid = 'public.user_file_prepare_upload(text, bigint, text, uuid)'::regprocedure) then
    raise exception 'F453 self-check: user_file_prepare_upload must stay security definer';
  end if;
  if (select prosrc from pg_proc where oid = 'public.user_file_prepare_upload(text, bigint, text, uuid)'::regprocedure) !~ 'unsupported_file_type' then
    raise exception 'F453 self-check: user_file_prepare_upload must refuse unsupported file types';
  end if;
  if has_function_privilege('anon', 'public.user_file_prepare_upload(text, bigint, text, uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.user_file_prepare_upload(text, bigint, text, uuid)', 'execute') then
    raise exception 'F453 self-check: the grants on user_file_prepare_upload changed';
  end if;
end $$;
