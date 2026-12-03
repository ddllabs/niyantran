import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { FakeTime } from 'jsr:@std/testing@1.0.21/time';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
// Dynamic import makes absence/import side effects an executable regression.
const module = await import(new URL('./index.ts', import.meta.url).href);
const { createDependencies, createResearchHandler, resetHybridFlagCache } = module;
const request = () =>
  new Request('https://fake.invalid', {
    method: 'POST',
    headers: { authorization: 'Bearer fake.user.jwt' },
    body: JSON.stringify({ message: 'Question', turn_key: 'stable-key', focus: 'broad' }),
  });
const RESERVED = { ok: true, hold: { credits: 300, expires_at: '2026-10-14T00:05:00Z' }, available: 1000, balance: 1000 };
const SETTLED = { state: 'charged', credits: 21.4567, balance: 978.5433 };
function fixture() {
  const calls: {
    side: string;
    table: string;
    filters: unknown[][];
    op: string;
    value?: unknown;
    signal?: AbortSignal;
    columns?: string;
  }[] = [];
  let reply = (side: string, table: string, _op: string, _value?: unknown, _filters?: unknown[][]): unknown => {
    if (table === 'lookup_research_turn') return { data: { kind: 'missing' }, error: null };
    if (table === 'reserve_turn_credits') return { data: RESERVED, error: null };
    if (table === 'settle_turn_credits') return { data: SETTLED, error: null };
    if (table === 'claim_research_turn') return { data: { kind: 'forbidden' }, error: null };
    if (table === 'ai_models') {
      return { data: [{ model_id: 'test/model', efforts: [], is_default: true, tier: 1, min_plan: 'free' }], error: null };
    }
    if (table === 'user_profiles') return { data: { persona: 'analyst' }, error: null };
    return { data: [], error: null };
  };
  const client = (side: string) =>
    ({
      auth: { getUser: () => Promise.resolve({ data: { user: { id: 'verified-owner' } }, error: null }) },
      from(table: string) {
        return query(side, table);
      },
      rpc(table: string, args: unknown) {
        return query(side, table, args);
      },
    }) as unknown as SupabaseClient;
  function query(side: string, table: string, value?: unknown) {
    const entry = {
      side,
      table,
      filters: [] as unknown[][],
      op: 'read',
      value,
      signal: undefined as AbortSignal | undefined,
      columns: undefined as string | undefined,
    };
    const q = {
      select(s?: string) {
        entry.columns = s;
        return q;
      },
      eq(...v: unknown[]) {
        entry.filters.push(['eq', ...v]);
        return q;
      },
      neq(...v: unknown[]) {
        entry.filters.push(['neq', ...v]);
        return q;
      },
      in(...v: unknown[]) {
        entry.filters.push(['in', ...v]);
        return q;
      },
      not(...v: unknown[]) {
        entry.filters.push(['not', ...v]);
        return q;
      },
      order(...v: unknown[]) {
        entry.filters.push(['order', ...v]);
        return q;
      },
      limit(_n: number) {
        return q;
      },
      maybeSingle() {
        return q;
      },
      single() {
        return q;
      },
      insert(v: unknown) {
        entry.op = 'insert';
        entry.value = v;
        return q;
      },
      update(v: unknown) {
        entry.op = 'update';
        entry.value = v;
        return q;
      },
      is(...v: unknown[]) {
        entry.filters.push(['is', ...v]);
        return q;
      },
      delete() {
        entry.op = 'delete';
        return q;
      },
      abortSignal(s: AbortSignal) {
        entry.signal = s;
        return q;
      },
      then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
        calls.push(entry);
        return Promise.resolve(reply(side, table, entry.op, entry.value, entry.filters)).then(resolve, reject);
      },
    };
    return q;
  }
  const caller = client('caller'), service = client('service');
  const sent: RequestInit[] = [];
  const runtime = {
    userClient: (_token: string) => caller,
    serviceClient: () => service,
    env: (_key: string): string | undefined => 'fake-config',
    fetch: async (_url: unknown, init: RequestInit) => {
      sent.push(init);
      return new Response('{}');
    },
    readPersona: () => Promise.resolve('Persona'),
    timeoutMs: 15,
    sleep: (_ms: number, _signal?: AbortSignal): Promise<void> => Promise.resolve(),
  };
  return {
    calls,
    caller,
    service,
    runtime,
    sent,
    setReply: (fn: typeof reply) => {
      reply = fn;
    },
  };
}
Deno.test('D6: missing/invalid bearer is rejected before service or provider access', async () => {
  const f = fixture();
  const handle = createResearchHandler(f.runtime);
  const response = await handle(new Request('https://fake.invalid', { method: 'POST', body: '{}' }));
  assertEquals(response.status, 401);
  assertEquals(f.calls.length, 0);
  assertEquals(f.sent.length, 0);
});
Deno.test('D6: service claim receives only verified owner and inactive rejection prevents paid work', async () => {
  const f = fixture();
  const response = await createResearchHandler(f.runtime)(request());
  assertEquals(response.status, 403);
  assertEquals(f.sent.length, 0);
  const claim = f.calls.find((c) => c.table === 'claim_research_turn');
  assert(claim);
  assertEquals(claim.side, 'service');
  assertEquals((claim.value as Record<string, unknown>).p_user_id, 'verified-owner');
});
Deno.test('D6: history excludes both reserved IDs using caller RLS and cancellation cleanup matches observed timestamp', async () => {
  const f = fixture();
  f.setReply((_side, table, op) => ({
    data: table === 'chat_cancellations' && op === 'read' ? { cancel_requested_at: '2026-09-21T12:00:01Z' } : [],
    error: null,
  }));
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await d.db.recentMessages('conversation', ['reserved-user', 'reserved-assistant']);
  const history = f.calls.find((c) => c.table === 'chat_messages');
  assert(history);
  assertEquals(history.side, 'caller');
  assert(history.filters.some((x) => x[0] === 'neq' && x[2] === 'reserved-user'));
  assert(history.filters.some((x) => x[0] === 'neq' && x[2] === 'reserved-assistant'));
  assertEquals(await d.db.cancelRequestedSince('conversation', '2026-09-21T12:00:00Z'), true);
  await d.db.clearCancellation('conversation');
  const deletion = f.calls.find((c) => c.op === 'delete');
  assert(deletion);
  assertEquals(deletion.side, 'caller');
  assert(
    deletion.filters.some((x) => x[0] === 'eq' && x[1] === 'cancel_requested_at' && x[2] === '2026-09-21T12:00:01Z'),
  );
});
Deno.test('D6: RPC timeouts are bounded, aborted, and never retried with a new key', async () => {
  for (const stage of ['lookup_research_turn', 'claim_research_turn', 'finalize_research_turn']) {
    const f = fixture();
    f.setReply((_side, table) => table === stage ? new Promise(() => {}) : { data: { kind: 'missing' }, error: null });
    const d = createDependencies(request(), f.runtime);
    await d.requireUser(request());
    const identity = { ownerId: 'verified-owner', turnKey: 'unchanged', requestHash: 'a'.repeat(64) };
    const call = stage === 'lookup_research_turn'
      ? () => d.persistence.lookup(identity)
      : stage === 'claim_research_turn'
      ? () => d.persistence.claim({ ...identity, message: 'Q', model: 'test', effort: null })
      : () => d.persistence.finalize('verified-owner', 'unchanged', 'token', {});
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    try {
      const rejected = await Promise.race([
        call().then(() => false, () => true),
        new Promise<boolean>((resolve) => {
          watchdog = setTimeout(() => resolve(false), 150);
        }),
      ]);
      assert(rejected, 'RPC must reject within its configured bound');
    } finally {
      clearTimeout(watchdog);
    }
    assertEquals(f.calls.filter((c) => c.table === stage).length, 1);
    assert(f.calls.find((c) => c.table === stage)!.signal!.aborted);
  }
});
Deno.test('D6: Auth and model/setup reads time out; foreign explicit owners never reach service RPC', async () => {
  const f = fixture();
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await assertRejects(() => d.persistence.lookup({ ownerId: 'foreign', turnKey: 'key', requestHash: 'a'.repeat(64) }));
  assertEquals(f.calls.length, 0);
  f.setReply(() => new Promise(() => {}));
  await assertRejects(() => d.models());
  await assertRejects(() => d.persona('verified-owner'));
  const stalled = fixture();
  stalled.caller.auth.getUser = () => new Promise(() => {});
  const response = await createResearchHandler(stalled.runtime)(request());
  assertEquals(response.status, 503);
  assertEquals(stalled.sent.length, 0);
});
Deno.test('D6: cancellation read/delete failures propagate and a newer Stop is not deleted', async () => {
  const f = fixture();
  let latest = '2026-09-21T12:00:01.123456Z';
  f.setReply((_side, table, op) => ({
    data: table === 'chat_cancellations' && op === 'read' ? { cancel_requested_at: latest } : null,
    error: null,
  }));
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await d.db.cancelRequestedSince('c', '2026-09-21T12:00:00Z');
  latest = '2026-09-21T12:00:02Z';
  await d.db.clearCancellation('c');
  const deleted = f.calls.find((c) => c.op === 'delete')!;
  assert(deleted.filters.some((x) => x[1] === 'cancel_requested_at' && x[2] !== latest));
  f.setReply(() => ({ data: null, error: { message: 'PRIVATE DB failure' } }));
  await assertRejects(() => d.db.cancelRequestedSince('c', '2026-09-21T12:00:00Z'));
});
Deno.test('D6: pricing preserves null/invalid values and real zero', async () => {
  const f = fixture();
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  for (const value of [null, undefined, '', false, -1, 'bad', Infinity]) {
    f.setReply(() => ({ data: { prompt_usd: value, completion_usd: value }, error: null }));
    assertEquals(await d.pricing('model'), { prompt_usd: null, completion_usd: null });
  }
  f.setReply(() => ({ data: { prompt_usd: '0.00001', completion_usd: 0 }, error: null }));
  assertEquals(await d.pricing('model'), { prompt_usd: 0.00001, completion_usd: 0 });
});
function embeddingContext() {
  const controller = new AbortController();
  const attempts: { model: string; observed: unknown[]; status: string[] }[] = [];
  return {
    controller,
    attempts,
    context: {
      signal: controller.signal,
      beginEmbeddingAttempt: (model: string) => {
        const record = { model, observed: [] as unknown[], status: [] as string[] };
        attempts.push(record);
        return {
          observe: (m: unknown) => record.observed.push(m),
          finish: (status: string) => record.status.push(status),
        };
      },
    },
  };
}
const vector = () => ({ model: 'text-embedding-3-small', data: [{ index: 0, embedding: Array(1536).fill(0.1) }] });
Deno.test('D6: every embedding retry is observed and missing usage never uses helper estimates', async () => {
  const f = fixture(), c = embeddingContext();
  let n = 0;
  f.runtime.fetch = async (_url, init) => {
    assert(init.signal);
    return new Response(
      JSON.stringify(
        n++ === 0
          ? { error: { message: 'PRIVATE quota' }, id: 'retry-gen', usage: { prompt_tokens: 3, cost: 0.1 } }
          : vector(),
      ),
      { status: n === 1 ? 429 : 200 },
    );
  };
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await d.searchDocuments({ query: 'Question' }, [], c.context);
  assertEquals(c.attempts.length, 2);
  assertEquals(c.attempts.map((a) => a.status), [['error'], ['success']]);
  assertEquals((c.attempts[0].observed.at(-1) as { usage: { cost: number } }).usage.cost, 0.1);
  assertEquals((c.attempts[1].observed.at(-1) as { usage: unknown }).usage, null);
  assertEquals(f.calls.find((x) => x.table === 'match_documents')?.side, 'caller');
});
Deno.test('D6: abort during embedding retry prevents another paid fetch', async () => {
  const f = fixture(), c = embeddingContext();
  let calls = 0;
  f.runtime.fetch = async () => {
    calls++;
    return new Response('{}', { status: 429 });
  };
  f.runtime.sleep = () => {
    c.controller.abort();
    return Promise.resolve();
  };
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await assertRejects(() => d.searchDocuments({ query: 'Question' }, [], c.context));
  assertEquals(calls, 1);
  assertEquals(c.attempts.length, 1);
  assertEquals(c.attempts[0].status, ['error']);
});
function stalledFetch(onCall: () => void) {
  return (_url: unknown, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      onCall();
      init.signal?.addEventListener('abort', () => reject(new Error('provider stalled')), { once: true });
    });
}
Deno.test('F296: an embedding call with no response is retried once and the search succeeds', async () => {
  const f = fixture(), c = embeddingContext();
  let calls = 0;
  const stall = stalledFetch(() => {});
  f.runtime.fetch = (url: unknown, init: RequestInit) => {
    calls++;
    return calls === 1 ? stall(url, init) : Promise.resolve(new Response(JSON.stringify(vector())));
  };
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await d.searchDocuments({ query: 'Question' }, [], c.context);
  assertEquals(calls, 2);
  assertEquals(c.attempts.map((a) => a.status), [['error'], ['success']]);
  assertEquals(f.calls.some((x) => x.table === 'match_documents'), true);
});
Deno.test('F296: a second stall fails the search, so a query costs at most one retry', async () => {
  const f = fixture(), c = embeddingContext();
  let calls = 0;
  f.runtime.fetch = stalledFetch(() => calls++);
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await assertRejects(() => d.searchDocuments({ query: 'Question' }, [], c.context));
  assertEquals(calls, 2);
  assertEquals(c.attempts.map((a) => a.status), [['error'], ['error']]);
  assertEquals(f.calls.some((x) => x.table === 'match_documents'), false);
});
Deno.test('F296: an aborted turn does not retry a stalled embedding call', async () => {
  const f = fixture(), c = embeddingContext();
  let calls = 0;
  f.runtime.fetch = stalledFetch(() => {
    calls++;
    queueMicrotask(() => c.controller.abort());
  });
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await assertRejects(() => d.searchDocuments({ query: 'Question' }, [], c.context));
  assertEquals(calls, 1);
});
Deno.test('F296: a provider response that fails validation is not retried', async () => {
  const f = fixture(), c = embeddingContext();
  let calls = 0;
  f.runtime.fetch = () => {
    calls++;
    return Promise.resolve(new Response(JSON.stringify({ ...vector(), model: 'wrong-model' })));
  };
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await assertRejects(() => d.searchDocuments({ query: 'Question' }, [], c.context));
  assertEquals(calls, 1);
});
Deno.test('D6: invalid vectors fail accounting and never reach retrieval RPC', async () => {
  for (
    const bad of [{ ...vector(), data: [{ index: 0, embedding: [1] }] }, {
      ...vector(),
      data: [{ index: 0, embedding: Array(1536).fill('bad') }],
    }, { ...vector(), model: 'wrong-model' }]
  ) {
    const f = fixture(), c = embeddingContext();
    f.runtime.fetch = async () => new Response(JSON.stringify(bad));
    const d = createDependencies(request(), f.runtime);
    await d.requireUser(request());
    await assertRejects(() => d.searchDocuments({ query: 'Question' }, [], c.context));
    assertEquals(c.attempts[0].status, ['error']);
    assertEquals(f.calls.some((x) => x.table === 'match_documents'), false);
  }
});
Deno.test('D6: aborted uncooperative embedding fetch settles and late metadata cannot cause a retry', async () => {
  const f = fixture(), c = embeddingContext();
  let resolve!: (r: Response) => void;
  let started!: () => void;
  const ready = new Promise<void>((r) => started = r);
  let seen: AbortSignal | undefined;
  f.runtime.fetch = async (_u, init) => {
    seen = init.signal as AbortSignal;
    started();
    return await new Promise<Response>((r) => resolve = r);
  };
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  const pending = d.searchDocuments({ query: 'Question' }, [], c.context);
  await ready;
  c.controller.abort();
  await assertRejects(() => pending);
  assert(seen?.aborted);
  assertEquals(c.attempts[0].status, ['aborted']);
  resolve(new Response(JSON.stringify(vector())));
  await new Promise((r) => setTimeout(r, 5));
  assertEquals(c.attempts[0].status, ['aborted']);
  assertEquals(c.attempts.length, 1);
});
Deno.test('D6: embedding usage strings and invalid counters remain unknown', async () => {
  const f = fixture(), c = embeddingContext();
  f.runtime.fetch = async () =>
    new Response(JSON.stringify({ ...vector(), usage: { prompt_tokens: '10', total_tokens: -1, cost: '0.001' } }));
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await d.searchDocuments({ query: 'Q' }, [], c.context);
  assertEquals((c.attempts[0].observed.at(-1) as { usage: unknown }).usage, {
    prompt_tokens: null,
    completion_tokens: null,
    total_tokens: null,
  });
});
Deno.test('D6: embedding generation header survives a hung response body', async () => {
  const f = fixture(), c = embeddingContext();
  f.runtime.fetch = async () =>
    new Response(new ReadableStream(), { headers: { 'x-generation-id': 'observed-header' } });
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await assertRejects(() => d.searchDocuments({ query: 'Q' }, [], c.context));
  assertEquals((c.attempts[0].observed[0] as { generationId: string }).generationId, 'observed-header');
  assertEquals(c.attempts[0].status, ['error']);
});
Deno.test('D6: already aborted retrieval cannot begin any paid attempt or RPC', async () => {
  const f = fixture(), c = embeddingContext();
  c.controller.abort();
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await assertRejects(() => d.searchDocuments({ query: 'Q' }, [], c.context));
  await assertRejects(() => d.searchDeskRows({ tier: 'national' }, c.context));
  assertEquals(c.attempts.length, 0);
  assertEquals(f.sent.length, 0);
  assertEquals(f.calls.length, 0);
});
Deno.test('D6: pending search RPCs receive the turn signal and cannot hold cancellation', async () => {
  const f = fixture(), c = embeddingContext();
  f.runtime.fetch = async () => new Response(JSON.stringify(vector()));
  f.setReply(() => new Promise(() => {}));
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  const pending = d.searchDocuments({ query: 'Q' }, [], c.context);
  while (!f.calls.length) await new Promise((r) => setTimeout(r, 1));
  c.controller.abort();
  await assertRejects(() => pending);
  assert(f.calls[0].signal?.aborted);
  assertEquals(c.attempts[0].status, ['success']);
});
Deno.test('D6: real wiring finalizes through service RPC before server-only attempt logs', async () => {
  const f = fixture();
  let finalized = false;
  let modelCalls = 0;
  const snapshot = {
    conversation: { id: 'owned-c', title: 'Owned' },
    user_message_id: 'reserved-u',
    server_now: new Date().toISOString(),
    assistant: {
      id: 'reserved-a',
      status: 'running',
      execution_expires_at: new Date(Date.now() + 120000).toISOString(),
      content: '',
      sources: [],
      follow_ups: [],
      activity: [],
      model_served: null,
      error_message: null,
      usage: null,
      timing: null,
    },
  };
  f.setReply((side, table, op, value) => {
    if (table === 'lookup_research_turn') return { data: { kind: 'missing' }, error: null };
    if (table === 'reserve_turn_credits') return { data: RESERVED, error: null };
    if (table === 'settle_turn_credits') return { data: SETTLED, error: null };
    if (table === 'claim_research_turn') {
      return { data: { ...snapshot, kind: 'claimed', execution_token: 'private-execution-token' }, error: null };
    }
    if (table === 'finalize_research_turn') {
      assertEquals(side, 'service');
      assertEquals((value as Record<string, unknown>).p_user_id, 'verified-owner');
      finalized = true;
      return {
        data: {
          ...snapshot,
          kind: 'terminal',
          assistant: { ...snapshot.assistant, ...(value as { p_result: object }).p_result },
        },
        error: null,
      };
    }
    if (table === 'model_call_logs') {
      assert(finalized);
      assertEquals(side, 'service');
      assertEquals(op, 'insert');
      return { data: { id: 'log' }, error: null };
    }
    return {
      data: table === 'ai_models'
        ? [{ model_id: 'test/model', efforts: [], is_default: true, tier: 1, min_plan: 'free' }]
        : table === 'user_profiles'
        ? { persona: 'analyst' }
        : [],
      error: null,
    };
  });
  f.runtime.fetch = async () => {
    assert(f.calls.some((c) => c.table === 'claim_research_turn'));
    // Two research passes call nothing: the first, and the one the no-search
    // press buys before the turn may answer.
    const data = modelCalls++ < 2 ? { choices: [{ delta: {}, finish_reason: 'stop' }] } : {
      model: 'test/model',
      choices: [{
        delta: { content: JSON.stringify({ answer: 'Verified saved answer', sources: [], follow_up_questions: [] }) },
        finish_reason: 'stop',
      }],
    };
    return new Response(`data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`);
  };
  const response = await createResearchHandler(f.runtime)(request());
  const body = await response.text();
  assert(finalized);
  assertEquals(modelCalls, 3);
  assert(body.includes('reserved-a'));
  assert(!body.includes('private-execution-token'));
  assertEquals(f.calls.filter((c) => c.table === 'model_call_logs').length, 3);
  assertEquals(f.calls.some((c) => c.table === 'chat_messages' && c.op === 'insert'), false);
});
Deno.test('D6: import performs no env/network/serve work and modern keys use the intended client boundaries', async () => {
  const get = Deno.env.get, serve = Deno.serve, fetch = globalThis.fetch;
  const seen: { url: string; key: string | null; authorization: string | null }[] = [];
  try {
    Deno.env.get = () => {
      throw new Error('import read env');
    };
    Deno.serve = (() => {
      throw new Error('import started server');
    }) as typeof Deno.serve;
    globalThis.fetch = () => {
      throw new Error('import accessed network');
    };
    const imported = await import(new URL('./index.ts?import-purity', import.meta.url).href);
    Deno.env.get = (name: string) =>
      ({
        SUPABASE_URL: 'https://fake.invalid',
        SUPABASE_PUBLISHABLE_KEYS: '{"default":"sb_publishable_fake_test"}',
        SUPABASE_SECRET_KEYS: '{"default":"sb_secret_fake_test"}',
      } as Record<string, string>)[name];
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seen.push({ url, key: headers.get('apikey'), authorization: headers.get('authorization') });
      const payload = url.includes('/auth/')
        ? { id: 'verified-owner' }
        : url.includes('lookup_research_turn')
        ? { kind: 'missing' }
        : url.includes('reserve_turn_credits')
        ? RESERVED
        : url.includes('claim_research_turn')
        ? { kind: 'forbidden' }
        : [{ model_id: 'test/model', efforts: [], is_default: true, tier: 1, min_plan: 'free' }];
      return new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } });
    };
    const response = await imported.createResearchHandler()(request());
    assertEquals(response.status, 403);
    const claim = seen.find((x) => x.url.includes('claim_research_turn'));
    assertEquals(claim?.key, 'sb_secret_fake_test');
    assertEquals(seen.find((x) => x.url.includes('reserve_turn_credits'))?.key, 'sb_secret_fake_test');
    const model = seen.find((x) => x.url.includes('ai_models'));
    assertEquals(model?.key, 'sb_publishable_fake_test');
    assertEquals(model?.authorization, 'Bearer fake.user.jwt');
    assertEquals(seen.filter((x) => x.url.includes('/auth/')).length, 1);
  } finally {
    Deno.env.get = get;
    Deno.serve = serve;
    globalThis.fetch = fetch;
  }
});
Deno.test('D6: Auth transport exceptions never expose private provider details', async () => {
  const f = fixture();
  f.caller.auth.getUser = () => Promise.reject(new Error('PRIVATE auth transport detail'));
  const response = await createResearchHandler(f.runtime)(request());
  assertEquals(response.status, 503);
  assertEquals((await response.text()).includes('PRIVATE'), false);
  assertEquals(f.calls.length, 0);
});
Deno.test('D6: cancellation before embedding fetch actually starts records no planned attempt', async () => {
  const f = fixture(), c = embeddingContext();
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  const pending = d.searchDocuments({ query: 'Q' }, [], c.context);
  c.controller.abort();
  await assertRejects(() => pending);
  assertEquals(f.sent.length, 0);
  assertEquals(c.attempts.length, 0);
});
Deno.test('D6: failed cancellation cleanup retains the exact timestamp for a safe explicit retry', async () => {
  const f = fixture(), d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  f.setReply(() => ({ data: { cancel_requested_at: '2026-09-21T12:00:01Z' }, error: null }));
  await d.db.cancelRequestedSince('c', '2026-09-21T12:00:00Z');
  f.setReply(() => ({ data: null, error: { message: 'PRIVATE delete error' } }));
  await assertRejects(() => d.db.clearCancellation('c'));
  f.setReply(() => ({ data: null, error: null }));
  await d.db.clearCancellation('c');
  assertEquals(f.calls.filter((c) => c.op === 'delete').length, 2);
});
Deno.test('D6: model timeout cannot reserve a claim or reach the provider', async () => {
  const f = fixture();
  f.setReply((_side, table) =>
    table === 'lookup_research_turn' ? { data: { kind: 'missing' }, error: null } : new Promise(() => {})
  );
  const response = await createResearchHandler(f.runtime)(request());
  assertEquals(response.status, 503);
  assertEquals(f.calls.some((c) => c.table === 'claim_research_turn'), false);
  assertEquals(f.sent.length, 0);
});

// retrieval-scope. A document chip names an id, a dragged row names a key; both
// resolve in one place, and only a document that is actually indexed counts, so
// an unindexed one discloses as unresolved rather than scoping to nothing.
const DOC_A = '0b6f1a52-3c4d-4e5f-8a9b-0c1d2e3f4a5b';
const DOC_B = '1c7e2b63-4d5e-4f60-9bac-1d2e3f4a5b6c';
Deno.test('document scope resolves keys and ids together and keeps only indexed documents', async () => {
  const f = fixture();
  const corpus = [
    { id: 'key-indexed', document_key: 'bill:1', indexed_at: '2026-09-01' },
    { id: 'key-unindexed', document_key: 'bill:2', indexed_at: null },
    { id: DOC_A, document_key: 'bill:3', indexed_at: '2026-09-01' },
    { id: DOC_B, document_key: null, indexed_at: null },
  ];
  // A PostgREST stand-in for the three filters the resolution may use.
  f.setReply((_side, table, _op, value, filters = []) => {
    if (table === 'record_resolve_document_keys') return {data: (value as {p_keys:string[]}).p_keys.flatMap(key => corpus.filter(d => `document-id:${d.id}`===key && d.indexed_at).map(d => ({document_key:key,document_id:d.id,coverage:'full'}))), error:null};
    if (table !== 'documents') return { data: [], error: null };
    const rows = corpus.filter((d) =>
      filters.every(([op, column, ...rest]) => {
        const value = column === 'metadata->>document_key'
          ? d.document_key
          : (d as Record<string, unknown>)[column as string];
        if (op === 'in') return (rest[0] as unknown[]).includes(value);
        if (op === 'not') return !(rest[0] === 'is' && rest[1] === null && value === null);
        return true;
      })
    );
    return { data: rows.map(({ id }) => ({ id })), error: null };
  });
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  assertEquals(
    await d.db.resolveDocumentIds({ keys: ['bill:1', 'bill:2', 'bill:3'], ids: [DOC_A, DOC_B] }),
    ['key-indexed', DOC_A],
    'unindexed keys and ids are dropped, and a document named both ways is kept once',
  );
  const reads = f.calls.filter((c) => c.table === 'documents');
  assert(reads.length > 0 && reads.every((c) => c.side === 'caller'));
  assertEquals(await d.db.resolveDocumentIds({ keys: [], ids: [DOC_B] }), []);
  assertEquals(await d.db.resolveDocumentIds({ keys: ['bill:2'], ids: [] }), []);
  const before = f.calls.length;
  assertEquals(await d.db.resolveDocumentIds({ keys: [], ids: [] }), []);
  assertEquals(f.calls.length, before, 'nothing named, nothing read');
});

Deno.test('a feature scope reaches match_documents as p_desk_feature, and only when set', async () => {
  const f = fixture(), c = embeddingContext();
  f.runtime.fetch = () => Promise.resolve(new Response(JSON.stringify(vector())));
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await d.searchDocuments({ query: 'Q', desk_tier: 'national' }, undefined, c.context);
  await d.searchDocuments(
    { query: 'Q', desk_tier: 'national', desk_feature: 'Parliamentary Questions' },
    undefined,
    c.context,
  );
  const sent = f.calls.filter((x) => x.table === 'match_documents').map((x) => x.value as Record<string, unknown>);
  assertEquals(sent.map((a) => 'p_desk_feature' in a), [false, true]);
  assertEquals(sent[1].p_desk_feature, 'Parliamentary Questions');
  assertEquals(sent[1].p_desk_tier, 'national');
});

Deno.test('page evidence: one bounded service read per table, by id, never a storage path; paged by PAGE_EVIDENCE_IDS', async () => {
  const f = fixture();
  f.setReply((_side, table, _op, _value, filters = []) => {
    const ids = (filters.find(([op]) => op === 'in')?.[2] ?? []) as string[];
    if (table === 'document_page_blocks') {
      return { data: ids.map((id) => ({ id, document_id: 'd', extract_hash: 'x', page_number: 1, x0: 0, y0: 0, x1: 1, y1: 1 })), error: null };
    }
    if (table === 'document_page_images') {
      return { data: ids.map((id) => ({ id, document_id: 'd', extract_hash: 'x', page_number: 1, sha256: 's', mime: 'image/png' })), error: null };
    }
    return { data: [], error: null };
  });
  const d = createDependencies(request(), f.runtime);
  await assertRejects(() => d.pageEvidence({ blockIds: ['b1'], imageIds: [] }), Error, 'Sign in required');
  await d.requireUser(request());
  const rows = await d.pageEvidence({ blockIds: ['b1', 'b2'], imageIds: ['i1'] });
  assertEquals(rows.blocks.map((b: { id: string }) => b.id), ['b1', 'b2']);
  assertEquals(rows.images.map((i: { id: string }) => i.id), ['i1']);
  const reads = f.calls.filter((c) => c.table.startsWith('document_page_'));
  assertEquals(reads.map((c) => [c.side, c.table]), [['service', 'document_page_blocks'], ['service', 'document_page_images']]);
  assertEquals(reads[0].filters, [['in', 'id', ['b1', 'b2']]]);
  for (const r of reads) {
    assert(r.signal, 'bounded');
    // Named columns only: a wildcard would carry storage_path along.
    assert(r.columns && !r.columns.includes('storage_path') && !r.columns.includes('*'), r.columns);
  }

  // Nothing to read, no read; more than a PostgREST page of ids, one read per page.
  const before = f.calls.length;
  assertEquals(await d.pageEvidence({ blockIds: [], imageIds: [] }), { blocks: [], images: [] });
  assertEquals(f.calls.length, before);
  const many = Array.from({ length: 1_500 }, (_, i) => `b${i}`);
  const paged = await d.pageEvidence({ blockIds: many, imageIds: [] });
  assertEquals(paged.blocks.length, 1_500);
  const pages = f.calls.slice(before).filter((c) => c.table === 'document_page_blocks');
  const PAGE_EVIDENCE_IDS = module.PAGE_EVIDENCE_IDS as number;
  assert(PAGE_EVIDENCE_IDS < 1_500, "the test needs more ids than one page");
  const expected = Array.from({ length: Math.ceil(1_500 / PAGE_EVIDENCE_IDS) }, (_, i) => Math.min(PAGE_EVIDENCE_IDS, 1_500 - i * PAGE_EVIDENCE_IDS));
  assertEquals(pages.map((c) => (c.filters[0][2] as string[]).length), expected);

  f.setReply(() => ({ data: null, error: { message: 'relation does not exist' } }));
  await assertRejects(() => d.pageEvidence({ blockIds: ['b1'], imageIds: [] }));
});

Deno.test('F552 page evidence: a private file\'s blocks are read as the reader, file_id as document_id, never by the service', async () => {
  const f = fixture();
  f.setReply((_side, table, _op, _value, filters = []) => {
    const ids = (filters.find(([op]) => op === 'in')?.[2] ?? []) as string[];
    if (table === 'user_file_page_blocks' || table === 'document_page_blocks') {
      return { data: ids.map((id) => ({ id, document_id: table === 'user_file_page_blocks' ? 'file-1' : 'd', extract_hash: 'x', page_number: 2, x0: 0, y0: 0, x1: 1, y1: 1 })), error: null };
    }
    return { data: [], error: null };
  });
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  const rows = await d.pageEvidence({ blockIds: ['b1'], imageIds: [], privateBlockIds: ['p1', 'p2'] });
  assertEquals(rows.blocks.map((b: { id: string; document_id: string }) => [b.id, b.document_id]), [['b1', 'd'], ['p1', 'file-1'], ['p2', 'file-1']]);
  const own = f.calls.filter((c) => c.table === 'user_file_page_blocks');
  assertEquals(own.map((c) => c.side), ['caller']);
  assertEquals(own[0].columns, 'id,document_id:file_id,extract_hash,page_number,x0,y0,x1,y1');
  assertEquals(own[0].filters, [['in', 'id', ['p1', 'p2']]]);
  assert(own[0].signal, 'bounded');

  // No private ids, no read of the private table (it may not exist yet).
  const before = f.calls.length;
  await d.pageEvidence({ blockIds: ['b1'], imageIds: [] });
  assertEquals(f.calls.slice(before).filter((c) => c.table === 'user_file_page_blocks').length, 0);
});

// Last in the file on purpose: the module list is cached for the isolate, and
// this is the test that fills the cache.
Deno.test('document modules come from document_modules() pairs, not a capped per-document read', async () => {
  const f = fixture();
  // What a one-row-per-document read sees under PostgREST's max_rows: 1,000
  // rows, all from the biggest module, so the 1-document Budget module is lost.
  const perDocument = Array.from({ length: 1_000 }, () => ({ desk_feature: 'Bills' }));
  // What document_modules() returns for the same 2,338 documents.
  const pairs = [
    { desk_tier: 'national', desk_feature: 'Bills' },
    { desk_tier: 'national', desk_feature: 'Regulatory (RBI SEBI TRAI CCI)' },
    { desk_tier: 'national', desk_feature: 'Parliamentary Questions' },
    { desk_tier: 'national', desk_feature: 'Industry' },
    { desk_tier: 'national', desk_feature: 'Budget' },
    { desk_tier: 'national', desk_feature: null },
    { desk_tier: 'state', desk_feature: '  ' },
  ];
  f.setReply((_side, table) => ({
    data: table === 'document_modules' ? pairs : table === 'documents' ? perDocument : [],
    error: null,
  }));
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  const modules = await d.documentModules();
  assertEquals(modules, pairs.slice(0, 5), 'every module, with its tier; blank features are not modules');
  assertEquals(f.calls.some((c) => c.table === 'documents'), false, 'no per-document read');
  const rpc = f.calls.filter((c) => c.table === 'document_modules');
  assertEquals(rpc.length, 1);
  assertEquals(rpc[0].side, 'caller');
  const again = createDependencies(request(), f.runtime);
  await again.requireUser(request());
  assertEquals(await again.documentModules(), modules);
  assertEquals(f.calls.filter((c) => c.table === 'document_modules').length, 1, 'cached for the isolate');
});

Deno.test('version metadata hydration uses caller permissions, retrieved IDs and cancellation',async()=>{
 const f=fixture(),c=embeddingContext();f.runtime.fetch=()=>Promise.resolve(new Response(JSON.stringify(vector())));
 f.setReply((_side,table,_op,_value,filters=[])=>{
  if(table==='match_documents')return {data:[{id:'chunk-a',document_id:'doc-a',title:'Example Bill',content:'Evidence',char_from:0,char_to:8}],error:null};
  if(table==='documents'){assertEquals(filters.find(x=>x[0]==='in'),['in','id',['doc-a']]);return {data:[{id:'doc-a',metadata:{document_role:'as_introduced'}}],error:null};}
  return {data:[],error:null};
 });
 const d=createDependencies(request(),f.runtime);await d.requireUser(request());
 const result=await d.searchDocuments({query:'Q'},undefined,c.context);
 assertEquals((result[0] as unknown as Record<string,unknown>).document_role,'as_introduced');
 const read=f.calls.find(x=>x.table==='documents');assert(read);assertEquals(read.side,'caller');assertEquals(read.columns,'id,metadata');assert(read.signal);assertEquals(read.filters.find(x=>x[0]==='not'),['not','indexed_at','is',null]);
});

// AI credits (F111, spec §3, §11): the gate's wiring.
Deno.test('credits: reserve runs on the service client for the verified owner, always enforced, whatever CREDITS_ENFORCED says', async () => {
  for (const value of ['1', undefined, '0']) {
    const f = fixture();
    const read: string[] = [];
    f.runtime.env = (key: string) => {
      read.push(key);
      return key === 'CREDITS_ENFORCED' ? value : 'fake-config';
    };
    f.setReply((_side, table) =>
      table === 'lookup_research_turn'
        ? { data: { kind: 'missing' }, error: null }
        : table === 'reserve_turn_credits'
        ? { data: { ok: false, reason: 'credits_exhausted', hold: null, available: -180, balance: -180 }, error: null }
        : table === 'claim_research_turn'
        ? { data: { kind: 'forbidden' }, error: null }
        : table === 'ai_models'
        ? { data: [{ model_id: 'test/model', efforts: [], is_default: true, tier: 1, min_plan: 'free' }], error: null }
        : { data: [], error: null }
    );
    const response = await createResearchHandler(f.runtime)(request());
    const reserve = f.calls.find((c) => c.table === 'reserve_turn_credits');
    assert(reserve, `reserve called (${value})`);
    assertEquals(reserve.side, 'service');
    assertEquals(reserve.value, { p_user: 'verified-owner', p_turn_key: 'stable-key', p_enforced: true });
    assertEquals(response.status, 402);
    assertEquals((await response.json()).balance, -180);
    const order = f.calls.map((c) => c.table).filter((t) => t.endsWith('_research_turn') || t === 'reserve_turn_credits');
    assertEquals(order, ['lookup_research_turn', 'reserve_turn_credits']);
    assertEquals(read.includes('CREDITS_ENFORCED'), false, 'the switch is not read');
    assertEquals(f.sent.length, 0);
  }
});
Deno.test('credits: a reserve that errors, hangs or answers malformed data fails closed with 503', async () => {
  const answers: unknown[] = [
    { data: null, error: { code: '42501', message: 'permission denied' } },
    new Promise(() => {}),
    { data: [], error: null },
    { data: { ok: 'yes', balance: 10 }, error: null },
    { data: null, error: null },
  ];
  for (const answer of answers) {
    const f = fixture();
    f.setReply((_side, table) =>
      table === 'lookup_research_turn'
        ? { data: { kind: 'missing' }, error: null }
        : table === 'reserve_turn_credits'
        ? answer
        : table === 'ai_models'
        ? { data: [{ model_id: 'test/model', efforts: [], is_default: true, tier: 1, min_plan: 'free' }], error: null }
        : { data: [], error: null }
    );
    const response = await createResearchHandler(f.runtime)(request());
    assertEquals(response.status, 503);
    assertEquals(await response.json(), { error: 'AI credits could not be checked.', code: 'credits_unavailable' });
    assertEquals(f.calls.some((c) => c.table === 'claim_research_turn'), false);
    assertEquals(f.sent.length, 0);
    if (answer instanceof Promise) assert(f.calls.find((c) => c.table === 'reserve_turn_credits')!.signal!.aborted);
  }
});
Deno.test('credits: a foreign owner never reaches the credit RPCs', async () => {
  const f = fixture();
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await assertRejects(() => d.credits.reserve('foreign', 'key'));
  await assertRejects(() => d.credits.settle('foreign', 'key'));
  await assertRejects(() => d.plan('foreign'));
  assertEquals(f.calls.length, 0);
});
Deno.test('credits: settle runs on the service client, reads its three states, and has its own bound', async () => {
  const f = fixture();
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  assertEquals(await d.credits.settle('verified-owner', 'stable-key'), { state: 'charged', credits: 21.4567 });
  const call = f.calls.find((c) => c.table === 'settle_turn_credits')!;
  assertEquals(call.side, 'service');
  assertEquals(call.value, { p_user: 'verified-owner', p_turn_key: 'stable-key' });
  const answers: [unknown, unknown][] = [
    [{ data: { state: 'free', credits: 0, balance: 5 }, error: null }, { state: 'free', credits: 0 }],
    [{ data: { state: 'pending' }, error: null }, { state: 'pending', credits: null }],
  ];
  for (const [reply, expected] of answers) {
    f.setReply(() => reply);
    assertEquals(await d.credits.settle('verified-owner', 'stable-key'), expected);
  }
  for (const bad of [{ data: { state: 'charged' }, error: null }, { data: null, error: { message: 'x' } }, { data: [], error: null }]) {
    f.setReply(() => bad);
    await assertRejects(() => d.credits.settle('verified-owner', 'stable-key'));
  }
  // Its own limit, not the 4 s network bound: a slow settle gives up first.
  const slow = fixture();
  slow.setReply((_side, table) => (table === 'settle_turn_credits' ? new Promise(() => {}) : { data: [], error: null }));
  const s = createDependencies(request(), { ...slow.runtime, timeoutMs: 10_000, settleTimeoutMs: 20 });
  await s.requireUser(request());
  const started = Date.now();
  await assertRejects(() => s.credits.settle('verified-owner', 'stable-key'));
  assert(Date.now() - started < 1_000);
  assert(slow.calls.find((c) => c.table === 'settle_turn_credits')!.signal!.aborted);
});
Deno.test('credits: a generation\'s cost is one GET to OpenRouter with the server key; not ready is null', async () => {
  const f = fixture();
  const seen: { url: string; method?: string; authorization: string | null }[] = [];
  const answers = [new Response('{"error":{"code":404}}', { status: 404 }), new Response(JSON.stringify({ data: { id: 'gen-1/x', total_cost: 0.0001526 } }))];
  f.runtime.fetch = (url: unknown, init: RequestInit) => {
    seen.push({ url: String(url), method: init?.method, authorization: new Headers(init?.headers).get('authorization') });
    return Promise.resolve(answers.shift()!);
  };
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  assertEquals(await d.generationCost('gen-1/x', new AbortController().signal), null, 'not there yet');
  assertEquals(await d.generationCost('gen-1/x', new AbortController().signal), 0.0001526);
  assertEquals(seen.length, 2, 'one request per lookup: the job owns the schedule');
  assertEquals(seen[0].url, 'https://openrouter.ai/api/v1/generation?id=gen-1%2Fx');
  assertEquals(seen[0].authorization, 'Bearer fake-config');
  assert(seen.every((s) => (s.method ?? 'GET') === 'GET'));
});
Deno.test('credits: any other answer, an abort or a missing key is an unknown cost, never a throw', async () => {
  for (const response of [new Response('{}', { status: 401 }), new Response('{"data":{"total_cost":"0.1"}}'), new Response('{"data":{"total_cost":-1}}'), new Response('not json')]) {
    const f = fixture();
    let calls = 0;
    f.runtime.fetch = () => {
      calls++;
      return Promise.resolve(response);
    };
    const d = createDependencies(request(), f.runtime);
    await d.requireUser(request());
    assertEquals(await d.generationCost('gen', new AbortController().signal), null);
    assertEquals(calls, 1);
  }
  const f = fixture();
  f.runtime.fetch = (_url: unknown, init: RequestInit) => Promise.reject(init.signal?.reason ?? new Error('aborted'));
  const d = createDependencies(request(), f.runtime);
  const aborted = new AbortController();
  aborted.abort();
  assertEquals(await d.generationCost('gen', aborted.signal), null);
  const keyless = fixture();
  keyless.runtime.env = (key: string) => (key === 'OPENROUTER_API_KEY' ? undefined : 'fake-config');
  const k = createDependencies(request(), keyless.runtime);
  assertEquals(await k.generationCost('gen', new AbortController().signal), null);
  assertEquals(keyless.sent.length, 0);
});
Deno.test('credits: a late cost updates its own uncosted log row on the service client, for the verified owner', async () => {
  const f = fixture();
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  await d.telemetry.saveGenerationCost('row-1', 0.00042, { prompt_tokens: 3, cost_source: 'generation' });
  const update = f.calls.find((c) => c.table === 'model_call_logs');
  assert(update);
  assertEquals(update.side, 'service');
  assertEquals(update.op, 'update');
  assertEquals(update.value, { cost_usd: 0.00042, raw_usage: { prompt_tokens: 3, cost_source: 'generation' } });
  assertEquals(update.filters, [['eq', 'id', 'row-1'], ['eq', 'user_id', 'verified-owner'], ['is', 'cost_usd', null]]);
  f.setReply(() => ({ data: null, error: { message: 'denied' } }));
  await assertRejects(() => d.telemetry.saveGenerationCost('row-1', 0.1, {}));
});

// F150: the plan is read with the service client for the verified owner; the model rows carry min_plan.
Deno.test('plans: canonical billing eligibility is read with the service client for the verified owner only', async () => {
  const f = fixture();
  f.setReply((_side, table) =>
    table === 'billing_effective_profile_manual'
      ? { data: { plan: 'plus', plan_status: 'active', plan_period_end: null, status: 'active' }, error: null }
      : table === 'ai_models'
      ? { data: [{ model_id: 'test/model', efforts: [], is_default: true, tier: 1, min_plan: 'free' }], error: null }
      : { data: [], error: null }
  );
  const d = createDependencies(request(), f.runtime);
  await assertRejects(() => d.plan('verified-owner'), Error, 'Turn owner mismatch');
  await d.requireUser(request());
  // Owner 2026-10-15: admins bypass model plans; the admin answer is asked as the caller.
  assertEquals(await d.plan('verified-owner'), { plan: 'plus', plan_status: 'active', plan_period_end: null, status: 'active', admin: false });
  const adminCheck = f.calls.find((c) => c.table === 'is_platform_admin');
  assert(adminCheck, 'is_platform_admin is asked');
  assertEquals(adminCheck.side, 'caller');
  const read = f.calls.find((c) => c.table === 'billing_effective_profile_manual');
  assert(read);
  assertEquals(read.side, 'service');
  assertEquals(read.value, { p_user: 'verified-owner' });
  assert(read.signal, 'bounded');
  await d.models();
  const models = f.calls.find((c) => c.table === 'ai_models');
  assert(models?.columns?.split(',').includes('min_plan'), 'min_plan is selected');
});

Deno.test('Law attachment resolution uses verified links under the caller and preserves bill resolution', async () => {
  const f = fixture();
  const key = 'law-record:12345678-1234-1234-1234-123456789abc';
  f.setReply((_side, table) => {
    if (table === 'law_resolve_document_keys') return { data: [{ document_key: key, document_id: DOC_A }], error: null };
    if (table === 'documents') return { data: [{ id: DOC_B, document_key: 'bill:2026:1' }], error: null };
    return { data: [], error: null };
  });
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  assertEquals(new Set(await d.db.resolveDocumentIds({ keys: [key, 'bill:2026:1'], ids: [] })), new Set([DOC_A, DOC_B]));
  assertEquals(new Set(await d.db.indexedDocumentKeys([key, 'bill:2026:1'])), new Set([key, 'bill:2026:1']));
  const lookups = f.calls.filter(c => c.table === 'law_resolve_document_keys');
  assertEquals(lookups.length, 2);
  assert(lookups.every(c => c.side === 'caller'));
  assert(lookups.every(c => JSON.stringify(c.value) === JSON.stringify({ p_keys: [key] })));
  assert(f.calls.filter(c => c.table === 'documents').every(c => !JSON.stringify(c.filters).includes(key)));
});

Deno.test('Law resolution stays within twelve keys per RPC and never substitutes a metadata query on failure', async () => {
  const f = fixture();
  const keys = Array.from({ length: 13 }, (_, i) => `law-record:12345678-1234-1234-1234-${String(i).padStart(12, '0')}`);
  f.setReply((_side, table, _op, value) => ({ data: table === 'law_resolve_document_keys' ? (value as { p_keys: string[] }).p_keys.map(document_key => ({ document_key, document_id: DOC_A })) : [], error: null }));
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  assertEquals(await d.db.resolveDocumentIds({ keys, ids: [] }), [DOC_A]);
  assertEquals(f.calls.filter(c => c.table === 'law_resolve_document_keys').map(c => (c.value as { p_keys: string[] }).p_keys.length), [12, 1]);
  f.setReply(() => ({ data: null, error: { message: 'Denied' } }));
  await assertRejects(() => d.db.resolveDocumentIds({ keys: [keys[0]], ids: [] }), Error, 'Research service unavailable');
  assertEquals(f.calls.filter(c => c.table === 'documents').length, 0);
});

Deno.test('generic record links use caller resolver, preserve partial ready IDs and never query legacy keys', async () => {
  const f = fixture();
  const key = 'desk-record:["national","Parliamentary Question Database","234"]';
  f.setReply((_side, table) => ({ data: table === 'record_resolve_document_keys' ? [
    { document_key: key, document_id: DOC_A, coverage: 'partial' },
    { document_key: key, document_id: null, coverage: 'partial' },
  ] : [], error: null }));
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  assertEquals(await d.db.resolveDocumentIds({ keys: [key], ids: [] }), [DOC_A]);
  assertEquals(await d.db.indexedDocumentKeys([key]), []);
  assert(f.calls.filter(c => c.table === 'record_resolve_document_keys').every(c => c.side === 'caller'));
  assertEquals(f.calls.filter(c => c.table === 'documents').length, 0);
});

Deno.test('stored row resolution returns authoritative tuple, not a stale browser/legacy key', async () => {
 const f=fixture();
 f.setReply((_side,table)=>({data:table==='desk_rows'?{tier:'national',feature:'Bills',row_key:'1',row:{id:'1'},record_text:'Bill',document_key:'bill:2026:old',snapshot_at:'2026-10-28'}:[],error:null}));
 const d=createDependencies(request(),f.runtime);await d.requireUser(request());
 const row=await d.db.findDeskRow('national','Bills','1');
 assertEquals(row?.document_key,'desk-record:["national","Bills","1"]');
});

Deno.test('persona runtime fetches the next published revision each turn and confines RPCs to the verified owner', async () => {
  const f = fixture();
  let active = { id: 'v1', text: '  Active π\n ' };
  f.setReply((_side, table, _op, value) => {
    if (table === 'user_profiles') return {data:{persona:'academic'},error:null};
    if (table === 'persona_published_access') return {data:true,error:null};
    if (table === 'persona_active') {
      assertEquals((value as Record<string,unknown>).p_actor,'verified-owner');
      assertEquals((value as Record<string,unknown>).p_persona,'academic');
      return {data:active,error:null};
    }
    return {data:false,error:null};
  });
  const d = createDependencies(request(), f.runtime);
  await d.requireUser(request());
  const diagnostics: unknown[] = [];
  assertEquals(await d.persona('verified-owner',undefined,undefined,(m: unknown)=>diagnostics.push(m)), active.text);
  active = {id:'v2',text:'New active'};
  assertEquals(await d.persona('verified-owner'), 'New active');
  assertEquals(f.calls.filter(c=>c.table==='persona_active').length,2);
  assertEquals(await d.canEditPersona?.('verified-owner'), false);
  await assertRejects(() => d.persona('verified-owner',undefined,'Unauthorized override'));
  assertEquals(await d.persona('verified-owner','upsc_aspirant'), 'New active');
  assertEquals((diagnostics[0] as {version:string}).version,'v1');
  await assertRejects(()=>d.persona('foreign'));
});
Deno.test('ordinary callers keep the preexisting trimmed bundled system prompt and cannot test overrides', async () => {
  const f=fixture();
  f.setReply((_side,table)=>({data:table==='user_profiles'?{persona:'academic'}:false,error:null}));
  const d=createDependencies(request(),{...f.runtime,readPersona:()=>Promise.resolve('  Bundled\n ')});
  await d.requireUser(request());
  assertEquals(await d.persona('verified-owner'),'Bundled');
  assertEquals(f.calls.filter(c=>c.table==='persona_active').length,0);
  await assertRejects(()=>d.persona('verified-owner',undefined,'Malicious override'));
});

Deno.test('F264 one caller resolution retains partial IDs and unavailable direct documents', async () => {
  const f = fixture();
  const key = 'desk-record:["national","Questions","123"]';
  f.setReply((_side, table, _op, value) => ({ data: table === 'record_resolve_document_keys'
    ? (value as { p_keys: string[] }).p_keys.flatMap(k => k === key
      ? [{ document_key: k, document_id: DOC_A, coverage: 'partial' }, { document_key: k, document_id: null, coverage: 'partial' }]
      : [{ document_key: k, document_id: null, coverage: 'unavailable' }]) : [], error: null }));
  const d = createDependencies(request(), f.runtime); await d.requireUser(request());
  const result = await d.db.resolveDocumentScope({ keys: [key], ids: [DOC_B] });
  assertEquals(result.ids, [DOC_A]);
  assertEquals(result.byKey[key], { coverage: 'partial', ids: [DOC_A] });
  assertEquals(result.byKey[`document-id:${DOC_B}`], { coverage: 'unavailable', ids: [] });
  const calls = f.calls.filter(c => c.table === 'record_resolve_document_keys');
  assertEquals(calls.length, 1);
  assertEquals(calls[0].side, 'caller');
});

Deno.test('F264 combined resolution uses one record RPC where old scope and policy used three', async () => {
  const f = fixture();
  const key = 'desk-record:["national","Questions","123"]';
  f.setReply((_side, table, _op, value) => ({ data: table === 'record_resolve_document_keys'
    ? (value as { p_keys: string[] }).p_keys.map(k => ({ document_key: k, document_id: DOC_A, coverage: 'full' })) : [], error: null }));
  const d = createDependencies(request(), f.runtime); await d.requireUser(request());
  await d.db.indexedDocumentKeys([key]);
  await d.db.resolveDocumentIds({ keys: [key], ids: [DOC_B] });
  assertEquals(f.calls.filter(c => c.table === 'record_resolve_document_keys').length, 3);
  f.calls.length = 0;
  const result = await d.db.resolveDocumentScope({ keys: [key], ids: [DOC_B] });
  assertEquals(result.ids, [DOC_A]);
  assertEquals(f.calls.filter(c => c.table === 'record_resolve_document_keys').length, 1);
});

Deno.test('F264 one failing adapter does not discard another adapter’s ready IDs or assert absence', async () => {
  const f = fixture();
  const key = 'desk-record:["national","Questions","123"]';
  const law = 'law-record:12345678-1234-1234-1234-123456789abc';
  f.setReply((_side, table) => table === 'law_resolve_document_keys'
    ? { data: null, error: { message: 'unavailable' } }
    : table === 'record_resolve_document_keys'
    ? { data: [{ document_key: key, document_id: DOC_A, coverage: 'partial' }], error: null }
    : { data: [], error: null });
  const d = createDependencies(request(), f.runtime); await d.requireUser(request());
  const result = await d.db.resolveDocumentScope({ keys: [key, law, 'bill:missing'], ids: [] });
  assertEquals(result.ids, [DOC_A]);
  assertEquals(result.byKey[key], { coverage: 'partial', ids: [DOC_A] });
  assertEquals(result.byKey[law], undefined);
  assertEquals(result.byKey['bill:missing'], undefined);
});

Deno.test('F264 aborted scope lookup propagates cancellation before any adapter call', async () => {
  const f = fixture(); const d = createDependencies(request(), f.runtime); await d.requireUser(request());
  const controller = new AbortController(); controller.abort();
  await assertRejects(() => d.db.resolveDocumentScope({ keys: ['bill:missing'], ids: [], signal: controller.signal }));
  assertEquals(f.calls.filter(c => c.table === 'documents').length, 0);
});

Deno.test('F264 a failed record batch preserves ready IDs from a separate batch', async () => {
  const f = fixture(); const keys = Array.from({ length: 25 }, (_, i) => `desk-record:["national","Questions","${i}"]`);
  f.setReply((_side, table, _op, value) => {
    if (table !== 'record_resolve_document_keys') return { data: [], error: null };
    const batch = (value as { p_keys: string[] }).p_keys;
    return batch.length === 24 ? { data: null, error: { message: 'batch failed' } }
      : { data: [{ document_key: batch[0], document_id: DOC_A, coverage: 'full' }], error: null };
  });
  const d = createDependencies(request(), f.runtime); await d.requireUser(request());
  const result = await d.db.resolveDocumentScope({ keys, ids: [] });
  assertEquals(result.ids, [DOC_A]);
  assertEquals(result.byKey[keys[0]], undefined);
  assertEquals(result.byKey[keys[24]], { coverage: 'full', ids: [DOC_A] });
});

Deno.test('F264 in-flight scope cancellation propagates and stops waiting for adapter', async () => {
  const f = fixture(); f.setReply((_side, table) => table === 'record_resolve_document_keys' ? new Promise(() => {}) : { data: [], error: null });
  const d = createDependencies(request(), f.runtime); await d.requireUser(request());
  const controller = new AbortController();
  const pending = d.db.resolveDocumentScope({ keys: ['desk-record:["national","Questions","1"]'], ids: [], signal: controller.signal });
  await Promise.resolve(); controller.abort();
  await assertRejects(() => pending);
});

// F288: the hybrid switch, the budgets and the fallback, as wired in index.ts.
const NCLT_FEATURE = 'NCLT / NCLAT (Insolvency)';
const nclt = { query: 'secret insolvency question', desk_tier: 'national', desk_feature: NCLT_FEATURE };
const chunkRow = (id: string) => ({ id, document_id: 'doc-a', title: 'Order', content: 'Evidence', char_from: 0, char_to: 8 });

function hybridRig(flag: unknown, over: { hybrid?: () => unknown; vector?: () => unknown } = {}) {
  resetHybridFlagCache();
  const f = fixture(), c = embeddingContext();
  let embeds = 0;
  f.runtime.fetch = () => {
    embeds++;
    return Promise.resolve(new Response(JSON.stringify(vector())));
  };
  f.setReply((_side, table) => {
    if (table === 'app_flags') return { data: flag === undefined ? null : { value: flag }, error: null };
    if (table === 'match_documents_hybrid') return over.hybrid ? over.hybrid() : { data: [chunkRow('h1')], error: null };
    if (table === 'match_documents') return over.vector ? over.vector() : { data: [chunkRow('v1')], error: null };
    if (table === 'documents') return { data: [{ id: 'doc-a', metadata: { document_role: 'as_introduced' } }], error: null };
    return { data: [], error: null };
  });
  const paths: unknown[] = [];
  const context = { ...c.context, onPath: (info: unknown) => paths.push(info) };
  const names = () => f.calls.map((x) => x.table).filter((t) => t === 'match_documents' || t === 'match_documents_hybrid');
  return { f, c, context, paths, names, embeds: () => embeds };
}
/** Lets the promise chain behind a fired timer (abort, rejection, the next call) run under FakeTime. */
async function flush() {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}
async function captureLogs<T>(run: () => Promise<T>): Promise<{ result: T; lines: string[] }> {
  const original = console.log, lines: string[] = [];
  console.log = (line: unknown) => void lines.push(String(line));
  try {
    return { result: await run(), lines };
  } finally {
    console.log = original;
  }
}

Deno.test('F288 wiring: switch absent: the plain match_documents call, the flag read on the caller client with its own bound', async () => {
  const r = hybridRig(undefined);
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  const chunks = await d.searchDocuments(nclt, undefined, r.context);
  assertEquals(r.names(), ['match_documents']);
  assertEquals(chunks.map((x: { id: string }) => x.id), ['v1']);
  const sent = r.f.calls.find((x) => x.table === 'match_documents')!.value as Record<string, unknown>;
  assertEquals('query_text' in sent, false);
  const read = r.f.calls.find((x) => x.table === 'app_flags')!;
  assertEquals(read.side, 'caller');
  assertEquals(read.columns, 'value');
  assertEquals(read.filters, [['eq', 'key', 'hybrid_search']]);
  assert(read.signal, 'bounded');
  assertEquals(r.paths, []);
});

Deno.test('F288 wiring: switch on and healthy: hybrid only, role hydration applied, query_text sent', async () => {
  const r = hybridRig({ enabled: true });
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  const chunks = await d.searchDocuments(nclt, undefined, r.context);
  assertEquals(r.names(), ['match_documents_hybrid']);
  assertEquals(chunks[0].document_role, 'as_introduced');
  const sent = r.f.calls.find((x) => x.table === 'match_documents_hybrid')!.value as Record<string, unknown>;
  assertEquals(sent.query_text, 'secret insolvency question');
  assertEquals(sent.p_desk_feature, NCLT_FEATURE);
  assertEquals(r.paths, [{ path: 'hybrid' }]);
});

Deno.test('F288 wiring: hybrid errors: vector rows come back hydrated, the query is embedded once, the log has no query text', async () => {
  const r = hybridRig({ enabled: true }, { hybrid: () => ({ data: null, error: { message: 'secret insolvency question failed', code: '57014' } }) });
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  const { result: chunks, lines } = await captureLogs<{ id: string; document_role?: string }[]>(() => d.searchDocuments(nclt, undefined, r.context));
  assertEquals(r.names(), ['match_documents_hybrid', 'match_documents']);
  assertEquals(chunks.map((x) => x.id), ['v1']);
  assertEquals(chunks[0].document_role, 'as_introduced', 'fallback rows pass the same hydration');
  assertEquals(r.embeds(), 1);
  const fallbackLog = lines.map((l) => JSON.parse(l)).find((l) => l.event === 'research.hybrid_fallback');
  assert(fallbackLog, 'a fallback is logged');
  assertEquals(fallbackLog.reason, 'error');
  assertEquals(fallbackLog.code, '57014');
  assertEquals(fallbackLog.scope, 'nclt', 'the log says which kind of switch served the search');
  assert(typeof fallbackLog.hybrid_ms === 'number' && typeof fallbackLog.fallback_ms === 'number');
  assertEquals(lines.join('\n').includes('secret insolvency'), false, 'no query text in any log line');
  assertEquals(JSON.stringify(r.paths).includes('secret'), false);
  assertEquals((r.paths[0] as { path: string }).path, 'hybrid_fallback');
});

Deno.test('F393 wiring: a fallback on another desk is logged with scope desk, never the desk or the question', async () => {
  const REG = 'Regulatory Body Watch (RBI SEBI TRAI CCI)';
  const r = hybridRig(undefined);
  r.f.setReply((_side, table) =>
    table === 'hybrid_search_desks' ? { data: { enabled: true, hybrid_ms: null, fallback_ms: null }, error: null } :
    table === 'match_documents_hybrid' ? { data: null, error: { message: 'secret desk failure', code: '57014' } } :
    table === 'match_documents' ? { data: [chunkRow('v1')], error: null } :
    table === 'documents' ? { data: [{ id: 'doc-a', metadata: {} }], error: null } : { data: [], error: null }
  );
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  const { lines } = await captureLogs<{ id: string }[]>(() => d.searchDocuments({ ...nclt, desk_feature: REG }, undefined, r.context));
  assertEquals(r.names(), ['match_documents_hybrid', 'match_documents']);
  const fallbackLog = lines.map((l) => JSON.parse(l)).find((l) => l.event === 'research.hybrid_fallback');
  assert(fallbackLog, 'a fallback is logged');
  assertEquals(fallbackLog.scope, 'desk');
  const all = lines.join('\n');
  assertEquals(all.includes('Regulatory') || all.includes('secret'), false);
});

Deno.test('F288 wiring: the hybrid call gets 2,500 ms and the fallback its own 4,000 ms, not what is left', async () => {
  using time = new FakeTime();
  const never = () => new Promise(() => {});
  const r = hybridRig({ enabled: true }, { hybrid: never, vector: never });
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  const pending = d.searchDocuments(nclt, undefined, r.context).then(() => 'resolved', (e: unknown) => e);
  await time.tickAsync(2_499);
  await flush();
  assertEquals(r.names(), ['match_documents_hybrid'], 'hybrid still running');
  await time.tickAsync(1);
  await flush();
  assertEquals(r.names(), ['match_documents_hybrid', 'match_documents'], 'fallback starts when hybrid is cut off');
  assert(r.f.calls.find((x) => x.table === 'match_documents_hybrid')!.signal!.aborted, 'the hybrid fetch is cancelled');
  await time.tickAsync(3_999);
  await flush();
  assertEquals(r.f.calls.filter((x) => x.table === 'match_documents')[0].signal!.aborted, false, 'fallback has its full budget');
  await time.tickAsync(1);
  await flush();
  assertEquals((await pending as { status: number }).status, 503, 'a failed fallback fails the search as today');
});

Deno.test('F288 wiring: budgets come from the flag row, clamped', async () => {
  using time = new FakeTime();
  const never = () => new Promise(() => {});
  const r = hybridRig({ enabled: true, hybrid_ms: 100, fallback_ms: 1_500 }, { hybrid: never, vector: never });
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  const pending = d.searchDocuments(nclt, undefined, r.context).then(() => 'resolved', (e: unknown) => e);
  await time.tickAsync(499);
  await flush();
  assertEquals(r.names(), ['match_documents_hybrid'], '100 is clamped up to 500');
  await time.tickAsync(1);
  await flush();
  assertEquals(r.names().length, 2);
  await time.tickAsync(1_499);
  await flush();
  assertEquals(r.f.calls.filter((x) => x.table === 'match_documents')[0].signal!.aborted, false);
  await time.tickAsync(1);
  await flush();
  assertEquals((await pending as { status: number }).status, 503);
});

Deno.test('F288 wiring: an unreadable switch is off: plain search succeeds, the failure kind is logged without detail', async () => {
  const r = hybridRig(undefined);
  r.f.setReply((_side, table) =>
    table === 'app_flags' ? { data: null, error: { message: 'PRIVATE flag failure' } } :
    table === 'match_documents' ? { data: [chunkRow('v1')], error: null } :
    table === 'documents' ? { data: [{ id: 'doc-a', metadata: {} }], error: null } : { data: [], error: null }
  );
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  const { result: chunks, lines } = await captureLogs<{ id: string; document_role?: string }[]>(() => d.searchDocuments(nclt, undefined, r.context));
  assertEquals(r.names(), ['match_documents']);
  assertEquals(chunks.length, 1);
  const failure = lines.map((l) => JSON.parse(l)).find((l) => l.event === 'research.hybrid_flag_read_failed');
  assert(failure);
  assertEquals(Object.keys(failure).filter((k) => k !== 't' && k !== 'event'), ['kind', 'scope']);
  assertEquals(failure.scope, 'nclt');
  assertEquals(lines.join('\n').includes('PRIVATE'), false);
});
Deno.test('F393 wiring: an unreadable per-desk switch is off, and its log line carries a label for the kind of switch, never the desk or the question', async () => {
  const REG = 'Regulatory Body Watch (RBI SEBI TRAI CCI)';
  const r = hybridRig(undefined);
  r.f.setReply((_side, table) =>
    table === 'hybrid_search_desks' ? { data: null, error: { message: 'PRIVATE desk failure' } } :
    table === 'match_documents' ? { data: [chunkRow('v1')], error: null } :
    table === 'documents' ? { data: [{ id: 'doc-a', metadata: {} }], error: null } : { data: [], error: null }
  );
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  const { result: chunks, lines } = await captureLogs<{ id: string }[]>(() => d.searchDocuments({ ...nclt, desk_feature: REG }, undefined, r.context));
  assertEquals(r.names(), ['match_documents']);
  assertEquals(chunks.length, 1);
  const failure = lines.map((l) => JSON.parse(l)).find((l) => l.event === 'research.hybrid_flag_read_failed');
  assert(failure);
  assertEquals(Object.keys(failure).filter((k) => k !== 't' && k !== 'event'), ['kind', 'scope']);
  assertEquals(failure.scope, 'desk');
  const all = lines.join('\n');
  assertEquals(all.includes('PRIVATE') || all.includes('Regulatory') || all.includes('secret insolvency question'), false);
});

Deno.test('F288 wiring: the switch is read once across searches within the cache window', async () => {
  const r = hybridRig({ enabled: true });
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  await d.searchDocuments(nclt, undefined, r.context);
  await d.searchDocuments(nclt, undefined, r.context);
  assertEquals(r.f.calls.filter((x) => x.table === 'app_flags').length, 1);
  assertEquals(r.names(), ['match_documents_hybrid', 'match_documents_hybrid']);
});

Deno.test('F288 wiring: a search with no desk, or with document ids, never reads a switch', async () => {
  const r = hybridRig({ enabled: true });
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  await d.searchDocuments({ query: 'Q' }, undefined, r.context);
  await d.searchDocuments(nclt, ['doc-a'], r.context);
  await d.searchDocuments({ ...nclt, desk_feature: 'Parliamentary Questions' }, ['doc-a'], r.context);
  assertEquals(r.f.calls.some((x) => x.table === 'app_flags' || x.table === 'hybrid_search_desks'), false);
  assertEquals(r.names(), ['match_documents', 'match_documents', 'match_documents']);
});

Deno.test('F393 wiring: another desk reads its own row in hybrid_search_desks, not app_flags; no row is off; NCLT still reads app_flags', async () => {
  const REG = 'Regulatory Body Watch (RBI SEBI TRAI CCI)';
  const r = hybridRig(undefined);
  let desksRow: unknown = null;
  r.f.setReply((_side, table) => {
    if (table === 'hybrid_search_desks') return { data: desksRow, error: null };
    if (table === 'app_flags') return { data: { value: { enabled: false } }, error: null };
    if (table === 'match_documents_hybrid') return { data: [chunkRow('h1')], error: null };
    if (table === 'match_documents') return { data: [chunkRow('v1')], error: null };
    if (table === 'documents') return { data: [{ id: 'doc-a', metadata: {} }], error: null };
    return { data: [], error: null };
  });
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  const reg = { ...nclt, desk_feature: REG };
  await d.searchDocuments(reg, undefined, r.context);
  assertEquals(r.names(), ['match_documents'], 'no row: vector only');
  const read = r.f.calls.find((x) => x.table === 'hybrid_search_desks')!;
  assertEquals(read.side, 'caller');
  assertEquals(read.columns, 'enabled,hybrid_ms,fallback_ms');
  assertEquals(read.filters, [['eq', 'desk_feature', REG]]);
  assert(read.signal, 'bounded');
  assertEquals(r.f.calls.some((x) => x.table === 'app_flags'), false, 'the global NCLT row is not read for another desk');
  resetHybridFlagCache();
  desksRow = { enabled: true, hybrid_ms: null, fallback_ms: null };
  await d.searchDocuments(reg, undefined, r.context);
  assertEquals(r.names(), ['match_documents', 'match_documents_hybrid'], 'an enabled row: hybrid, default budgets');
  await d.searchDocuments(nclt, undefined, r.context);
  assertEquals(r.f.calls.filter((x) => x.table === 'app_flags').length, 1, 'NCLT reads the app_flags row');
  assertEquals(r.names(), ['match_documents', 'match_documents_hybrid', 'match_documents'], 'NCLT is off by its own row');
});

Deno.test('F288 wiring: Stop during the hybrid call starts no fallback', async () => {
  const r = hybridRig({ enabled: true }, { hybrid: () => new Promise(() => {}) });
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  const pending = d.searchDocuments(nclt, undefined, r.context);
  while (!r.names().includes('match_documents_hybrid')) await new Promise((resolve) => setTimeout(resolve, 1));
  r.c.controller.abort(new Error('stopped'));
  await assertRejects(() => pending, Error, 'stopped');
  assertEquals(r.names(), ['match_documents_hybrid']);
});

Deno.test('F288 wiring: hybrid answers but role hydration fails: no second search, the search fails as hydration does today', async () => {
  const r = hybridRig({ enabled: true });
  r.f.setReply((_side, table) =>
    table === 'app_flags' ? { data: { value: { enabled: true } }, error: null } :
    table === 'match_documents_hybrid' ? { data: [chunkRow('h1')], error: null } :
    table === 'match_documents' ? { data: [chunkRow('v1')], error: null } :
    table === 'documents' ? { data: null, error: { message: 'documents unavailable' } } : { data: [], error: null }
  );
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  const err = await d.searchDocuments(nclt, undefined, r.context).then(() => null, (e: unknown) => e) as { status?: number } | null;
  assertEquals(err?.status, 503, 'the generic service error, as a hydration failure gives today');
  assertEquals(r.names(), ['match_documents_hybrid'], 'no match_documents call');
  assertEquals(r.paths, []);
});

Deno.test('F288 wiring: a Stop during the flag read is not cached as unreadable: the next search still sees the switch on', async () => {
  const r = hybridRig({ enabled: true });
  let release!: () => void;
  const slow = new Promise((resolve) => (release = () => resolve({ data: { value: { enabled: true } }, error: null })));
  r.f.setReply((_side, table) =>
    table === 'app_flags' ? slow :
    table === 'match_documents_hybrid' ? { data: [chunkRow('h1')], error: null } :
    table === 'documents' ? { data: [{ id: 'doc-a', metadata: {} }], error: null } : { data: [], error: null }
  );
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  const first = d.searchDocuments(nclt, undefined, r.context);
  const firstOutcome = first.then(() => 'resolved', (e: unknown) => e);
  while (!r.f.calls.some((x) => x.table === 'app_flags')) await new Promise((resolve) => setTimeout(resolve, 1));
  r.c.controller.abort(new Error('stopped'));
  release();
  assertEquals(((await firstOutcome) as Error).message, 'stopped');
  assertEquals(r.names(), [], 'the stopped turn starts no search call');
  const second = await d.searchDocuments(nclt, undefined, embeddingContext().context);
  assertEquals(second.map((x: { id: string }) => x.id), ['h1']);
  assertEquals(r.names(), ['match_documents_hybrid'], 'hybrid, so the switch was read as on');
  assertEquals(r.f.calls.filter((x) => x.table === 'app_flags').length, 1, 'one read served both searches');
});

Deno.test('F288 wiring: a flag read that never answers is cut off at 500 ms, not the search bound; the search then runs vector-only', async () => {
  using time = new FakeTime();
  const r = hybridRig(undefined);
  r.f.runtime.timeoutMs = 4_000; // production's network bound; the fixture's default is 15 ms
  r.f.setReply((_side, table) =>
    table === 'app_flags' ? new Promise(() => {}) :
    table === 'match_documents' ? { data: [chunkRow('v1')], error: null } :
    table === 'documents' ? { data: [{ id: 'doc-a', metadata: {} }], error: null } : { data: [], error: null }
  );
  const d = createDependencies(request(), r.f.runtime);
  await d.requireUser(request());
  const { result, lines } = await captureLogs(async () => {
    const pending = d.searchDocuments(nclt, undefined, r.context);
    await time.tickAsync(499);
    await flush();
    assertEquals(r.names(), [], 'still waiting on the flag at 499 ms');
    await time.tickAsync(1);
    await flush();
    assertEquals(r.names(), ['match_documents'], 'the search starts at 500 ms');
    return await pending;
  });
  assertEquals(result.map((x: { id: string }) => x.id), ['v1']);
  assert(lines.map((l) => JSON.parse(l)).some((l) => l.event === 'research.hybrid_flag_read_failed'), 'the failure is logged');
});
