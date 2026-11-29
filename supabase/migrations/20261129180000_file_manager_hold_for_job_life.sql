-- F415 part 1: a file job's credit hold lasts the life of the job, and the worker starts only billed, reserved work.
--
-- Before:
--   * `user_file_enqueue_indexing` and `user_file_job_retry` reserved the job's credits for a flat 30 minutes, and
--     nothing extended the hold. A job can wait in the queue longer (2 run at once, 1 per user) or run longer over
--     several slices, so the hold lapsed, the credits could be spent elsewhere, and `user_file_settle_credits` still
--     charged the job in full: the user could go into debt.
--   * `user_file_claim` checked neither the billing flag nor a hold. Since F429 only the definer functions create
--     jobs, and they always hold; but switching the flag off did not stop jobs already queued.
--
-- After:
--   * A queued job's hold lasts 24 hours (enqueue and retry; their bodies are otherwise unchanged).
--   * `user_file_claim` returns nothing while `file_indexing_billing` is off. For each job it takes, the hold must be
--     live; a lapsed one is reserved again when the user's balance covers it, else the job fails with
--     `credits_exhausted`, its hold is released and nothing is charged. A claimed job's hold then expires 10 minutes
--     after its lease.
--   * `user_file_advance` renews the hold with the lease (unchanged otherwise).
--   * `user_file_heartbeat(job, worker)` (new, `service_role` only) renews the lease and the hold during a long step;
--     a worker that no longer holds the job is refused (`fenced_out`).
-- Unchanged: signatures, grants (CREATE OR REPLACE keeps them), the hold estimate and the charge arithmetic.
--
-- DOWN (only to undo a fault this change caused): re-run 20261127100000_file_manager_credit_fixes.sql's
-- `user_file_enqueue_indexing` and `user_file_job_retry`, and 20261126150000_file_manager_schema.sql's `user_file_claim`
-- and `user_file_advance`; `drop function public.user_file_heartbeat(bigint, text);`.
--
-- APPLY on NTER: by the route used for F410 to F414 (the connector's SQL as postgres, one transaction), with the history
-- row inserted by hand under 20261129180000 (never `supabase db push`, F283). The `file_indexing_billing` flag stays
-- off; `ingest-worker` must be redeployed for the heartbeat (it tolerates the function being absent).

CREATE OR REPLACE FUNCTION public.user_file_enqueue_indexing(p_file_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid := (SELECT auth.uid());
  v_file RECORD;
  v_job_id bigint;
  v_hold_paise bigint;
  v_wallet public.credit_wallets;
  v_held numeric;
  v_available numeric;
  s public.credit_settings := private.credit_config();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated: authentication required' USING ERRCODE = '42501';
  END IF;

  -- Server-side feature gate: Fail-closed if indexing & billing is not explicitly activated
  IF NOT COALESCE((SELECT (value = 'true'::jsonb) FROM public.app_flags WHERE key = 'file_indexing_billing'), false) THEN
    RAISE EXCEPTION 'feature_disabled: AI indexing and billing is temporarily disabled pending production rollout' USING ERRCODE = '55000';
  END IF;

  -- Verify file ownership and upload readiness
  SELECT * INTO v_file
  FROM public.user_files
  WHERE id = p_file_id AND user_id = v_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'file_not_found: file % does not exist or access denied', p_file_id USING ERRCODE = 'P0002';
  END IF;

  IF v_file.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'file_trashed: cannot index a file in trash' USING ERRCODE = 'P0001';
  END IF;

  IF v_file.upload_status <> 'uploaded' THEN
    RAISE EXCEPTION 'upload_not_complete: file % is %', p_file_id, v_file.upload_status USING ERRCODE = 'P0001';
  END IF;

  -- Guard against duplicate concurrent active jobs for the same file
  IF EXISTS (
    SELECT 1 FROM public.user_file_jobs
    WHERE file_id = p_file_id AND status IN ('queued', 'running')
  ) THEN
    RAISE EXCEPTION 'duplicate_job: an indexing job is already active for file %', p_file_id USING ERRCODE = '23505';
  END IF;

  -- Calculate server-authoritative hold estimate (40 credits / ₹0.40 per estimated page, min 1 page)
  v_hold_paise := GREATEST(
    1,
    COALESCE(
      v_file.page_count,
      CEIL(COALESCE(v_file.size_bytes, 60000)::numeric / 60000.0)::bigint
    )
  ) * 40;

  -- Atomic wallet refresh and lock
  PERFORM private.credit_refresh(v_user_id, now());
  v_wallet := private.credit_wallet(v_user_id);

  -- Calculate current active holds
  SELECT coalesce(sum(private.credit_current_amount(h.credits, h.inr_per_credit)), 0) INTO v_held
  FROM public.credit_holds h
  WHERE h.user_id = v_user_id
    AND h.settled_at IS NULL
    AND h.expires_at > now()
    AND NOT h.shadow_blocked;

  v_available := v_wallet.balance - v_held;

  -- Enforce pre-flight balance check
  IF v_available < v_hold_paise THEN
    RAISE EXCEPTION 'credits_exhausted: available % credits is less than required hold % credits',
      v_available, v_hold_paise USING ERRCODE = 'P0001';
  END IF;

  -- Create job with authoritative hold amount. F413: the unique index user_file_jobs_one_active_per_file allows one
  -- queued or running job per file; a concurrent call that passed the check above stops here.
  BEGIN
  INSERT INTO public.user_file_jobs (
    file_id,
    user_id,
    status,
    step,
    credits_hold_paise,
    credits_settled_paise
  )
  VALUES (
    p_file_id,
    v_user_id,
    'queued',
    'ocr',
    v_hold_paise,
    0
  )
  RETURNING id INTO v_job_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'duplicate_job: an indexing job is already active for file %', p_file_id USING ERRCODE = '23505';
  END;

  -- Create atomic reservation in public.credit_holds (F415: kept while the job waits in the queue, up to 24 hours)
  INSERT INTO public.credit_holds (
    user_id,
    turn_key,
    credits,
    inr_per_credit,
    expires_at,
    shadow_blocked
  )
  VALUES (
    v_user_id,
    'file_job:' || v_job_id,
    v_hold_paise,
    s.inr_per_credit,
    now() + interval '24 hours',
    false
  );

  -- Sync file status
  UPDATE public.user_files
  SET index_status = 'indexing_queued', updated_at = now()
  WHERE id = p_file_id;

  RETURN jsonb_build_object(
    'ok', true,
    'success', true,
    'job_id', v_job_id,
    'file_id', p_file_id,
    'status', 'queued',
    'credits_hold_paise', v_hold_paise,
    'available_balance', v_available - v_hold_paise
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.user_file_job_retry(p_job_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid := (SELECT auth.uid());
  v_job RECORD;
  v_hold_paise bigint;
  v_wallet public.credit_wallets;
  v_held numeric;
  v_available numeric;
  s public.credit_settings := private.credit_config();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated: authentication required' USING ERRCODE = '42501';
  END IF;

  -- Server-side feature gate: Fail-closed if indexing & billing is not explicitly activated
  IF NOT COALESCE((SELECT (value = 'true'::jsonb) FROM public.app_flags WHERE key = 'file_indexing_billing'), false) THEN
    RAISE EXCEPTION 'feature_disabled: AI indexing and billing is temporarily disabled pending production rollout' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO v_job
  FROM public.user_file_jobs
  WHERE id = p_job_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'job_not_found: job % does not exist or access denied', p_job_id USING ERRCODE = 'P0002';
  END IF;

  IF v_job.status <> 'failed' THEN
    RAISE EXCEPTION 'job_not_retryable: only failed jobs can be retried (current status %)', v_job.status USING ERRCODE = 'P0001';
  END IF;

  IF v_job.attempt_count >= v_job.max_attempts THEN
    RAISE EXCEPTION 'max_attempts_exceeded: job % has reached max attempts %', p_job_id, v_job.max_attempts USING ERRCODE = 'P0001';
  END IF;

  v_hold_paise := GREATEST(1, COALESCE(v_job.credits_hold_paise, 40));

  -- Atomic wallet refresh and lock
  PERFORM private.credit_refresh(v_user_id, now());
  v_wallet := private.credit_wallet(v_user_id);

  SELECT coalesce(sum(private.credit_current_amount(h.credits, h.inr_per_credit)), 0) INTO v_held
  FROM public.credit_holds h
  WHERE h.user_id = v_user_id
    AND h.settled_at IS NULL
    AND h.expires_at > now()
    AND NOT h.shadow_blocked;

  v_available := v_wallet.balance - v_held;

  IF v_available < v_hold_paise THEN
    RAISE EXCEPTION 'credits_exhausted: available % credits is less than required hold % credits',
      v_available, v_hold_paise USING ERRCODE = 'P0001';
  END IF;

  -- Re-arm or insert hold
  INSERT INTO public.credit_holds (
    user_id,
    turn_key,
    credits,
    inr_per_credit,
    expires_at,
    shadow_blocked
  )
  VALUES (
    v_user_id,
    'file_job:' || p_job_id,
    v_hold_paise,
    s.inr_per_credit,
    now() + interval '24 hours',
    false
  )
  ON CONFLICT (user_id, turn_key) DO UPDATE
  SET credits = v_hold_paise,
      inr_per_credit = s.inr_per_credit,   -- F413: at the current rate, as reserve_turn_credits does
      expires_at = now() + interval '24 hours',
      settled_at = NULL,
      swept_at = NULL,                     -- F413: armed again, so not yet swept
      shadow_blocked = false;

  -- Reset job state to queued. F413: refused if another job for the file is already active.
  BEGIN
  UPDATE public.user_file_jobs
  SET status = 'queued',
      step = 'ocr',
      error_message = NULL,
      updated_at = now()
  WHERE id = p_job_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'duplicate_job: an indexing job is already active for file %', v_job.file_id USING ERRCODE = '23505';
  END;

  -- Sync file status
  UPDATE public.user_files
  SET index_status = 'indexing_queued', updated_at = now()
  WHERE id = v_job.file_id;

  RETURN jsonb_build_object(
    'ok', true,
    'success', true,
    'job_id', p_job_id,
    'status', 'queued'
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.user_file_claim(p_worker_id text, p_limit integer DEFAULT 1, p_lease_seconds integer DEFAULT 300)
 RETURNS SETOF user_file_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE
  v_max_user_file_running int := 2;
  v_max_per_user int := 1;
  v_current_running int;
  v_lease_duration interval := (COALESCE(p_lease_seconds, 300) || ' seconds')::interval;
  v_want int;
  v_got int := 0;
  v_cand RECORD;
  v_hold RECORD;
  v_wallet public.credit_wallets;
  v_held numeric;
  v_need bigint;
  v_row public.user_file_jobs;
  s public.credit_settings := private.credit_config();
BEGIN
  -- F415: the billing flag gates the worker as it gates enqueue and retry.
  IF NOT COALESCE((SELECT (value = 'true'::jsonb) FROM public.app_flags WHERE key = 'file_indexing_billing'), false) THEN
    RETURN;
  END IF;

  -- Read settings
  SELECT user_file_max_running, max_running_per_user
  INTO v_max_user_file_running, v_max_per_user
  FROM public.ingest_settings LIMIT 1;

  v_max_user_file_running := COALESCE(v_max_user_file_running, 2);
  v_max_per_user := COALESCE(v_max_per_user, 1);

  -- Count currently active jobs with valid leases
  SELECT COUNT(*) INTO v_current_running
  FROM public.user_file_jobs
  WHERE status = 'running' AND lease_expires_at > now();

  v_want := LEAST(COALESCE(p_limit, 1), v_max_user_file_running - v_current_running);
  IF v_want <= 0 THEN
    RETURN; -- Pool is full
  END IF;

  FOR v_cand IN
    SELECT j.id, j.user_id, j.file_id, j.credits_hold_paise
    FROM public.user_file_jobs j
    WHERE (j.status = 'queued' OR (j.status = 'running' AND j.lease_expires_at <= now()))
      AND j.attempt_count < j.max_attempts
    ORDER BY j.created_at ASC
    LIMIT v_want * 10
    FOR UPDATE SKIP LOCKED
  LOOP
    EXIT WHEN v_got >= v_want;

    -- Fair share: the user must not exceed max_running_per_user (counted again, as this loop may have claimed one).
    IF (SELECT COUNT(*) FROM public.user_file_jobs u
        WHERE u.user_id = v_cand.user_id AND u.status = 'running' AND u.lease_expires_at > now()) >= v_max_per_user THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_hold
    FROM public.credit_holds h
    WHERE h.user_id = v_cand.user_id AND h.turn_key = 'file_job:' || v_cand.id;

    IF NOT FOUND OR v_hold.settled_at IS NOT NULL OR v_hold.swept_at IS NOT NULL OR v_hold.expires_at <= now()
       OR v_hold.shadow_blocked THEN
      -- F415: the hold lapsed. Reserve again if the balance covers it; otherwise fail the job and charge nothing.
      v_need := GREATEST(1, COALESCE(v_cand.credits_hold_paise, 40));
      PERFORM private.credit_refresh(v_cand.user_id, now());
      v_wallet := private.credit_wallet(v_cand.user_id);
      SELECT coalesce(sum(private.credit_current_amount(h.credits, h.inr_per_credit)), 0) INTO v_held
      FROM public.credit_holds h
      WHERE h.user_id = v_cand.user_id
        AND h.turn_key <> 'file_job:' || v_cand.id
        AND h.settled_at IS NULL
        AND h.expires_at > now()
        AND NOT h.shadow_blocked;

      IF v_wallet.balance - v_held < v_need THEN
        UPDATE public.user_file_jobs
        SET status = 'failed',
            error_message = 'credits_exhausted: the credits reserved for this job lapsed and the balance no longer covers it',
            lease_expires_at = now(),
            updated_at = now()
        WHERE id = v_cand.id;
        UPDATE public.credit_holds
        SET settled_at = now()
        WHERE user_id = v_cand.user_id AND turn_key = 'file_job:' || v_cand.id AND settled_at IS NULL;
        UPDATE public.user_files
        SET index_status = 'indexing_failed', index_error = 'credits_exhausted', updated_at = now()
        WHERE id = v_cand.file_id;
        CONTINUE;
      END IF;

      INSERT INTO public.credit_holds (user_id, turn_key, credits, inr_per_credit, expires_at, shadow_blocked)
      VALUES (v_cand.user_id, 'file_job:' || v_cand.id, v_need, s.inr_per_credit,
              now() + v_lease_duration + interval '10 minutes', false)
      ON CONFLICT (user_id, turn_key) DO UPDATE
      SET credits = EXCLUDED.credits,
          inr_per_credit = EXCLUDED.inr_per_credit,
          expires_at = EXCLUDED.expires_at,
          settled_at = NULL,
          swept_at = NULL,
          shadow_blocked = false;
    ELSE
      -- F415: from now on the hold follows the lease (renewed by user_file_advance and user_file_heartbeat).
      UPDATE public.credit_holds
      SET expires_at = now() + v_lease_duration + interval '10 minutes'
      WHERE user_id = v_cand.user_id AND turn_key = 'file_job:' || v_cand.id;
    END IF;

    UPDATE public.user_file_jobs uj
    SET status = 'running',
        claimed_by = p_worker_id,
        claimed_at = now(),
        lease_expires_at = now() + v_lease_duration,
        attempt_count = uj.attempt_count + 1,
        updated_at = now()
    WHERE uj.id = v_cand.id
    RETURNING uj.* INTO v_row;

    v_got := v_got + 1;
    RETURN NEXT v_row;
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.user_file_advance(p_job_id bigint, p_worker_id text, p_step text, p_status text, p_error text DEFAULT NULL::text, p_page_count integer DEFAULT NULL::integer, p_extract_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_job RECORD;
  v_file_index_status text;
BEGIN
  SELECT * INTO v_job
  FROM public.user_file_jobs
  WHERE id = p_job_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'job_not_found: job % does not exist', p_job_id USING ERRCODE = 'P0002';
  END IF;

  IF v_job.claimed_by IS DISTINCT FROM p_worker_id AND v_job.status = 'running' AND v_job.lease_expires_at > now() THEN
    RAISE EXCEPTION 'fenced_out: worker % does not hold active lease on job %', p_worker_id, p_job_id USING ERRCODE = '55P03';
  END IF;

  UPDATE public.user_file_jobs
  SET step = p_step,
      status = p_status,
      error_message = p_error,
      lease_expires_at = CASE WHEN p_status IN ('completed', 'failed', 'cancelled') THEN now() ELSE now() + interval '300 seconds' END,
      updated_at = now()
  WHERE id = p_job_id;

  -- F415: the job's credit hold follows its lease: renewed with it, so the credits stay reserved while the worker
  -- runs, and lapsing 10 minutes after a dead worker's lease. A terminal status leaves it for settlement.
  IF p_status NOT IN ('completed', 'failed', 'cancelled') THEN
    UPDATE public.credit_holds
    SET expires_at = now() + interval '300 seconds' + interval '10 minutes'
    WHERE user_id = v_job.user_id AND turn_key = 'file_job:' || p_job_id AND settled_at IS NULL AND swept_at IS NULL;
  END IF;

  -- Sync user_files.index_status
  IF p_status = 'completed' THEN
    v_file_index_status := 'indexed';
  ELSIF p_status = 'failed' THEN
    v_file_index_status := 'indexing_failed';
  ELSIF p_step = 'ocr' THEN
    v_file_index_status := 'indexing_extracting';
  ELSIF p_step IN ('compose', 'chunk', 'embed') THEN
    v_file_index_status := 'indexing_chunking';
  ELSE
    v_file_index_status := 'indexing_queued';
  END IF;

  UPDATE public.user_files
  SET index_status = v_file_index_status,
      index_error = p_error,
      indexed_at = CASE WHEN p_status = 'completed' THEN now() ELSE indexed_at END,
      page_count = COALESCE(p_page_count, page_count),
      extract_hash = COALESCE(p_extract_hash, extract_hash),
      updated_at = now()
  WHERE id = v_job.file_id;

  RETURN jsonb_build_object(
    'ok', true,
    'job_id', p_job_id,
    'status', p_status,
    'step', p_step,
    'file_index_status', v_file_index_status
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.user_file_heartbeat(p_job_id bigint, p_worker_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_job RECORD;
BEGIN
  SELECT * INTO v_job
  FROM public.user_file_jobs
  WHERE id = p_job_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'job_not_found: job % does not exist', p_job_id USING ERRCODE = 'P0002';
  END IF;

  IF v_job.status <> 'running' OR v_job.claimed_by IS DISTINCT FROM p_worker_id THEN
    RAISE EXCEPTION 'fenced_out: worker % does not hold job %', p_worker_id, p_job_id USING ERRCODE = '55P03';
  END IF;

  UPDATE public.user_file_jobs
  SET lease_expires_at = now() + interval '300 seconds',
      updated_at = now()
  WHERE id = p_job_id;

  UPDATE public.credit_holds
  SET expires_at = now() + interval '300 seconds' + interval '10 minutes'
  WHERE user_id = v_job.user_id AND turn_key = 'file_job:' || p_job_id AND settled_at IS NULL AND swept_at IS NULL;

  RETURN jsonb_build_object('ok', true, 'job_id', p_job_id, 'lease_expires_at', now() + interval '300 seconds');
END;
$function$;

revoke all on function public.user_file_heartbeat(bigint, text) from public, anon, authenticated;
grant execute on function public.user_file_heartbeat(bigint, text) to service_role;

-- Self-check: the migration raises, and so undoes everything, unless the end state is as stated.
do $$
declare
  f text;
begin
  if (select prosrc from pg_proc where oid = 'public.user_file_claim(text, integer, integer)'::regprocedure)
     !~ 'file_indexing_billing' then
    raise exception 'F415 self-check: user_file_claim does not check the billing flag';
  end if;
  foreach f in array array['public.user_file_claim(text, integer, integer)',
                           'public.user_file_advance(bigint, text, text, text, text, integer, text)',
                           'public.user_file_heartbeat(bigint, text)'] loop
    if (select prosrc from pg_proc where oid = f::regprocedure) !~ 'credit_holds' then
      raise exception 'F415 self-check: % does not keep the hold', f;
    end if;
  end loop;
  foreach f in array array['public.user_file_enqueue_indexing(uuid)', 'public.user_file_job_retry(bigint)'] loop
    if (select prosrc from pg_proc where oid = f::regprocedure) !~ 'interval ''24 hours''' then
      raise exception 'F415 self-check: % still holds for 30 minutes', f;
    end if;
  end loop;
  if has_function_privilege('authenticated', 'public.user_file_heartbeat(bigint, text)', 'execute')
     or has_function_privilege('anon', 'public.user_file_heartbeat(bigint, text)', 'execute')
     or not has_function_privilege('service_role', 'public.user_file_heartbeat(bigint, text)', 'execute') then
    raise exception 'F415 self-check: user_file_heartbeat must be service_role only';
  end if;
  if has_function_privilege('authenticated', 'public.user_file_claim(text, integer, integer)', 'execute') then
    raise exception 'F415 self-check: the grants on user_file_claim changed';
  end if;
end $$;
