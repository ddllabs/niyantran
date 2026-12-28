# Keep near-identical Regulatory pages findable in the vector index (F568)

> **Status: Living.** Written 2026-12-28. **Applied on NTER 2026-12-28** on the developer's yes; both rebuilds
> are done and every check passed ([results](#result-on-nter)). Related: F369 (the RBI web-page load this unblocks), F284 (the same kind of miss on NCLT).

## State before the change

- The F369 load stopped on 2026-12-28 at offset 5840: batch `36bac56e` had 3 index misses and acceptance allows 1
  (`MAX_INDEX_MISSES`, `scripts/bulk-runner/acceptance.ts`). 5,834 of the 7,728 pages are loaded.
- An index miss: exact search ranks a page first for its own vector, but the HNSW index does not return it in the
  first 10. On NTER, at the live `hnsw.ef_search` (400), 122 of 600 sampled one-passage RBI pages missed, against
  2 of 1,000 older documents. At 700 it was 77, at 1000 it was 27.
- `document_chunks_regulatory_embedding_halfvec_hnsw` has pgvector's default build settings (`m` 16,
  `ef_construction` 64), 232,017 vectors, 887 MB, and has only ever had rows added.

## Problem

The RBI pages form dense clusters of near-identical short documents. With `ef_construction` 64 the graph leaves some
of them without a usable path in. A person searching for such a page may not be shown it. A larger `ef_search` hides
only part of this, for every search, at a cost in time. Loosening the acceptance limit would hide it completely.

## Measured

On a local copy of all 232,017 Regulatory vectors (pgvector 0.8.7; NTER has 0.8.2), at `ef_search` 400. "Short" is
2,394 one-passage RBI pages searched by their own vector. "Questions" is the 141-question set against exact search.
"Growing" loads three quarters of the pages with today's settings, rebuilds with the settings shown, then adds the
last quarter, 16 documents at a time, as the loader does.

| `m` / `ef_construction` | How built | Runs | Short pages missed, per run | Questions: share of the exact first 10, per run |
|---|---|---|---|---|
| 16 / 64 (today) | never rebuilt | 3 | 7, 9, 11 | 0.991, 0.999, 0.994 |
| 16 / 64 | growing | 1 | 58 | 0.990 |
| 16 / 64 | rebuilt after the last page | 2 | 4, 2 | 0.990, 0.995 |
| **16 / 200** | growing | 6 | 0, 0, 0, 0, 1, 0 | 1, 1, **0.986**, 1, 1, 1 |
| **16 / 200** | rebuilt after the last page | 5 | 0, 0, 0, 0, 0 | 1, 1, 1, 1, 1 |
| 32 / 400 | growing | 3 | 0, 0, 0 | 1, 1, 1 |
| 32 / 400 | rebuilt after the last page | 2 | 0, 0 | 1, 1 |

- **Chance matters.** The same settings give different graphs, so one good run proves little.
- In the 0.986 run at least one question had none of its exact first 40 at `ef_search` 400; at 1000 nothing was lost.
  That run kept no per-question detail, so the question is not known.
- The live index scored 0.990 on the same questions on 2026-12-28 (4 of 141 short of a full first 10; the worst kept
  60% of its first 40).
- The local fault is milder than the live one (at most 2.4% of short pages at full size, about 20% on NTER). The cause
  of that difference is not known, so the result has to be checked on NTER after the rebuild.
- At half size the index was 530 MB with every setting, and a search took 3.9 ms (16/64), 4.0 ms (16/200) and 5.5 ms
  (32/400). In the full-size growing runs adding a document took 120–212 ms with 16/200 and 365–502 ms with 32/400.

## Decision

`ef_construction` 200 with `m` unchanged, **rebuilt twice**: now, so that the load can go on, and again after the last
page, because a graph built with every page present was exact in all 5 runs.

32/400 had no miss in 5 runs. It is not the first choice because it slows writes two to three times and the gap to
16/200 with a final rebuild was not measurable. It is the fallback if the checks below fail.

Not changed: `ef_search`, the acceptance limit, the Bills, NCLT and default partitions, any row.

## How it was applied

1. With the loader stopped, run `supabase/migrations/20261228130000_regulatory_index_build_effort.sql` by `psql`: first
   in a transaction that is rolled back, then for real.
2. In a session of its own, outside a transaction, with `maintenance_work_mem` 1 GB and no statement timeout:
   `reindex index concurrently public.document_chunks_regulatory_embedding_halfvec_hnsw;`. Searches keep using the old
   index until the new one is ready. It needs about 0.9 GB of disk for a while; NTER has 40 GB and uses about 20.
   A rehearsal on a 20,000-row partition kept the setting and the attachment, and 60 searches made alongside it
   returned full results. On NTER each rebuild took about 4 minutes.
3. Check, read-only. Go on only if all hold:
   - the index is valid, attached and has `ef_construction=200`; no index ending in `_ccnew` or `_ccold` is left;
   - at most 6 of the 600 sampled short pages miss (122 before), and at most 2 of the 1,000 older documents;
   - the 141 questions average at least 0.990 of the exact first 10, and none keeps under half of its first 40.
4. Accept batch `36bac56e`, load the remaining pages, rebuild again and repeat step 3 and the F369 search test.

**If it fails or is interrupted:** the old index is still in use. Drop the invalid `_ccnew` index and stop.
**Undo:** `alter index … reset (ef_construction);`, then the same rebuild. That brings the misses back.

## Result on NTER

All 2026-12-28, IST. The migration went in at about 20:05 after a rolled-back dry run. Rebuild 1 ran 20:07 to 20:11,
rebuild 2 23:14 to 23:19, after the last page of the main load. Both left the index valid, attached and with
`ef_construction=200` (887 MB, then 935 MB).

| Check | Limit | Before | After rebuild 1 | After rebuild 2 |
|---|---|---|---|---|
| Sampled short RBI pages missed | 6 of 600 | 122 | 0 | 0 |
| Older documents missed | 2 of 1,000 | 2 | 1 | 1 |
| 141 questions: share of the exact first 10 | at least 0.990 | 0.990 | 1.000 | 1.000 |
| Lowest share of the exact first 40 on one question | at least 0.5 | 0.60 | not under 0.5 | 0.95 |

- A third sample, 730 one-passage pages loaded after rebuild 1, missed none after rebuild 2.
- The stopped batch `36bac56e` was accepted at the unchanged limit. The next 37 batches (1,809 documents) had
  1 index miss between them.
- Searches during rebuild 2 stayed under 4 s: Regulatory under 10 ms, single Bills and NCLT searches up to 2.2 s and
  3.4 s. Slow Bills and NCLT searches were also seen just before it started, up to 4.0 s.
- 60 more documents were added after rebuild 2 in two accepted batches. The index was not rebuilt again for them.

## Verification

- `supabase/tests/regulatory_index_build_effort.sql`: the setting is on the Regulatory index only, all four indexes are
  valid and attached, and a rebuild keeps both. It fails without the migration.
- Recall is not asserted in a fixture: it depends on chance and on the real vectors.

## Not in scope

NCLT and Bills (F284). The same change may suit them, but it needs its own measurement.
