-- F439: a PDF's indexing hold is set from its real page count before any OCR is paid for.
--
-- Before: user_file_enqueue_indexing holds 40 credits a page, and for a PDF whose page count is not known yet it guesses
-- the pages from the size (ceil(size / 60000)). A text PDF is small, so the guess is far too low: in the staged test on
-- NTER (2026-11-29) a 120-page PDF of 98 KB was held at 80 credits against an OCR cost of about 4,600. Settle charges in
-- full, so one long file could take a user well past their balance.
--
-- After: before reading a PDF, ingest-worker counts its pages and calls user_file_reserve_pages (new, service_role
-- only). For the worker holding the job it records user_file_jobs.total_pages (new), and when 40 credits a page is more
-- than the job's hold, it raises the hold to that, if the user's balance (less their other open holds, as
-- user_file_claim counts it) covers it. If it does not, the job fails with credits_exhausted before any OCR, its hold is
-- released and nothing is charged. A hold already large enough is left as it is. user_file_claim returns the job row,
-- so the worker reads total_pages from it and stops reading at the document's last page.
--
-- DOWN (only to undo a fault this change caused): drop function public.user_file_reserve_pages(bigint, text, integer);
-- alter table public.user_file_jobs drop column total_pages. The worker treats the missing function (PGRST202) as
-- before: it reads without raising the hold.
--
-- APPLY on NTER: by the route used for F410 to F438 (the connector's SQL as postgres, one transaction), with the history
-- row inserted by hand under 20261129230000 (never `supabase db push`, F283).

alter table public.user_file_jobs add column if not exists total_pages integer;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'user_file_jobs_total_pages_check') then
    alter table public.user_file_jobs add constraint user_file_jobs_total_pages_check check (total_pages is null or total_pages >= 1);
  end if;
end $$;

CREATE OR REPLACE FUNCTION public.user_file_reserve_pages(p_job_id bigint, p_worker_id text, p_pages integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE
  v_job RECORD;
  v_hold RECORD;
  v_need bigint;
  v_wallet public.credit_wallets;
  v_held numeric;
  v_has_hold boolean;
BEGIN
  IF p_pages IS NULL OR p_pages < 1 THEN
    RAISE EXCEPTION 'invalid_page_count: % pages', p_pages USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_job FROM public.user_file_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'job_not_found: job % does not exist', p_job_id USING ERRCODE = 'P0002';
  END IF;
  IF v_job.status <> 'running' OR v_job.claimed_by IS DISTINCT FROM p_worker_id THEN
    RAISE EXCEPTION 'fenced_out: worker % does not hold job %', p_worker_id, p_job_id USING ERRCODE = '55P03';
  END IF;

  UPDATE public.user_file_jobs SET total_pages = p_pages, updated_at = now() WHERE id = p_job_id;

  -- 40 credits a page, as user_file_enqueue_indexing estimates.
  v_need := p_pages::bigint * 40;

  SELECT * INTO v_hold FROM public.credit_holds h
  WHERE h.user_id = v_job.user_id AND h.turn_key = 'file_job:' || p_job_id AND h.settled_at IS NULL;
  v_has_hold := FOUND;

  IF v_has_hold AND v_hold.credits >= v_need THEN
    RETURN jsonb_build_object('ok', true, 'job_id', p_job_id, 'total_pages', p_pages, 'credits_hold', v_hold.credits);
  END IF;

  -- The balance less the user's other open holds, as user_file_claim counts it.
  PERFORM private.credit_refresh(v_job.user_id, now());
  v_wallet := private.credit_wallet(v_job.user_id);
  SELECT coalesce(sum(private.credit_current_amount(h.credits, h.inr_per_credit)), 0) INTO v_held
  FROM public.credit_holds h
  WHERE h.user_id = v_job.user_id
    AND h.turn_key <> 'file_job:' || p_job_id
    AND h.settled_at IS NULL
    AND h.expires_at > now()
    AND NOT h.shadow_blocked;

  IF v_wallet.balance - v_held < v_need THEN
    -- Nothing has been read yet: fail the job, release its hold, charge nothing.
    UPDATE public.user_file_jobs
    SET status = 'failed',
        error_message = format('credits_exhausted: %s pages need %s credits and the balance does not cover them', p_pages, v_need),
        lease_expires_at = now(),
        settled_attempt = attempt_count,
        updated_at = now()
    WHERE id = p_job_id;
    UPDATE public.credit_holds SET settled_at = now()
    WHERE user_id = v_job.user_id AND turn_key = 'file_job:' || p_job_id AND settled_at IS NULL;
    UPDATE public.user_files
    SET index_status = 'indexing_failed', index_error = 'credits_exhausted', updated_at = now()
    WHERE id = v_job.file_id;
    RETURN jsonb_build_object('ok', false, 'job_id', p_job_id, 'total_pages', p_pages, 'credits_needed', v_need,
                              'error', 'credits_exhausted');
  END IF;

  IF v_has_hold THEN
    UPDATE public.credit_holds SET credits = v_need
    WHERE user_id = v_job.user_id AND turn_key = 'file_job:' || p_job_id AND settled_at IS NULL;
  ELSE
    INSERT INTO public.credit_holds (user_id, turn_key, credits, inr_per_credit, expires_at, shadow_blocked)
    VALUES (v_job.user_id, 'file_job:' || p_job_id, v_need, (private.credit_config()).inr_per_credit,
            coalesce(v_job.lease_expires_at, now()) + interval '10 minutes', false)
    ON CONFLICT (user_id, turn_key) DO UPDATE
    SET credits = EXCLUDED.credits, expires_at = EXCLUDED.expires_at, settled_at = NULL, swept_at = NULL,
        shadow_blocked = false;
  END IF;
  UPDATE public.user_file_jobs SET credits_hold_paise = v_need WHERE id = p_job_id;

  RETURN jsonb_build_object('ok', true, 'job_id', p_job_id, 'total_pages', p_pages, 'credits_hold', v_need);
END;
$function$;

revoke all on function public.user_file_reserve_pages(bigint, text, integer) from public, anon, authenticated;
grant execute on function public.user_file_reserve_pages(bigint, text, integer) to service_role;

-- Self-check: the migration raises, and so undoes everything, unless the end state is as stated.
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'user_file_jobs'
                 and column_name = 'total_pages') then
    raise exception 'F439 self-check: user_file_jobs.total_pages is missing';
  end if;
  if has_function_privilege('authenticated', 'public.user_file_reserve_pages(bigint, text, integer)', 'execute')
     or has_function_privilege('anon', 'public.user_file_reserve_pages(bigint, text, integer)', 'execute')
     or not has_function_privilege('service_role', 'public.user_file_reserve_pages(bigint, text, integer)', 'execute') then
    raise exception 'F439 self-check: user_file_reserve_pages must be service_role only';
  end if;
end $$;
