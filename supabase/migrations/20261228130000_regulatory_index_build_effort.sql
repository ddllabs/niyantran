-- F568: build the Regulatory vector index with more effort.
-- Spec: docs/specs/2026-12-28-regulatory-index-recall.md.
--
-- The RBI web pages (F369) hold dense clusters of near-identical one-passage documents. At pgvector's default
-- ef_construction (64) the HNSW graph leaves some of them unreachable: a page's own vector no longer finds it.
-- At 200 a graph built with every page present kept them all reachable in 5 local runs of 5. Growing it afterwards
-- was nearly as good, so the rebuild below is repeated after the load's last page. m stays at its default (16), so
-- the index does not grow.
--
-- This statement changes only how entries are linked from now on. The existing graph needs one rebuild, which
-- cannot run inside a migration's transaction and is run on its own right after it:
--   reindex index concurrently public.document_chunks_regulatory_embedding_halfvec_hnsw;
-- Searches and writes continue while it runs. A database built from the migrations is empty here and needs none.
--
-- Down (manual), then the same rebuild:
--   alter index public.document_chunks_regulatory_embedding_halfvec_hnsw reset (ef_construction);

set local lock_timeout = '5s';

alter index public.document_chunks_regulatory_embedding_halfvec_hnsw set (ef_construction = 200);
