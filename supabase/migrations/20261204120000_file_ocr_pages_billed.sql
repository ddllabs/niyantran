-- F553: a re-index or a retry charges only for OCR pages not yet paid for.
--
-- Before: a private file's OCR pages are kept after indexing (F451, user_file_ocr_pages) and a re-index or a retry reuses
-- them without calling Mistral, but ingest-worker priced every stored page into the cost it settles, so the reader paid
-- for the same pages again (shown by the worker tests in ingest-worker/user-file-step_test.ts, F553).
--
-- After:
--   * user_file_ocr_pages.billed_at records when a settlement charged for the page (null: not yet charged).
--   * user_file_settle_credits marks the file's unbilled pages billed in the same transaction as the charge, so a page
--     is charged at most once, whatever happens between attempts. Its body is otherwise the one from 20261127100000
--     (hash-identical on NTER on 2026-12-04); its signature, SECURITY DEFINER, search_path and grants are unchanged.
--   * Pages stored before this migration are marked billed when no job for their file is queued or running: every
--     ended job settled for the pages it read. (On NTER on 2026-12-04: two files, 3 and 120 pages, read by jobs 4 and 6,
--     both completed and charged; no job active.)
--   * ingest-worker (deployed after this) reads billed_at and prices only unbilled pages.
--
-- Order: apply this, then deploy ingest-worker. Until the worker is deployed the old one still prices every stored
-- page, as before; this migration only adds the mark.
--
-- DOWN (only to undo a fault this change caused): deploy the previous ingest-worker first (it does not read billed_at),
-- then recreate user_file_settle_credits from 20261127100000 and drop the column.
--
-- APPLY on NTER: only with the owner's approval, by the route used since F410 (the connector's SQL as postgres, one
-- transaction), with the history row inserted by hand under 20261204120000 (never `supabase db push`).

begin;

alter table public.user_file_ocr_pages add column billed_at timestamptz;

update public.user_file_ocr_pages p
   set billed_at = p.created_at
 where p.billed_at is null
   and not exists (select 1 from public.user_file_jobs j where j.file_id = p.file_id and j.status in ('queued', 'running'));

CREATE OR REPLACE FUNCTION public.user_file_settle_credits(p_job_id bigint, p_actual_cost_paise bigint, p_final_status text DEFAULT 'completed'::text, p_ocr_pages integer DEFAULT NULL::integer, p_embed_tokens integer DEFAULT NULL::integer, p_actual_cost_usd numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE
  v_job RECORD;
  v_charge_paise bigint;
  v_ledger_id uuid := NULL;
  s public.credit_settings := private.credit_config();
BEGIN
  -- Lock job record
  SELECT * INTO v_job
  FROM public.user_file_jobs
  WHERE id = p_job_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'job_not_found: job % does not exist', p_job_id USING ERRCODE = 'P0002';
  END IF;

  -- Guard against duplicate settlement. F413: each attempt is settled once; a repeated call for the same attempt
  -- (attempt_count unchanged since the last settlement) charges nothing.
  IF (v_job.settled_attempt IS NOT NULL AND v_job.settled_attempt = v_job.attempt_count)
     OR (v_job.status = 'completed' AND v_job.credits_settled_paise > 0) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'success', true,
      'job_id', p_job_id,
      'credits_settled', v_job.credits_settled_paise,
      'credits_settled_paise', v_job.credits_settled_paise,
      'status', 'already_settled'
    );
  END IF;

  -- Authoritative calculation using database credit_settings if USD cost is provided,
  -- ensuring worker and database pricing cannot silently diverge if exchange rates change.
  IF p_actual_cost_usd IS NOT NULL THEN
    v_charge_paise := GREATEST(0, ROUND(p_actual_cost_usd * (s.usd_to_inr / s.inr_per_credit))::bigint);
  ELSE
    v_charge_paise := GREATEST(0, COALESCE(p_actual_cost_paise, 0));
  END IF;

  -- Atomic wallet lock & refresh
  PERFORM private.credit_refresh(v_job.user_id, now());

  -- If billable cost exists, execute ledger insert and wallet debit
  IF v_charge_paise > 0 THEN
    v_ledger_id := private.credit_entry(
      v_job.user_id,
      'charge',
      -v_charge_paise,
      NULL,
      'file_job:' || p_job_id,
      NULL,
      s.usd_to_inr,
      s.inr_per_credit,
      NULL,
      'Private file AI indexing job ' || p_job_id
    );

    -- FIFO lot deduction and debt attribution
    PERFORM private.credit_draw(v_job.user_id, v_charge_paise, v_ledger_id, 'charge', now());
  END IF;

  -- Mark hold as settled (immediately releases any unused reserved credits back to available balance)
  UPDATE public.credit_holds
  SET settled_at = now()
  WHERE user_id = v_job.user_id
    AND turn_key = 'file_job:' || p_job_id
    AND settled_at IS NULL;

  -- F553: the file's stored OCR pages are paid for by this charge (the worker priced only those not yet billed), so a
  -- later re-index or retry of the file is not charged for them again. Same transaction as the charge.
  UPDATE public.user_file_ocr_pages
  SET billed_at = now()
  WHERE file_id = v_job.file_id
    AND billed_at IS NULL;

  -- Update job record
  UPDATE public.user_file_jobs
  SET credits_settled_paise = COALESCE(credits_settled_paise, 0) + v_charge_paise,   -- F413: every attempt's charge
      settled_attempt = attempt_count,
      status = COALESCE(p_final_status, 'completed'),
      updated_at = now()
  WHERE id = p_job_id;

  RETURN jsonb_build_object(
    'ok', true,
    'success', true,
    'job_id', p_job_id,
    'credits_settled', v_charge_paise,
    'credits_settled_paise', v_charge_paise,
    'credits_refunded', GREATEST(0, v_job.credits_hold_paise - v_charge_paise),
    'refunded_paise', GREATEST(0, v_job.credits_hold_paise - v_charge_paise),
    'ledger_entry_id', v_ledger_id
  );
END;
$function$;

-- Self-check: the migration raises, and so undoes everything, unless the end state is as stated.
do $check$
declare
  v_set regprocedure := 'public.user_file_settle_credits(bigint,bigint,text,integer,integer,numeric)'::regprocedure;
begin
  if not exists (select 1 from pg_attribute where attrelid = 'public.user_file_ocr_pages'::regclass
                 and attname = 'billed_at' and not attisdropped) then
    raise exception 'F553 self-check: user_file_ocr_pages.billed_at is missing';
  end if;
  if not ((select prosrc from pg_proc where oid = v_set) ~ 'SET billed_at = now\(\)'
          and (select prosrc from pg_proc where oid = v_set) ~ 'settled_attempt = attempt_count') then
    raise exception 'F553 self-check: user_file_settle_credits lacks the billed mark or its F413 change';
  end if;
  if not (select prosecdef from pg_proc where oid = v_set) then
    raise exception 'F553 self-check: user_file_settle_credits must stay SECURITY DEFINER';
  end if;
  if not has_function_privilege('service_role', v_set, 'execute')
     or has_function_privilege('authenticated', v_set, 'execute')
     or has_function_privilege('anon', v_set, 'execute') then
    raise exception 'F553 self-check: user_file_settle_credits must be executable by service_role only';
  end if;
  if has_table_privilege('authenticated', 'public.user_file_ocr_pages', 'select')
     or has_table_privilege('anon', 'public.user_file_ocr_pages', 'select') then
    raise exception 'F553 self-check: user_file_ocr_pages must stay service_role only';
  end if;
end
$check$;

commit;
