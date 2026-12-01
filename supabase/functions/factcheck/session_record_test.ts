// F496: the start records the client platform, and the stop records why the session ended.
import { assertEquals } from 'jsr:@std/assert@1';
import { handleFactcheck } from './handler.ts';
import { captureLogs, type Harness, harness, jsonRequest, SESSION, USER, VIDEO } from './testkit.ts';

const startBody = (o: Record<string, unknown> = {}) => ({
  action: 'start',
  video_id: VIDEO,
  channel_id: 'aaj-tak',
  video_kind: 'live',
  minutes: 5,
  ...o,
});
const stop = (o: Record<string, unknown> = {}) => jsonRequest({ action: 'stop', session_id: SESSION, ...o });
const calls = (h: Harness, name: string) => h.rpcCalls.filter((c) => c.name === name);
const at = (h: Harness, name: string) => h.events.indexOf(`rpc:${name}`);
const recorded = (h: Harness) => calls(h, 'factcheck_set_platform').map((c) => c.args.p_platform);

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Safari/604.1';
const IPAD_UA = 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Safari/604.1';
const IPOD_UA = 'Mozilla/5.0 (iPod touch; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';
const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15';

// ---- start: the platform ---------------------------------------------------------------------------------------------

Deno.test('F496: a stated platform is recorded on the new session, after the start and before the capture route', async () => {
  for (const platform of ['ios', 'android', 'desktop']) {
    // Headers that say desktop (or nothing), so the stated value stands.
    const h = harness();
    const res = await handleFactcheck(jsonRequest(startBody({ platform, capture: 'element' })), h.deps);
    assertEquals(res.status, 200, platform);
    assertEquals(calls(h, 'factcheck_set_platform'), [{
      name: 'factcheck_set_platform',
      args: { p_session_id: SESSION, p_user_id: USER, p_platform: platform },
    }], platform);
    assertEquals(at(h, 'factcheck_start') < at(h, 'factcheck_set_platform'), true);
    assertEquals(at(h, 'factcheck_set_platform') < at(h, 'factcheck_set_capture'), true);
    // The platform never reaches factcheck_start (its signature is unchanged) and is not added to the answer.
    assertEquals(Object.hasOwn(calls(h, 'factcheck_start')[0].args, 'p_platform'), false);
    assertEquals(Object.hasOwn(await res.json(), 'platform'), false);
  }
});

Deno.test('F496: with no stated platform it is derived from the request headers', async () => {
  const cases: [Record<string, string>, string][] = [
    [{}, 'desktop'],
    [{ 'user-agent': WINDOWS_UA }, 'desktop'],
    [{ 'user-agent': MAC_UA }, 'desktop'],
    [{ 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"Windows"' }, 'desktop'],
    [{ 'sec-ch-ua-platform': '"macOS"' }, 'desktop'],
    [{ 'user-agent': IPHONE_UA }, 'ios'],
    [{ 'user-agent': IPAD_UA }, 'ios'],
    [{ 'user-agent': IPOD_UA }, 'ios'],
    [{ 'sec-ch-ua-platform': '"iOS"' }, 'ios'],
    [{ 'user-agent': ANDROID_UA }, 'android'],
    [{ 'sec-ch-ua-platform': '"Android"' }, 'android'],
    [{ 'sec-ch-ua-platform': 'Android' }, 'android'],
    [{ 'sec-ch-ua-mobile': '?1', 'sec-ch-ua-platform': '"Android"', 'user-agent': ANDROID_UA }, 'android'],
    // A mobile client hint with no operating system named: only Chromium sends client hints, and on phones that is Android.
    [{ 'sec-ch-ua-mobile': '?1' }, 'android'],
  ];
  for (const [headers, want] of cases) {
    const h = harness();
    const res = await handleFactcheck(jsonRequest(startBody(), headers), h.deps);
    assertEquals(res.status, 200, JSON.stringify(headers));
    assertEquals(recorded(h), [want], JSON.stringify(headers));
  }
});

Deno.test('F496: when the stated platform and the headers disagree, a phone in the headers wins, otherwise the field', async () => {
  const cases: [string, Record<string, string>, string][] = [
    // The headers say ios or android: a phone cannot be a desktop, and the header wins over the field.
    ['desktop', { 'user-agent': IPHONE_UA }, 'ios'],
    ['android', { 'user-agent': IPHONE_UA }, 'ios'],
    ['desktop', { 'user-agent': ANDROID_UA }, 'android'],
    ['ios', { 'sec-ch-ua-platform': '"Android"' }, 'android'],
    ['desktop', { 'sec-ch-ua-mobile': '?1' }, 'android'],
    // The headers say desktop: the field wins (an iPad asking for the desktop site sends a Mac User-Agent).
    ['ios', { 'user-agent': MAC_UA }, 'ios'],
    ['android', { 'user-agent': WINDOWS_UA, 'sec-ch-ua-platform': '"Windows"' }, 'android'],
    ['ios', {}, 'ios'],
  ];
  for (const [platform, headers, want] of cases) {
    const h = harness();
    const res = await handleFactcheck(jsonRequest(startBody({ platform }), headers), h.deps);
    assertEquals(res.status, 200, `${platform} ${JSON.stringify(headers)}`);
    assertEquals(recorded(h), [want], `${platform} ${JSON.stringify(headers)}`);
  }
});

Deno.test('F496: a platform other than ios, android or desktop is a 400 and never reaches the database', async () => {
  for (
    const platform of [null, 'iOS', 'IOS', 'mac', 'windows', '', 'ios ', 'unknown', 1, true, ['ios'], { p: 'ios' }]
  ) {
    const h = harness();
    const res = await handleFactcheck(jsonRequest(startBody({ platform })), h.deps);
    assertEquals(res.status, 400, JSON.stringify(platform));
    assertEquals((await res.json()).reason, 'bad_request');
    assertEquals(h.rpcCalls, []);
  }
});

Deno.test('F496: a refused start records no platform', async () => {
  const h = harness();
  h.rpcResult.factcheck_start = { data: { ok: false, reason: 'already_active', session_id: SESSION }, error: null };
  assertEquals((await handleFactcheck(jsonRequest(startBody({ platform: 'ios' })), h.deps)).status, 409);
  assertEquals(calls(h, 'factcheck_set_platform'), []);
});

Deno.test('F496: a platform that cannot be recorded is logged, and the start, its route and its sharing go on unchanged', async () => {
  const failures: [string, () => unknown][] = [
    ['error', () => ({ data: null, error: { code: '55000', message: 'already set' } })],
    ['missing function', () => ({ data: null, error: { code: 'PGRST202', message: 'not found' } })],
    ['not ok', () => ({ data: { ok: false }, error: null })],
    ['other platform', () => ({ data: { ok: true, client_platform: 'android' }, error: null })],
    ['throw', () => {
      throw new Error('network');
    }],
  ];
  for (const [label, fail] of failures) {
    for (const capture of ['microphone', 'tab', undefined]) {
      const h = harness({ livetvApiBase: 'https://app.example' });
      h.rpcImpl.factcheck_set_platform = fail as Harness['rpcImpl'][string];
      h.rpcImpl.factcheck_set_capture = (args) => ({ data: { ok: true, capture_route: args.p_capture }, error: null });
      const { result: res, lines } = await captureLogs(() =>
        handleFactcheck(jsonRequest(startBody({ platform: 'ios', video_kind: 'recorded', capture })), h.deps)
      );
      const name = `${label} ${capture}`;
      assertEquals(res.status, 200, name);
      const json = await res.json();
      assertEquals(json.session_id, SESSION, name);
      assertEquals(json.capture_route, capture ?? null, name);
      // Tried once, never settled; the route and the sharing step behave as without F496.
      assertEquals(calls(h, 'factcheck_set_platform').length, 1, name);
      assertEquals(calls(h, 'factcheck_settle'), [], name);
      assertEquals(calls(h, 'factcheck_stop'), [], name);
      assertEquals(calls(h, 'factcheck_set_capture').length, capture ? 1 : 0, name);
      assertEquals(Object.hasOwn(json, 'shareable'), capture !== 'microphone', name);
      const logged = lines.map((l) => JSON.parse(l)).find((e) => e.event === 'factcheck.platform_failed');
      assertEquals(logged?.session_id, SESSION, name);
      assertEquals(logged?.platform, 'ios', name);
    }
  }
});

// ---- stop: the end detail ---------------------------------------------------------------------------------------------

const END_DETAILS = [
  'user',
  'time_up',
  'no_speech',
  'no_sound',
  'silence',
  'interrupted',
  'stream_reloaded',
  'credits',
  'page_closed',
  'error',
];

Deno.test('F496: a stop with each end_detail settles through factcheck_stop with that detail and answers as before', async () => {
  for (const end_detail of END_DETAILS) {
    const h = harness();
    const { result: res, lines } = await captureLogs(() => handleFactcheck(stop({ end_detail }), h.deps));
    assertEquals(res.status, 200, end_detail);
    assertEquals(await res.json(), { minutes_used: 2, credits_charged: 1000, balance: 4000 }, end_detail);
    assertEquals(h.rpcCalls, [{
      name: 'factcheck_stop',
      args: { p_user: USER, p_session: SESSION, p_end_detail: end_detail },
    }], end_detail);
    const logged = JSON.parse(lines.find((l) => l.includes('"factcheck.stop"'))!);
    assertEquals(logged.end_detail, end_detail);
  }
});

Deno.test('F496: an unknown or malformed end_detail is ignored: the stop settles exactly as before, never a 400', async () => {
  for (
    const end_detail of [
      'sweep',
      'unrecorded',
      'USER',
      'user ',
      'closed',
      '',
      null,
      7,
      true,
      ['user'],
      { a: 'user' },
      'x'.repeat(5000),
    ]
  ) {
    const h = harness();
    const res = await handleFactcheck(stop({ end_detail }), h.deps);
    assertEquals(res.status, 200, JSON.stringify(end_detail));
    assertEquals(await res.json(), { minutes_used: 2, credits_charged: 1000, balance: 4000 });
    assertEquals(h.rpcCalls, [{ name: 'factcheck_settle', args: { p_user: USER, p_session: SESSION } }]);
  }
});

Deno.test('F496: a stop without end_detail is the old call, and end_reason is still only logged', async () => {
  const h = harness();
  const { result: res, lines } = await captureLogs(() => handleFactcheck(stop({ end_reason: 'time_up' }), h.deps));
  assertEquals(res.status, 200);
  assertEquals(h.rpcCalls, [{ name: 'factcheck_settle', args: { p_user: USER, p_session: SESSION } }]);
  const logged = JSON.parse(lines.find((l) => l.includes('"factcheck.stop"'))!);
  assertEquals([logged.end_reason, logged.end_detail], ['time_up', null]);
});

Deno.test('F496: a stop with an end_detail keeps the stop answers: repeat, not_found, and an unusable answer', async () => {
  const rep = harness();
  rep.rpcResult.factcheck_stop = {
    data: { ok: true, repeated: true, minutes_used: 2, credits_charged: 1000, balance: 4000 },
    error: null,
  };
  assertEquals((await handleFactcheck(stop({ end_detail: 'user' }), rep.deps)).status, 200);
  const missing = harness();
  missing.rpcResult.factcheck_stop = { data: { ok: false, reason: 'not_found' }, error: null };
  const res = await handleFactcheck(stop({ end_detail: 'user' }), missing.deps);
  assertEquals([res.status, (await res.json()).reason], [404, 'not_found']);
  const odd = harness();
  odd.rpcResult.factcheck_stop = { data: { ok: true }, error: null };
  assertEquals((await handleFactcheck(stop({ end_detail: 'user' }), odd.deps)).status, 500);
});

Deno.test('F496: a microphone session whose route was not recorded is settled with the end detail unrecorded', async () => {
  const h = harness();
  h.rpcImpl.factcheck_set_capture = () => ({ data: null, error: { code: 'XX000', message: 'down' } });
  const res = await handleFactcheck(jsonRequest(startBody({ capture: 'microphone', platform: 'ios' })), h.deps);
  assertEquals(res.status, 503);
  assertEquals((await res.json()).reason, 'capture_unrecorded');
  assertEquals(calls(h, 'factcheck_stop'), [{
    name: 'factcheck_stop',
    args: { p_user: USER, p_session: SESSION, p_end_detail: 'unrecorded' },
  }]);
  assertEquals(calls(h, 'factcheck_settle'), []);
  // The platform was recorded first, so the settled session still says where it ran.
  assertEquals(at(h, 'factcheck_set_platform') < at(h, 'factcheck_set_capture'), true);
});

// ---- F496: a stop never depends on release order ----------------------------------------------------------------------

// What the Supabase client returns when factcheck_stop is not there: PostgREST's PGRST202 (the function is not in its schema
// cache), or Postgres's 42883 (PostgREST knew it, the database no longer has it). index.ts keeps code and message.
const MISSING: [string, { code: string; message: string }][] = [
  ['PGRST202', {
    code: 'PGRST202',
    message: 'Could not find the function public.factcheck_stop(p_end_detail, p_session, p_user) in the schema cache',
  }],
  ['42883', { code: '42883', message: 'function public.factcheck_stop(uuid, uuid, text) does not exist' }],
];

Deno.test('F496: when factcheck_stop is missing, the stop logs once and settles through the old factcheck_settle', async () => {
  for (const [label, error] of MISSING) {
    const h = harness();
    h.rpcResult.factcheck_stop = { data: null, error };
    const { result: res, lines } = await captureLogs(() => handleFactcheck(stop({ end_detail: 'user' }), h.deps));
    assertEquals(res.status, 200, label);
    assertEquals(await res.json(), { minutes_used: 2, credits_charged: 1000, balance: 4000 }, label);
    assertEquals(h.rpcCalls, [
      { name: 'factcheck_stop', args: { p_user: USER, p_session: SESSION, p_end_detail: 'user' } },
      { name: 'factcheck_settle', args: { p_user: USER, p_session: SESSION } },
    ], label);
    const fallbacks = lines.map((l) => JSON.parse(l)).filter((e) => e.event === 'factcheck.stop_fallback');
    assertEquals(fallbacks.length, 1, label);
    assertEquals([fallbacks[0].session_id, fallbacks[0].code], [SESSION, label], label);
  }
});

Deno.test('F496: the fallback answers as the old stop does, not_found included', async () => {
  const h = harness();
  h.rpcResult.factcheck_stop = { data: null, error: MISSING[0][1] };
  h.rpcResult.factcheck_settle = { data: { ok: false, reason: 'not_found' }, error: null };
  const res = await handleFactcheck(stop({ end_detail: 'time_up' }), h.deps);
  assertEquals([res.status, (await res.json()).reason], [404, 'not_found']);
});

Deno.test('F496: any other factcheck_stop error behaves as before and never falls back', async () => {
  const cases: [{ code?: string; message?: string }, number][] = [
    [{ code: '55000', message: 'paused' }, 503],
    [{ code: '22023', message: 'bad' }, 400],
    [{ code: 'XX000', message: 'Could not find the function public.factcheck_stop' }, 500],
    [{ message: 'Could not find the function public.factcheck_stop' }, 500],
    [{ code: 'PGRST203', message: 'Could not choose the best candidate function' }, 500],
  ];
  for (const [error, status] of cases) {
    const h = harness();
    h.rpcResult.factcheck_stop = { data: null, error };
    const res = await handleFactcheck(stop({ end_detail: 'user' }), h.deps);
    assertEquals(res.status, status, JSON.stringify(error));
    assertEquals(calls(h, 'factcheck_settle'), [], JSON.stringify(error));
  }
});

Deno.test('F496: capture_unrecorded falls back to the old settle when factcheck_stop is missing, and still answers the charge', async () => {
  for (const [label, error] of MISSING) {
    const h = harness();
    h.rpcImpl.factcheck_set_capture = () => ({ data: null, error: { code: 'XX000', message: 'down' } });
    h.rpcResult.factcheck_stop = { data: null, error };
    const { result: res, lines } = await captureLogs(() =>
      handleFactcheck(jsonRequest(startBody({ capture: 'microphone' })), h.deps)
    );
    assertEquals(res.status, 503, label);
    assertEquals(await res.json(), {
      error: 'The session could not record how it hears the audio and was stopped.',
      reason: 'capture_unrecorded',
      session_id: SESSION,
      settled: true,
      minutes_used: 2,
      credits_charged: 1000,
      balance: 4000,
    }, label);
    assertEquals(calls(h, 'factcheck_stop').length, 1, label);
    assertEquals(calls(h, 'factcheck_settle'), [{
      name: 'factcheck_settle',
      args: { p_user: USER, p_session: SESSION },
    }], label);
    assertEquals(lines.filter((l) => l.includes('"factcheck.stop_fallback"')).length, 1, label);
  }
  // Another error on the unrecorded path does not fall back: the session is reported unsettled, as before.
  const h = harness();
  h.rpcImpl.factcheck_set_capture = () => ({ data: null, error: { code: 'XX000', message: 'down' } });
  h.rpcResult.factcheck_stop = { data: null, error: { code: '55000', message: 'paused' } };
  const res = await handleFactcheck(jsonRequest(startBody({ capture: 'microphone' })), h.deps);
  assertEquals((await res.json()).settled, false);
  assertEquals(calls(h, 'factcheck_settle'), []);
});
