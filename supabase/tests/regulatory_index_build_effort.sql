-- F568: the Regulatory partition's HNSW index is built with ef_construction 200; nothing else about it changes.
-- Disposable fixture. Chain: document_chunks_partitions' chain, then 20261228130000, as a non-superuser.
-- Without the migration the first assertion fails (the vacuity check). How many pages each setting leaves unreachable
-- depends on chance and on the real vectors, so it is measured in the spec, not here.
\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions;
create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAIL %',label; end if; raise notice 'PASS %',label; end$$;

create function pg_temp.idx() returns table (name text, opts text[], def text, valid boolean, parent text) language sql as $$
  select c.relname::text, c.reloptions, regexp_replace(regexp_replace(pg_get_indexdef(c.oid), '^.* USING ', ''), ' WITH .*$', ''),
         i.indisvalid and i.indisready, h.inhparent::regclass::text
  from pg_class c join pg_index i on i.indexrelid = c.oid join pg_am a on a.oid = c.relam
  join pg_inherits h on h.inhrelid = c.oid
  where a.amname = 'hnsw' and h.inhparent = 'public.document_chunks_embedding_halfvec_hnsw'::regclass $$;

select pg_temp.ok((select opts = array['ef_construction=200'] from pg_temp.idx() where name = 'document_chunks_regulatory_embedding_halfvec_hnsw'),
  'the Regulatory index is built with ef_construction 200, m left at its default');
select pg_temp.ok((select count(*) = 3 and bool_and(opts is null) from pg_temp.idx() where name <> 'document_chunks_regulatory_embedding_halfvec_hnsw'),
  'the other partitions'' indexes are unchanged');
select pg_temp.ok((select count(*) = 4 and count(distinct def) = 1 and bool_and(valid) from pg_temp.idx()),
  'all four indexes are valid, attached to the parent and share one definition');

-- The rebuild the migration's header calls for keeps the option and the attachment (plain REINDEX: this is a transaction).
reindex index public.document_chunks_regulatory_embedding_halfvec_hnsw;
select pg_temp.ok((select opts = array['ef_construction=200'] and valid from pg_temp.idx() where name = 'document_chunks_regulatory_embedding_halfvec_hnsw'),
  'a rebuild keeps the setting and the attachment');
rollback;
