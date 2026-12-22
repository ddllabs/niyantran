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
