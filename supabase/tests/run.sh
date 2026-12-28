#!/usr/bin/env bash
# Run the SQL authorization fixtures against a disposable local PostgreSQL.
# Never point this at a hosted Supabase project: AGENTS.md requires a
# disposable local database for SQL authorization and migration checks, and
# several fixtures deliberately attempt privilege escalation and DDL.
#
#   ./supabase/tests/run.sh              # every fixture
#   ./supabase/tests/run.sh profile_authority conversation_ownership
#   SQL_SHARD=1/2 ./supabase/tests/run.sh   # every other fixture, from the first (CI runs two shards; F456)
#
# Requires Docker with two containers already running:
#   niyantran-recovery-db     postgres:17-alpine       (no pgvector)
#   niyantran-corpus-test-db  pgvector/pgvector:0.8.7-pg17 (pgvector 0.8.7, pinned: F559)
# created as CI creates them (.github/workflows/ci.yml), with 256 MB of /dev/shm (F558):
#   docker run -d --name niyantran-recovery-db --shm-size=256m -e POSTGRES_PASSWORD=postgres postgres:17-alpine
#   docker run -d --name niyantran-corpus-test-db --shm-size=256m -e POSTGRES_PASSWORD=postgres pgvector/pgvector:0.8.7-pg17
# Docker's default 64 MB fails a parallel HNSW build whenever anything else holds shared memory, so a run refuses
# a smaller /dev/shm; recreate an older container (docker rm -f, then the line above).
#
# Each fixture gets a database created from scratch, so a run never inherits
# state from the last one. Bootstrap chains come from each fixture's header.
# Database names follow niyantran_<fixture>_test because bootstrap_auth.sql
# refuses to run anywhere else - a guard against pointing this at a real
# project. Do not relax that guard to make a name convenient.
set -euo pipefail

export PATH="$HOME/.docker/bin:$PATH"
cd "$(dirname "$0")/../.."

PLAIN=niyantran-recovery-db
VECTOR=niyantran-corpus-test-db
MIG=supabase/migrations
TESTS=supabase/tests
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# 0001 without the vector extension, for the container that has no pgvector.
grep -v '^create extension if not exists vector' "$MIG/20260921000001_vector_and_email.sql" > "$WORK/0001_email_only.sql"

# 0007 without pg_cron/pg_net and without the schedule: the fixtures want only
# model_pricing_reconcile and its grants (see least_privilege.sql's header).
sed -n '22,101p' "$MIG/20260921000007_pricing_reconcile_and_schedule.sql" > "$WORK/0007_reconcile_only.sql"

# auth_schema.sql section 23 is a deliberate copy of migration 0012 ("Kept
# equivalent to..."). That makes profile_authority.sql vacuous when bootstrapped
# from it, because the guard is already installed before 0012 runs. For the
# vacuity baseline only, cut the file at that section header so the profile
# authority content is genuinely absent.
sed -n "1,$(( $(grep -n '^-- 23\. PROFILE AUTHORITY AND RPC PRIVILEGES' backend/sql/auth_schema.sql | cut -d: -f1) - 2 ))p" \
  backend/sql/auth_schema.sql > "$WORK/auth_schema_no_0012.sql"

# A migration applied as NTER applies migrations: by a role that owns the
# schema's objects but is NOT a superuser. NTER refused a function's
# `SET hnsw.ef_search` clause for exactly that reason on 2026-10-01; applied as
# the container's superuser, the same migration would pass here. The role is a
# member of postgres (so it may alter postgres's tables and replace its
# functions) and gets Supabase-style default grants, so a missing revoke still
# shows. CREATE ROLE is cluster-wide, hence the existence check.
#
#   as_non_superuser <migration file under supabase/migrations>
# writes $WORK/<name>.as_non_superuser.sql and prints its path, for chain().
as_non_superuser() {
  local name
  name="$(basename "$1" .sql)"
  {
    cat <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'nter_migrator') THEN
    CREATE ROLE nter_migrator NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS;
  END IF;
END $$;
GRANT postgres TO nter_migrator;
GRANT CREATE ON SCHEMA public TO nter_migrator;
ALTER DEFAULT PRIVILEGES FOR ROLE nter_migrator IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE nter_migrator IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE nter_migrator IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
SET ROLE nter_migrator;
SQL
    cat "$MIG/$name.sql"
  } > "$WORK/$name.as_non_superuser.sql"
  echo "$WORK/$name.as_non_superuser.sql"
}

m() { echo "$MIG/$1"; }

# fixture name -> container, then the ordered bootstrap files.
chain() {
  case "$1" in
    guest_live_tv_admission)
      CONTAINER="$PLAIN"
      FILES=("$TESTS/bootstrap_auth.sql" "$(as_non_superuser 20261222100000_guest_live_tv_admission.sql)") ;;
    guest_live_tv_work)
      chain guest_live_tv_admission
      FILES+=("$(as_non_superuser 20261222110000_guest_live_tv_work.sql)") ;;
    guest_live_tv_funded_pilot)
      chain guest_live_tv_work
      FILES+=("$(as_non_superuser 20261223172541_guest_live_tv_funded_pilot.sql)") ;;
    guest_live_tv_choices)
      chain guest_live_tv_funded_pilot
      FILES+=("$(as_non_superuser 20261226183000_guest_live_tv_choices.sql)") ;;
    # F341/F418: the contributor's private-file-manager fixtures, re-pointed at main's file-manager chain
    # F411's chain (file_manager_schema) is what each fixture proves, so the vacuity check drops 20261126150000 and the
    # tables go missing. The same fixture must also pass on main's final state (grants F412 and credit fixes F413
    # applied, as on NTER, F429's write grants, F414's upload integrity, F415's holds, F414's storage policies, F434's
    # slice resume, F451's OCR page store, F453's upload types, F452's page holds and F436's upload sweep): user_files_full_chain_check
    # rebuilds that chain (USER_FILES_FULL=1) and runs it again.
    user_files_isolation|user_files_lifecycle|user_files_retrieval|user_files_storage_lifecycle|user_files_reliability|user_files_priority3_storage_api|user_files_ingestion_rag|user_files_quota_complete)
      if [ -n "${USER_FILES_FULL:-}" ]; then chain file_manager_upload_sweep; else chain file_manager_schema; fi
      # These fixtures need public.user_profiles (and the admin helpers), which main's file-manager chain does not
      # create: insert backend/sql/auth_schema.sql right after bootstrap_auth.sql. user_files_quota_complete also
      # needs the plan chain (signup persona, plan entitlements, INR plans) that gives entitlement_from() its
      # plan_status columns, so those go in the same place.
      EXTRA=(backend/sql/auth_schema.sql)
      [ "$1" = user_files_quota_complete ] && EXTRA+=("$(m 20260928120000_signup_persona.sql)" "$(m 20260929100000_plan_entitlements.sql)"
                                                      "$(as_non_superuser 20261012120000_inr_plans.sql)")
      FILES=("${FILES[0]}" "${EXTRA[@]}" "${FILES[@]:1}") ;;
    admin_corpus_readiness)
      chain record_document_associations
      FILES+=("$(as_non_superuser 20261027231901_admin_corpus_readiness.sql)") ;;
    feature_search_recovery)
      chain unscoped_ef_search
      FILES+=("$(as_non_superuser 20261027185840_feature_search_recovery.sql)") ;;
    record_document_associations)
      chain law_listing
      FILES+=("$(as_non_superuser 20261027185747_record_document_associations.sql)") ;;
    pq_admission_links)
      chain record_document_associations
      FILES+=("$(as_non_superuser 20261028130000_pq_admission_links.sql)") ;;
    pq_row_refresh)
      chain pq_admission_links ;;
    # F278 step 8 (C3b): set-based registration. Phase B's chain (document_chunks_partitions: the
    # documents access-policy set, then the partitioned chunks with their facet trigger), the
    # corpus_ingest bootstrap, then the migration, as a non-superuser. The vacuity check drops the last.
    ingest_register_batch|ingest_register_text_parity|ingest_register_batch_attack)
      chain document_chunks_partitions
      FILES+=("$TESTS/bootstrap_corpus_ingest.sql" "$(as_non_superuser 20261102130000_batch_registration.sql)") ;;
    # F291: ingest_batch_resume may requeue a stopped batch's failed jobs. ingest_register_batch's chain, then the
    # migration, as a non-superuser. The vacuity check drops the last.
    ingest_batch_resume_requeue)
      chain ingest_register_batch
      FILES+=("$(as_non_superuser 20261112090000_batch_resume_requeue.sql)") ;;
    # F290: the admission lookups no longer scan the corpus. ingest_register_batch's chain, then the
    # migration, as a non-superuser. The vacuity check drops the last.
    ingest_admission_scans)
      chain ingest_register_batch
      FILES+=("$(as_non_superuser 20261106120000_admission_scans.sql)") ;;
    # F275: Bills through a sealed batch. ingest_admission_scans' chain, then the migration, as a
    # non-superuser. The vacuity check drops the last.
    ingest_bills_adapter)
      chain ingest_admission_scans
      FILES+=("$(as_non_superuser 20261107120000_bills_adapter.sql)") ;;
    # F307: the Bills admission rules (the listing's key, file names with dots, the database-side ambiguity
    # rule). ingest_bills_adapter's chain, then the migration, as a non-superuser. The vacuity check drops
    # the last, so ingest_bills_adapter keeps its own proof for 20261107120000.
    ingest_bills_admission_rules)
      chain ingest_bills_adapter
      FILES+=("$(as_non_superuser 20261110120000_bills_admission_rules.sql)") ;;
    # F372: the pack's Bill corrigenda admitted without a file link. national_search_only_five_desks' chain (it
    # postdates 20261113090000 and 20261123090000, which replace the admission functions), then the migration, as a
    # non-superuser. The vacuity check drops the last.
    bill_corrigenda_route)
      chain national_search_only_five_desks
      FILES+=("$(as_non_superuser 20261125090000_bill_corrigenda_route.sql)") ;;
    # F307 (T2): National desks admitted search-only (Regulatory). ingest_bills_admission_rules' chain, then the
    # migration, as a non-superuser. The vacuity check drops the last.
    national_search_only)
      chain ingest_bills_admission_rules
      FILES+=("$(as_non_superuser 20261113090000_national_search_only.sql)") ;;
    # F374: five more National desks search-only, each file link on its own desk's hosts. national_search_only's chain,
    # then the migration, as a non-superuser. The vacuity check drops the last.
    national_search_only_five_desks)
      chain national_search_only
      FILES+=("$(as_non_superuser 20261123090000_national_search_only_five_desks.sql)") ;;
    # F391: the Budget OCR text queue. national_search_only_five_desks' chain (the Budget host list and the corpus_ingest
    # role), then the migration, as a non-superuser. The vacuity check drops the last: the queue is missing and the fixture
    # fails at its first assertion.
    budget_ocr_queue)
      chain national_search_only_five_desks
      FILES+=("$(as_non_superuser 20261125100000_budget_ocr_queue.sql)") ;;
    # F369: the Regulatory web-page text queue (Firecrawl). national_search_only_five_desks' chain (the Regulatory host list
    # and the corpus_ingest role), then the migration, as a non-superuser. The vacuity check drops the last: the queue is
    # missing and the fixture fails at its first assertion.
    web_text_queue)
      chain national_search_only_five_desks
      FILES+=("$(as_non_superuser 20261126100000_web_text_queue.sql)") ;;
    # F423: the web-text settings updates carry a WHERE clause (pg_safeupdate, which PostgREST loads). web_text_queue's
    # chain, then the migration, as a non-superuser. The vacuity check drops the last: four updates have no WHERE and the
    # rule's assertion fails.
    web_text_safeupdate)
      chain web_text_queue
      FILES+=("$(as_non_superuser 20261128100000_web_text_settings_where.sql)") ;;
    # F326 and F327: a batch closed with its failed jobs named; the failure rate counts failures ever seen.
    # national_search_only's chain (the last definer of ingest_register_batch), then 20261112090000 (the resume the
    # fixture uses), then the migration, as a non-superuser. The vacuity check drops the last. Its section (e) proves the
    # F291 recovery (resume with requeue lets the batch proceed) on this production chain; ingest_batch_resume_requeue keeps
    # its own chain so that 20261112090000 keeps its own vacuity proof.
    ingest_batch_close)
      chain national_search_only
      FILES+=("$(as_non_superuser 20261112090000_batch_resume_requeue.sql)" "$(as_non_superuser 20261115090000_batch_close_and_failure_count.sql)") ;;
    # F314: a Bills row on a shared bill key resolves only to its own bill's documents. ingest_bills_admission_rules'
    # chain, then the migration, as a non-superuser. The vacuity check drops the last.
    record_resolver_shared_bill_keys)
      chain ingest_bills_admission_rules
      FILES+=("$(as_non_superuser 20261110180000_record_resolver_shared_bill_keys.sql)") ;;
    # F278 step 3 (B1): document_chunks partitioned by feature. pq_admission_links' chain plus the
    # other migrations whose functions read chunks (the readiness helper, the unscoped ef_search, the
    # feature search recovery), then the migration, all as a non-superuser. The vacuity check drops
    # the last. The fixture also applies the migration again itself, after rehearsing its rollback.
    document_chunks_partitions)
      chain pq_admission_links
      FILES+=("$(as_non_superuser 20261027231901_admin_corpus_readiness.sql)" "$(as_non_superuser 20261015130000_unscoped_ef_search.sql)"
              "$(as_non_superuser 20261027185840_feature_search_recovery.sql)" "$(as_non_superuser 20261101120000_document_chunks_partitioned.sql)") ;;
    # F285: a partition of document_chunks for a feature, made by one function. document_chunks_partitions' chain
    # (the partitioned table), then the migration, as a non-superuser. The vacuity check drops the last.
    create_document_chunks_partition)
      chain document_chunks_partitions
      FILES+=("$(as_non_superuser 20261114090000_create_document_chunks_partition.sql)") ;;
    # F568: the Regulatory HNSW index built with ef_construction 200. document_chunks_partitions' chain, then the
    # migration, as a non-superuser. The vacuity check drops the last.
    regulatory_index_build_effort)
      chain document_chunks_partitions
      FILES+=("$(as_non_superuser 20261228130000_regulatory_index_build_effort.sql)") ;;
    # F278 step 4 (C1): hybrid (keyword + vector) search. The partitions-and-policy pair's chain
    # (law_documents_serving_set: partitions, then the policy), then the migration, as a non-superuser.
    # The vacuity check drops the last.
    chunk_hybrid_search)
      chain law_documents_serving_set
      FILES+=("$(as_non_superuser 20261102120000_chunk_hybrid_search.sql)") ;;
    # F393: keyword and vector search together on any desk with a flag row. chunk_hybrid_search's chain (the NCLT
    # migration included), then the migration, as a non-superuser. The vacuity check drops the last.
    hybrid_sitewide)
      chain chunk_hybrid_search
      FILES+=("$(as_non_superuser 20261124100000_hybrid_sitewide.sql)") ;;
    national_bill_search)
      chain hybrid_sitewide
      FILES+=("$(as_non_superuser 20261222120000_national_bill_search.sql)") ;;
    indexed_document_collections)
      chain national_bill_search
      FILES+=("$(as_non_superuser 20261222130000_indexed_document_collections.sql)") ;;
    regulatory_document_search)
      chain indexed_document_collections
      FILES+=("$(as_non_superuser 20261222140000_regulatory_document_search.sql)") ;;
    national_representatives_document_search)
      chain regulatory_document_search
      FILES+=("$(as_non_superuser 20261222150000_national_representatives_document_search.sql)") ;;
    national_programme_document_search)
      chain national_representatives_document_search
      FILES+=("$(as_non_superuser 20261222160000_national_programme_document_search.sql)") ;;
    document_search_accuracy)
      chain national_programme_document_search
      FILES+=("$(as_non_superuser 20261222184618_document_search_accuracy.sql)") ;;
    browse_indexed_documents)
      chain document_search_accuracy
      FILES+=("$(as_non_superuser 20261222223405_browse_indexed_documents.sql)") ;;
    # Keeping NCLT search warm. The function only looks relations up by name, so the fixture makes stand-ins with
    # those names and the chain is the bare roles-and-extensions-schema bootstrap (a full corpus chain cost ~290 s of
    # the CI job's budget, F302). The container's migrator is not a superuser and so cannot create the extension
    # (Supabase's postgres can), so a superuser step creates it first; the migration's create-if-not-exists then does
    # nothing and its revokes still run. The vacuity check drops the last.
    search_keep_warm)
      CONTAINER=$VECTOR
      echo 'create extension if not exists pg_prewarm with schema extensions;' > "$WORK/pg_prewarm_extension.sql"
      FILES=("$TESTS/bootstrap_auth.sql" "$WORK/pg_prewarm_extension.sql" "$(as_non_superuser 20261111090000_search_keep_warm.sql)") ;;
    # F410: storage usage and quota readable only by their own user. The two functions are on NTER but in no migration on
    # main, so the chain is the bare roles-and-auth bootstrap, then a stand-in holding the functions exactly as they are
    # live (anon and PUBLIC may execute both; quota_bytes checks no owner), then the migration, as a non-superuser. The
    # vacuity check drops the last: anon can still execute and the first assertion fails.
    user_storage_own_user)
      CONTAINER=$PLAIN
      FILES=("$TESTS/bootstrap_auth.sql" "$TESTS/bootstrap_user_storage_live.sql" "$(as_non_superuser 20261126090000_user_storage_own_user.sql)") ;;
    # F411: the file-manager schema adopted from NTER. The bare roles-and-auth bootstrap, the Storage stub, stand-ins for
    # what the schema needs to be created (vector, storage.foldername, ingest_settings, the credit tables' types), then
    # F410's migration (a no-op here, as on a database built from main) and the adoption, both as a non-superuser. The
    # vacuity check drops the last: the tables are missing and the catalog comparison fails.
    file_manager_schema)
      CONTAINER=$VECTOR
      FILES=("$TESTS/bootstrap_auth.sql" "$TESTS/bootstrap_storage.sql" "$TESTS/bootstrap_file_manager_deps.sql"
             "$(as_non_superuser 20261126090000_user_storage_own_user.sql)" "$(as_non_superuser 20261126150000_file_manager_schema.sql)") ;;
    # F412: file_manager_schema's chain, then the grants migration, as a non-superuser. The vacuity check drops the
    # last: anon still holds its grants and the grants comparison fails.
    file_manager_grants)
      chain file_manager_schema
      FILES+=("$(as_non_superuser 20261126180000_file_manager_grants.sql)") ;;
    # F413: file_manager_grants' chain, the private credit stand-ins, then the credit fixes, as a non-superuser. The
    # vacuity check drops the last: the double charges and the cancel of a running job come back.
    file_manager_credit_fixes)
      chain file_manager_grants
      FILES+=("$TESTS/bootstrap_file_manager_credit_stubs.sql" "$(as_non_superuser 20261127100000_file_manager_credit_fixes.sql)") ;;
    # F429: file_manager_credit_fixes' chain, then the write grants, as a non-superuser. The vacuity check drops the
    # last: a signed-in user inserts a queued job for their own file again, and check 1a fails.
    file_manager_write_grants)
      chain file_manager_credit_fixes
      FILES+=("$(as_non_superuser 20261128180000_file_manager_write_grants.sql)") ;;
    # F414: file_manager_write_grants' chain, then the upload integrity migration, as a non-superuser. The vacuity check
    # drops the last: completion marks an upload done with no stored object again, and check 2 fails.
    file_manager_upload_integrity)
      chain file_manager_write_grants
      FILES+=("$(as_non_superuser 20261129140000_file_manager_upload_integrity.sql)") ;;
    # F415: file_manager_upload_integrity's chain, then the hold-for-job-life migration, as a non-superuser. The
    # vacuity check drops it, and enqueue's 30-minute hold fails check 1.
    file_manager_hold_for_job_life)
      chain file_manager_upload_integrity
      FILES+=("$(as_non_superuser 20261129180000_file_manager_hold_for_job_life.sql)") ;;
    # F414 (remaining part): file_manager_hold_for_job_life's chain, then the storage pending-row policies, as a
    # non-superuser. The vacuity check drops it, and an object with no file row is stored (check 1 fails).
    file_manager_storage_pending_row)
      chain file_manager_hold_for_job_life
      FILES+=("$(as_non_superuser 20261129190000_file_manager_storage_pending_row.sql)") ;;
    # F434: file_manager_storage_pending_row's chain, then the slice-resume migration, as a non-superuser. The
    # vacuity check drops it, and user_file_checkpoint is missing (check 1 fails).
    file_manager_resume_slices)
      chain file_manager_storage_pending_row
      FILES+=("$(as_non_superuser 20261129200000_file_manager_resume_slices.sql)") ;;
    # F451: file_manager_resume_slices' chain, then the OCR page store, as a non-superuser. The vacuity check drops it,
    # and public.user_file_ocr_pages is missing (check 1 fails).
    file_manager_ocr_pages)
      chain file_manager_resume_slices
      FILES+=("$(as_non_superuser 20261129210000_file_manager_ocr_pages.sql)") ;;
    # F453: file_manager_ocr_pages' chain, then the indexable-uploads rule, as a non-superuser. The vacuity check drops
    # it, and photo.png is accepted (check 2 fails).
    file_manager_indexable_uploads)
      chain file_manager_ocr_pages
      FILES+=("$(as_non_superuser 20261129220000_file_manager_indexable_uploads.sql)") ;;
    # F452: file_manager_indexable_uploads' chain, then the page holds, as a non-superuser. The vacuity check drops it,
    # and user_file_reserve_pages is missing (check 1 fails).
    file_manager_page_holds)
      chain file_manager_indexable_uploads
      FILES+=("$(as_non_superuser 20261129230000_file_manager_page_holds.sql)") ;;
    # F436: file_manager_page_holds' chain, then the upload sweep, as a non-superuser. The vacuity check drops it, and
    # user_file_sweep_candidates does not exist.
    file_manager_upload_sweep)
      chain file_manager_page_holds
      FILES+=("$(as_non_superuser 20261130100000_file_manager_upload_sweep.sql)") ;;
    # The law publication policy on documents evaluated once per query (same rows), the second of
    # the pair: document_chunks_partitions' chain (which ends with the partitions), then the
    # migration, as a non-superuser. The vacuity check drops the last.
    law_documents_serving_set)
      chain document_chunks_partitions
      FILES+=("$(as_non_superuser 20261101130000_law_documents_serving_set.sql)") ;;
    # F344 (T3): Live TV fact-check. The latest credit and billing chain (billing_manual_grace's), the Storage stub and
    # app_flags (the flag row), then the migration, as a non-superuser. The vacuity check drops the last.
    factcheck)
      chain billing_manual_grace
      FILES+=("$TESTS/bootstrap_storage.sql" "$(m 20260928100200_app_flags_and_marketing_media.sql)"
              "$(as_non_superuser 20261116090000_factcheck.sql)") ;;
    # F347: fact-check charges in the credit reports. The factcheck chain; the fixture applies the report migration itself
    # (the include below), so the reports can be compared before and after on the same data. The vacuity check drops the
    # chain's last file, the fact-check migration, and the fixture's first fact-check step fails.
    factcheck_usage)
      chain factcheck ;;
    # F344 R1: re-check one verdict. The F347 chain (the factcheck chain), the report migration (so the fixture can show the
    # charge in the reports), then the re-check migration, as a non-superuser. The vacuity check drops the last.
    factcheck_recheck)
      chain factcheck_usage
      FILES+=("$(as_non_superuser 20261116100000_factcheck_usage_reports.sql)"
              "$(as_non_superuser 20261116110000_factcheck_recheck.sql)") ;;
    # F344 S1: shared results and paid unlock. The re-check chain (everything through the re-check migration), then the sharing
    # migration, as a non-superuser. The vacuity check drops the last.
    factcheck_sharing)
      chain factcheck_recheck
      FILES+=("$(as_non_superuser 20261117090000_factcheck_sharing.sql)") ;;
    # F349 T1: why a check ended in error. The sharing chain, then the fail_reason migration, as a non-superuser. The vacuity
    # check drops the last.
    factcheck_fail_reason)
      chain factcheck_sharing
      FILES+=("$(as_non_superuser 20261118090000_factcheck_fail_reason.sql)") ;;
    # F350: fact-check sessions of 1 and 2 minutes. The fail_reason chain, then the session-lengths migration, as a
    # non-superuser. The vacuity check drops the last.
    factcheck_lengths)
      chain factcheck_fail_reason
      FILES+=("$(as_non_superuser 20261119090000_factcheck_session_lengths.sql)") ;;
    # F361: fact-check sessions of 20 and 30 minutes. The F350 lengths chain, then the 20/30 migration, as a non-superuser.
    # The vacuity check drops the last.
    factcheck_lengths_20_30)
      chain factcheck_lengths
      FILES+=("$(as_non_superuser 20261120090000_factcheck_session_lengths_20_30.sql)") ;;
    # F362: the administrator's list of open reports. The session-lengths chain, then the reports-admin migration, as a
    # non-superuser. The vacuity check drops the last: the function is missing and the first assertion fails.
    factcheck_reports_admin)
      chain factcheck_lengths
      FILES+=("$(as_non_superuser 20261121090000_factcheck_reports_admin.sql)") ;;
    # F364: removing a video's shared results refunds the unlocks. The reports-admin chain, then the refund migration, as a
    # non-superuser. The vacuity check drops the last: the column and the refund are missing and the fixture fails.
    factcheck_video_remove_refund)
      chain factcheck_reports_admin
      FILES+=("$(as_non_superuser 20261122090000_factcheck_video_remove_refund.sql)") ;;
    # Live TV phase 2, track 3: a refund of unlock credits is its own line in the usage history. The refund chain, then the
    # usage migration, as a non-superuser. The vacuity check drops the last: the list has no refund line and the fixture fails.
    factcheck_refund_usage)
      chain factcheck_video_remove_refund
      FILES+=("$(as_non_superuser 20261124090000_factcheck_refund_usage.sql)") ;;
    # F428: saved transcript lines of a fact-check session. The refund-usage chain, the 20 and 30 minute lengths (no other chain
    # entry applies them after the admin and refund migrations; the lines cap is tested at 30), then the lines migration as a
    # non-superuser. The vacuity check drops the last: the table and function are missing and the fixture fails.
    factcheck_lines)
      chain factcheck_refund_usage
      FILES+=("$(as_non_superuser 20261120090000_factcheck_session_lengths_20_30.sql)"
              "$(as_non_superuser 20261129100000_factcheck_lines.sql)") ;;
    # F445 T1: each claim keeps the programme's topic, and a re-check copies it. The lines chain (the whole fact-check chain,
    # the re-check migration included), then the topic migration, as a non-superuser. The vacuity check drops the last: the
    # column is missing and the first assertion fails.
    factcheck_claim_topic)
      chain factcheck_lines
      FILES+=("$(as_non_superuser 20261130090000_factcheck_claim_topic.sql)") ;;
    # F480: a fact-check session that runs until the user stops it. The claim-topic chain (the whole fact-check chain, the
    # 20 and 30 minute lengths included), then the open-ended migration, as a non-superuser. The vacuity check drops the
    # last: factcheck_start has no p_open_ended and the first assertion fails.
    factcheck_open_ended)
      chain factcheck_claim_topic
      FILES+=("$(as_non_superuser 20261201090000_factcheck_open_ended.sql)") ;;
    # F493: each session records how it heard its audio; a microphone session is never shared. The open-ended chain (the whole
    # fact-check chain), then the capture-route migration, as a non-superuser. The vacuity check drops the last: the column is
    # missing and section 0 fails.
    factcheck_capture_route)
      chain factcheck_open_ended
      FILES+=("$(as_non_superuser 20261202090000_factcheck_capture_route.sql)") ;;
    # F496: each session records its platform and why it ended; one admin read summarises them. The capture-route chain (the
    # whole fact-check chain), analytics_events and 20261201150000 (admin_insights_period_start, the shared period rule), then
    # the session-record migration, each migration as a non-superuser. The vacuity check drops the last: the columns are
    # missing and section 0 fails.
    # F546: one storage allowance for every paid plan. user_files_quota_complete's full chain (USER_FILES_FULL: the whole
    # file-manager chain plus user_profiles and the plan chain behind entitlement_from), then the migration, as a
    # non-superuser. The vacuity check drops the last: Pro and Max keep 5 GB and 50 GB and section 1 fails.
    storage_quota_standard)
      USER_FILES_FULL=1 chain user_files_quota_complete
      FILES+=("$(as_non_superuser 20261203120000_storage_quota_standard.sql)") ;;
    # F552: a private PDF's pages, blocks and chunk spans. file_manager_upload_sweep's chain (the whole file-manager
    # chain), then the migration, as a non-superuser. The vacuity check drops the last: public.user_file_pages is missing
    # and check 1 fails.
    user_file_pages)
      chain file_manager_upload_sweep
      FILES+=("$(as_non_superuser 20261204100000_user_file_pages.sql)") ;;
    # F553: user_file_pages' chain, a seed (a file whose job ended, a file whose job is running, with stored OCR pages),
    # then the billed mark, as a non-superuser. The vacuity check drops the last: billed_at is missing and check 1a fails.
    file_ocr_pages_billed)
      chain user_file_pages
      FILES+=("$TESTS/bootstrap_file_ocr_pages_billed_seed.sql" "$(as_non_superuser 20261204120000_file_ocr_pages_billed.sql)") ;;
    factcheck_session_record)
      chain factcheck_capture_route
      FILES+=("$(m 20260928100100_analytics_events.sql)" "$(as_non_superuser 20261201150000_admin_insights.sql)"
              "$(as_non_superuser 20261202120000_factcheck_session_record.sql)") ;;
    # F482: the admin user directory with sign-up and last-active dates. The inr_plans chain (user_profiles with its plan
    # columns, model_call_logs), analytics_events, the directory migration, then its 24-hour preset, both as a non-superuser.
    # The vacuity check drops the last: p_days 1 is refused and the fixture fails. The last migration's drift guard refuses
    # unless the first left exactly its own source.
    admin_user_directory)
      chain inr_plans
      FILES+=("$(m 20260928100100_analytics_events.sql)" "$(as_non_superuser 20261201120000_admin_user_directory.sql)"
              "$(as_non_superuser 20261201130000_admin_user_directory_one_day.sql)") ;;
    # F485: the admin Insights reads. billing_purchases' chain (user_profiles, model_call_logs, private.billing_orders),
    # analytics_events, then the migration, as a non-superuser. The vacuity check drops the last: the functions are missing
    # and section 0 fails.
    admin_insights)
      chain billing_purchases
      FILES+=("$(m 20260928100100_analytics_events.sql)" "$(as_non_superuser 20261201150000_admin_insights.sql)") ;;
    # F489: the fact-check step of the Insights funnel. The factcheck chain (billing_manual_grace's, which contains
    # billing_purchases', plus public.factcheck_sessions), analytics_events, 20261201150000, then the follow-up, each
    # migration as a non-superuser. The vacuity check drops the last: the funnel has no factchecked and section 0 fails.
    admin_insights_factcheck_step)
      chain factcheck
      FILES+=("$(m 20260928100100_analytics_events.sql)" "$(as_non_superuser 20261201150000_admin_insights.sql)"
              "$(as_non_superuser 20261201160000_admin_insights_factcheck_step.sql)") ;;
    persona_global)
      chain persona_prompts
      FILES+=("$(as_non_superuser 20261027192031_persona_global_rollout.sql)") ;;
    persona_prompts)
      CONTAINER=$PLAIN
      FILES=("$TESTS/bootstrap_auth.sql" backend/sql/auth_schema.sql "$(as_non_superuser 20261027175415_admin_persona_prompts.sql)" "$(as_non_superuser 20261027185300_persona_audit_actor_retention.sql)") ;;
    law_listing)
      chain supplied_text
      FILES+=("$(as_non_superuser 20261023184450_law_listing_publication.sql)") ;;
    supplied_text)
      chain corpus_records
      FILES+=("$(as_non_superuser 20261022230537_supplied_text_connection.sql)") ;;
    research_turn_deadline)
      chain research_turn_persistence
      FILES+=("$(as_non_superuser 20261022172302_research_turn_deadline.sql)") ;;
    billing_unused_topup_refund)
      chain billing_manual_grace
      FILES+=("$(as_non_superuser 20261021150010_billing_unused_topup_refund.sql)") ;;
    grant_paid_plan_retired)
      chain billing_unused_topup_refund
      FILES+=("$(as_non_superuser 20261031130000_retire_grant_paid_plan.sql)") ;;
    profile_authority)
      CONTAINER=$PLAIN
      FILES=("$TESTS/bootstrap_auth.sql" backend/sql/auth_schema.sql "$WORK/0001_email_only.sql" "$(m 20260921000012_profile_authority.sql)") ;;
    conversation_ownership)
      CONTAINER=$PLAIN
      FILES=("$TESTS/bootstrap_auth.sql" backend/sql/auth_schema.sql "$WORK/0001_email_only.sql" "$(m 20260921000002_conversations.sql)" "$(m 20260921000004_telemetry_and_pricing.sql)" "$(m 20260921000013_conversation_ownership.sql)") ;;
    corpus_revision_integrity)
      CONTAINER=$VECTOR
      FILES=("$TESTS/bootstrap_auth.sql" backend/sql/auth_schema.sql "$(m 20260921000001_vector_and_email.sql)" "$(m 20260921000002_conversations.sql)" "$(m 20260921000003_corpus_and_desk.sql)" "$(m 20260921000009_rag_rpcs.sql)" "$(m 20260921000014_corpus_revision_integrity.sql)") ;;
    least_privilege|research_turn_persistence|user_preferences|drop_ai_chats|analytics_events|app_flags_and_marketing_media|signup_persona|analytics_rate_limit|invoices|nter_news_articles|plan_entitlements|email_unique|inr_plans|halfvec_retrieval|feature_filter|page_contract|ingestion_v2|ingest_discard|corpus_records|search_document_pages|web_search|site_figures|ai_credits|credit_estimates_and_effort|credit_usage_reports|credit_paise_contract|credit_paise_convert|credit_paise_empty|billing_purchases|billing_creation_retry|billing_checkout_preflight|billing_plan_period_display|billing_cycle_changes|billing_daily_proration|credit_no_rollover|billing_live_cycle|billing_manual_grace|admin_model_plan|feed_records|feed_admin|feed_register_page|feed_nothing_new|feed_empty_outcome|feed_latest_run_page|unscoped_ef_search|rls_initplan_fk_indexes|desk_rows_date_range|handbook_period_ranges|record_briefs|record_brief_format)
      CONTAINER=$VECTOR
      FILES=("$TESTS/bootstrap_auth.sql" backend/sql/auth_schema.sql
             "$(m 20260921000001_vector_and_email.sql)" "$(m 20260921000002_conversations.sql)"
             "$(m 20260921000003_corpus_and_desk.sql)" "$(m 20260921000004_telemetry_and_pricing.sql)"
             "$(m 20260921000005_allowlist.sql)" "$(m 20260921000006_health_rpc.sql)"
             "$WORK/0007_reconcile_only.sql" "$(m 20260921000008_admin_models_rpc.sql)"
             "$(m 20260921000009_rag_rpcs.sql)" "$(m 20260921000010_service_role_timeout.sql)"
             "$(m 20260921000011_desk_rows_search.sql)" "$(m 20260921000012_profile_authority.sql)"
             "$(m 20260921000013_conversation_ownership.sql)" "$(m 20260921000014_corpus_revision_integrity.sql)"
             "$(m 20260921000015_least_privilege.sql)")
      [ "$1" = least_privilege ] && return 0
      FILES+=("$(m 20260921115831_research_turn_persistence.sql)")
      # Serverless-state stores (docs/plans/2026-09-28-serverless-state-to-supabase.md).
      # Each chain ends with the migration its fixture proves, for the vacuity check.
      case "$1" in
        user_preferences) FILES+=("$(m 20260928100000_user_preferences.sql)") ;;
        drop_ai_chats) FILES+=("$(m 20260928100000_user_preferences.sql)" "$(m 20260929130000_drop_ai_chats.sql)") ;;
        analytics_events) FILES+=("$(m 20260928100100_analytics_events.sql)") ;;
        app_flags_and_marketing_media)
          FILES+=("$TESTS/bootstrap_storage.sql" "$(m 20260928100200_app_flags_and_marketing_media.sql)") ;;
        signup_persona) FILES+=("$(m 20260928120000_signup_persona.sql)") ;;
        analytics_rate_limit) FILES+=("$(m 20260928130000_analytics_rate_limit.sql)") ;;
        invoices) FILES+=("$(m 20260928140000_invoices.sql)") ;;
        nter_news_articles) FILES+=("$(m 20260928150000_nter_news_articles.sql)") ;;
        plan_entitlements)
          FILES+=("$(m 20260928120000_signup_persona.sql)" "$(m 20260929100000_plan_entitlements.sql)") ;;
        halfvec_retrieval)
          FILES+=("$(m 20260922104646_match_documents_prefilter_and_quota.sql)" "$(m 20260929120000_halfvec_index.sql)" "$(m 20260929120100_match_documents_halfvec.sql)") ;;
        # halfvec_retrieval's chain plus the feature migration; halfvec_retrieval
        # keeps guarding 20260929120100 on its own chain.
        feature_filter)
          FILES+=("$(m 20260922104646_match_documents_prefilter_and_quota.sql)" "$(m 20260929120000_halfvec_index.sql)" "$(m 20260929120100_match_documents_halfvec.sql)"
                  "$(m 20261001100000_match_documents_feature.sql)") ;;
        # feature_filter's chain plus the page contract, applied as a non-superuser.
        page_contract|ingestion_v2|ingest_discard|corpus_records|search_document_pages|unscoped_ef_search)
          FILES+=("$(m 20260922104646_match_documents_prefilter_and_quota.sql)" "$(m 20260929120000_halfvec_index.sql)" "$(m 20260929120100_match_documents_halfvec.sql)"
                  "$(m 20261001100000_match_documents_feature.sql)" "$(as_non_superuser 20261001120000_page_contract.sql)")
          # F35: page_contract's chain plus the unscoped ef_search, as a non-superuser.
          [ "$1" = unscoped_ef_search ] && FILES+=("$(as_non_superuser 20261015130000_unscoped_ef_search.sql)")
          # page_contract's chain plus the Storage stub and ingestion-v2, also
          # applied as a non-superuser; the chain ends with the migration it proves.
          case "$1" in page_contract|unscoped_ef_search) ;; *) FILES+=("$TESTS/bootstrap_storage.sql" "$(as_non_superuser 20261001140000_ingestion_v2.sql)") ;; esac
          # ingestion_v2's chain plus ingest_discard (admin-upload), as a non-superuser.
          case "$1" in ingest_discard|corpus_records|search_document_pages) FILES+=("$(as_non_superuser 20261001160000_ingest_discard.sql)") ;; esac
          # ingest_discard's chain plus corpus_records (admin-records), as a non-superuser.
          case "$1" in corpus_records|search_document_pages) FILES+=("$(as_non_superuser 20261001180000_corpus_records.sql)") ;; esac
          # corpus_records's chain plus search_document_pages and its folding fix (viewer-continuous,
          # viewer-f50), as a non-superuser. The vacuity check drops the last: the folding cases fail.
          [ "$1" = search_document_pages ] && FILES+=("$(as_non_superuser 20261002120000_search_document_pages.sql)" \
            "$(as_non_superuser 20261002180000_search_folding.sql)")
          return 0 ;;
        email_unique)
          FILES+=("$(m 20260928120000_signup_persona.sql)" "$(m 20260929100000_plan_entitlements.sql)" "$(m 20260929110000_email_unique.sql)") ;;
        # Web search columns (F130), applied as a non-superuser; they need only 0002, 0004 and 0013.
        web_search) FILES+=("$(as_non_superuser 20261013140000_web_search.sql)") ;;
        # Live site figures (F142), applied as a non-superuser; they need only desk_rows and documents (0003).
        site_figures) FILES+=("$(as_non_superuser 20261014120000_site_figures.sql)") ;;
        # Desk-row date ranges and fields (F197): search_desk_rows as 082308 left it, then the
        # migration, as a non-superuser. The vacuity check drops the last.
        desk_rows_date_range|handbook_period_ranges)
          FILES+=("$(m 20260922082308_desk_rows_search_optional_predicates.sql)" "$(as_non_superuser 20261015210000_desk_rows_date_range.sql)")
          [ "$1" = handbook_period_ranges ] && FILES+=("$(as_non_superuser 20261017100644_handbook_period_ranges.sql)") ;;
        # Scheduled module records (F169 phase 4), applied as a non-superuser; they need only
        # is_platform_admin() and user_profiles (auth_schema.sql) for db_size().
        feed_records) FILES+=("$(as_non_superuser 20261015150000_feed_records.sql)") ;;
        # The admin's view of the feed store (F169 phase 4, C5): feed_records' chain plus
        # feed_admin_status(), applied as a non-superuser. The vacuity check drops the last.
        feed_admin) FILES+=("$(as_non_superuser 20261015150000_feed_records.sql)" "$(as_non_superuser 20261015160000_feed_admin.sql)") ;;
        # A register's first page across its variants, and a register never stale (C6 option 1):
        # feed_admin's chain plus feed_register_page, applied as a non-superuser. The vacuity check
        # drops the last.
        feed_register_page) FILES+=("$(as_non_superuser 20261015150000_feed_records.sql)" "$(as_non_superuser 20261015160000_feed_admin.sql)"
                                    "$(as_non_superuser 20261015170000_feed_register_page.sql)") ;;
        # A kept module whose source listed nothing new is a success (F196 review R2): feed_register_page's
        # chain plus feed_nothing_new, applied as a non-superuser. The vacuity check drops the last.
        feed_nothing_new|feed_empty_outcome|feed_latest_run_page) FILES+=("$(as_non_superuser 20261015150000_feed_records.sql)" "$(as_non_superuser 20261015160000_feed_admin.sql)"
                                  "$(as_non_superuser 20261015170000_feed_register_page.sql)"
                                  "$(as_non_superuser 20261015230000_feed_nothing_new.sql)")
          [ "$1" != feed_nothing_new ] && FILES+=("$(as_non_superuser 20261017094845_feed_empty_outcome.sql)")
          [ "$1" = feed_latest_run_page ] && FILES+=("$(as_non_superuser 20261017095859_feed_latest_run_page.sql)") ;;
        # P12: the twelve policies wrapped as (select auth.uid()) and eight foreign-key indexes. Every
        # table the policies and indexes name: the AI credits chain (conversations, traces, invoices,
        # plan grants, ingest jobs), applied as a non-superuser. The vacuity check drops the last.
        rls_initplan_fk_indexes)
          FILES+=("$(m 20260922104646_match_documents_prefilter_and_quota.sql)" "$(m 20260928120000_signup_persona.sql)"
                  "$(m 20260928140000_invoices.sql)" "$(m 20260929100000_plan_entitlements.sql)"
                  "$(m 20260929120000_halfvec_index.sql)" "$(m 20260929120100_match_documents_halfvec.sql)"
                  "$(m 20261001100000_match_documents_feature.sql)" "$(as_non_superuser 20261001120000_page_contract.sql)"
                  "$TESTS/bootstrap_storage.sql" "$(as_non_superuser 20261001140000_ingestion_v2.sql)"
                  "$(as_non_superuser 20261012120000_inr_plans.sql)" "$(as_non_superuser 20261013140000_web_search.sql)"
                  "$TESTS/bootstrap_ai_credits_seed.sql" "$(as_non_superuser 20261014200000_ai_credits.sql)"
                  "$(as_non_superuser 20261015190000_rls_initplan_fk_indexes.sql)") ;;
        # plan_entitlements' chain plus the INR plan set, applied as a non-superuser.
        inr_plans)
          FILES+=("$(m 20260928120000_signup_persona.sql)" "$(m 20260929100000_plan_entitlements.sql)" "$(as_non_superuser 20261012120000_inr_plans.sql)") ;;
        # AI credits (F111): inr_plans' chain plus web search, then seeded data the
        # migration must process (a paid profile with no grant, an answer whose
        # usage carries dollars), then the credits migration. The migrations are
        # applied as a non-superuser.
        ai_credits)
          FILES+=("$(m 20260928120000_signup_persona.sql)" "$(m 20260929100000_plan_entitlements.sql)" "$(as_non_superuser 20261012120000_inr_plans.sql)"
                  "$(as_non_superuser 20261013140000_web_search.sql)" "$TESTS/bootstrap_ai_credits_seed.sql"
                  "$(as_non_superuser 20261014200000_ai_credits.sql)") ;;
        # Model plans, credit estimates and the effort column (F150, F151, P3): the catalogue's
        # reasoning efforts (model_pricing.reasoning_efforts, which the new models' efforts come
        # from), ai_credits' chain, then the models and prices the migration must process, then
        # the migration, as a non-superuser.
        credit_estimates_and_effort)
          FILES+=("$(m 20260922121946_reasoning_efforts_from_catalogue.sql)" "$(m 20260928120000_signup_persona.sql)" "$(m 20260929100000_plan_entitlements.sql)" "$(as_non_superuser 20261012120000_inr_plans.sql)"
                  "$(as_non_superuser 20261013140000_web_search.sql)" "$TESTS/bootstrap_ai_credits_seed.sql"
                  "$(as_non_superuser 20261014200000_ai_credits.sql)" "$TESTS/bootstrap_credit_estimates_seed.sql"
                  "$(as_non_superuser 20261014230000_credit_estimates_and_effort.sql)") ;;
        # Credits usage reports (F153): credit_estimates_and_effort's chain (model_call_logs.reasoning_effort),
        # then the reports migration, as a non-superuser.
        credit_usage_reports)
          FILES+=("$(m 20260922121946_reasoning_efforts_from_catalogue.sql)" "$(m 20260928120000_signup_persona.sql)" "$(m 20260929100000_plan_entitlements.sql)" "$(as_non_superuser 20261012120000_inr_plans.sql)"
                  "$(as_non_superuser 20261013140000_web_search.sql)" "$TESTS/bootstrap_ai_credits_seed.sql"
                  "$(as_non_superuser 20261014200000_ai_credits.sql)" "$TESTS/bootstrap_credit_estimates_seed.sql"
                  "$(as_non_superuser 20261014230000_credit_estimates_and_effort.sql)"
                  "$(as_non_superuser 20261014233000_credit_usage_reports.sql)") ;;
        credit_paise_contract|credit_paise_convert|credit_paise_empty|billing_purchases|billing_creation_retry|billing_checkout_preflight|billing_plan_period_display|billing_cycle_changes|billing_daily_proration|credit_no_rollover|billing_live_cycle|billing_manual_grace)
          FILES+=("$(m 20260922121946_reasoning_efforts_from_catalogue.sql)" "$(m 20260928120000_signup_persona.sql)" "$(m 20260929100000_plan_entitlements.sql)" "$(as_non_superuser 20261012120000_inr_plans.sql)"
                  "$(as_non_superuser 20261013140000_web_search.sql)" "$TESTS/bootstrap_ai_credits_seed.sql"
                  "$(as_non_superuser 20261014200000_ai_credits.sql)" "$TESTS/bootstrap_credit_estimates_seed.sql"
                  "$(as_non_superuser 20261014230000_credit_estimates_and_effort.sql)"
                  "$(as_non_superuser 20261014233000_credit_usage_reports.sql)"
                  "$(as_non_superuser 20261017194626_credit_paise_contract.sql)")
          [ "$1" = credit_paise_convert ] && FILES+=("$TESTS/credit_paise_seed.sql")
          if [ "$1" = credit_paise_convert ] || [ "$1" = credit_paise_empty ] || [ "$1" = billing_purchases ] || [ "$1" = billing_creation_retry ] || [ "$1" = billing_checkout_preflight ] || [ "$1" = billing_plan_period_display ] || [ "$1" = billing_cycle_changes ] || [ "$1" = billing_daily_proration ] || [ "$1" = credit_no_rollover ] || [ "$1" = billing_live_cycle ] || [ "$1" = billing_manual_grace ]; then
            FILES+=("$(as_non_superuser 20261017194628_credit_paise_convert.sql)")
          fi
          [[ "$1" = billing_purchases || "$1" = billing_creation_retry || "$1" = billing_checkout_preflight || "$1" = billing_plan_period_display || "$1" = billing_cycle_changes || "$1" = billing_daily_proration || "$1" = credit_no_rollover || "$1" = billing_live_cycle || "$1" = billing_manual_grace ]] && FILES+=("$(m 20260928140000_invoices.sql)" "$(as_non_superuser 20261018160700_billing_purchases.sql)")
          [[ "$1" = billing_creation_retry || "$1" = billing_checkout_preflight || "$1" = billing_plan_period_display || "$1" = billing_cycle_changes || "$1" = billing_daily_proration || "$1" = credit_no_rollover || "$1" = billing_live_cycle || "$1" = billing_manual_grace ]] && FILES+=("$(as_non_superuser 20261019000000_billing_creation_retry.sql)")
          [[ "$1" = billing_checkout_preflight || "$1" = billing_plan_period_display || "$1" = billing_cycle_changes || "$1" = billing_daily_proration || "$1" = credit_no_rollover || "$1" = billing_live_cycle || "$1" = billing_manual_grace ]] && FILES+=("$(as_non_superuser 20261019191550_billing_checkout_preflight.sql)")
          [[ "$1" = billing_plan_period_display || "$1" = billing_cycle_changes || "$1" = billing_daily_proration || "$1" = credit_no_rollover || "$1" = billing_live_cycle || "$1" = billing_manual_grace ]] && FILES+=("$(as_non_superuser 20261019194527_billing_plan_period_display.sql)")
          [[ "$1" = billing_cycle_changes || "$1" = billing_daily_proration || "$1" = credit_no_rollover || "$1" = billing_live_cycle || "$1" = billing_manual_grace ]] && FILES+=("$(as_non_superuser 20261020152221_billing_cycle_changes.sql)")
          [[ "$1" = billing_daily_proration || "$1" = credit_no_rollover || "$1" = billing_live_cycle || "$1" = billing_manual_grace ]] && FILES+=("$(as_non_superuser 20261020165347_billing_daily_proration.sql)")
          [[ "$1" = credit_no_rollover || "$1" = billing_live_cycle || "$1" = billing_manual_grace ]] && FILES+=("$(as_non_superuser 20261020211953_credit_no_rollover.sql)")
          [[ "$1" = billing_live_cycle || "$1" = billing_manual_grace ]] && FILES+=("$(as_non_superuser 20261020230745_billing_live_cycle.sql)")
          [ "$1" = billing_manual_grace ] && FILES+=("$(as_non_superuser 20261021123000_billing_manual_grace.sql)") ;;
        # The admin sets a model's plan (F155): credit_estimates_and_effort's chain (ai_models.min_plan
        # and its seeded plans), then admin_models_upsert with min_plan, as a non-superuser.
        admin_model_plan)
          FILES+=("$(m 20260922121946_reasoning_efforts_from_catalogue.sql)" "$(m 20260928120000_signup_persona.sql)" "$(m 20260929100000_plan_entitlements.sql)" "$(as_non_superuser 20261012120000_inr_plans.sql)"
                  "$(as_non_superuser 20261013140000_web_search.sql)" "$TESTS/bootstrap_ai_credits_seed.sql"
                  "$(as_non_superuser 20261014200000_ai_credits.sql)" "$TESTS/bootstrap_credit_estimates_seed.sql"
                  "$(as_non_superuser 20261014230000_credit_estimates_and_effort.sql)"
                  "$(as_non_superuser 20261014234500_admin_model_plan.sql)") ;;
        # Stored AI record briefs (F123): ai_credits' chain (model_call_logs and the charging
        # functions the fixture proves ignore purpose 'record_brief'), the Storage stub and
        # app_flags (the kill switch), then the migration, as a non-superuser.
        record_briefs)
          FILES+=("$(m 20260928120000_signup_persona.sql)" "$(m 20260929100000_plan_entitlements.sql)" "$(as_non_superuser 20261012120000_inr_plans.sql)"
                  "$(as_non_superuser 20261013140000_web_search.sql)" "$TESTS/bootstrap_ai_credits_seed.sql"
                  "$(as_non_superuser 20261014200000_ai_credits.sql)" "$TESTS/bootstrap_storage.sql"
                  "$(m 20260928100200_app_flags_and_marketing_media.sql)"
                  "$(as_non_superuser 20261015220000_record_briefs.sql)") ;;
        # The record brief's analysis-box format (F123, owner 2026-10-15): record_briefs' chain, then
        # 20261015240000, as a non-superuser. The vacuity check drops the last.
        record_brief_format)
          FILES+=("$(m 20260928120000_signup_persona.sql)" "$(m 20260929100000_plan_entitlements.sql)" "$(as_non_superuser 20261012120000_inr_plans.sql)"
                  "$(as_non_superuser 20261013140000_web_search.sql)" "$TESTS/bootstrap_ai_credits_seed.sql"
                  "$(as_non_superuser 20261014200000_ai_credits.sql)" "$TESTS/bootstrap_storage.sql"
                  "$(m 20260928100200_app_flags_and_marketing_media.sql)"
                  "$(as_non_superuser 20261015220000_record_briefs.sql)"
                  "$(as_non_superuser 20261015240000_record_brief_format.sql)") ;;
      esac
      return 0 ;;
    *) echo "unknown fixture: $1" >&2; return 1 ;;
  esac
}

# The user_files_* fixtures run against main's final file-manager state as well as against the schema chain their vacuity
# check needs (see chain()). A database built through F414's storage policies, then the fixture; it must pass.
user_files_full_chain_check() {
  local name="$1" db="niyantran_${1}_full_test" rc=0
  USER_FILES_FULL=1 chain "$name"
  docker exec "$CONTAINER" psql -U postgres -q -c "drop database if exists $db" >/dev/null
  docker exec "$CONTAINER" psql -U postgres -q -c "create database $db" >/dev/null
  for f in "${FILES[@]}"; do
    psql_in "$db" < "$f" >/dev/null 2>&1 || { echo "  FULL CHAIN: bootstrap broke at $(basename "$f")"; return 1; }
  done
  if fixture_sql "$name" | psql_in "$db" >/dev/null 2>"$WORK/full_err.txt"; then
    echo "  full chain (through 20261129230000) ok"
  else
    echo "  FULL CHAIN FAIL"; head -4 "$WORK/full_err.txt" | sed 's/^/    /'; rc=1
  fi
  docker exec "$CONTAINER" psql -U postgres -q -c "drop database if exists $db" >/dev/null
  return $rc
}

psql_in() { docker exec -i "$CONTAINER" psql -U postgres -d "$1" -v ON_ERROR_STOP=1 -q; }

# Vacuity check. Each chain ends with the migration the fixture exists to prove.
# Drop that one file and the fixture MUST fail; if it still passes, the fixture
# is asserting something that was already true and is worthless as a guard.
# corpus_revision_integrity.sql states this requirement in its own header.
vacuity_check() {
  local name="$1" db="niyantran_${1}_vac_test" rc=0
  chain "$name"
  local guard="${FILES[${#FILES[@]}-1]}"
  [ "$name" = profile_authority ] && FILES=("${FILES[@]/backend\/sql\/auth_schema.sql/$WORK/auth_schema_no_0012.sql}")
  docker exec "$CONTAINER" psql -U postgres -q -c "drop database if exists $db" >/dev/null
  docker exec "$CONTAINER" psql -U postgres -q -c "create database $db" >/dev/null
  local i=0
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq ${#FILES[@]} ] && break
    psql_in "$db" < "$f" >/dev/null 2>&1 || { echo "  VACUITY: bootstrap broke at $(basename "$f")"; return 1; }
  done
  if fixture_sql "$name" | psql_in "$db" >/dev/null 2>&1; then
    echo "  VACUITY FAIL - fixture still passes without $(basename "$guard")"
    rc=1
  else
    echo "  vacuity ok - fails without $(basename "$guard")"
  fi
  docker exec "$CONTAINER" psql -U postgres -q -c "drop database if exists $db" >/dev/null
  return $rc
}

# corpus_records only: two checks a fixture cannot make from inside its own
# database. Both start from the chain without the migration (base), copied.
#  * The D2 pre-check: over seeded duplicates the migration must refuse,
#    listing exactly the ingestion-v2 duplicates (legacy ones are allowed),
#    and create nothing; once they are resolved it must apply.
#  * The Down section, executed: the migration, then its header's Down block
#    as written (as the migrating role), with its two "run ...'s create
#    function" steps performed by extracting exactly those statements and
#    their revoke and grant. The schema must then dump identically to base.
corpus_records_checks() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f rc=0
  local base=niyantran_corpus_records_base_test pre=niyantran_corpus_records_pre_test up=niyantran_corpus_records_up_test
  local id1=a0000000-0000-4000-8000-000000000001 id2=a0000000-0000-4000-8000-000000000002
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  for db in $base $pre $up; do q "drop database if exists $db" >/dev/null; done
  q "create database $base" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $base < "$f" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$f")"; return 1; }
  done
  q "create database $pre template $base" >/dev/null
  q "create database $up template $base" >/dev/null

  psql_in $pre >/dev/null <<SQL
insert into public.documents (id, source_key, title, content_sha256, ocr_text, storage_path, file_sha256, metadata) values
  ('$id1', 'pre-1', 'v2 duplicate', 'x', '', 'files/a.pdf', 'a', '{"document_key": "bill:1999:1"}'),
  ('$id2', 'pre-2', 'v2 duplicate', 'x', '', 'files/a.pdf', 'a', '{"document_key": "bill:1999:1"}'),
  ('a0000000-0000-4000-8000-000000000003', 'pre-3', 'legacy duplicate', 'x', '', null, null, '{"document_key": "bill:1999:2"}'),
  ('a0000000-0000-4000-8000-000000000004', 'pre-4', 'legacy duplicate', 'x', '', null, null, '{"document_key": "bill:1999:2"}'),
  ('a0000000-0000-4000-8000-000000000005', 'pre-5', 'v2 beside legacy', 'x', '', 'files/b.pdf', 'b', '{"document_key": "bill:1999:3"}'),
  ('a0000000-0000-4000-8000-000000000006', 'pre-6', 'legacy beside v2', 'x', '', null, null, '{"document_key": "bill:1999:3"}');
SQL
  local expected="ERROR:  corpus_records: ingestion-v2 documents share a document_key; resolve these before applying: bill:1999:1 -> $id1, $id2"
  if psql_in $pre < "$guard" > "$WORK/pre.txt" 2>&1; then
    echo "  PRE-CHECK FAIL - the migration applied over duplicate keys"; rc=1
  elif ! grep -qxF "$expected" "$WORK/pre.txt"; then
    echo "  PRE-CHECK FAIL - unexpected output:"; grep ERROR "$WORK/pre.txt" | head -2 | sed 's/^/    /'; rc=1
  elif [ "$(q "select to_regclass('public.corpus_admin_actions') is null and to_regprocedure('public.ingest_discard(uuid)') is not null" -d $pre)" != t ]; then
    echo "  PRE-CHECK FAIL - objects were created or replaced before the refusal"; rc=1
  else
    q "delete from public.documents where id = '$id2'" -d $pre >/dev/null
    if psql_in $pre < "$guard" >/dev/null 2>&1; then
      echo "  pre-check ok - refuses listing only ingestion-v2 duplicates, creates nothing, applies once resolved"
    else
      echo "  PRE-CHECK FAIL - the migration still refuses after the duplicate was resolved"; rc=1
    fi
  fi

  local mig="$MIG/20261001180000_corpus_records.sql"
  {
    echo 'SET ROLE nter_migrator;'
    sed -n '/^-- Down/,/^--   commit;/p' "$mig" | sed -n '/^--   begin;/,/^--   commit;/p' \
      | grep -v -e '^--   --' -e '^--   commit;' | sed 's/^--   //'
    awk '/^create function public\.ingest_register\(/,/^\$\$;/' "$MIG/20261001140000_ingestion_v2.sql"
    grep -E '^(revoke|grant) .* public\.ingest_register\(jsonb\)' "$MIG/20261001140000_ingestion_v2.sql"
    awk '/^create function public\.ingest_discard\(/,/^\$\$;/' "$MIG/20261001160000_ingest_discard.sql"
    grep -E '^(revoke|grant) .* public\.ingest_discard\(uuid\)' "$MIG/20261001160000_ingest_discard.sql"
    echo 'commit;'
  } > "$WORK/down.sql"
  if ! psql_in $up < "$guard" >/dev/null 2>&1; then
    echo "  DOWN FAIL - the migration did not apply"; rc=1
  elif ! psql_in $up < "$WORK/down.sql" > "$WORK/down.txt" 2>&1; then
    echo "  DOWN FAIL - the Down section did not run:"; grep ERROR "$WORK/down.txt" | head -2 | sed 's/^/    /'; rc=1
  else
    # (pg_dump 17.6+ brackets each dump with a random \restrict token.)
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $base | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/base.dump"
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $up | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/up.dump"
    if diff -q "$WORK/base.dump" "$WORK/up.dump" >/dev/null; then
      echo "  down ok - after the Down section the schema dumps identically to the chain without the migration"
    else
      echo "  DOWN FAIL - the schema differs after the Down section:"; diff "$WORK/base.dump" "$WORK/up.dump" | head -8 | sed 's/^/    /'; rc=1
    fi
  fi
  for db in $base $pre $up; do q "drop database if exists $db" >/dev/null; done
  return $rc
}

# feed_records only: the migration's Down section, executed. Two databases from the chain
# without the migration: "base" gets only the non-superuser prelude (the role and its default
# privileges, which the migration file carries), "up" the migration and then its Down block as
# written, as the migrating role. The schemas must dump identically; then the migration must
# apply again on "up" and the fixture pass there.
feed_records_checks() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f rc=0
  local base=niyantran_feed_records_base_test up=niyantran_feed_records_up_test
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  q "create database $base" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $base < "$f" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$f")"; return 1; }
  done
  q "create database $up template $base" >/dev/null
  sed '/^SET ROLE nter_migrator;$/q' "$guard" | psql_in $base >/dev/null 2>&1

  local mig="$MIG/20261015150000_feed_records.sql"
  {
    echo 'SET ROLE nter_migrator;'
    sed -n '/^-- Down/,/^--   commit;/p' "$mig" | sed -n '/^--   begin;/,/^--   commit;/p' | sed 's/^--   //'
  } > "$WORK/feed_down.sql"
  if ! psql_in $up < "$guard" >/dev/null 2>&1; then
    echo "  DOWN FAIL - the migration did not apply"; rc=1
  elif ! psql_in $up < "$WORK/feed_down.sql" > "$WORK/feed_down.txt" 2>&1; then
    echo "  DOWN FAIL - the Down section did not run:"; grep ERROR "$WORK/feed_down.txt" | head -2 | sed 's/^/    /'; rc=1
  else
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $base | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/feed_base.dump"
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $up | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/feed_up.dump"
    if ! diff -q "$WORK/feed_base.dump" "$WORK/feed_up.dump" >/dev/null; then
      echo "  DOWN FAIL - the schema differs after the Down section:"; diff "$WORK/feed_base.dump" "$WORK/feed_up.dump" | head -8 | sed 's/^/    /'; rc=1
    elif ! psql_in $up < "$guard" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the migration did not apply again after the Down section"; rc=1
    elif ! psql_in $up < "$TESTS/feed_records.sql" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the fixture fails after Down and re-apply"; rc=1
    else
      echo "  down ok - the Down section restores the schema exactly; the migration re-applies and the fixture passes again"
    fi
  fi
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  return $rc
}

# feed_admin only: the migration's Down section, executed (as feed_records_checks does). "base" is
# the chain without the migration plus its non-superuser prelude; "up" has the migration and then
# its Down block as written. The schemas must dump identically, and the migration must re-apply.
feed_admin_checks() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f rc=0
  local base=niyantran_feed_admin_base_test up=niyantran_feed_admin_up_test
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  q "create database $base" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $base < "$f" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$f")"; return 1; }
  done
  q "create database $up template $base" >/dev/null
  local mig="$MIG/20261015160000_feed_admin.sql"
  {
    echo 'SET ROLE nter_migrator;'
    sed -n '/^-- Down/,/^--   commit;/p' "$mig" | sed -n '/^--   begin;/,/^--   commit;/p' | sed 's/^--   //'
  } > "$WORK/feed_admin_down.sql"
  if ! psql_in $up < "$guard" >/dev/null 2>&1; then
    echo "  DOWN FAIL - the migration did not apply"; rc=1
  elif ! psql_in $up < "$WORK/feed_admin_down.sql" > "$WORK/feed_admin_down.txt" 2>&1; then
    echo "  DOWN FAIL - the Down section did not run:"; grep ERROR "$WORK/feed_admin_down.txt" | head -2 | sed 's/^/    /'; rc=1
  else
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $base | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/fa_base.dump"
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $up | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/fa_up.dump"
    if ! diff -q "$WORK/fa_base.dump" "$WORK/fa_up.dump" >/dev/null; then
      echo "  DOWN FAIL - the schema differs after the Down section:"; diff "$WORK/fa_base.dump" "$WORK/fa_up.dump" | head -8 | sed 's/^/    /'; rc=1
    elif ! psql_in $up < "$guard" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the migration did not apply again after the Down section"; rc=1
    else
      echo "  down ok - the Down section restores the schema exactly; the migration re-applies"
    fi
  fi
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  return $rc
}

# feed_register_page only: the migration's Down section, executed (as feed_admin_checks does). Its
# Down block drops feed_page_across and feed_admin_status, then says to run feed_admin's create
# function with its revoke and grant: that step is performed by extracting exactly those statements
# from 20261015160000_feed_admin.sql (as corpus_records_checks does). The schemas must dump
# identically, then the migration must re-apply and the fixture pass again.
feed_register_page_checks() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f rc=0
  local base=niyantran_feed_register_page_base_test up=niyantran_feed_register_page_up_test
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  q "create database $base" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $base < "$f" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$f")"; return 1; }
  done
  q "create database $up template $base" >/dev/null
  local mig="$MIG/20261015170000_feed_register_page.sql"
  {
    echo 'SET ROLE nter_migrator;'
    sed -n '/^-- Down/,/^--   commit;/p' "$mig" | sed -n '/^--   begin;/,/^--   commit;/p' \
      | grep -v -e '^--   --' -e '^--   commit;' | sed 's/^--   //'
    awk '/^create function public\.feed_admin_status\(/,/^\$\$;/' "$MIG/20261015160000_feed_admin.sql"
    grep -E '^(revoke|grant) .* public\.feed_admin_status\(\)' "$MIG/20261015160000_feed_admin.sql"
    echo 'commit;'
  } > "$WORK/frp_down.sql"
  if ! psql_in $up < "$guard" >/dev/null 2>&1; then
    echo "  DOWN FAIL - the migration did not apply"; rc=1
  elif ! psql_in $up < "$WORK/frp_down.sql" > "$WORK/frp_down.txt" 2>&1; then
    echo "  DOWN FAIL - the Down section did not run:"; grep ERROR "$WORK/frp_down.txt" | head -2 | sed 's/^/    /'; rc=1
  else
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $base | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/frp_base.dump"
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $up | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/frp_up.dump"
    if ! diff -q "$WORK/frp_base.dump" "$WORK/frp_up.dump" >/dev/null; then
      echo "  DOWN FAIL - the schema differs after the Down section:"; diff "$WORK/frp_base.dump" "$WORK/frp_up.dump" | head -8 | sed 's/^/    /'; rc=1
    elif ! psql_in $up < "$guard" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the migration did not apply again after the Down section"; rc=1
    elif ! psql_in $up < "$TESTS/feed_register_page.sql" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the fixture fails after Down and re-apply"; rc=1
    else
      echo "  down ok - the Down section restores the schema exactly; the migration re-applies and the fixture passes again"
    fi
  fi
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  return $rc
}

# feed_nothing_new only: the migration's Down section, executed (as feed_register_page_checks does). Its
# Down block drops feed_record, then says to run feed_records' create function public.feed_record: that
# step is performed by extracting exactly that statement from 20261015150000_feed_records.sql, followed by
# the block's own revoke and grant. The schemas must dump identically to the chain without the
# migration, then the migration must re-apply and the fixture pass again.
feed_nothing_new_checks() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f rc=0
  local base=niyantran_feed_nothing_new_base_test up=niyantran_feed_nothing_new_up_test
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  q "create database $base" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $base < "$f" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$f")"; return 1; }
  done
  q "create database $up template $base" >/dev/null
  local mig="$MIG/20261015230000_feed_nothing_new.sql"
  local block
  block="$(sed -n '/^-- Down/,/^--   commit;/p' "$mig" | sed -n '/^--   begin;/,/^--   commit;/p')"
  {
    echo 'SET ROLE nter_migrator;'
    printf '%s\n' "$block" | grep -E '^--   (begin;|drop )' | sed 's/^--   //'
    awk '/^create function public\.feed_record\(/,/^\$\$;/' "$MIG/20261015150000_feed_records.sql"
    printf '%s\n' "$block" | grep -E '^--   (revoke|grant) ' | sed 's/^--   //'
    echo 'commit;'
  } > "$WORK/fnn_down.sql"
  if ! psql_in $up < "$guard" >/dev/null 2>&1; then
    echo "  DOWN FAIL - the migration did not apply"; rc=1
  elif ! psql_in $up < "$WORK/fnn_down.sql" > "$WORK/fnn_down.txt" 2>&1; then
    echo "  DOWN FAIL - the Down section did not run:"; grep ERROR "$WORK/fnn_down.txt" | head -2 | sed 's/^/    /'; rc=1
  else
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $base | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/fnn_base.dump"
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $up | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/fnn_up.dump"
    if ! diff -q "$WORK/fnn_base.dump" "$WORK/fnn_up.dump" >/dev/null; then
      echo "  DOWN FAIL - the schema differs after the Down section:"; diff "$WORK/fnn_base.dump" "$WORK/fnn_up.dump" | head -8 | sed 's/^/    /'; rc=1
    elif ! psql_in $up < "$guard" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the migration did not apply again after the Down section"; rc=1
    elif ! psql_in $up < "$TESTS/feed_nothing_new.sql" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the fixture fails after Down and re-apply"; rc=1
    else
      echo "  down ok - the Down section restores the schema exactly; the migration re-applies and the fixture passes again"
    fi
  fi
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  return $rc
}

# Empty outcomes: execute the self-contained Down, compare schema, reapply and retest.
feed_empty_outcome_checks() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f rc=0
  local base=niyantran_feed_empty_outcome_base_test up=niyantran_feed_empty_outcome_up_test
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  q "create database $base" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $base < "$f" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$f")"; return 1; }
  done
  q "create database $up template $base" >/dev/null
  local mig="$MIG/20261017094845_feed_empty_outcome.sql"
  { echo 'SET ROLE nter_migrator;'; sed -n '/^-- Down/,$p' "$mig" | sed '1d; s/^-- //'; } > "$WORK/fnn_down.sql"
  if ! psql_in $up < "$guard" >/dev/null 2>&1; then
    echo "  DOWN FAIL - the migration did not apply"; rc=1
  elif ! psql_in $up < "$WORK/fnn_down.sql" > "$WORK/fnn_down.txt" 2>&1; then
    echo "  DOWN FAIL - the Down section did not run:"; grep ERROR "$WORK/fnn_down.txt" | head -2 | sed 's/^/    /'; rc=1
  else
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $base | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/fnn_base.dump"
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $up | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/fnn_up.dump"
    if ! diff -q "$WORK/fnn_base.dump" "$WORK/fnn_up.dump" >/dev/null; then
      echo "  DOWN FAIL - the schema differs after the Down section:"; diff "$WORK/fnn_base.dump" "$WORK/fnn_up.dump" | head -8 | sed 's/^/    /'; rc=1
    elif ! psql_in $up < "$guard" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the migration did not apply again after the Down section"; rc=1
    elif ! psql_in $up < "$TESTS/feed_empty_outcome.sql" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the fixture fails after Down and re-apply"; rc=1
    else
      echo "  down ok - the Down section restores the schema exactly; the migration re-applies and the fixture passes again"
    fi
  fi
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  return $rc
}

# Latest-run reader: the same executable Down/schema/reapply contract.
feed_latest_run_page_checks() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f rc=0
  local base=niyantran_feed_latest_run_page_base_test up=niyantran_feed_latest_run_page_up_test
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  q "create database $base" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $base < "$f" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$f")"; return 1; }
  done
  q "create database $up template $base" >/dev/null
  local mig="$MIG/20261017095859_feed_latest_run_page.sql"
  { echo 'SET ROLE nter_migrator;'; sed -n '/^-- Down/,$p' "$mig" | sed '1d; s/^-- //'; } > "$WORK/fnn_down.sql"
  if ! psql_in $up < "$guard" >/dev/null 2>&1; then
    echo "  DOWN FAIL - the migration did not apply"; rc=1
  elif ! psql_in $up < "$WORK/fnn_down.sql" > "$WORK/fnn_down.txt" 2>&1; then
    echo "  DOWN FAIL - the Down section did not run:"; grep ERROR "$WORK/fnn_down.txt" | head -2 | sed 's/^/    /'; rc=1
  else
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $base | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/fnn_base.dump"
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $up | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/fnn_up.dump"
    if ! diff -q "$WORK/fnn_base.dump" "$WORK/fnn_up.dump" >/dev/null; then
      echo "  DOWN FAIL - the schema differs after the Down section:"; diff "$WORK/fnn_base.dump" "$WORK/fnn_up.dump" | head -8 | sed 's/^/    /'; rc=1
    elif ! psql_in $up < "$guard" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the migration did not apply again after the Down section"; rc=1
    elif ! psql_in $up < "$TESTS/feed_latest_run_page.sql" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the fixture fails after Down and re-apply"; rc=1
    else
      echo "  down ok - the Down section restores the schema exactly; the migration re-applies and the fixture passes again"
    fi
  fi
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  return $rc
}

# Handbook period filtering: executable Down/schema/reapply contract.
handbook_period_ranges_checks() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f rc=0
  local base=niyantran_handbook_period_ranges_base_test up=niyantran_handbook_period_ranges_up_test
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  q "create database $base" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $base < "$f" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$f")"; return 1; }
  done
  q "create database $up template $base" >/dev/null
  local mig="$MIG/20261017100644_handbook_period_ranges.sql"
  { echo 'SET ROLE nter_migrator;'; sed -n '/^-- Down/,$p' "$mig" | sed '1d; s/^-- //'; } > "$WORK/fnn_down.sql"
  if ! psql_in $up < "$guard" >/dev/null 2>&1; then
    echo "  DOWN FAIL - the migration did not apply"; rc=1
  elif ! psql_in $up < "$WORK/fnn_down.sql" > "$WORK/fnn_down.txt" 2>&1; then
    echo "  DOWN FAIL - the Down section did not run:"; grep ERROR "$WORK/fnn_down.txt" | head -2 | sed 's/^/    /'; rc=1
  else
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $base | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/fnn_base.dump"
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $up | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/fnn_up.dump"
    if ! diff -q "$WORK/fnn_base.dump" "$WORK/fnn_up.dump" >/dev/null; then
      echo "  DOWN FAIL - the schema differs after the Down section:"; diff "$WORK/fnn_base.dump" "$WORK/fnn_up.dump" | head -8 | sed 's/^/    /'; rc=1
    elif ! psql_in $up < "$guard" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the migration did not apply again after the Down section"; rc=1
    elif ! psql_in $up < "$TESTS/handbook_period_ranges.sql" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the fixture fails after Down and re-apply"; rc=1
    else
      echo "  down ok - the Down section restores the schema exactly; the migration re-applies and the fixture passes again"
    fi
  fi
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  return $rc
}

# record_briefs only: the migration's Down section, executed (as feed_admin_checks does). "base" is
# the chain without the migration; "up" has the migration and then its Down block as written. The
# schemas must dump identically, the kill-switch row must be gone, and the migration must re-apply
# and the fixture pass again.
record_briefs_checks() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f rc=0
  local base=niyantran_record_briefs_base_test up=niyantran_record_briefs_up_test
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  q "create database $base" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $base < "$f" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$f")"; return 1; }
  done
  q "create database $up template $base" >/dev/null
  local mig="$MIG/20261015220000_record_briefs.sql"
  {
    echo 'SET ROLE nter_migrator;'
    sed -n '/^-- Down/,/^--   commit;/p' "$mig" | sed -n '/^--   begin;/,/^--   commit;/p' | sed 's/^--   //'
  } > "$WORK/rb_down.sql"
  if ! psql_in $up < "$guard" >/dev/null 2>&1; then
    echo "  DOWN FAIL - the migration did not apply"; rc=1
  elif ! psql_in $up < "$WORK/rb_down.sql" > "$WORK/rb_down.txt" 2>&1; then
    echo "  DOWN FAIL - the Down section did not run:"; grep ERROR "$WORK/rb_down.txt" | head -2 | sed 's/^/    /'; rc=1
  else
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $base | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/rb_base.dump"
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $up | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/rb_up.dump"
    if ! diff -q "$WORK/rb_base.dump" "$WORK/rb_up.dump" >/dev/null; then
      echo "  DOWN FAIL - the schema differs after the Down section:"; diff "$WORK/rb_base.dump" "$WORK/rb_up.dump" | head -8 | sed 's/^/    /'; rc=1
    elif [ "$(q "select count(*) from public.app_flags where key = 'record_briefs'" -d $up)" != 0 ]; then
      echo "  DOWN FAIL - the kill-switch row is still there after the Down section"; rc=1
    elif ! psql_in $up < "$guard" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the migration did not apply again after the Down section"; rc=1
    elif ! psql_in $up < "$TESTS/record_briefs.sql" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the fixture fails after Down and re-apply"; rc=1
    else
      echo "  down ok - the Down section restores the schema exactly; the migration re-applies and the fixture passes again"
    fi
  fi
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  return $rc
}

# record_brief_format only: the migration's Down section, executed, over a stored format-2 brief. Its
# block runs up to the line that says to run record_briefs' create function statements; that step is
# performed by extracting exactly those two statements from 20261015220000_record_briefs.sql; then the
# block's own revoke and grant lines. The brief must come back in the format-1 shape, the schema must
# dump identically to the chain without the migration, and the migration must re-apply and the
# fixture pass again.
record_brief_format_checks() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f rc=0
  local base=niyantran_record_brief_format_base_test up=niyantran_record_brief_format_up_test
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  q "create database $base" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $base < "$f" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$f")"; return 1; }
  done
  q "create database $up template $base" >/dev/null
  local mig="$MIG/20261015240000_record_brief_format.sql"
  local block
  block="$(sed -n '/^-- Down/,/^--   commit;/p' "$mig" | sed -n '/^--   begin;/,/^--   commit;/p' | sed 's/^--   //')"
  {
    echo 'SET ROLE nter_migrator;'
    printf '%s\n' "$block" | sed -n '1,/^-- run /p' | grep -v '^-- run '
    awk '/^create function public\.record_brief_(claim|finish)\(/,/^\$\$;/' "$MIG/20261015220000_record_briefs.sql"
    printf '%s\n' "$block" | sed -n '/^-- run /,$p' | grep -v '^-- run '
  } > "$WORK/rbf_down.sql"
  local seed="insert into public.record_briefs (tier, feature, row_key, hash_key, source, content_hash, status, headline, points, written_at, brief_format)
    values ('global', 'Open Fronts', 'down-1', '', 'desk_rows', 'aaaaaaaaaaaaaaaaaaaaaaaa', 'ready', repeat('b', 400),
            '{\"why\": \"W.\", \"watch\": \"\", \"tags\": [\"T\"]}', now(), 2)"
  if ! psql_in $up < "$guard" >/dev/null 2>&1; then
    echo "  DOWN FAIL - the migration did not apply"; rc=1
  elif ! q "$seed" -d $up >/dev/null 2>&1; then
    echo "  DOWN FAIL - could not store a format-2 brief before the Down section"; rc=1
  elif ! psql_in $up < "$WORK/rbf_down.sql" > "$WORK/rbf_down.txt" 2>&1; then
    echo "  DOWN FAIL - the Down section did not run:"; grep ERROR "$WORK/rbf_down.txt" | head -2 | sed 's/^/    /'; rc=1
  elif [ "$(q "select length(headline) = 300 and points = jsonb_build_array(repeat('b', 400), 'W.') from public.record_briefs where row_key = 'down-1'" -d $up)" != t ]; then
    echo "  DOWN FAIL - the format-2 brief did not come back in the format-1 shape"; rc=1
  else
    q "delete from public.record_briefs" -d $up >/dev/null
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $base | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/rbf_base.dump"
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $up | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/rbf_up.dump"
    if ! diff -q "$WORK/rbf_base.dump" "$WORK/rbf_up.dump" >/dev/null; then
      echo "  DOWN FAIL - the schema differs after the Down section:"; diff "$WORK/rbf_base.dump" "$WORK/rbf_up.dump" | head -8 | sed 's/^/    /'; rc=1
    elif ! psql_in $up < "$guard" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the migration did not apply again after the Down section"; rc=1
    elif ! psql_in $up < "$TESTS/record_brief_format.sql" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the fixture fails after Down and re-apply"; rc=1
    else
      echo "  down ok - a format-2 brief returns to the format-1 shape; the schema is restored exactly; the migration re-applies and the fixture passes again"
    fi
  fi
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  return $rc
}

# ingest_register_batch only (C3b), two checks a fixture cannot make from inside its own database.
#  * Parity: pq_admission_links and law_listing (and law_listing_concurrency.sh), as written, on
#    Phase B's chain (document_chunks_partitions) with and without the corpus_ingest bootstrap and
#    20261102130000.
#    Their assertions must come out the same.
#  * The Down section, executed: base is the chain without the migration; up gets the migration and
#    then its Down block as written, as the migrating role, with its three "run ..." steps performed
#    by extracting exactly those create statements (ingest_register_text's as create or replace).
#    The schemas must dump identically; then the migration must re-apply and the fixture pass again.
ingest_register_batch_checks() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f rc=0 x db
  local base=niyantran_ingest_register_batch_base_test up=niyantran_ingest_register_batch_up_test
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  # supplied_text.sql is left out: its chain predates the Law wrapper, and on any chain with
  # 20261023184450 it fails (its law:hc source is held) with or without this migration.
  # ingest_register_text_parity.sql carries its messages.
  # law_listing.sql and pq_admission_links.sql keep their own chains, whose vacuity checks guard
  # their own migrations; here each runs again with this migration appended and must say exactly
  # what it says without it.
  for x in pq_admission_links law_listing; do
    for side in old new; do
      db="niyantran_${x}_${side}_batch_test"
      chain document_chunks_partitions
      [ $side = new ] && FILES+=("$TESTS/bootstrap_corpus_ingest.sql" "$guard")
      q "drop database if exists $db" >/dev/null; q "create database $db" >/dev/null
      for f in "${FILES[@]}"; do psql_in "$db" < "$f" >/dev/null 2>&1 || { echo "  PARITY FAIL - $x: bootstrap broke at $(basename "$f")"; rc=1; }; done
      fixture_sql "$x" | psql_in "$db" 2>&1 | grep -oE 'PASS .*|ERROR: .*' > "$WORK/parity_$side.txt" || true
      if [ $side = new ] && [ "$x" = law_listing ] && ! sed "s/^DB=niyantran_law_listing_test$/DB=$db/" "$TESTS/law_listing_concurrency.sh" | bash > "$WORK/parity.txt" 2>&1; then
        echo "  PARITY FAIL - law_listing_concurrency.sh fails on the batch-registration migration:"; tail -3 "$WORK/parity.txt" | sed 's/^/    /'; rc=1
      fi
      q "drop database if exists $db" >/dev/null
    done
    if ! cmp -s "$WORK/parity_old.txt" "$WORK/parity_new.txt" || grep -q '^ERROR' "$WORK/parity_new.txt" || ! [ -s "$WORK/parity_new.txt" ]; then
      echo "  PARITY FAIL - $x.sql differs on the batch-registration migration:"; diff "$WORK/parity_old.txt" "$WORK/parity_new.txt" | head -4 | sed 's/^/    /'; rc=1
    fi
  done
  [ $rc -eq 0 ] && echo "  parity ok - pq_admission_links.sql and law_listing.sql identical with and without the migration; law_listing_concurrency.sh passes on it"
  chain ingest_register_batch
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  q "create database $base" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $base < "$f" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$f")"; return 1; }
  done
  q "create database $up template $base" >/dev/null
  local mig="$MIG/20261102130000_batch_registration.sql"
  {
    echo 'SET ROLE nter_migrator;'
    sed -n '/^-- Down/,/^--   commit;/p' "$mig" | sed -n '/^--   begin;/,/^--   commit;/p' \
      | grep -v -e '^--   --' -e '^--   commit;' | sed 's/^--   //'
    awk '/^create or replace function public\.ingest_claim\(/,/^\$\$;/' "$MIG/20261022230537_supplied_text_connection.sql"
    awk '/^create or replace function public\.ingest_register_text_unmapped\(/,/\$\$;[[:space:]]*$/' "$MIG/20261028130000_pq_admission_links.sql"
    awk '/^create function public\.ingest_register_text\(/,/\$\$;[[:space:]]*$/' "$MIG/20261023184450_law_listing_publication.sql" \
      | sed '1s/^create function/create or replace function/'
    echo 'commit;'
  } > "$WORK/irb_down.sql"
  if ! psql_in $up < "$guard" >/dev/null 2>&1; then
    echo "  DOWN FAIL - the migration did not apply"; rc=1
  elif ! psql_in $up < "$WORK/irb_down.sql" > "$WORK/irb_down.txt" 2>&1; then
    echo "  DOWN FAIL - the Down section did not run:"; grep ERROR "$WORK/irb_down.txt" | head -2 | sed 's/^/    /'; rc=1
  else
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $base | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/irb_base.dump"
    docker exec "$CONTAINER" pg_dump -U postgres --schema-only $up | grep -v -e '^\\restrict ' -e '^\\unrestrict ' > "$WORK/irb_up.dump"
    if ! diff -q "$WORK/irb_base.dump" "$WORK/irb_up.dump" >/dev/null; then
      echo "  DOWN FAIL - the schema differs after the Down section:"; diff "$WORK/irb_base.dump" "$WORK/irb_up.dump" | head -8 | sed 's/^/    /'; rc=1
    elif ! psql_in $up < "$guard" >/dev/null 2>&1; then
      echo "  DOWN FAIL - the migration did not apply again after the Down section"; rc=1
    elif ! psql_in $up < "$TESTS/ingest_register_batch.sql" > "$WORK/irb_again.txt" 2>&1; then
      echo "  DOWN FAIL - the fixture fails after Down and re-apply:"; grep -E 'ERROR|FAIL' "$WORK/irb_again.txt" | head -2 | sed 's/^/    /'; rc=1
    else
      echo "  down ok - the Down section restores the schema exactly; the migration re-applies and the fixture passes again"
    fi
  fi
  for db in $base $up; do q "drop database if exists $db" >/dev/null; done
  return $rc
}

# document_chunks_partitions only: the partition migration's preconditions refuse what it would
# otherwise drop silently. From the chain without the migration (base), one copy per anomaly: inject
# it, apply the migration, and require the named refusal with nothing changed. The untouched base
# must then apply.
document_chunks_partitions_checks() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f rc=0
  local base=niyantran_dcp_base_test try=niyantran_dcp_try_test
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  for db in $base $try; do q "drop database if exists $db" >/dev/null; done
  q "create database $base" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $base < "$f" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$f")"; return 1; }
  done
  local cases=(
    "grant select on public.document_chunks to anon|has grants this migration does not carry over"
    "grant references on public.document_chunks to authenticated|has grants this migration does not carry over"
    "grant select (content) on public.document_chunks to anon|has column grants"
    "alter table public.document_chunks set (fillfactor = 90)|or one of its indexes has storage parameters"
    "alter table public.document_chunks alter column content set storage external|has a column storage or compression setting"
    "alter table public.document_chunks alter column metadata set compression pglz|has a column storage or compression setting"
    "alter index public.document_chunks_embedding_halfvec_hnsw set (m = 24)|or one of its indexes has storage parameters"
  )
  local c sql want
  for c in "${cases[@]}"; do
    sql="${c%%|*}"; want="${c#*|}"
    q "drop database if exists $try" >/dev/null; q "create database $try template $base" >/dev/null
    q "$sql" -d $try >/dev/null 2>&1 || { echo "  PRECONDITION CHECK: could not inject: $sql"; rc=1; continue; }
    if psql_in $try < "$guard" > "$WORK/dcp.txt" 2>&1; then
      echo "  PRECONDITION FAIL - applied over: $sql"; rc=1
    elif ! grep -q "document_chunks_partitioned: .*$want" "$WORK/dcp.txt"; then
      echo "  PRECONDITION FAIL - $sql: unexpected output:"; grep ERROR "$WORK/dcp.txt" | head -1 | sed 's/^/    /'; rc=1
    elif [ "$(q "select relkind from pg_class where oid = 'public.document_chunks'::regclass" -d $try)" != r ]; then
      echo "  PRECONDITION FAIL - $sql: document_chunks changed although the migration refused"; rc=1
    fi
  done
  q "drop database if exists $try" >/dev/null
  if [ $rc -eq 0 ]; then
    if psql_in $base < "$guard" >/dev/null 2>&1 && [ "$(q "select relkind from pg_class where oid = 'public.document_chunks'::regclass" -d $base)" = p ]; then
      echo "  preconditions ok - ${#cases[@]} anomalies refused by name, nothing changed; the untouched chain applies"
    else
      echo "  PRECONDITION FAIL - the untouched chain did not apply"; rc=1
    fi
  fi
  q "drop database if exists $base" >/dev/null
  return $rc
}
# chunk_hybrid_search only. Schema retrieval_internal holds the keyword helper, a security definer function that
# reads every chunk, so it must never be exposed through the API: supabase/config.toml's [api] schemas and
# extra_search_path must not name it. Proved non-vacuous: the same check on a copy with it added must see it.
# (The hosted project's "Exposed schemas" setting is the production counterpart and is checked by hand.)
hybrid_exposure_check() {
  local cfg=supabase/config.toml
  api_schemas() { sed -n '/^\[api\]/,/^\[/p' "$1" | grep -E '^(schemas|extra_search_path)[[:space:]]*='; }
  if ! api_schemas "$cfg" | grep -q '"public"'; then
    echo "  EXPOSURE FAIL - could not read [api] schemas from $cfg"; return 1
  fi
  sed 's/^schemas = \[/schemas = ["retrieval_internal", /' "$cfg" > "$WORK/config_hybrid.toml"
  if ! api_schemas "$WORK/config_hybrid.toml" | grep -q '"retrieval_internal"'; then
    echo "  EXPOSURE FAIL - the check cannot see a schema added to [api] schemas"; return 1
  fi
  if api_schemas "$cfg" | grep -q '"retrieval_internal"'; then
    echo "  EXPOSURE FAIL - schema retrieval_internal is exposed through the API in $cfg"; return 1
  fi
  echo "  exposure ok - schema retrieval_internal is not in [api] schemas or extra_search_path (and the check sees it when added)"
}

# chunk_hybrid_search only: the migration must not touch the billing and credits schema (named private, created by
# the credits migrations; hard-stop scope). Three checks.
#  * The migration names no schema called private, not even in a comment, and no other migration uses the name
#    retrieval_internal (CREATE SCHEMA has no IF NOT EXISTS, so a clash would fail, not reuse).
#  * ACLs: the schema's, every function's and every relation's in private, before and after the migration, on the
#    chain without it. The hybrid chain does not include the credits migrations, so a stand-in is created first:
#    the schema with the credits migration's own revoke, a table and a security definer function with the default
#    (PUBLIC execute) ACL, so a stray grant or revoke on anything in private shows. The same snapshot must differ
#    when a grant is added by hand (proof the check can see one).
# chunk_hybrid_search only: the migration's last statement runs the helper's policy check on the database being
# migrated. On a database whose access policies differ from the helper's list it must fail with 55000 and leave
# nothing behind (one transaction); the same run without the drift must apply (so the check is not vacuous).
hybrid_drift_rollback_check() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i f drift out left rc_m
  local db=niyantran_chunk_hybrid_search_drift_test
  local objs="select (select count(*) from pg_namespace where nspname = 'retrieval_internal')
                   + (select count(*) from pg_class where relname = 'document_chunks_content_tsv')
                   + (select count(*) from pg_proc where proname in ('hybrid_candidate_ids', 'match_documents_hybrid'))"
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  for drift in "alter policy law_documents_serving on public.documents rename to law_documents_serving_x" ""; do
    q "drop database if exists $db" >/dev/null; q "create database $db" >/dev/null
    i=0
    for f in "${FILES[@]}"; do
      i=$((i+1)); [ $i -eq $n ] && break
      psql_in $db < "$f" >/dev/null 2>&1 || { echo "  DRIFT: bootstrap broke at $(basename "$f")"; q "drop database if exists $db" >/dev/null; return 1; }
    done
    [ -n "$drift" ] && q "$drift" -d $db >/dev/null
    out="$({ echo '\set VERBOSITY verbose'; cat "$guard"; } | psql_in $db 2>&1)" && rc_m=0 || rc_m=$?
    left="$(q "$objs" -d $db)"
    q "drop database if exists $db" >/dev/null
    if [ -n "$drift" ]; then
      if [ $rc_m -eq 0 ] || ! grep -q 'ERROR:  55000: keyword search unavailable' <<<"$out" || [ "$left" != 0 ]; then
        echo "  DRIFT FAIL - on a drifted database the migration must fail with 55000 and leave nothing (exit $rc_m, objects left $left)"; return 1
      fi
    elif [ $rc_m -ne 0 ] || [ "$left" != 4 ]; then
      echo "  DRIFT FAIL - without drift the migration did not apply (exit $rc_m, objects $left)"; return 1
    fi
  done
  echo "  drift ok - a drifted database refuses the migration with 55000 and keeps nothing; without drift it applies"
}

# chunk_hybrid_search only: the fixture's guards, each proved against the defect it guards. The migration is mutated once per
# defect (a perl substitution on the as-non-superuser copy; a mutation that changes nothing fails the check, so a reworded
# migration cannot make a mutation silently vanish). Each mutated migration must still APPLY, and the fixture must then
# FAIL on one of its own assertions ("FAIL:"), not on an error. Round 2 added the title gate, the month list and the
# similarity order to the helper; the paths that read rows (the probe, the titles, the keyword scan, the month scan) must each
# keep hidden documents out, which is why each exclusion has its own mutation. The chain without the migration is built once
# and copied for each mutation.
hybrid_mutation_checks() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f rc=0 k out
  local base=niyantran_chunk_hybrid_search_mutbase_test db=niyantran_chunk_hybrid_search_mut_test
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  local names=(
    "title count includes unpublished orders"
    "title count includes unindexed orders"
    "title count ignores the feature"
    "name gate removed"
    "probe counts unpublished chunks"
    "probe ignores the feature"
    "keyword scan returns unpublished chunks"
    "month scans return unpublished chunks"
    "month scans ignore the tier"
    "month scans keep chunks without a vector"
    "keyword list ordered by id, not by distance"
    "month cap removed"
    "month list left out of the fusion"
    "invoker's existence check removed"
    "drift guard ignores a policy's command"
    "drift guard blind to a space inside a literal"
    "word budget one too small"
    "word budget one too large")
  local exprs=(
    's/\n         and d\.id not in \(select h\.id from unnest\(v_hidden\) h\(id\)\)\n    \),/\n    ),/'
    's/where d\.indexed_at is not null\n         and \(p_desk_feature is null/where (p_desk_feature is null/'
    's/(where d\.indexed_at is not null\n)         and \(p_desk_feature is null or d\.desk_feature = p_desk_feature\)\n/$1/'
    's/where n\.n between 1 and c_name_df_max/where n.n >= 1/'
    's/\n               and c\.document_id is not null and c\.document_id not in \(select h\.id from unnest\(v_hidden\) h\(id\)\)\n             limit c_rare_df_max/\n             limit c_rare_df_max/'
    's/\n               and \(p_desk_feature is null or c\.desk_feature = p_desk_feature\)(\n               and c\.document_id is not null)/$1/'
    's/\n         and c\.document_id is not null and c\.document_id not in \(select h\.id from unnest\(v_hidden\) h\(id\)\)\n    \),\n    admitted/\n    ),\n    admitted/'
    's/\n\s+and c\.document_id is not null and c\.document_id not in \(select h\.id from unnest\(v_hidden\) h\(id\)\)(\n\s+limit c_month_max_chunks)/$1/g'
    's/\n\s+and \(p_desk_tier is null or d\.desk_tier = p_desk_tier\)(\n\s+and c\.document_id is not null and c\.document_id not in \(select h\.id from unnest\(v_hidden\) h\(id\)\)\n\s+limit c_month_max_chunks)/$1/g'
    's/(c\.doc_date < v_to)\n\s+and c\.embedding is not null/$1/g'
    's/order by k\.dist, k\.id/order by k.id/'
    's/if v_mn <= c_month_max_chunks then/if true then/'
    's/ \+ coalesce\(1\.0 \/ \(c_rrf_k \+ m\.rn\), 0\)//'
    's/\n   where exists \(select 1 from public\.document_chunks c where c\.id = h\.id and c\.desk_feature = c_nclt\)//'
    's/(case when p\.polpermissive then \x27permissive\x27 else \x27restrictive\x27 end,) p\.polcmd,/$1 \x27r\x27,/'
    's/regexp_replace\(regexp_replace\(coalesce\(pg_get_expr\(p\.polqual/regexp_replace(regexp_replace(regexp_replace(coalesce(pg_get_expr(p.polqual/; s/(pg_get_expr\(p\.polqual.*?\x27\\s\+\x27, \x27 \x27, \x27g\x27\)),/$1, \x27supplied ?- ?text\x27, \x27supplied-text\x27, \x27g\x27),/s'
    's/v_sum \+ v_df <= c_match_budget/v_sum + v_df < c_match_budget/'
    's/v_sum \+ v_df <= c_match_budget/v_sum + v_df <= c_match_budget + 1/')
  q "drop database if exists $base" >/dev/null; q "create database $base" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $base < "$f" >/dev/null 2>&1 || { echo "  MUTATION: bootstrap broke at $(basename "$f")"; q "drop database if exists $base" >/dev/null; return 1; }
  done
  for k in "${!names[@]}"; do
    perl -0pe "${exprs[$k]}" "$guard" > "$WORK/hybrid_mutant.sql"
    if cmp -s "$guard" "$WORK/hybrid_mutant.sql"; then
      echo "  MUTATION FAIL - '${names[$k]}' did not change the migration (the pattern no longer matches)"; rc=1; continue
    fi
    q "drop database if exists $db" >/dev/null; q "create database $db template $base" >/dev/null
    if ! psql_in $db < "$WORK/hybrid_mutant.sql" > "$WORK/hybrid_mutant.out" 2>&1; then
      echo "  MUTATION FAIL - '${names[$k]}': the mutated migration does not apply"; sed 's/^/    /' "$WORK/hybrid_mutant.out" | head -3; rc=1; q "drop database if exists $db" >/dev/null; continue
    fi
    if out="$(fixture_sql chunk_hybrid_search | psql_in $db 2>&1)"; then
      echo "  MUTATION FAIL - the fixture still passes with: ${names[$k]}"; rc=1
    elif ! grep -q 'FAIL:' <<<"$out"; then
      echo "  MUTATION FAIL - with '${names[$k]}' the fixture stopped on an error, not on an assertion:"; grep -m2 ERROR <<<"$out" | sed 's/^/    /'; rc=1
    else
      echo "  mutation ok - fails with: ${names[$k]}  [$(grep -m1 'FAIL:' <<<"$out" | sed 's/^ERROR:  FAIL: //' | cut -c1-110)]"
    fi
    q "drop database if exists $db" >/dev/null
  done
  q "drop database if exists $base" >/dev/null
  return $rc
}

# hybrid_sitewide only: the fixture's guards, each proved against the defect it guards. The migration is mutated once per
# defect (a perl substitution on the as-non-superuser copy; a mutation that changes nothing fails the check). Each mutated
# migration must still APPLY, and the fixture must then FAIL on one of its own assertions ("FAIL:"), not on an error.
hybrid_sitewide_mutation_checks() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f rc=0 k out
  local base=niyantran_hybrid_sitewide_mutbase_test db=niyantran_hybrid_sitewide_mut_test
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  local names=(
    "no flag row needed"
    "disabled flag row ignored"
    "keyword scan returns unpublished chunks"
    "word probe counts unpublished chunks"
    "one word is enough for a candidate"
    "equal scores and rarity ignored: nearest first"
    "a word in 2001 chunks is rare"
    "policy comparison not run"
    "tier ignored"
    "unindexed documents allowed"
    "chunks without a vector allowed"
    "scan ignores the desk"
    "NCLT no longer keeps its rule"
    "ties at the cut split by chunk id"
    "probes may scan sequentially"
    "hidden-document rule differs from the NCLT helper's copy"
    "hidden-document list executable by every role"
    "a flag row for NCLT allowed"
    "a flag row for an unknown desk allowed"
    "probe settings leak to the caller (no restore)"
    "probe desk test servable by the desk's btree index")
  local exprs=(
    's/\n       or not exists \(select 1 from public\.hybrid_search_desks h where h\.desk_feature = p_desk_feature and h\.enabled\)//'
    's/ and h\.enabled\)/)/'
    's/\n          and c\.document_id is not null and c\.document_id not in \(select h\.id from unnest\(v_hidden\) h\(id\)\)\n     \) r/\n     ) r/'
    's/\n               and c\.document_id is not null and c\.document_id not in \(select h\.id from unnest\(\$2\) h\(id\)\)(\n             limit %s)/$1/'
    's/c_min_words constant int := 2;/c_min_words constant int := 1;/'
    's/order by k\.score desc, k\.dist, k\.id/order by k.dist, k.id/'
    's/c_rare_df_max constant int := 2000;/c_rare_df_max constant int := 2001;/'
    's/\n  perform 1 from retrieval_internal\.hybrid_candidate_ids\(\x27\x27, null, null, null\);\n/\n/'
    's/\n       and \(p_desk_tier is null or d\.desk_tier = p_desk_tier\)(\n     order by s\.score)/$1/'
    's/where d\.indexed_at is not null\n       and \(p_desk_tier is null or d\.desk_tier = p_desk_tier\)\n     order by s\.score/where (p_desk_tier is null or d.desk_tier = p_desk_tier)\n     order by s.score/'
    's/\n          and c\.embedding is not null(\n          and c\.document_id is not null)/$1/'
    's/\n          and c\.desk_feature = p_desk_feature(\n          and c\.embedding is not null)/$1/'
    's/if p_desk_feature is distinct from c_nclt then/if true then/'
    's/order by s\.score desc\n     fetch first c_candidates rows with ties/order by s.score desc, s.id\n     limit c_candidates/'
    's/\nset enable_seqscan = off\nset enable_indexscan = off//'
    's/\n          or not exists \(select 1 from public\.law_listing_settings where active\)//'
    's/\nrevoke all on function retrieval_internal\.hidden_document_ids\(\) from public, anon, authenticated, service_role;//'
    's/,\n  constraint hybrid_search_desks_not_nclt check \(desk_feature <> \x27NCLT \/ NCLAT \(Insolvency\)\x27\)//'
    's/\ncreate trigger hybrid_search_desks_known_desk before insert or update of desk_feature on public\.hybrid_search_desks\n  for each row execute function public\.hybrid_search_desks_known_desk\(\);//'
    's/\nset enable_seqscan = off\nset enable_indexscan = off//; s/(\n  v_df   int;\nbegin)/$1\n  perform set_config(\x27enable_seqscan\x27, \x27off\x27, true);\n  perform set_config(\x27enable_indexscan\x27, \x27off\x27, true);/'
    's/\(c\.desk_feature \|\| \x27\x27\) = \$1/c.desk_feature = \$1/')
  q "drop database if exists $base" >/dev/null; q "create database $base" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $base < "$f" >/dev/null 2>&1 || { echo "  MUTATION: bootstrap broke at $(basename "$f")"; q "drop database if exists $base" >/dev/null; return 1; }
  done
  for k in "${!names[@]}"; do
    perl -0pe "${exprs[$k]}" "$guard" > "$WORK/sitewide_mutant.sql"
    if cmp -s "$guard" "$WORK/sitewide_mutant.sql"; then
      echo "  MUTATION FAIL - '${names[$k]}' did not change the migration (the pattern no longer matches)"; rc=1; continue
    fi
    q "drop database if exists $db" >/dev/null; q "create database $db template $base" >/dev/null
    if ! psql_in $db < "$WORK/sitewide_mutant.sql" > "$WORK/sitewide_mutant.out" 2>&1; then
      echo "  MUTATION FAIL - '${names[$k]}': the mutated migration does not apply"; sed 's/^/    /' "$WORK/sitewide_mutant.out" | head -3; rc=1; q "drop database if exists $db" >/dev/null; continue
    fi
    if out="$(fixture_sql hybrid_sitewide | psql_in $db 2>&1)"; then
      echo "  MUTATION FAIL - the fixture still passes with: ${names[$k]}"; rc=1
    elif ! grep -q 'FAIL:' <<<"$out"; then
      echo "  MUTATION FAIL - with '${names[$k]}' the fixture stopped on an error, not on an assertion:"; grep -m2 ERROR <<<"$out" | sed 's/^/    /'; rc=1
    else
      echo "  mutation ok - fails with: ${names[$k]}  [$(grep -m1 'FAIL:' <<<"$out" | sed 's/^ERROR:  FAIL: //' | cut -c1-110)]"
    fi
    q "drop database if exists $db" >/dev/null
  done
  q "drop database if exists $base" >/dev/null
  return $rc
}

# hybrid_sitewide only: the migration's last statement runs the policy comparison on the database being migrated. On a database
# whose access policies differ from the NCLT helper's list it must fail with 55000 and leave nothing (one transaction); the same
# run without the drift must apply; and with the drift but without the last statement it applies, which shows that the last
# statement is what refuses (so the check is not vacuous).
hybrid_sitewide_drift_rollback_check() {
  local guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i f drift out left rc_m mig
  local db=niyantran_hybrid_sitewide_drift_test
  local objs="select (to_regclass('public.hybrid_search_desks') is not null)::int
                   + (select count(*) from pg_proc where proname in ('keyword_candidate_ids', 'hidden_document_ids', 'hybrid_search_desks_known_desk'))
                   + (select count(*) from pg_proc where proname = 'match_documents_hybrid' and prosrc like '%hybrid_search_desks%')"
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  perl -0pe 's/\ndo \$\$\nbegin\n  perform retrieval_internal\.hidden_document_ids\(\);\nend\n\$\$;//' "$guard" > "$WORK/sitewide_nodo.sql"
  if cmp -s "$guard" "$WORK/sitewide_nodo.sql"; then
    echo "  DRIFT FAIL - the migration's final check was not found (the pattern no longer matches)"; return 1
  fi
  for drift in "alter policy law_documents_serving on public.documents rename to law_documents_serving_x" "" "stripped"; do
    mig="$guard"
    if [ "$drift" = stripped ]; then mig="$WORK/sitewide_nodo.sql"; drift="alter policy law_documents_serving on public.documents rename to law_documents_serving_x"; fi
    q "drop database if exists $db" >/dev/null; q "create database $db" >/dev/null
    i=0
    for f in "${FILES[@]}"; do
      i=$((i+1)); [ $i -eq $n ] && break
      psql_in $db < "$f" >/dev/null 2>&1 || { echo "  DRIFT: bootstrap broke at $(basename "$f")"; q "drop database if exists $db" >/dev/null; return 1; }
    done
    [ -n "$drift" ] && q "$drift" -d $db >/dev/null
    out="$({ echo '\set VERBOSITY verbose'; cat "$mig"; } | psql_in $db 2>&1)" && rc_m=0 || rc_m=$?
    left="$(q "$objs" -d $db)"
    q "drop database if exists $db" >/dev/null
    if [ -n "$drift" ] && [ "$mig" = "$guard" ]; then
      if [ $rc_m -eq 0 ] || ! grep -q 'ERROR:  55000: keyword search unavailable' <<<"$out" || [ "$left" != 0 ]; then
        echo "  DRIFT FAIL - on a drifted database the migration must fail with 55000 and leave nothing (exit $rc_m, objects left $left)"; return 1
      fi
    elif [ $rc_m -ne 0 ] || [ "$left" != 5 ]; then
      echo "  DRIFT FAIL - the migration did not apply where it must (stripped of its final check: ${mig##*/}; exit $rc_m, objects $left)"; return 1
    fi
  done
  echo "  drift ok - a drifted database refuses the migration with 55000 and keeps nothing; without drift, or without the final check, it applies"
}

hybrid_private_check() {
  local mig="$MIG/20261102120000_chunk_hybrid_search.sql" guard="${FILES[${#FILES[@]}-1]}" n=${#FILES[@]} i=0 f
  local db=niyantran_chunk_hybrid_search_acl_test
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  if grep -qiw private "$mig"; then
    echo "  PRIVATE FAIL - the migration names the schema private:"; grep -niw private "$mig" | head -3 | sed 's/^/    /'; return 1
  fi
  if grep -rlw retrieval_internal "$MIG" | grep -vqE '20261102120000_chunk_hybrid_search.sql|20261124100000_hybrid_sitewide.sql|20261222120000_national_bill_search.sql|20261222130000_indexed_document_collections.sql|20261222140000_regulatory_document_search.sql|20261222150000_national_representatives_document_search.sql|20261222160000_national_programme_document_search.sql|20261222184618_document_search_accuracy.sql|20261222223405_browse_indexed_documents.sql'; then
    echo "  PRIVATE FAIL - another migration uses the name retrieval_internal:"; grep -rlw retrieval_internal "$MIG" | grep -vE 'chunk_hybrid_search|hybrid_sitewide' | sed 's/^/    /'; return 1
  fi
  if ! grep -q '^create schema retrieval_internal;' "$mig"; then
    echo "  PRIVATE FAIL - the migration must create its schema with a plain CREATE SCHEMA (no IF NOT EXISTS)"; return 1
  fi
  q "drop database if exists $db" >/dev/null
  q "create database $db" >/dev/null
  for f in "${FILES[@]}"; do
    i=$((i+1)); [ $i -eq $n ] && break
    psql_in $db < "$f" >/dev/null 2>&1 || { echo "  PRIVATE: bootstrap broke at $(basename "$f")"; return 1; }
  done
  psql_in $db >/dev/null 2>&1 <<'SQL' || { echo "  PRIVATE FAIL - could not create the stand-in"; return 1; }
create schema if not exists private;
revoke all on schema private from public, anon, authenticated, service_role;
create table if not exists private.acl_sentinel (x int);
create or replace function private.acl_sentinel_fn() returns int language sql security definer as $f$ select 1 $f$;
SQL
  local snap="select string_agg(l, E'\n' order by l) from (
      select 'schema ' || coalesce(nspacl::text, '-') || ' owner ' || nspowner::regrole::text as l from pg_namespace where nspname = 'private'
      union all select 'func ' || p.oid::regprocedure::text || ' ' || coalesce(p.proacl::text, '-') || ' owner ' || p.proowner::regrole::text
        from pg_proc p where p.pronamespace = 'private'::regnamespace
      union all select 'rel ' || c.relname || ' ' || coalesce(c.relacl::text, '-') || ' owner ' || c.relowner::regrole::text
        from pg_class c where c.relnamespace = 'private'::regnamespace
      union all select 'col ' || c.relname || '.' || a.attname || ' ' || a.attacl::text
        from pg_attribute a join pg_class c on c.oid = a.attrelid where c.relnamespace = 'private'::regnamespace and a.attacl is not null
      union all select 'default ' || d.defaclobjtype::text || ' ' || d.defaclacl::text from pg_default_acl d where d.defaclnamespace = 'private'::regnamespace
    ) x"
  local before after
  before="$(q "$snap" -d $db)"
  if [ -z "$before" ] || ! printf '%s' "$before" | grep -q 'func private.acl_sentinel_fn'; then
    echo "  PRIVATE FAIL - the snapshot did not see the stand-in objects"; q "drop database if exists $db" >/dev/null; return 1
  fi
  psql_in $db < "$guard" >/dev/null 2>&1 || { echo "  PRIVATE FAIL - the migration did not apply"; q "drop database if exists $db" >/dev/null; return 1; }
  after="$(q "$snap" -d $db)"
  q "grant usage on schema private to authenticated" -d $db >/dev/null
  local changed
  changed="$(q "$snap" -d $db)"
  q "drop database if exists $db" >/dev/null
  if [ "$before" != "$after" ]; then
    echo "  PRIVATE FAIL - the migration changed an ACL in private:"; diff <(printf '%s\n' "$before") <(printf '%s\n' "$after") | head -6 | sed 's/^/    /'; return 1
  fi
  if [ "$changed" = "$after" ]; then
    echo "  PRIVATE FAIL - the snapshot cannot see a grant added by hand"; return 1
  fi
  echo "  private ok - the migration names no such schema, uses a fresh schema name, and changes no ACL in private ($(printf '%s\n' "$before" | wc -l | tr -d ' ') entries compared; a grant added by hand is seen)"
}

credit_paise_atomic_check() {
  local db="$1" line
  : > "$WORK/credit_paise_atomic.expanded.sql"
  while IFS= read -r line || [ -n "$line" ]; do
    if [ "$line" = '-- @cutover-migration' ]; then
      cat "$MIG/20261017194628_credit_paise_convert.sql" >> "$WORK/credit_paise_atomic.expanded.sql"
    else
      printf '%s\n' "$line" >> "$WORK/credit_paise_atomic.expanded.sql"
    fi
  done < "$TESTS/credit_paise_atomic.sql"
  if psql_in "$db" < "$WORK/credit_paise_atomic.expanded.sql" > "$WORK/atomic_out.txt" 2>&1; then
    echo '  atomic failure rollback ok - both initial pause states preserved'
  else
    echo '  ATOMIC FAIL'
    { grep -E 'ERROR|FAIL:' "$WORK/atomic_out.txt" || cat "$WORK/atomic_out.txt"; } | head -8 | sed 's/^/    /'
    return 1
  fi
}

# factcheck_usage only (F347): two checks the fixture cannot make from inside its own run.
#  * Vacuity of the reports migration. The generic vacuity check drops the chain's last file (the fact-check migration). This
#    one runs the whole fixture with the reports migration's include left out and requires it to FAIL at a behavioural
#    assertion (the activity list missing the fact-check rows), not at a missing function or a privilege check.
#  * The drift guard. On a database where one of the four replaced functions was changed (a hot fix), applying the migration
#    must stop with 55000 naming that function and change nothing (no helper, the other functions' sources as they were,
#    the hot fix still there). On an untouched database it must apply, applying it a second time must change nothing, and a
#    function altered after the first apply must stop a third.
factcheck_usage_checks() {
  chain factcheck_usage
  local db=niyantran_factcheck_usage_chk_test mig sig out rc before after helper
  local sigs=('public.my_credits()' 'private.credit_usage_charged(uuid,timestamptz,timestamptz)'
              'public.my_usage_summary(timestamptz,timestamptz)' 'public.my_usage_activity(integer,integer,boolean,text,text,text)')
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  build() {
    local f
    q "drop database if exists $db" >/dev/null; q "create database $db" >/dev/null
    for f in "${FILES[@]}"; do
      psql_in $db < "$f" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$f")"; return 1; }
    done
  }
  md5s() {
    q "select string_agg(md5(prosrc), ',' order by oid) from pg_proc where oid in ('public.my_credits()'::regprocedure,
       'private.credit_usage_charged(uuid,timestamptz,timestamptz)'::regprocedure, 'public.my_usage_summary(timestamptz,timestamptz)'::regprocedure,
       'public.my_usage_activity(integer,integer,boolean,text,text,text)'::regprocedure)" -d $db
  }
  hot_fix() {
    sed "s|@SIG@|$1|" "$WORK/factcheck_usage_hotfix.sql" | psql_in $db >/dev/null 2>&1
  }
  cat > "$WORK/factcheck_usage_hotfix.sql" <<'SQL'
DO $do$
DECLARE d text := pg_get_functiondef('@SIG@'::regprocedure); e text;
BEGIN
  e := replace(d, E'\n$function$\n', E'\n-- hot fix\n$function$\n');
  IF e = d THEN RAISE EXCEPTION 'the hot fix changed nothing'; END IF;
  EXECUTE e;
END
$do$;
SQL
  mig="$(as_non_superuser 20261116100000_factcheck_usage_reports.sql)"

  if [ "${VACUITY:-1}" = 1 ]; then
    build || return 1
    out="$(STUB_USAGE=1 fixture_sql factcheck_usage | psql_in $db 2>&1)" && rc=0 || rc=$?
    if [ $rc -eq 0 ]; then
      echo "  VACUITY FAIL - the fixture still passes without the reports migration"; q "drop database if exists $db" >/dev/null; return 1
    elif ! grep -q 'ERROR:  FAIL: grouped list: both fact-check charges are listed' <<<"$out"; then
      echo "  VACUITY FAIL - without the reports migration the fixture failed, but not at a behavioural assertion:"
      grep -E 'ERROR|FAIL' <<<"$out" | head -2 | sed 's/^/    /'; q "drop database if exists $db" >/dev/null; return 1
    fi
    echo "  vacuity ok - without 20261116100000_factcheck_usage_reports.sql it fails at a behavioural assertion (grouped list: both fact-check charges are listed)"
  fi

  for sig in "${sigs[@]}"; do
    build || return 1
    hot_fix "$sig" || { echo "  DRIFT: the hot fix did not apply to $sig"; return 1; }
    before="$(md5s)"
    out="$({ echo '\set VERBOSITY verbose'; cat "$mig"; } | psql_in $db 2>&1)" && rc=0 || rc=$?
    after="$(md5s)"; helper="$(q "select to_regprocedure('private.factcheck_charges(uuid,timestamptz,timestamptz)') is null" -d $db)"
    if [ $rc -eq 0 ] || ! grep -qF "ERROR:  55000: factcheck_usage_reports: $sig differs" <<<"$out" || [ "$after" != "$before" ] || [ "$helper" != t ]; then
      echo "  DRIFT FAIL - a changed $sig must stop the migration with 55000 and change nothing (exit $rc, sources kept: $([ "$after" = "$before" ] && echo yes || echo no), helper absent: $helper)"
      q "drop database if exists $db" >/dev/null; return 1
    fi
  done

  build || return 1
  before="$(md5s)"
  psql_in $db < "$mig" >/dev/null 2>&1 || { echo "  DRIFT FAIL - the migration did not apply to an untouched database"; q "drop database if exists $db" >/dev/null; return 1; }
  after="$(md5s)"
  [ "$after" != "$before" ] || { echo "  DRIFT FAIL - the migration changed no function"; q "drop database if exists $db" >/dev/null; return 1; }
  psql_in $db < "$mig" >/dev/null 2>&1 || { echo "  DRIFT FAIL - applying the migration a second time failed"; q "drop database if exists $db" >/dev/null; return 1; }
  [ "$(md5s)" = "$after" ] || { echo "  DRIFT FAIL - applying the migration a second time changed a function"; q "drop database if exists $db" >/dev/null; return 1; }
  hot_fix 'public.my_usage_summary(timestamptz,timestamptz)'
  out="$({ echo '\set VERBOSITY verbose'; cat "$mig"; } | psql_in $db 2>&1)" && rc=0 || rc=$?
  if [ $rc -eq 0 ] || ! grep -q 'ERROR:  55000: factcheck_usage_reports: public.my_usage_summary' <<<"$out"; then
    echo "  DRIFT FAIL - a function changed after the first apply must stop a later apply (exit $rc)"; q "drop database if exists $db" >/dev/null; return 1
  fi
  q "drop database if exists $db" >/dev/null
  echo "  drift ok - each of the 4 changed functions stops the migration with 55000 and nothing changes; an untouched database applies, a second apply changes nothing, a function changed after the first apply stops a later one"
}

# factcheck_open_ended only (F480): checks the fixture cannot make from inside its own run.
#  * The earlier fact-check fixtures that pass unchanged on a chain ending with 20261201090000 run again on that chain, so the
#    redefined factcheck_start and factcheck_touch are tested against what they already proved: factcheck_refund_usage,
#    factcheck_lines, factcheck_claim_topic and factcheck_concurrency.sh (which copies niyantran_factcheck_test, so that
#    database is built here from this chain and dropped afterwards). The others cannot: factcheck, factcheck_lengths and
#    factcheck_usage are written for their own chain and fail on any later one, this migration or not; factcheck_lengths_20_30
#    asserts the eight-argument signature and the single-column CHECK that this migration replaces.
#  * A second apply changes nothing: the two functions (oid, source, owner, grants) and the CHECK are as the first left them.
factcheck_open_ended_checks() {
  local f db rc=0 before after mig
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  build() {
    local g
    chain factcheck_open_ended
    q "drop database if exists $1 with (force)" >/dev/null; q "create database $1" >/dev/null
    for g in "${FILES[@]}"; do
      psql_in "$1" < "$g" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$g")"; return 1; }
    done
  }
  for f in factcheck_refund_usage factcheck_lines factcheck_claim_topic; do
    db="niyantran_${f}_open_ended_test"
    build "$db" || return 1
    if fixture_sql "$f" | psql_in "$db" > "$WORK/out.txt" 2>&1; then
      echo "  extended chain ok - $f passes with 20261201090000 applied"
    else
      rc=1; echo "  EXTENDED CHAIN FAIL - $f"; grep -E 'ERROR|FAIL:' "$WORK/out.txt" | head -3 | sed 's/^/    /'
    fi
    q "drop database if exists $db" >/dev/null
  done
  build niyantran_factcheck_test || return 1
  if bash "$TESTS/factcheck_concurrency.sh" > "$WORK/out.txt" 2>&1; then
    echo "  extended chain ok - factcheck_concurrency.sh passes with 20261201090000 applied"
  else
    rc=1; echo "  EXTENDED CHAIN FAIL - factcheck_concurrency.sh"; grep -E 'FAIL|ERROR' "$WORK/out.txt" | head -3 | sed 's/^/    /'
  fi
  q "drop database if exists niyantran_factcheck_test with (force)" >/dev/null

  db=niyantran_factcheck_open_ended_chk_test
  build "$db" || return 1
  mig="${FILES[${#FILES[@]}-1]}"
  snap() {
    q "select string_agg(p.oid || ' ' || p.oid::regprocedure || ' ' || md5(p.prosrc) || ' ' || p.proowner::regrole || ' ' || coalesce(p.proacl::text, ''), ' | ' order by p.proname)
         || ' | ' || (select pg_get_constraintdef(c.oid) from pg_constraint c where c.conname = 'factcheck_sessions_minutes_bought_check')
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('factcheck_start', 'factcheck_touch')" -d "$db"
  }
  before="$(snap)"
  if ! psql_in "$db" < "$mig" > "$WORK/out.txt" 2>&1; then
    rc=1; echo "  SECOND APPLY FAIL - the migration did not apply a second time"; grep ERROR "$WORK/out.txt" | head -2 | sed 's/^/    /'
  elif [ "$(snap)" != "$before" ]; then
    rc=1; echo "  SECOND APPLY FAIL - a second apply changed the functions or the CHECK"
  else
    echo "  second apply ok - the two functions (oid, source, owner, grants) and the CHECK are unchanged"
  fi
  q "drop database if exists $db" >/dev/null
  return $rc
}

# F493: checks for 20261202090000_factcheck_capture_route.sql that its fixture cannot make from inside its own database.
#  * The deployed start path keeps working after the migration: earlier fact-check fixtures, run on the capture-route chain
#    (the migration applied), still pass. FACTCHECK_CAPTURE_EXTENDED lists them; each must also pass on its own chain.
#    factcheck_reports_admin is left out on purpose: it asserts the exact keys of a report row, and this migration adds one.
#  * A second apply changes nothing: the three functions (oid, source, owner, grants) and the two CHECKs are as the first left them.
FACTCHECK_CAPTURE_EXTENDED=(factcheck_open_ended factcheck_sharing factcheck_claim_topic factcheck_lines factcheck_video_remove_refund
                            factcheck_refund_usage)
factcheck_capture_route_checks() {
  local f db rc=0 before mig
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  build() {
    local g
    chain factcheck_capture_route
    q "drop database if exists $1 with (force)" >/dev/null; q "create database $1" >/dev/null
    for g in "${FILES[@]}"; do
      psql_in "$1" < "$g" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$g")"; return 1; }
    done
  }
  for f in "${FACTCHECK_CAPTURE_EXTENDED[@]}"; do
    db="niyantran_${f}_capture_test"
    build "$db" || return 1
    if fixture_sql "$f" | psql_in "$db" > "$WORK/out.txt" 2>&1; then
      echo "  extended chain ok - $f passes with 20261202090000 applied"
    else
      rc=1; echo "  EXTENDED CHAIN FAIL - $f"; grep -E 'ERROR|FAIL:' "$WORK/out.txt" | head -3 | sed 's/^/    /'
    fi
    q "drop database if exists $db" >/dev/null
  done

  db=niyantran_factcheck_capture_route_chk_test
  build "$db" || return 1
  mig="${FILES[${#FILES[@]}-1]}"
  snap() {
    q "select string_agg(p.oid || ' ' || p.oid::regprocedure || ' ' || md5(p.prosrc) || ' ' || p.proowner::regrole || ' ' || coalesce(p.proacl::text, ''), ' | ' order by p.proname)
         || ' | ' || (select string_agg(c.conname || ' ' || pg_get_constraintdef(c.oid), ' | ' order by c.conname) from pg_constraint c
                      where c.conrelid = 'public.factcheck_sessions'::regclass and c.conname in ('factcheck_sessions_capture_route_check', 'factcheck_sessions_microphone_not_shareable'))
       from pg_proc p where p.pronamespace = 'public'::regnamespace
         and p.proname in ('factcheck_set_capture', 'factcheck_mark_shareable', 'factcheck_reports_admin')" -d "$db"
  }
  before="$(snap)"
  if ! psql_in "$db" < "$mig" > "$WORK/out.txt" 2>&1; then
    rc=1; echo "  SECOND APPLY FAIL - the migration did not apply a second time"; grep ERROR "$WORK/out.txt" | head -2 | sed 's/^/    /'
  elif [ "$(snap)" != "$before" ]; then
    rc=1; echo "  SECOND APPLY FAIL - a second apply changed the functions or the CHECKs"
  else
    echo "  second apply ok - the three functions (oid, source, owner, grants) and the two CHECKs are unchanged"
  fi
  q "drop database if exists $db" >/dev/null
  return $rc
}

# F496: checks for 20261202120000_factcheck_session_record.sql that its fixture cannot make from inside its own database.
#  * The deployed Edge function keeps working after the migration: the capture-route fixture and the earlier fact-check
#    fixtures it already re-runs (FACTCHECK_CAPTURE_EXTENDED), run on this chain (the migration applied), still pass. They
#    start, touch, share, settle and sweep exactly as the deployed function and the cron job do.
#  * A second apply changes nothing: the six functions (oid, source, owner, grants) and the three CHECKs are as the first
#    left them.
factcheck_session_record_checks() {
  local f db rc=0 before mig
  q() { docker exec "$CONTAINER" psql -U postgres -q -tA -c "$@"; }
  build() {
    local g
    chain factcheck_session_record
    q "drop database if exists $1 with (force)" >/dev/null; q "create database $1" >/dev/null
    for g in "${FILES[@]}"; do
      psql_in "$1" < "$g" >/dev/null 2>&1 || { echo "  CHECKS: bootstrap broke at $(basename "$g")"; return 1; }
    done
  }
  for f in factcheck_capture_route "${FACTCHECK_CAPTURE_EXTENDED[@]}"; do
    db="niyantran_${f}_record_test"
    build "$db" || return 1
    if fixture_sql "$f" | psql_in "$db" > "$WORK/out.txt" 2>&1; then
      echo "  extended chain ok - $f passes with 20261202120000 applied"
    else
      rc=1; echo "  EXTENDED CHAIN FAIL - $f"; grep -E 'ERROR|FAIL:' "$WORK/out.txt" | head -3 | sed 's/^/    /'
    fi
    q "drop database if exists $db" >/dev/null
  done

  db=niyantran_factcheck_session_record_chk_test
  build "$db" || return 1
  mig="${FILES[${#FILES[@]}-1]}"
  snap() {
    q "select string_agg(p.oid || ' ' || p.oid::regprocedure || ' ' || md5(p.prosrc) || ' ' || p.proowner::regrole || ' ' || coalesce(p.proacl::text, ''), ' | ' order by p.oid::regprocedure::text)
         || ' | ' || (select string_agg(c.conname || ' ' || pg_get_constraintdef(c.oid), ' | ' order by c.conname) from pg_constraint c
                      where c.conrelid = 'public.factcheck_sessions'::regclass and c.conname in ('factcheck_sessions_client_platform_check',
                        'factcheck_sessions_end_detail_check', 'factcheck_sessions_end_detail_settled'))
       from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
         and p.proname in ('factcheck_settle_locked', 'factcheck_settle', 'factcheck_stop', 'factcheck_set_platform', 'admin_factcheck_sessions')" -d "$db"
  }
  before="$(snap)"
  if ! psql_in "$db" < "$mig" > "$WORK/out.txt" 2>&1; then
    rc=1; echo "  SECOND APPLY FAIL - the migration did not apply a second time"; grep ERROR "$WORK/out.txt" | head -2 | sed 's/^/    /'
  elif [ "$(snap)" != "$before" ]; then
    rc=1; echo "  SECOND APPLY FAIL - a second apply changed the functions or the CHECKs"
  else
    echo "  second apply ok - the six functions (oid, source, owner, grants) and the three CHECKs are unchanged"
  fi
  q "drop database if exists $db" >/dev/null
  return $rc
}

# Expand the one operator-script include into the same psql session. Docker
# receives SQL on stdin and cannot read workspace paths itself.
fixture_sql() {
  while IFS= read -r line; do
    if [ "$line" = '\i backend/sql/operations/reset_test_billing.sql' ]; then
      cat backend/sql/operations/reset_test_billing.sql
    elif [ "$line" = '\i supabase/migrations/20261111090000_search_keep_warm.sql' ]; then
      # Only the migration's self-check DO block, turned into pg_temp.selfcheck(), so the fixture can run the very
      # same text again after a deliberate grant.
      sed -n '/^-- self-check begin$/,/^-- self-check end$/p' supabase/migrations/20261111090000_search_keep_warm.sql \
        | sed -e 's/^do \$\$$/create function pg_temp.selfcheck() returns void language plpgsql as $sc$/' -e 's/^end \$\$;$/end $sc$;/'
    elif [ "$line" = '\i supabase/migrations/20261201160000_admin_insights_factcheck_step.sql' ]; then
      # F489: only the migration's drift guard DO block, turned into pg_temp.drift_guard(), so the fixture runs the very same
      # guard against a changed function.
      sed -n '/^-- drift guard begin$/,/^-- drift guard end$/p' supabase/migrations/20261201160000_admin_insights_factcheck_step.sql \
        | sed -e 's/^DO \$guard\$$/CREATE FUNCTION pg_temp.drift_guard() RETURNS void LANGUAGE plpgsql AS $guard$/'
    elif [ "$line" = '\i supabase/migrations/20261202090000_factcheck_capture_route.sql' ]; then
      # F493: only the migration's drift guard DO block, turned into pg_temp.drift_guard(), as for 20261201160000 above.
      sed -n '/^-- drift guard begin$/,/^-- drift guard end$/p' supabase/migrations/20261202090000_factcheck_capture_route.sql \
        | sed -e 's/^DO \$guard\$$/CREATE FUNCTION pg_temp.drift_guard() RETURNS void LANGUAGE plpgsql AS $guard$/'
    elif [ "$line" = '\i supabase/migrations/20261202120000_factcheck_session_record.sql' ]; then
      # F496: only the migration's drift guard DO block, turned into pg_temp.drift_guard(), as for 20261201160000 above.
      sed -n '/^-- drift guard begin$/,/^-- drift guard end$/p' supabase/migrations/20261202120000_factcheck_session_record.sql \
        | sed -e 's/^DO \$guard\$$/CREATE FUNCTION pg_temp.drift_guard() RETURNS void LANGUAGE plpgsql AS $guard$/'
    elif [ "$line" = '\i scripts/pq-row-refresh.sql' ]; then
      cat scripts/pq-row-refresh.sql
    elif [ "$line" = '\i supabase/tests/ingest_register_batch.sql' ]; then
      # Every case, without the closing rollback: the including fixture closes the transaction.
      sed '/^rollback;$/d' supabase/tests/ingest_register_batch.sql
    elif [ "$line" = '\i supabase/tests/ingest_bills_adapter.sql' ]; then
      # Every Bills case, without its closing rollback and with its own include expanded.
      while IFS= read -r inner; do
        if [ "$inner" = '\i supabase/tests/ingest_register_batch.sql' ]; then
          if [ "$1" = bill_corrigenda_route ]; then
            # F372: this fixture's chain has the search-only adapter, so Regulatory's spelling is refused as
            # collection_not_admitted (see the national_search_only branch below).
            sed -e '/^rollback;$/d' \
              -e "/\"desk_feature\":\"Regulatory Body Watch (RBI SEBI TRAI CCI)\"/s/'no_adapter');\$/'collection_not_admitted'); -- rewritten by run.sh for bill_corrigenda_route/" \
              supabase/tests/ingest_register_batch.sql
          else
            sed '/^rollback;$/d' supabase/tests/ingest_register_batch.sql
          fi
        elif [ "$inner" != 'rollback;' ]; then
          printf '%s\n' "$inner"
        fi
      done < supabase/tests/ingest_bills_adapter.sql
    elif { [ "$1" = national_search_only ] || [ "$1" = national_search_only_five_desks ]; } \
         && [ "$line" = '\i supabase/tests/ingest_bills_admission_rules.sql' ]; then
      # Every case of the Bills rules, of Bills, and of questions and Law, without their closing rollbacks. One
      # expected reason is rewritten on purpose: ingest_register_batch.sql sends a question claiming Regulatory's
      # spelling to the question policy; with the search-only adapter that desk has an adapter, so the refusal is
      # collection_not_admitted, not no_adapter. The older fixtures keep theirs: their chains lack the migration.
      while IFS= read -r outer; do
        if [ "$outer" = '\i supabase/tests/ingest_bills_adapter.sql' ]; then
          while IFS= read -r inner; do
            if [ "$inner" = '\i supabase/tests/ingest_register_batch.sql' ]; then
              sed -e '/^rollback;$/d' \
                -e "/\"desk_feature\":\"Regulatory Body Watch (RBI SEBI TRAI CCI)\"/s/'no_adapter');\$/'collection_not_admitted'); -- rewritten by run.sh for national_search_only/" \
                supabase/tests/ingest_register_batch.sql
            elif [ "$inner" != 'rollback;' ]; then
              printf '%s\n' "$inner"
            fi
          done < supabase/tests/ingest_bills_adapter.sql
        elif [ "$outer" != 'rollback;' ]; then
          printf '%s\n' "$outer"
        fi
      done < supabase/tests/ingest_bills_admission_rules.sql
    elif [ "$line" = '\i supabase/migrations/20261116100000_factcheck_usage_reports.sql' ]; then
      # STUB_USAGE=1 leaves the include out, for the second vacuity check of factcheck_usage.
      if [ -n "${STUB_USAGE:-}" ]; then echo '-- reports migration stubbed out'; else cat supabase/migrations/20261116100000_factcheck_usage_reports.sql; fi
    elif [ "$line" = '\i supabase/migrations/20261101120000_document_chunks_partitioned.sql' ]; then
      cat supabase/migrations/20261101120000_document_chunks_partitioned.sql
    else
      printf '%s\n' "$line"
    fi
  done < "$TESTS/$1.sql"
}

run_fixture() {
  local name="$1" db="niyantran_${1}_test" rc=0
  # set -e is off inside "run_fixture || fail=1", so an unknown fixture must be
  # failed here; unchecked, the unset CONTAINER below ended the run with exit 0 (F303).
  if ! chain "$name"; then
    echo "=== $name"
    echo "  FAIL  (no chain() entry)"
    return 1
  fi
  echo "=== $name  [${CONTAINER#niyantran-}]"

  docker exec "$CONTAINER" psql -U postgres -q -c "drop database if exists $db" >/dev/null
  docker exec "$CONTAINER" psql -U postgres -q -c "create database $db" >/dev/null

  for f in "${FILES[@]}"; do
    if ! psql_in "$db" < "$f" > "$WORK/out.txt" 2>&1; then
      echo "  BOOTSTRAP FAILED at $(basename "$f")"
      grep -iE 'error' "$WORK/out.txt" | head -3 | sed 's/^/    /'
      return 1
    fi
  done

  if fixture_sql "$name" | psql_in "$db" > "$WORK/out.txt" 2>&1; then
    echo "  PASS  ($(grep -c . "$WORK/out.txt") lines of output)"
    [ "$name" = law_listing ] && { bash "$TESTS/law_listing_concurrency.sh" || rc=1; }
    [ "$name" = ingest_register_batch ] && { bash "$TESTS/ingest_register_batch_concurrency.sh" || rc=1; }
    [ "$name" = billing_creation_retry ] && { bash "$TESTS/billing_retry_concurrency.sh" || rc=1; }
    [ "$name" = billing_cycle_changes ] && { bash "$TESTS/billing_cycle_concurrency.sh" || rc=1; }
    [ "$name" = billing_live_cycle ] && { bash "$TESTS/billing_live_cycle_concurrency.sh" || rc=1; }
    [ "$name" = billing_manual_grace ] && { bash "$TESTS/billing_manual_grace_concurrency.sh" || rc=1; }
    [ "$name" = billing_purchases ] && { bash "$TESTS/billing_concurrency.sh" || rc=1; }
    [ "$name" = factcheck ] && { bash "$TESTS/factcheck_concurrency.sh" || rc=1; }
    [ "$name" = guest_live_tv_admission ] && { bash "$TESTS/guest_live_tv_admission_concurrency.sh" "$CONTAINER" || rc=1; }
    [ "$name" = credit_paise_contract ] && { credit_paise_atomic_check "$db" || rc=1; }
    [ "${VACUITY:-1}" = 1 ] && { vacuity_check "$name" || rc=1; }
    case "$name" in user_files_*) user_files_full_chain_check "$name" || rc=1 ;; esac
    [ "$name" = chunk_hybrid_search ] && { hybrid_exposure_check || rc=1; hybrid_private_check || rc=1; hybrid_drift_rollback_check || rc=1; hybrid_mutation_checks || rc=1; }
    [ "$name" = hybrid_sitewide ] && { hybrid_sitewide_drift_rollback_check || rc=1; hybrid_sitewide_mutation_checks || rc=1; }
    [ "$name" = corpus_records ] && { corpus_records_checks || rc=1; }
    [ "$name" = document_chunks_partitions ] && { document_chunks_partitions_checks || rc=1; }
    [ "$name" = feed_records ] && { feed_records_checks || rc=1; }
    [ "$name" = feed_admin ] && { feed_admin_checks || rc=1; }
    [ "$name" = feed_register_page ] && { feed_register_page_checks || rc=1; }
    [ "$name" = feed_nothing_new ] && { feed_nothing_new_checks || rc=1; }
    [ "$name" = feed_empty_outcome ] && { feed_empty_outcome_checks || rc=1; }
    [ "$name" = feed_latest_run_page ] && { feed_latest_run_page_checks || rc=1; }
    [ "$name" = handbook_period_ranges ] && { handbook_period_ranges_checks || rc=1; }
    [ "$name" = record_briefs ] && { record_briefs_checks || rc=1; }
    [ "$name" = record_brief_format ] && { record_brief_format_checks || rc=1; }
    [ "$name" = ingest_register_batch ] && { ingest_register_batch_checks || rc=1; }
    [ "$name" = factcheck_usage ] && { factcheck_usage_checks || rc=1; }
    [ "$name" = factcheck_open_ended ] && { bash "$TESTS/factcheck_open_ended_concurrency.sh" || rc=1; factcheck_open_ended_checks || rc=1; }
    [ "$name" = factcheck_capture_route ] && { factcheck_capture_route_checks || rc=1; }
    [ "$name" = factcheck_session_record ] && { factcheck_session_record_checks || rc=1; }
    [ "$name" = factcheck_recheck ] && { bash "$TESTS/factcheck_recheck_concurrency.sh" || rc=1; }
    [ "$name" = factcheck_sharing ] && { bash "$TESTS/factcheck_sharing_concurrency.sh" || rc=1; }
    [ "$name" = factcheck_video_remove_refund ] && { bash "$TESTS/factcheck_video_remove_refund_concurrency.sh" || rc=1; }
  else
    rc=1
    echo "  FAIL"
    # The raised assertion first: a fixture's result columns are also named assert_true.
    { grep -E 'ERROR|FAIL:' "$WORK/out.txt" || grep -iE 'error|assert' "$WORK/out.txt"; } | head -6 | sed 's/^/    /'
  fi
  return $rc
}

FIXTURES=("$@")
# Default: every fixture file in supabase/tests, so a new fixture cannot be
# forgotten here; one without a chain() entry fails as "unknown fixture".
if [ ${#FIXTURES[@]} -eq 0 ]; then
  for f in "$TESTS"/*.sql; do
    n="$(basename "$f" .sql)"
    case "$n" in bootstrap_*|credit_paise_seed|credit_paise_atomic) ;; *) FIXTURES+=("$n") ;; esac
  done
  # F456: SQL_SHARD=i/n keeps every n-th fixture of the sorted list, starting at the i-th, so n CI jobs share the
  # fixtures and together run each exactly once; a new fixture lands in a shard without any list to update.
  if [ -n "${SQL_SHARD:-}" ]; then
    shard_i="${SQL_SHARD%/*}" shard_n="${SQL_SHARD#*/}"
    if ! [[ "$shard_i" =~ ^[1-9][0-9]*$ && "$shard_n" =~ ^[1-9][0-9]*$ ]] || [ "$shard_i" -gt "$shard_n" ]; then
      echo "SQL_SHARD must be i/n with 1 <= i <= n, not '$SQL_SHARD'" >&2; exit 2
    fi
    ALL=("${FIXTURES[@]}") FIXTURES=()
    for k in "${!ALL[@]}"; do
      [ $(( k % shard_n + 1 )) -eq "$shard_i" ] && FIXTURES+=("${ALL[$k]}")
    done
    echo "shard $shard_i of $shard_n: ${#FIXTURES[@]} of ${#ALL[@]} fixtures"
  fi
fi

# SQL_LIST_ONLY=1 prints the fixtures this run would take, one per line, and stops (CI checks the shards with it).
if [ "${SQL_LIST_ONLY:-}" = 1 ]; then printf '%s\n' "${FIXTURES[@]}"; exit 0; fi

# F558: /dev/shm as CI gives it (see the header), measured inside each container. At Docker's default 64 MB a
# parallel HNSW build (one ~61 MiB segment at maintenance_work_mem 64MB) passes or fails by chance.
for c in "$PLAIN" "$VECTOR"; do
  shm_kb="$(docker exec "$c" df -Pk /dev/shm 2>/dev/null | awk 'NR == 2 { print $2 }')" || shm_kb=
  if ! [[ "$shm_kb" =~ ^[0-9]+$ ]]; then
    echo "cannot read /dev/shm in container $c: is it running? See this file's header." >&2; exit 2
  elif [ "$shm_kb" -lt $((256 * 1024)) ]; then
    echo "container $c has $((shm_kb / 1024)) MB of /dev/shm; CI gives 256 MB (F558). Recreate it as this file's header shows." >&2; exit 2
  fi
done

fail=0
# Seconds per fixture, its extra checks and vacuity included, so the CI job's
# time limit can be watched (F302).
for f in "${FIXTURES[@]}"; do
  t0=$SECONDS
  run_fixture "$f" || fail=1
  echo "  time $((SECONDS - t0)) s"
done
echo
echo "total $((SECONDS / 60)) min $((SECONDS % 60)) s"
[ $fail -eq 0 ] && echo "all fixtures passed" || echo "one or more fixtures FAILED"
exit $fail
