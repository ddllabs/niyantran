-- F429: signed-in users read, but do not write, the file-manager job and chunk tables. Disposable fixture.
-- run.sh's chain: file_manager_credit_fixes' chain (F411 schema, F412 grants, the credit stand-ins, F413), then
-- 20261128180000_file_manager_write_grants, all migrations as a non-superuser.
-- Spec: docs/specs/2026-11-28-file-manager-write-grants.md.
-- Without the migration a signed-in user inserts a queued job for their own file (which user_file_claim would hand to
-- the worker, outside the billing flag and with no hold), rewrites a job, writes a chunk and truncates the file table,
-- and the first check below fails.
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAIL %', label; end if; raise notice 'PASS %', label; end$$;

insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');
insert into public.user_files (id, user_id, name, storage_path, mime_type, size_bytes, upload_status) values
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-00000000000a', 'a.pdf',
   '00000000-0000-0000-0000-00000000000a/f1/a.pdf', 'application/pdf', 100, 'uploaded'),
  ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-00000000000b', 'b.pdf',
   '00000000-0000-0000-0000-00000000000b/f2/b.pdf', 'application/pdf', 100, 'uploaded');
-- One job for A's file, written the way the definer functions write it.
insert into public.user_file_jobs (file_id, user_id, status)
  values ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-00000000000a', 'failed');

select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-0000-0000-00000000000a"}', true);
set local role authenticated;

-- 1. Writes to the job table are refused.
do $$ begin
  insert into public.user_file_jobs (file_id, user_id, status)
    values ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-00000000000a', 'queued');
  raise exception 'FAIL 1a A inserted a queued job for its own file (the worker would index it unbilled)';
exception when insufficient_privilege then raise notice 'PASS 1a A cannot insert a job'; end $$;
do $$ begin
  update public.user_file_jobs set status = 'queued', attempt_count = 0;
  raise exception 'FAIL 1b A rewrote its own job';
exception when insufficient_privilege then raise notice 'PASS 1b A cannot update a job'; end $$;
do $$ begin
  delete from public.user_file_jobs;
  raise exception 'FAIL 1c A deleted its own job';
exception when insufficient_privilege then raise notice 'PASS 1c A cannot delete a job'; end $$;
do $$ begin
  perform nextval('public.user_file_jobs_id_seq');
  raise exception 'FAIL 1d A advanced the job sequence';
exception when insufficient_privilege then raise notice 'PASS 1d A cannot use the job sequence'; end $$;

-- 2. Writes to the chunk table are refused.
do $$ begin
  insert into public.user_file_chunks (user_id, file_id, chunk_index, chunk_hash, page_start, page_end, content,
                                       text_hash, embedding)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000f1', 0, repeat('a', 64), 1, 1,
            'x', repeat('b', 64), array_fill(0, array[1536])::extensions.vector);
  raise exception 'FAIL 2a A wrote a chunk of its own';
exception when insufficient_privilege then raise notice 'PASS 2a A cannot insert a chunk'; end $$;
do $$ begin
  delete from public.user_file_chunks;
  raise exception 'FAIL 2b A deleted chunks';
exception when insufficient_privilege then raise notice 'PASS 2b A cannot delete chunks'; end $$;

-- 3. TRUNCATE, which ignores row-level security, is refused on all four tables.
do $$ declare t text; begin
  foreach t in array array['user_files', 'user_folders', 'user_file_jobs', 'user_file_chunks'] loop
    begin
      execute format('truncate public.%I cascade', t);
      raise exception 'FAIL 3 A truncated % (every user''s rows)', t;
    exception when insufficient_privilege then raise notice 'PASS 3 A cannot truncate %', t; end;
  end loop;
end $$;

-- 4. What the website does still works: reading its own jobs, and writing and deleting its own file rows. Deleting a
-- file removes its job through the cascade.
select pg_temp.ok((select count(*) = 1 from public.user_file_jobs), '4a A still reads its own job (and not B''s)');
select pg_temp.ok((select count(*) = 0 from public.user_file_chunks), '4b A still reads the chunk table');
update public.user_files set name = 'renamed.pdf' where id = '00000000-0000-0000-0000-0000000000f1';
select pg_temp.ok((select name = 'renamed.pdf' from public.user_files where id = '00000000-0000-0000-0000-0000000000f1'),
  '4c A still renames its own file');
insert into public.user_folders (user_id, name, path) values ('00000000-0000-0000-0000-00000000000a', 'Docs', '/Docs');
select pg_temp.ok((select count(*) = 1 from public.user_folders), '4d A still creates a folder');
delete from public.user_files where id = '00000000-0000-0000-0000-0000000000f1';
reset role;
select pg_temp.ok((select count(*) = 0 from public.user_file_jobs where file_id = '00000000-0000-0000-0000-0000000000f1'),
  '4e deleting A''s file still removes its job (the cascade runs as the table owner)');
select pg_temp.ok((select count(*) = 1 from public.user_files where id = '00000000-0000-0000-0000-0000000000f2'),
  '4f B''s file is untouched');

-- 5. The worker's role is unchanged.
set local role service_role;
insert into public.user_file_jobs (file_id, user_id, status)
  values ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-00000000000b', 'queued');
insert into public.user_file_chunks (user_id, file_id, chunk_index, chunk_hash, page_start, page_end, content,
                                     text_hash, embedding)
  values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000f2', 0, repeat('c', 64), 1, 1,
          'y', repeat('d', 64), array_fill(0, array[1536])::extensions.vector);
reset role;
select pg_temp.ok((select count(*) = 1 from public.user_file_jobs) and (select count(*) = 1 from public.user_file_chunks),
  '5 service_role still writes jobs and chunks');
rollback;
