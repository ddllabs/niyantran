-- F569. List metadata under the same scopes and row policies as Documents search.
create function public.browse_indexed_documents(
  p_collection text,
  p_after_title text default null,
  p_after_id uuid default null
)
returns table (
  document_id uuid,
  title text,
  file_url text,
  document_role text,
  has_text boolean
)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $$
  with scope as (
    select s.tier, s.feature from retrieval_internal.document_collection_scope(p_collection) s
    union all
    select 'national', 'Bill Passage Probability Index' where p_collection = 'bills'
  ),
  page as materialized (
    select d.id, d.title, d.file_url, d.metadata, d.ocr_text
    from scope s
    join public.documents d on d.desk_tier = s.tier and d.desk_feature = s.feature
    where d.indexed_at is not null
      and ((p_after_title is null and p_after_id is null)
        or (p_after_title is not null and p_after_id is not null
          and (lower(d.title), d.id) > (lower(p_after_title), p_after_id)))
    order by lower(d.title), d.id
    limit 11
  )
  select p.id, p.title, p.file_url,
    coalesce(p.metadata->>'document_role', p.metadata#>>'{citation,document_role}'),
    coalesce(p.ocr_text ~ '[^[:space:]]', false)
  from page p
  order by lower(p.title), p.id
$$;

revoke all on function public.browse_indexed_documents(text,text,uuid) from public, anon, authenticated, service_role;
grant execute on function public.browse_indexed_documents(text,text,uuid) to authenticated;
