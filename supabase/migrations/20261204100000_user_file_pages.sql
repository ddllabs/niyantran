-- F552: a private PDF keeps its pages and Mistral blocks, so its citations open in the library's page viewer.
--
-- Before: a private file's OCR pages were kept only as the worker's checkpoint (user_file_ocr_pages.raw, service_role
-- only, blocks dropped); its chunks crossed pages and kept page_start alone; match_user_files returned no span, so a
-- citation of the reader's own PDF had no page text, no span and no boxes, and opened in PrivateFileReader.
--
-- After:
--   * public.user_file_pages and public.user_file_page_blocks mirror document_pages and document_page_blocks, keyed by
--     the file and its extract_hash; each row carries the owner's user_id, and the composite foreign key to
--     user_files(id, user_id) means a row can only name a file its user owns. A file's rows go with the file.
--   * Only the owner reads them (RLS on and forced, a select policy on user_id = auth.uid()); service_role (the
--     ingest worker) writes them; anon has nothing; authenticated cannot write.
--   * user_file_chunks gains the page columns the library's chunks have: source_kind ('pdf_page' for a chunk that
--     stays on one page), char_from/char_to (offsets in the file's composed text, as document_chunks), extract_hash
--     and block_ids. All are nullable: rows indexed before F552 keep working as 'document' citations.
--   * match_user_files returns those columns (dropped and recreated: a function's result type cannot change in place);
--     its arguments, security (INVOKER, owner and not-trashed filter) and grants are as before.
--
-- DOWN (only to undo a fault this change caused): recreate match_user_files from 20261126150000 with the F412 grants
-- (20261126180000), drop the five user_file_chunks columns, drop the two tables. Deploy the previous ingest-worker
-- first, or it fails to write pages.
--
-- APPLY on NTER: only with the owner's approval (F552 spec), by the route used since F410 (the connector's SQL as
-- postgres, one transaction), with the history row inserted by hand under 20261204100000 (never `supabase db push`).

begin;

create table public.user_file_pages (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null,
  file_id        uuid not null,
  extract_hash   text not null,
  page_number    int  not null check (page_number >= 1),
  text           text not null,
  char_from      int  not null,   -- UTF-16 offsets of text in the file's composed text
  char_to        int  not null,
  header         text,
  footer         text,
  header_in_text boolean not null default false,
  footer_in_text boolean not null default false,
  width_px       int,
  height_px      int,
  dpi            int,
  created_at     timestamptz not null default now(),
  constraint user_file_pages_span check (0 <= char_from and char_from <= char_to),
  constraint user_file_pages_page_key unique (file_id, extract_hash, page_number),
  constraint user_file_pages_file_owner_fk foreign key (file_id, user_id)
    references public.user_files (id, user_id) on delete cascade
);

create table public.user_file_page_blocks (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null,
  file_id      uuid not null,
  extract_hash text not null,
  page_number  int  not null check (page_number >= 1),
  block_index  int  not null,     -- reading order
  type         text not null,
  x0           real,
  y0           real,
  x1           real,
  y1           real,
  char_from    int,               -- page-local, null when not located
  char_to      int,
  content      text,
  constraint user_file_page_blocks_box check (
    (x0 is null and y0 is null and x1 is null and y1 is null)
    or (x0 is not null and y0 is not null and x1 is not null and y1 is not null
        and 0 <= x0 and x0 <= x1 and x1 <= 1 and 0 <= y0 and y0 <= y1 and y1 <= 1)),
  constraint user_file_page_blocks_span check (
    (char_from is null and char_to is null)
    or (char_from is not null and char_to is not null and 0 <= char_from and char_from <= char_to)),
  constraint user_file_page_blocks_block_key unique (file_id, extract_hash, page_number, block_index),
  constraint user_file_page_blocks_file_owner_fk foreign key (file_id, user_id)
    references public.user_files (id, user_id) on delete cascade
);

create index user_file_pages_user_idx on public.user_file_pages (user_id);
create index user_file_page_blocks_user_idx on public.user_file_page_blocks (user_id);

alter table public.user_file_pages       enable row level security;
alter table public.user_file_pages       force row level security;
alter table public.user_file_page_blocks enable row level security;
alter table public.user_file_page_blocks force row level security;

revoke all on table public.user_file_pages, public.user_file_page_blocks from public, anon, authenticated, service_role;
grant select on table public.user_file_pages, public.user_file_page_blocks to authenticated;
grant select, insert, update, delete on table public.user_file_pages, public.user_file_page_blocks to service_role;

create policy user_file_pages_owner_read on public.user_file_pages for select to authenticated
  using (user_id = (select auth.uid()));
create policy user_file_pages_service_all on public.user_file_pages for all to service_role
  using (true) with check (true);
create policy user_file_pages_postgres_all on public.user_file_pages for all to postgres
  using (true) with check (true);
create policy user_file_page_blocks_owner_read on public.user_file_page_blocks for select to authenticated
  using (user_id = (select auth.uid()));
create policy user_file_page_blocks_service_all on public.user_file_page_blocks for all to service_role
  using (true) with check (true);
create policy user_file_page_blocks_postgres_all on public.user_file_page_blocks for all to postgres
  using (true) with check (true);

-- The chunk's page columns. Null on rows indexed before F552.
alter table public.user_file_chunks
  add column source_kind  text,
  add column char_from    int,
  add column char_to      int,
  add column extract_hash text,
  add column block_ids    uuid[],
  add constraint user_file_chunks_source_kind_check check (source_kind is null or source_kind in ('document', 'pdf_page')),
  add constraint user_file_chunks_span_check check (
    (char_from is null and char_to is null)
    or (char_from is not null and char_to is not null and 0 <= char_from and char_from <= char_to));

drop function public.match_user_files(extensions.vector, double precision, integer, uuid[]);

create function public.match_user_files(
  query_embedding extensions.vector,
  match_threshold double precision default 0.2,
  match_count integer default 10,
  filter_file_ids uuid[] default null::uuid[]
)
returns table (
  id uuid, file_id uuid, user_id uuid, chunk_index integer, chunk_hash text, page_start integer, page_end integer,
  content text, text_hash text, similarity double precision,
  source_kind text, page_number integer, char_from integer, char_to integer, extract_hash text, block_ids uuid[]
)
language sql
stable
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
  select
    c.id,
    c.file_id,
    c.user_id,
    c.chunk_index,
    c.chunk_hash,
    c.page_start,
    c.page_end,
    c.content,
    c.text_hash,
    (1 - (c.embedding <=> query_embedding))::float as similarity,
    c.source_kind,
    c.page_start as page_number,
    c.char_from,
    c.char_to,
    c.extract_hash,
    c.block_ids
  from public.user_file_chunks c
  inner join public.user_files f on c.file_id = f.id
  where f.user_id = (select auth.uid())
    and f.deleted_at is null
    and (filter_file_ids is null or f.id = any(filter_file_ids))
    and (1 - (c.embedding <=> query_embedding)) > match_threshold
  order by c.embedding <=> query_embedding
  limit match_count;
$function$;

revoke all on function public.match_user_files(extensions.vector, double precision, integer, uuid[]) from public, anon;
grant execute on function public.match_user_files(extensions.vector, double precision, integer, uuid[])
  to authenticated, service_role;

-- Self-check: the migration raises, and so undoes everything, unless the end state is as stated.
do $check$
declare
  t text;
begin
  foreach t in array array['public.user_file_pages', 'public.user_file_page_blocks'] loop
    if not (select relrowsecurity and relforcerowsecurity from pg_class where oid = t::regclass) then
      raise exception 'F552 self-check: row level security must be on and forced for %', t;
    end if;
    if has_table_privilege('anon', t, 'select')
       or has_table_privilege('authenticated', t, 'insert')
       or has_table_privilege('authenticated', t, 'update')
       or has_table_privilege('authenticated', t, 'delete')
       or not has_table_privilege('authenticated', t, 'select')
       or not has_table_privilege('service_role', t, 'insert') then
      raise exception 'F552 self-check: % must be read by its owner and written by service_role only', t;
    end if;
  end loop;
  if has_function_privilege('anon', 'public.match_user_files(extensions.vector,double precision,integer,uuid[])', 'execute')
     or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where p.oid = 'public.match_user_files(extensions.vector,double precision,integer,uuid[])'::regprocedure
                   and a.grantee = 0)
     or not has_function_privilege('authenticated', 'public.match_user_files(extensions.vector,double precision,integer,uuid[])', 'execute')
     or not has_function_privilege('service_role', 'public.match_user_files(extensions.vector,double precision,integer,uuid[])', 'execute') then
    raise exception 'F552 self-check: match_user_files must be executable by authenticated and service_role only';
  end if;
  if (select prosecdef from pg_proc where oid = 'public.match_user_files(extensions.vector,double precision,integer,uuid[])'::regprocedure) then
    raise exception 'F552 self-check: match_user_files must stay SECURITY INVOKER';
  end if;
end
$check$;

commit;
