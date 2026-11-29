-- F434: a long file is indexed over several worker slices without spending its attempts or waiting out its lease.
--
-- Before: ingest-worker gives a file job about 100 seconds per run. A slice that ran out of time checkpointed with
-- user_file_advance(..., 'running'), which set a fresh 300-second lease, so the next slice waited for that lease to
-- lapse and user_file_claim then took it as a new attempt. A job allows 3 attempts, so after its third slice a long
-- PDF stayed 'running' and was never claimed again: its file stayed "indexing" and its credits were never settled.
--
-- After:
--   * user_file_jobs.checkpointed (new, default false) marks a job paused at a slice's end.
--   * user_file_checkpoint(job, worker, step, page_count) (new, service_role only): for the worker holding the job,
--     records the step as user_file_advance does (renewing the credit hold, F415), then releases the lease at once and
--     marks the job checkpointed. Another worker is refused (fenced_out). The job stays 'running', so the user's Cancel
--     still refuses it (a started job runs to the end and is billed, F413).
--   * user_file_claim takes a checkpointed job like any job whose lease lapsed, without adding an attempt, even when
--     its count has reached max_attempts, and clears the mark. A crash (a lease lapsing with no checkpoint) still adds
--     one. Otherwise unchanged from 20261129180000_file_manager_hold_for_job_life.
-- The worker uses user_file_checkpoint when it exists and falls back to user_file_advance, so either order of apply and
-- deploy is safe.
--
-- DOWN (only to undo a fault this change caused): re-run 20261129180000_file_manager_hold_for_job_life.sql's
-- user_file_claim; drop function public.user_file_checkpoint(bigint, text, text, integer); alter table
-- public.user_file_jobs drop column checkpointed.
--
-- APPLY on NTER: by the route used for F410 to F415 (the connector's SQL as postgres, one transaction), with the history
-- row inserted by hand under 20261129200000 (never `supabase db push`, F283).

alter table public.user_file_jobs add column if not exists checkpointed boolean not null default false;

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
      -- F434: a job paused at a slice's end resumes whatever its attempt count; only a crash counts as an attempt.
      AND (j.attempt_count < j.max_attempts OR j.checkpointed)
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
        attempt_count = uj.attempt_count + CASE WHEN uj.checkpointed THEN 0 ELSE 1 END,
        checkpointed = false,
        updated_at = now()
    WHERE uj.id = v_cand.id
    RETURNING uj.* INTO v_row;

    v_got := v_got + 1;
    RETURN NEXT v_row;
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.user_file_checkpoint(p_job_id bigint, p_worker_id text, p_step text,
  p_page_count integer DEFAULT NULL::integer)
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

  -- The step and page count as user_file_advance records them (it also renews the credit hold, F415).
  PERFORM public.user_file_advance(p_job_id, p_worker_id, p_step, 'running', NULL, p_page_count, NULL);

  -- Paused, not crashed: the lease is released now, so the next slice need not wait it out, and the claim that resumes
  -- the job does not count an attempt.
  UPDATE public.user_file_jobs
  SET lease_expires_at = now(),
      checkpointed = true,
      updated_at = now()
  WHERE id = p_job_id;

  RETURN jsonb_build_object('ok', true, 'job_id', p_job_id, 'step', p_step, 'checkpointed', true);
END;
$function$;

revoke all on function public.user_file_checkpoint(bigint, text, text, integer) from public, anon, authenticated;
grant execute on function public.user_file_checkpoint(bigint, text, text, integer) to service_role;

-- Self-check: the migration raises, and so undoes everything, unless the end state is as stated.
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'user_file_jobs'
                 and column_name = 'checkpointed') then
    raise exception 'F434 self-check: user_file_jobs.checkpointed is missing';
  end if;
  if (select prosrc from pg_proc where oid = 'public.user_file_claim(text, integer, integer)'::regprocedure) !~ 'checkpointed'
     or (select prosrc from pg_proc where oid = 'public.user_file_claim(text, integer, integer)'::regprocedure) !~ 'file_indexing_billing' then
    raise exception 'F434 self-check: user_file_claim must keep F415''s checks and resume checkpointed jobs';
  end if;
  if has_function_privilege('authenticated', 'public.user_file_checkpoint(bigint, text, text, integer)', 'execute')
     or has_function_privilege('anon', 'public.user_file_checkpoint(bigint, text, text, integer)', 'execute')
     or not has_function_privilege('service_role', 'public.user_file_checkpoint(bigint, text, text, integer)', 'execute') then
    raise exception 'F434 self-check: user_file_checkpoint must be service_role only';
  end if;
  if has_function_privilege('authenticated', 'public.user_file_claim(text, integer, integer)', 'execute') then
    raise exception 'F434 self-check: the grants on user_file_claim changed';
  end if;
end $$;
