import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1.0.19';
import {
  chatPayload,
  checkReply,
  extraction,
  MemStore,
  modelClaim,
  NOW,
  SESSION,
  USER,
  wav,
} from '../factcheck/testkit.ts';
import { type GuestDeps, handleGuestLiveTv } from './handler.ts';

const EDGE_KEY = 'test-only-edge-proxy-key-with-32-bytes';
const active = { id: SESSION, status: 'active', started_at: new Date(NOW).toISOString(), remaining_ms: 300_000 };

function setup() {
  const store = new MemStore();
  store.sessions[0].channel_id = 'sansad-tv';
  store.sessions[0].video_id = 'nic-lstv';
  const calls: string[] = [];
  const operations: string[] = [];
  const deps: GuestDeps = {
    edgeKey: EDGE_KEY,
    apiKey: 'fixture-provider-key',
    store,
    access: (_browser, operation) => {
      operations.push(operation);
      return Promise.resolve(active);
    },
    saveLine: (line) => {
      store.savedLines.push(line);
      return Promise.resolve();
    },
    fetch: (_url, opts) => {
      const request = opts.body instanceof FormData ? '(audio)' : String(opts.body);
      calls.push(request);
      if (request === '(audio)') return Promise.resolve(Response.json({ text: 'Crime fell last year.' }));
      if (calls.length === 2) {
        return Promise.resolve(
          Response.json(chatPayload(extraction([modelClaim({ quote: 'Crime fell last year.' })]))),
        );
      }
      return Promise.resolve(Response.json(checkReply('SUPPORTED', 'The official report shows a decline.', {
        citations: ['https://example.test/report'],
      })));
    },
    logModelCall: () => Promise.resolve(),
    now: () => NOW,
  };
  return { deps, store, calls, operations };
}

function request(body: unknown, method = 'POST', key = EDGE_KEY) {
  return new Request('http://localhost/guest-live-tv', {
    method,
    headers: { 'x-f556-edge-key': key, 'x-f556-browser': USER, 'content-type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
}

function audioRequest() {
  return new Request('http://localhost/guest-live-tv', {
    method: 'POST',
    headers: {
      'x-f556-edge-key': EDGE_KEY,
      'x-f556-browser': USER,
      'content-type': 'audio/wav',
      'x-f556-seq': '150000',
    },
    body: new Uint8Array(wav()),
  });
}

Deno.test('guest work accepts only the same-origin backend proxy credential', async () => {
  const t = setup();
  assertEquals((await handleGuestLiveTv(request({}, 'POST', 'invalid'), t.deps)).status, 401);
  assertEquals(t.operations, []);
  assertEquals(t.calls, []);
});

Deno.test('guest audio, extraction and verification use the guest store and gate each provider call', async () => {
  const t = setup();
  t.store.savedLines.push({
    user_id: USER,
    session_id: SESSION,
    seq: 140000,
    text: 'Earlier spoken context.',
    overlap_ms: 0,
  });
  const speech = await handleGuestLiveTv(audioRequest(), t.deps);
  assertEquals(speech.status, 200);
  assertEquals((await speech.json()).text, 'Crime fell last year.');
  const picked = await handleGuestLiveTv(
    request({
      action: 'extract',
      seq: 150000,
      turn: { text: 'Untrusted browser text' },
    }),
    t.deps,
  );
  assertEquals(picked.status, 200);
  const claims = (await picked.json()).claims;
  assertEquals(claims.length, 1);
  assertStringIncludes(t.calls[1], 'Crime fell last year.');
  assertStringIncludes(t.calls[1], 'Earlier spoken context.');
  assertEquals(t.calls[1].includes('Untrusted browser text'), false);
  const check = await handleGuestLiveTv(request({ action: 'check', claim_id: claims[0].id }), t.deps);
  assertEquals(check.status, 200);
  assertEquals((await check.json()).verdict, 'supported');
  const saved = await (await handleGuestLiveTv(request(null, 'GET'), t.deps)).json();
  assertEquals(saved.claims[0].id, claims[0].id);
  assertEquals(saved.claims[0].user_id, undefined);
  assertEquals(t.operations.filter((type) => type !== 'view'), ['transcription', 'claim_extraction', 'claim_check']);
});

Deno.test('an already expired, stopped or disabled session has no provider work', async () => {
  for (const status of ['expired', 'ended', 'disabled', 'budget_exhausted']) {
    const t = setup();
    t.deps.access = (_browser, type) => Promise.resolve(type === 'view' ? active : { status });
    const res = await handleGuestLiveTv(audioRequest(), t.deps);
    assertEquals((await res.json()).status, status);
    assertEquals(t.calls, []);
  }
});

Deno.test('a check retry cannot use the first attempt’s reservation', async () => {
  const t = setup();
  const claim = t.store.add();
  let attempts = 0;
  t.deps.access = (_browser, type) => {
    if (type === 'view') return Promise.resolve(active);
    attempts += 1;
    return Promise.resolve(attempts === 1 ? active : { status: 'budget_exhausted' });
  };
  let sent = 0;
  t.deps.fetch = () => {
    sent += 1;
    return Promise.resolve(Response.json(chatPayload('unusable response')));
  };
  const res = await handleGuestLiveTv(request({ action: 'check', claim_id: claim.id }), t.deps);
  assertEquals((await res.json()).status, 'budget_exhausted');
  assertEquals(attempts, 2);
  assertEquals(sent, 1);
});
