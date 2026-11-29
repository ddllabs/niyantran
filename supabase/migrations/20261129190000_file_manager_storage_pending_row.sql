-- F414 (remaining part): a signed-in user can store an object in the user-files bucket only for a file row of theirs
-- that is waiting for its upload.
--
-- Before: the insert and update policies on storage.objects checked only that the object sat in the user's own folder
-- (`<uid>/...`). So a signed-in user could store objects with no file row at all, taking bucket space the quota never
-- counts (F414's quota counts user_files.size_bytes), and could overwrite an uploaded file's object after
-- user_file_complete_upload had recorded its size.
--
-- After:
--   * insert: also requires a user_files row of theirs whose storage_path is the object's name, with upload_status
--     'pending_upload' and not in the trash. The website's flow is unchanged: user_file_prepare_upload creates that row
--     before the client asks for a signed upload URL, which Storage grants only when this insert policy passes.
--   * update (an upsert onto an existing object): the same check on the new row, so an uploaded file's object can no
--     longer be replaced.
-- Unchanged: select and delete (own folder), the bucket, and every table policy.
--
-- DOWN (only to undo a fault this change caused): re-run 20261126150000_file_manager_schema.sql's
-- user_files_storage_insert and user_files_storage_update policies.
--
-- APPLY on NTER: by the route used for F410 to F415 (the connector's SQL as postgres, one transaction), with the history
-- row inserted by hand under 20261129190000 (never `supabase db push`, F283). Before applying, list objects in user-files
-- with no file row (read-only), for a decision on them; this change does not remove any.

drop policy if exists user_files_storage_insert on storage.objects;
create policy user_files_storage_insert on storage.objects as permissive for insert to authenticated
  with check (
    (bucket_id = 'user-files'::text)
    AND ((storage.foldername(objects.name))[1] = ( SELECT (auth.uid())::text AS uid))
    AND EXISTS (
      SELECT 1 FROM public.user_files f
      WHERE f.storage_path = objects.name
        AND f.user_id = ( SELECT auth.uid() AS uid)
        AND f.upload_status = 'pending_upload'
        AND f.deleted_at IS NULL));

drop policy if exists user_files_storage_update on storage.objects;
create policy user_files_storage_update on storage.objects as permissive for update to authenticated
  using ((bucket_id = 'user-files'::text) AND ((storage.foldername(objects.name))[1] = ( SELECT (auth.uid())::text AS uid)))
  with check (
    (bucket_id = 'user-files'::text)
    AND ((storage.foldername(objects.name))[1] = ( SELECT (auth.uid())::text AS uid))
    AND EXISTS (
      SELECT 1 FROM public.user_files f
      WHERE f.storage_path = objects.name
        AND f.user_id = ( SELECT auth.uid() AS uid)
        AND f.upload_status = 'pending_upload'
        AND f.deleted_at IS NULL));

-- Self-check: the migration raises, and so undoes everything, unless both policies require a pending file row.
do $$
begin
  if (select count(*) from pg_policies
      where schemaname = 'storage' and tablename = 'objects'
        and policyname in ('user_files_storage_insert', 'user_files_storage_update')
        and with_check ~ 'pending_upload' and with_check ~ 'user_files') <> 2 then
    raise exception 'F414 self-check: the user-files insert and update policies must require a pending file row';
  end if;
end $$;
