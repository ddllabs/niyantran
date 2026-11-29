-- F428: signed-in users may read, but not write, the file-manager job and chunk tables.
--
-- Before: `authenticated` held SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER on all four
-- file-manager tables, and each table's one policy for `authenticated` covers every command on the user's own rows.
-- Through the API a signed-in user could therefore insert a `queued` row into `user_file_jobs` for their own file.
-- `user_file_claim` takes any queued job without looking at the billing flag or a hold, so `ingest-worker` would index
-- it at the platform's cost and never charge for it. The same user could rewrite a job's status, attempts or charges,
-- or write their own chunks and embeddings.
--
-- Every function that writes jobs or chunks is SECURITY DEFINER (`user_file_enqueue_indexing`, `user_file_job_cancel`,
-- `user_file_job_retry`, `user_file_claim`, `user_file_advance`, `user_file_settle_credits`), and `ingest-worker` writes
-- chunks as `service_role`. The website only reads the two tables (the jobs drawer and the source reader). So:
--   * `user_file_jobs` and `user_file_chunks`: `authenticated` keeps SELECT only.
--   * The job sequence: `authenticated` loses everything (no caller of its own inserts a job).
--   * `user_files` and `user_folders`: `authenticated` loses TRUNCATE, REFERENCES and TRIGGER, which nothing uses.
--     SELECT, INSERT, UPDATE and DELETE stay: the website writes these rows directly today. That the client can write a
--     file's size and upload status itself is F414.
-- Deleting a file still removes its jobs and chunks: the foreign keys' ON DELETE CASCADE runs as the table owner.
-- `service_role` and `postgres` are unchanged; `anon` already holds nothing (F412).
--
-- DOWN (only to undo a fault this change caused):
--   grant insert, update, delete, truncate, references, trigger on table public.user_file_jobs, public.user_file_chunks
--     to authenticated;
--   grant truncate, references, trigger on table public.user_files, public.user_folders to authenticated;
--   grant select, update, usage on sequence public.user_file_jobs_id_seq to authenticated;

revoke insert, update, delete, truncate, references, trigger on table public.user_file_jobs, public.user_file_chunks
  from authenticated;
revoke truncate, references, trigger on table public.user_files, public.user_folders from authenticated;
revoke all on sequence public.user_file_jobs_id_seq from authenticated;

-- Self-check: the migration raises, and so undoes everything, unless the grants are as stated.
do $$
declare
  t text;
begin
  foreach t in array array['public.user_file_jobs', 'public.user_file_chunks'] loop
    if not has_table_privilege('authenticated', t, 'select') then
      raise exception 'F428 self-check: authenticated lost SELECT on %', t;
    end if;
    if has_table_privilege('authenticated', t, 'insert') or has_table_privilege('authenticated', t, 'update')
       or has_table_privilege('authenticated', t, 'delete') or has_table_privilege('authenticated', t, 'truncate') then
      raise exception 'F428 self-check: authenticated can still write %', t;
    end if;
  end loop;
  foreach t in array array['public.user_files', 'public.user_folders'] loop
    if not (has_table_privilege('authenticated', t, 'select') and has_table_privilege('authenticated', t, 'insert')
            and has_table_privilege('authenticated', t, 'update') and has_table_privilege('authenticated', t, 'delete')) then
      raise exception 'F428 self-check: authenticated lost a privilege the website uses on %', t;
    end if;
    if has_table_privilege('authenticated', t, 'truncate') then
      raise exception 'F428 self-check: authenticated can still truncate %', t;
    end if;
  end loop;
  if has_sequence_privilege('authenticated', 'public.user_file_jobs_id_seq', 'usage,select,update') then
    raise exception 'F428 self-check: authenticated still holds the job sequence';
  end if;
  if not (has_table_privilege('service_role', 'public.user_file_jobs', 'insert')
          and has_table_privilege('service_role', 'public.user_file_jobs', 'update')
          and has_table_privilege('service_role', 'public.user_file_chunks', 'insert')
          and has_table_privilege('service_role', 'public.user_file_chunks', 'delete')) then
    raise exception 'F428 self-check: service_role lost its access to the job or chunk table';
  end if;
end $$;
