-- F552: a private PDF's pages, Mistral blocks and chunk spans, read by the file's owner only.
-- Disposable fixture.
-- run.sh's chain: file_manager_upload_sweep's chain (the whole file-manager chain), then 20261204100000_user_file_pages,
-- all migrations as a non-superuser. Spec: docs/specs/2026-12-03-private-file-citations.md.
-- Without the migration: public.user_file_pages does not exist (check 1 fails first).
\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAIL %', label; end if; raise notice 'PASS %', label; end$$;

insert into auth.users (id) values ('00000000-0000-0000-0000-0000000005a1'), ('00000000-0000-0000-0000-0000000005b2');
insert into public.user_files (id, user_id, name, storage_path, mime_type, size_bytes, upload_status) values
  ('aaaaaaaa-0000-0000-0000-000000000552', '00000000-0000-0000-0000-0000000005a1', 'a.pdf',
   '00000000-0000-0000-0000-0000000005a1/f/a.pdf', 'application/pdf', 5000, 'uploaded'),
  ('bbbbbbbb-0000-0000-0000-000000000552', '00000000-0000-0000-0000-0000000005b2', 'b.pdf',
   '00000000-0000-0000-0000-0000000005b2/f/b.pdf', 'application/pdf', 5000, 'uploaded');

-- 1. The worker (service_role) writes each owner's pages, blocks and page-bounded chunks.
set local role service_role;
insert into public.user_file_pages (user_id, file_id, extract_hash, page_number, text, char_from, char_to, width_px, height_px) values
  ('00000000-0000-0000-0000-0000000005a1', 'aaaaaaaa-0000-0000-0000-000000000552', repeat('a', 64), 1, 'Page one of A.', 0, 14, 1654, 2339),
  ('00000000-0000-0000-0000-0000000005a1', 'aaaaaaaa-0000-0000-0000-000000000552', repeat('a', 64), 2, 'Page two of A.', 16, 30, 1654, 2339),
  ('00000000-0000-0000-0000-0000000005b2', 'bbbbbbbb-0000-0000-0000-000000000552', repeat('b', 64), 1, 'Page one of B.', 0, 14, 1654, 2339);
insert into public.user_file_page_blocks (id, user_id, file_id, extract_hash, page_number, block_index, type, x0, y0, x1, y1, char_from, char_to, content) values
  ('a0000000-0000-0000-0000-000000000552', '00000000-0000-0000-0000-0000000005a1', 'aaaaaaaa-0000-0000-0000-000000000552', repeat('a', 64), 2, 0, 'text', 0.1, 0.1, 0.9, 0.2, 0, 14, 'Page two of A.'),
  ('b0000000-0000-0000-0000-000000000552', '00000000-0000-0000-0000-0000000005b2', 'bbbbbbbb-0000-0000-0000-000000000552', repeat('b', 64), 1, 0, 'text', 0.1, 0.1, 0.9, 0.2, 0, 14, 'Page one of B.');
insert into public.user_file_chunks (user_id, file_id, chunk_index, chunk_hash, page_start, page_end, content, text_hash, embedding,
                                     source_kind, char_from, char_to, extract_hash, block_ids) values
  ('00000000-0000-0000-0000-0000000005a1', 'aaaaaaaa-0000-0000-0000-000000000552', 0, repeat('1', 64), 2, 2, 'Page two of A.', repeat('2', 64),
   array_fill(0.01::real, array[1536])::extensions.vector, 'pdf_page', 16, 30, repeat('a', 64), array['a0000000-0000-0000-0000-000000000552']::uuid[]),
  ('00000000-0000-0000-0000-0000000005b2', 'bbbbbbbb-0000-0000-0000-000000000552', 0, repeat('3', 64), 1, 1, 'Page one of B.', repeat('4', 64),
   array_fill(0.01::real, array[1536])::extensions.vector, 'pdf_page', 0, 14, repeat('b', 64), array['b0000000-0000-0000-0000-000000000552']::uuid[]);
-- A chunk indexed before F552: no page columns.
insert into public.user_file_chunks (user_id, file_id, chunk_index, chunk_hash, page_start, page_end, content, text_hash, embedding) values
  ('00000000-0000-0000-0000-0000000005a1', 'aaaaaaaa-0000-0000-0000-000000000552', 1, repeat('5', 64), 1, 1, 'Old chunk of A.', repeat('6', 64),
   array_fill(0.01::real, array[1536])::extensions.vector);
select pg_temp.ok((select count(*) = 3 from public.user_file_pages) and (select count(*) = 2 from public.user_file_page_blocks),
  '1 the worker writes pages and blocks');
reset role;

-- 2. The owner reads their own pages and blocks, and nobody else's.
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-0000-0000-0000000005a1"}', true);
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000005a1', true);
set local role authenticated;
select pg_temp.ok((select array_agg(page_number order by page_number) = array[1, 2] from public.user_file_pages),
  '2a the owner reads their two pages and not B''s');
select pg_temp.ok((select array_agg(id) = array['a0000000-0000-0000-0000-000000000552'::uuid] from public.user_file_page_blocks),
  '2b the owner reads their block and not B''s');
select pg_temp.ok((select count(*) = 0 from public.user_file_pages where file_id = 'bbbbbbbb-0000-0000-0000-000000000552'),
  '2c naming B''s file returns nothing');

-- 3. match_user_files returns the span, page, hash and blocks of a page chunk, and nulls for an old chunk.
select pg_temp.ok((
  select source_kind = 'pdf_page' and page_number = 2 and page_start = 2 and char_from = 16 and char_to = 30
         and extract_hash = repeat('a', 64) and block_ids = array['a0000000-0000-0000-0000-000000000552']::uuid[]
    from public.match_user_files(array_fill(0.01::real, array[1536])::extensions.vector, 0.1, 10)
   where chunk_index = 0), '3a a page chunk comes back with its span, page, extract_hash and block_ids');
select pg_temp.ok((
  select source_kind is null and page_number = 1 and char_from is null and block_ids is null
    from public.match_user_files(array_fill(0.01::real, array[1536])::extensions.vector, 0.1, 10)
   where chunk_index = 1), '3b an old chunk still comes back, with no page columns');
select pg_temp.ok((select count(*) = 2 and bool_and(user_id = '00000000-0000-0000-0000-0000000005a1')
                     from public.match_user_files(array_fill(0.01::real, array[1536])::extensions.vector, 0.1, 10)),
  '3c the owner matches only their own chunks');

-- 4. The owner cannot write pages or blocks.
do $$ begin
  insert into public.user_file_pages (user_id, file_id, extract_hash, page_number, text, char_from, char_to)
  values ('00000000-0000-0000-0000-0000000005a1', 'aaaaaaaa-0000-0000-0000-000000000552', repeat('a', 64), 3, 'x', 0, 1);
  raise exception 'FAIL 4a the owner wrote a page';
exception when insufficient_privilege then raise notice 'PASS 4a the owner cannot write a page';
end $$;
do $$ begin
  update public.user_file_page_blocks set content = 'changed';
  raise exception 'FAIL 4b the owner changed a block';
exception when insufficient_privilege then raise notice 'PASS 4b the owner cannot change a block';
end $$;
do $$ begin
  delete from public.user_file_pages;
  raise exception 'FAIL 4c the owner deleted a page';
exception when insufficient_privilege then raise notice 'PASS 4c the owner cannot delete a page';
end $$;
reset role;

-- 5. Anon has nothing.
select pg_temp.ok(not has_table_privilege('anon', 'public.user_file_pages', 'select')
                  and not has_table_privilege('anon', 'public.user_file_page_blocks', 'select')
                  and not has_function_privilege('anon', 'public.match_user_files(extensions.vector,double precision,integer,uuid[])', 'execute'),
  '5 anon cannot read pages or blocks or match files');

-- 6. A row cannot name another user's file, a box outside the page or a bad kind.
set local role service_role;
do $$ begin
  insert into public.user_file_pages (user_id, file_id, extract_hash, page_number, text, char_from, char_to)
  values ('00000000-0000-0000-0000-0000000005b2', 'aaaaaaaa-0000-0000-0000-000000000552', repeat('a', 64), 3, 'x', 0, 1);
  raise exception 'FAIL 6a a page was stored under a user who does not own the file';
exception when foreign_key_violation then raise notice 'PASS 6a a page must belong to the file''s owner';
end $$;
do $$ begin
  insert into public.user_file_page_blocks (user_id, file_id, extract_hash, page_number, block_index, type, x0, y0, x1, y1)
  values ('00000000-0000-0000-0000-0000000005a1', 'aaaaaaaa-0000-0000-0000-000000000552', repeat('a', 64), 1, 0, 'text', 0.1, 0.1, 1.5, 0.2);
  raise exception 'FAIL 6b a box outside the page was stored';
exception when check_violation then raise notice 'PASS 6b a box outside the page is refused';
end $$;
do $$ begin
  update public.user_file_chunks set source_kind = 'web' where chunk_index = 0;
  raise exception 'FAIL 6c a chunk kind other than document or pdf_page was stored';
exception when check_violation then raise notice 'PASS 6c a chunk kind is document or pdf_page';
end $$;
do $$ begin
  update public.user_file_chunks set char_from = 40 where chunk_index = 0;
  raise exception 'FAIL 6d a reversed chunk span was stored';
exception when check_violation then raise notice 'PASS 6d a chunk span runs forwards';
end $$;
reset role;

-- 7. A file's pages and blocks go with the file.
delete from public.user_files where id = 'aaaaaaaa-0000-0000-0000-000000000552';
select pg_temp.ok((select count(*) = 1 from public.user_file_pages) and (select count(*) = 1 from public.user_file_page_blocks),
  '7 deleting a file deletes its pages and blocks and leaves the other file''s');
rollback;
