-- F566. Extend indexed document search to Budget, Industry, and Transfers.
create or replace function retrieval_internal.document_collection_scope(p_collection text)
returns table (tier text, feature text)
language sql immutable
set search_path = pg_catalog, pg_temp
as $$
  select s.tier, s.feature
  from (values ('questions', 'national', 'Parliamentary Question Database'),
               ('law', 'law', 'NCLT / NCLAT (Insolvency)'),
               ('regulatory', 'national', 'Regulatory Body Watch (RBI SEBI TRAI CCI)'),
               ('mp-profiles', 'national', 'MP Profiles & Performance (MPLAD attendance debates)'),
               ('cabinet', 'national', 'Cabinet Decisions'),
               ('budget', 'national', 'Budget Utilisation & Schemes'),
               ('industry', 'national', 'Industry Updates (Ministry Data)'),
               ('transfers', 'national', 'Bureaucratic Transfers — AGMUT Cadre')) s(key, tier, feature)
  where s.key = p_collection
$$;
revoke all on function retrieval_internal.document_collection_scope(text) from public, anon, authenticated, service_role;
grant execute on function retrieval_internal.document_collection_scope(text) to authenticated;
