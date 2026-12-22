import { assertEquals } from 'jsr:@std/assert@1';
import { HttpError } from '../_shared/http.ts';
import { EMBED_DIMS, EMBED_MODEL } from '../_shared/embed.ts';
import { sha256Hex } from '../_shared/textNormalise.ts';
import { BILL_FEATURE, type BillSearchDeps, handleBillSearch } from './handler.ts';

const q = 'how long may a hospital keep information about patients';
const vector = Array.from({ length: EMBED_DIMS }, (_, i) => i === 0 ? 1 : 0);
const body = 'Health facilities shall retain clinical records only for the required period.';
const hit = {
  id: 'chunk-one',
  document_id: 'bill-one',
  title: 'Digital Health Records Bill',
  content: body,
  similarity: 0.83,
  desk_tier: 'national',
  desk_feature: 'Bill Passage Probability Index',
  document_role: 'as_introduced',
  char_from: 14,
  char_to: 14 + body.length,
};

function request(query: unknown = q, method = 'POST') {
  return new Request('https://edge.test/functions/v1/bill-search', {
    method,
    headers: { origin: 'https://example.test', 'content-type': 'application/json' },
    ...(method === 'POST' ? { body: JSON.stringify({ query, desk_feature: 'Law', documentIds: ['private'] }) } : {}),
  });
}

function harness(overrides: Partial<BillSearchDeps> = {}) {
  const calls: unknown[] = [];
  const deps: BillSearchDeps = {
    origins: ['https://example.test'],
    authenticate: () => Promise.resolve({ userId: 'user-one', token: 'test-token' }),
    admit: (id) => {
      calls.push(['admit', id]);
      return Promise.resolve(true);
    },
    embed: (query) => {
      calls.push(['embed', query]);
      return Promise.resolve({ model: EMBED_MODEL, vector });
    },
    match: (token, args) => {
      calls.push(['match', token, args]);
      return Promise.resolve({
        data: [
          hit,
          { ...hit, id: 'duplicate-chunk' },
          { ...hit, id: 'other-chunk', document_id: 'other-doc', desk_feature: 'Law' },
          { ...hit, id: 'other-tier', document_id: 'other-tier-doc', desk_tier: 'law' },
        ],
        error: null,
      });
    },
    ...overrides,
  };
  return { deps, calls };
}

Deno.test('one submitted query uses the RAG vector RPC with fixed National Bills scope', async () => {
  const { deps, calls } = harness();
  const response = await handleBillSearch(request(), deps);
  const payload = await response.json();
  assertEquals(response.status, 200);
  assertEquals(response.headers.get('access-control-allow-origin'), 'https://example.test');
  assertEquals(calls, [
    ['admit', 'user-one'],
    ['embed', q],
    ['match', 'test-token', {
      query_embedding: vector,
      match_count: 24,
      p_document_ids: null,
      p_desk_tier: 'national',
      p_desk_feature: BILL_FEATURE,
    }],
  ]);
  assertEquals(payload.length, 1);
  assertEquals(payload[0], {
    document_id: 'bill-one',
    title: 'Digital Health Records Bill',
    document_role: 'as_introduced',
    match_kind: 'semantic',
    excerpt: body,
    chunk_id: 'chunk-one',
    char_from: 14,
    char_to: 14 + body.length,
    text_hash: await sha256Hex(body),
  });
});

Deno.test('preflight, invalid query, denied caller, and rate limit spend no embeddings', async () => {
  const { deps, calls } = harness();
  assertEquals((await handleBillSearch(request(q, 'OPTIONS'), deps)).status, 204);
  assertEquals((await handleBillSearch(request('', 'GET'), deps)).status, 405);
  for (const query of [' ', 'x'.repeat(161), 3]) {
    assertEquals((await handleBillSearch(request(query), deps)).status, 400);
  }
  assertEquals(
    (await handleBillSearch(request(), {
      ...deps,
      authenticate: () => Promise.reject(new HttpError(401, 'missing user')),
    })).status,
    401,
  );
  assertEquals(
    (await handleBillSearch(request(), {
      ...deps,
      admit: () => Promise.resolve(false),
    })).status,
    429,
  );
  assertEquals(calls, []);
});

Deno.test('invalid embedding model or failed backend returns a generic error without retrieval', async () => {
  const failing = harness({ embed: () => Promise.resolve({ model: 'incompatible-model', vector }) });
  const response = await handleBillSearch(request(), failing.deps);
  assertEquals(response.status, 503);
  assertEquals(await response.json(), { error: 'Related passages are temporarily unavailable.' });
  assertEquals(failing.calls, [['admit', 'user-one']]);
  const offline = harness({ admit: () => Promise.reject(new Error('rate service unavailable')) });
  assertEquals((await handleBillSearch(request(), offline.deps)).status, 503);
  assertEquals(offline.calls, []);
});
Deno.test('a cancelled search does not start the vector read even if the embedding has already finished', async () => {
  const controller = new AbortController();
  const { deps, calls } = harness({
    embed: () => {
      controller.abort();
      return Promise.resolve({ model: EMBED_MODEL, vector });
    },
  });
  const response = await handleBillSearch(new Request(request(), { signal: controller.signal }), deps);
  assertEquals(response.status, 503);
  assertEquals(calls, [['admit', 'user-one']]);
});

Deno.test('Parliamentary Questions use their own feature and discard a bill returned from the client', async () => {
  const qa = {
    ...hit,
    id: 'answer-chunk',
    document_id: 'answer',
    title: 'Lok Sabha Question No. 6302',
    desk_feature: 'Parliamentary Question Database',
  };
  const seen: unknown[] = [];
  const { deps } = harness({
    match: (_token, args) => {
      seen.push(args.p_desk_tier, args.p_desk_feature);
      return Promise.resolve({ data: [hit, qa], error: null });
    },
  });
  const response = await handleBillSearch(
    new Request(request(), {
      body: JSON.stringify({ query: q, collection: 'questions', desk_feature: BILL_FEATURE }),
    }),
    deps,
  );
  assertEquals(response.status, 200);
  assertEquals(seen, ['national', 'Parliamentary Question Database']);
  const payload = await response.json();
  assertEquals(payload.collection, 'questions');
  assertEquals(payload.rows.map((row: { document_id: string }) => row.document_id), ['answer']);
});

Deno.test('unsupported collections do not reach admission or an embedding', async () => {
  const { deps, calls } = harness();
  const response = await handleBillSearch(
    new Request(request(), {
      body: JSON.stringify({ query: q, collection: '__proto__' }),
    }),
    deps,
  );
  assertEquals(response.status, 400);
  assertEquals(calls, []);
});

Deno.test('Law uses the existing NCLT hybrid setting and a vector fallback in the same published collection', async () => {
  const rpcCalls: unknown[] = [];
  const { deps, calls } = harness({
    lawHybrid: () => Promise.resolve({ enabled: true, hybridMs: 500, fallbackMs: 1000 }),
    match: (_token, args, _signal, fn) => {
      rpcCalls.push([fn, args.p_desk_tier, args.p_desk_feature]);
      return Promise.resolve(
        fn === 'match_documents_hybrid' ? { data: null, error: { message: 'test hybrid failure' } } : {
          data: [
            hit,
            {
              ...hit,
              id: 'order',
              document_id: 'visible-order',
              title: 'Coastal Airways',
              desk_tier: 'law',
              desk_feature: 'NCLT / NCLAT (Insolvency)',
            },
          ],
          error: null,
        },
      );
    },
  });
  const response = await handleBillSearch(
    new Request(request(), {
      body: JSON.stringify({ query: q, collection: 'law' }),
    }),
    deps,
  );
  assertEquals(response.status, 200);
  assertEquals(rpcCalls, [
    ['match_documents_hybrid', 'law', 'NCLT / NCLAT (Insolvency)'],
    ['match_documents', 'law', 'NCLT / NCLAT (Insolvency)'],
  ]);
  const payload = await response.json();
  assertEquals(payload.collection, 'law');
  assertEquals(payload.rows.map((row: { document_id: string }) => row.document_id), ['visible-order']);
  assertEquals(calls, [['admit', 'user-one'], ['embed', q]]);
});

Deno.test('Regulatory semantic search reuses vector retrieval within the indexed Regulatory feature', async () => {
  const feature = 'Regulatory Body Watch (RBI SEBI TRAI CCI)';
  const notice = { ...hit, id: 'notice-chunk', document_id: 'notice', desk_feature: feature };
  const rpcCalls: unknown[] = [];
  const { deps, calls } = harness({
    match: (token, args, _signal, fn) => {
      rpcCalls.push([fn, token, args.p_desk_tier, args.p_desk_feature]);
      return Promise.resolve({ data: [hit, notice], error: null });
    },
  });
  const response = await handleBillSearch(
    new Request(request(), { body: JSON.stringify({ query: q, collection: 'regulatory' }) }),
    deps,
  );
  assertEquals(response.status, 200);
  assertEquals(rpcCalls, [['match_documents', 'test-token', 'national', feature]]);
  assertEquals(calls, [['admit', 'user-one'], ['embed', q]]);
  const payload = await response.json();
  assertEquals(payload.collection, 'regulatory');
  assertEquals(payload.rows.map((row: { document_id: string }) => row.document_id), ['notice']);
});

Deno.test('all indexed collections share one admission and embedding and use caller-scoped retrieval', async () => {
  const scopes = [
    ['bills', 'national', BILL_FEATURE],
    ['questions', 'national', 'Parliamentary Question Database'],
    ['law', 'law', 'NCLT / NCLAT (Insolvency)'],
    ['regulatory', 'national', 'Regulatory Body Watch (RBI SEBI TRAI CCI)'],
    ['mp-profiles', 'national', 'MP Profiles & Performance (MPLAD attendance debates)'],
    ['cabinet', 'national', 'Cabinet Decisions'],
    ['budget', 'national', 'Budget Utilisation & Schemes'],
    ['industry', 'national', 'Industry Updates (Ministry Data)'],
    ['transfers', 'national', 'Bureaucratic Transfers — AGMUT Cadre'],
  ];
  const chunks = scopes.map(([id, tier, feature]) => ({
    ...hit,
    id: 'chunk-' + id,
    document_id: id,
    desk_tier: tier,
    desk_feature: feature,
  }));
  const rpcCalls: unknown[] = [];
  const { deps, calls } = harness({
    lawHybrid: () => Promise.resolve({ enabled: true, hybridMs: 500, fallbackMs: 1000 }),
    match: (token, args, _signal, fn) => {
      rpcCalls.push([fn, token, args.p_desk_tier, args.p_desk_feature]);
      return Promise.resolve({ data: chunks, error: null });
    },
  });
  const response = await handleBillSearch(new Request(request(), {
    body: JSON.stringify({ query: q, collection: 'all', collections: scopes.map(scope => scope[0]) }),
  }), deps);
  assertEquals(response.status, 200);
  assertEquals(calls, [['admit', 'user-one'], ['embed', q]]);
  assertEquals(rpcCalls.sort(), scopes.map(([id, tier, feature]) => [
    id === 'law' ? 'match_documents_hybrid' : 'match_documents', 'test-token', tier, feature,
  ]).sort());
  const payload = await response.json();
  assertEquals(payload.collection, 'all');
  assertEquals(Object.entries(payload.groups).map(([id, rows]) => [
    id, (rows as { document_id: string }[]).map(row => row.document_id),
  ]), scopes.map(([id]) => [id, [id]]));
});

Deno.test('grouped retrieval distinguishes a failed scope from an empty scope and queries only the requested keys', async () => {
  const features: unknown[] = [];
  const { deps } = harness({
    match: (_token, args) => {
      features.push(args.p_desk_feature);
      return Promise.resolve(args.p_desk_feature === BILL_FEATURE
        ? { data: [], error: null }
        : { data: null, error: { message: 'scope unavailable' } });
    },
  });
  const response = await handleBillSearch(new Request(request(), {
    body: JSON.stringify({ query: q, collection: 'all', collections: ['bills', 'law'] }),
  }), deps);
  assertEquals(response.status, 200);
  assertEquals(await response.json(), { collection: 'all', groups: { bills: [], law: null } });
  assertEquals(features, [BILL_FEATURE, 'NCLT / NCLAT (Insolvency)']);
  const failed = await handleBillSearch(new Request(request(), {
    body: JSON.stringify({ query: q, collection: 'all', collections: ['law'] }),
  }), deps);
  assertEquals(failed.status, 503);
});

Deno.test('malformed grouped requests spend no admission or embedding', async () => {
  const { deps, calls } = harness();
  for (const collections of [undefined, [], 'law', ['bills', 'bills'], ['law', '__proto__'], ['bills', 7], ['all']]) {
    const response = await handleBillSearch(new Request(request(), {
      body: JSON.stringify({ query: q, collection: 'all', collections }),
    }), deps);
    assertEquals(response.status, 400);
  }
  assertEquals(calls, []);
});

Deno.test('related Bills reserve a slot for a different bill when several versions share a title', async () => {
  const { deps } = harness({
    match: () => Promise.resolve({
      data: [
        hit,
        { ...hit, id: 'second-chunk', document_id: 'second-version', title: 'DIGITAL HEALTH RECORDS BILL.' },
        { ...hit, id: 'third-chunk', document_id: 'other-bill', title: 'Patient Information Bill' },
        { ...hit, id: 'hindi-one-chunk', document_id: 'hindi-one', title: 'कल' },
        { ...hit, id: 'hindi-two-chunk', document_id: 'hindi-two', title: 'कुल' },
      ],
      error: null,
    }),
  });
  const response = await handleBillSearch(request(), deps);
  assertEquals((await response.json()).map((row: { document_id: string }) => row.document_id), [
    'bill-one',
    'other-bill',
    'hindi-one',
    'hindi-two',
  ]);
});

Deno.test('a transfer query with an explicit year promotes orders from that year', async () => {
  const feature = 'Bureaucratic Transfers — AGMUT Cadre';
  const { deps } = harness({
    match: () => Promise.resolve({
      data: [
        { ...hit, id: 'older-chunk', document_id: 'older-order', desk_feature: feature, title: 'MHA AGMUT order AgmutTransfer_05052025' },
        { ...hit, id: 'target-chunk', document_id: 'target-order', desk_feature: feature, title: 'MHA AGMUT order AGMUT_15042026' },
      ],
      error: null,
    }),
  });
  const transferQuery = (query: string) =>
    new Request(request(), { body: JSON.stringify({ query, collection: 'transfers' }) });
  const resultIds = async (query: string) =>
    (await (await handleBillSearch(transferQuery(query), deps)).json()).rows.map((r: { document_id: string }) => r.document_id);
  assertEquals(await resultIds('Find the April 2026 IAS reshuffle'), ['target-order', 'older-order']);
  assertEquals(await resultIds('Find the IAS reshuffle'), ['older-order', 'target-order']);
  assertEquals(await resultIds('Compare the 2025 and 2026 IAS reshuffles'), ['older-order', 'target-order']);
});

Deno.test('sitting MP lookups use scoped constituency matches and preserve general retrieval on lookup failure', async () => {
  const feature = 'MP Profiles & Performance (MPLAD attendance debates)';
  const mpChunk = (id: string, title: string) => ({
    ...hit, id: id + '-chunk', document_id: id, title, desk_feature: feature,
  });
  const calls: unknown[] = [];
  const { deps } = harness({
    match: (_token, args) => {
      calls.push(args.p_document_ids);
      const data = args.p_document_ids ? [mpChunk('sitting', 'Member profile: Asha Rao')]
        : [mpChunk('historical', 'Historical member bioprofile')];
      return Promise.resolve({ data, error: null });
    },
  });
  const withLookup = {
    ...deps,
    representativeIds: (token: string, constituency: string) => {
      calls.push([token, constituency]);
      return Promise.resolve(['sitting']);
    },
  };
  const run = async (query: string, inputs = withLookup) => {
    const response = await handleBillSearch(new Request(request(), {
      body: JSON.stringify({ query, collection: 'mp-profiles' }),
    }), inputs);
    return (await response.json()).rows[0].document_id;
  };
  assertEquals(await run('Which parliamentarian represents Test City and worked as an author?'), 'sitting');
  assertEquals(await run('Who is the Lok Sabha MP for Test City, Kerala?'), 'sitting');
  assertEquals(await run('Who was the Lok Sabha MP for Test City in 1999?'), 'historical');
  assertEquals(await run('Who is the MP for Test City?', {
    ...withLookup, representativeIds: () => Promise.reject(new Error('lookup timed out')),
  }), 'historical');
  assertEquals(calls, [['test-token', 'Test City'], ['sitting'], ['test-token', 'Test City'], ['sitting'], null, null]);
});
