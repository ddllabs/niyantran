-- F566. Search the existing Budget, Industry, and Transfers collections.
\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions;

create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$
begin
  if v is distinct from true then raise exception 'FAIL: %', label; end if;
  raise notice 'PASS: %', label;
end $$;

insert into documents (source_key,title,desk_tier,desk_feature,ocr_text,content_sha256,chunker_version,indexed_at)
select v.key,v.title,'national',v.feature,v.body,v.key,4,now()
from (values
  ('budget-climate','Rural Infrastructure Allocation','Budget Utilisation & Schemes',
   'The grant covers regional training centres.'),
  ('industry-climate','Industrial Capacity Bulletin','Industry Updates (Ministry Data)',
   'The sector has expanded regional training centres.'),
  ('transfers-climate','Civil Service Posting Order','Bureaucratic Transfers — AGMUT Cadre',
   'The appointee will oversee the regional training centres.')
) v(key,title,feature,body);

insert into document_chunks (document_id,desk_feature,chunk_hash,chunk_index,char_from,char_to,content,chunker_version,embedding)
select id,desk_feature,source_key,0,0,length(ocr_text),ocr_text,4,
       (array[1::real] || array_fill(0::real,array[1535]))::vector
from documents;

set local role authenticated;
do $$
declare
  v record;
  v_scans bigint;
  v_gin regclass := 'public.document_chunks_default_to_tsvector_idx'::regclass;
  v_query text := 'regional training centres';
  v_embedding vector(1536) := (array[1::real] || array_fill(0::real,array[1535]))::vector;
begin
  for v in select * from (values
    ('budget','Budget Utilisation & Schemes','Rural Infrastructure Allocation'),
    ('industry','Industry Updates (Ministry Data)','Industrial Capacity Bulletin'),
    ('transfers','Bureaucratic Transfers — AGMUT Cadre','Civil Service Posting Order')
  ) t(collection,feature,title) loop
    perform pg_temp.ok((select count(*)=1 and min(match_kind)='title' and min(title)=v.title
       and bool_and(source_reference is null)
       from search_indexed_document_collection(v.collection,v.title)),
      v.collection || ' indexed title with no invented source ID');
    v_scans := pg_stat_get_xact_numscans(v_gin);
    perform pg_temp.ok((select count(*)=1 and min(match_kind)='passage' and min(title)=v.title
       and bool_and(file_url is null and chunk_id is not null and excerpt like '%regional training centres%')
       from search_indexed_document_collection(v.collection,v_query)),
      v.collection || ' isolated body phrase with stored text');
    perform pg_temp.ok(pg_stat_get_xact_numscans(v_gin)>v_scans,
      v.collection || ' uses the default partition GIN index');
    perform pg_temp.ok((select count(*)=1 and min(title)=v.title
       from match_documents(v_embedding,24,null,'national',v.feature)),
      v.collection || ' uses existing scoped vector retrieval');
  end loop;
end $$;
rollback;
