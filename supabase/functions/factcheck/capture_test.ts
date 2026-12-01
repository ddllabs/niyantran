// F493: the start records how the session hears its audio, and a microphone session is never shared.
import { assertEquals } from 'jsr:@std/assert@1';
import { handleFactcheck } from './handler.ts';
import { captureLogs, type Harness, harness, jsonRequest, SESSION, USER, VIDEO } from './testkit.ts';

const BASE = 'https://app.example';
const startBody = (o: Record<string, unknown> = {}) => ({
  action: 'start',
  video_id: VIDEO,
  channel_id: 'aaj-tak',
  video_kind: 'recorded',
  start_position_s: 12,
  minutes: 5,
  ...o,
});
const sharing = () => {
  const h = harness({ livetvApiBase: BASE });
  // The database's answer echoes the route it was given.
  h.rpcImpl.factcheck_set_capture = (args) => ({ data: { ok: true, capture_route: args.p_capture }, error: null });
  return h;
};
const calls = (h: Harness, name: string) => h.rpcCalls.filter((c) => c.name === name);
const at = (h: Harness, name: string) => h.events.indexOf(`rpc:${name}`);

Deno.test('F493: each route is recorded on the new session, after the start and before the sharing step', async () => {
  for (const capture of ['tab', 'element', 'microphone']) {
    const h = sharing();
    const res = await handleFactcheck(jsonRequest(startBody({ capture })), h.deps);
    assertEquals(res.status, 200, capture);
    const json = await res.json();
    assertEquals(json.capture_route, capture);
    assertEquals(json.session_id, SESSION);
    assertEquals(calls(h, 'factcheck_set_capture'), [{
      name: 'factcheck_set_capture',
      args: { p_session_id: SESSION, p_user_id: USER, p_capture: capture },
    }]);
    // The route never reaches factcheck_start: its signature is unchanged.
    assertEquals(Object.hasOwn(calls(h, 'factcheck_start')[0].args, 'p_capture'), false);
    assertEquals(at(h, 'factcheck_start') < at(h, 'factcheck_set_capture'), true);
    if (capture === 'microphone') {
      // Never shared: no question to the database, no fetch to the app, no shareable key.
      assertEquals(calls(h, 'factcheck_share_on'), []);
      assertEquals(calls(h, 'factcheck_mark_shareable'), []);
      assertEquals(h.livetvCalls.length, 0);
      assertEquals(Object.hasOwn(json, 'shareable'), false);
    } else {
      assertEquals(json.shareable, true);
      assertEquals(at(h, 'factcheck_set_capture') < at(h, 'factcheck_mark_shareable'), true);
    }
  }
});

Deno.test('F493: without a route nothing new is called and the answer says capture_route null', async () => {
  const h = sharing();
  const res = await handleFactcheck(jsonRequest(startBody()), h.deps);
  assertEquals(res.status, 200);
  const json = await res.json();
  assertEquals(json.capture_route, null);
  assertEquals(json.shareable, true);
  assertEquals(calls(h, 'factcheck_set_capture'), []);
});

Deno.test('F493: a route other than tab, element or microphone is a 400 and never reaches the database', async () => {
  for (const capture of [null, 'Tab', 'screen', '', 'microphone ', 5, true, ['tab'], { route: 'tab' }]) {
    const h = sharing();
    const res = await handleFactcheck(jsonRequest(startBody({ capture })), h.deps);
    assertEquals(res.status, 400, JSON.stringify(capture));
    assertEquals((await res.json()).reason, 'bad_request');
    assertEquals(h.rpcCalls, []);
  }
});

Deno.test('F493: a refused start records no route', async () => {
  const h = sharing();
  h.rpcResult.factcheck_start = { data: { ok: false, reason: 'already_active', session_id: SESSION }, error: null };
  assertEquals((await handleFactcheck(jsonRequest(startBody({ capture: 'microphone' })), h.deps)).status, 409);
  assertEquals(calls(h, 'factcheck_set_capture'), []);
  assertEquals([...calls(h, 'factcheck_settle'), ...calls(h, 'factcheck_stop')], []);
});

// Every way the set can fail: a database error, a refusal, a throw, and an answer for another route.
const failures: [string, (h: Harness) => void][] = [
  ['error', (h) => {
    h.rpcImpl.factcheck_set_capture = () => ({ data: null, error: { code: '55000', message: 'already set' } });
  }],
  ['missing function', (h) => {
    h.rpcImpl.factcheck_set_capture = () => ({ data: null, error: { code: 'PGRST202', message: 'not found' } });
  }],
  ['not ok', (h) => {
    h.rpcImpl.factcheck_set_capture = () => ({ data: { ok: false }, error: null });
  }],
  ['throw', (h) => {
    h.rpcImpl.factcheck_set_capture = () => {
      throw new Error('network');
    };
  }],
  ['other route', (h) => {
    h.rpcImpl.factcheck_set_capture = (args) => ({
      data: { ok: true, capture_route: args.p_capture === 'tab' ? 'element' : 'tab' },
      error: null,
    });
  }],
];

Deno.test('F493: a failed set is tried once more, and a second try that succeeds starts the session normally', async () => {
  const h = sharing();
  let n = 0;
  h.rpcImpl.factcheck_set_capture = (args) =>
    ++n === 1
      ? { data: null, error: { code: 'XX000', message: 'blip' } }
      : { data: { ok: true, capture_route: args.p_capture }, error: null };
  const res = await handleFactcheck(jsonRequest(startBody({ capture: 'microphone' })), h.deps);
  assertEquals(res.status, 200);
  assertEquals((await res.json()).capture_route, 'microphone');
  assertEquals(calls(h, 'factcheck_set_capture').length, 2);
  assertEquals([...calls(h, 'factcheck_settle'), ...calls(h, 'factcheck_stop')], []);
});

Deno.test('F493: a microphone route not recorded after two tries settles the session and answers 503 capture_unrecorded with the charge', async () => {
  for (const [label, fail] of failures) {
    const h = sharing();
    fail(h);
    const { result: res, lines } = await captureLogs(() =>
      handleFactcheck(jsonRequest(startBody({ capture: 'microphone' })), h.deps)
    );
    assertEquals(res.status, 503, label);
    // The function's error envelope, with the stop answer's fields so the browser can show what was charged.
    assertEquals(await res.json(), {
      error: 'The session could not record how it hears the audio and was stopped.',
      reason: 'capture_unrecorded',
      session_id: SESSION,
      settled: true,
      minutes_used: 2,
      credits_charged: 1000,
      balance: 4000,
    }, label);
    assertEquals(calls(h, 'factcheck_set_capture').length, 2, label);
    // The hold is released through the normal stop path, for this user and this session only; F496: the end detail
    // says the route was not recorded.
    assertEquals(calls(h, 'factcheck_stop'), [{
      name: 'factcheck_stop',
      args: { p_user: USER, p_session: SESSION, p_end_detail: 'unrecorded' },
    }], label);
    assertEquals(at(h, 'factcheck_set_capture') < at(h, 'factcheck_stop'), true, label);
    assertEquals(calls(h, 'factcheck_mark_shareable'), [], label);
    assertEquals(h.livetvCalls.length, 0, label);
    const logged = lines.map((l) => JSON.parse(l)).find((e) => e.event === 'factcheck.capture_failed');
    assertEquals(logged?.session_id, SESSION, label);
    assertEquals(logged?.settled, true, label);
  }
});

Deno.test('F493: when the settle fails as well the answer is still capture_unrecorded, with settled false and no charge fields', async () => {
  for (
    const settle of [
      () => ({ data: null, error: { code: '55000', message: 'paused' } }),
      () => ({ data: { ok: false, reason: 'not_found' }, error: null }),
      () => ({ data: { ok: true, minutes_used: 'two' }, error: null }),
      () => {
        throw new Error('network');
      },
    ]
  ) {
    const h = sharing();
    failures[0][1](h);
    h.rpcImpl.factcheck_stop = settle;
    const { result: res, lines } = await captureLogs(() =>
      handleFactcheck(jsonRequest(startBody({ capture: 'microphone' })), h.deps)
    );
    assertEquals(res.status, 503);
    assertEquals(await res.json(), {
      error: 'The session could not record how it hears the audio and was stopped.',
      reason: 'capture_unrecorded',
      session_id: SESSION,
      settled: false,
    });
    assertEquals(calls(h, 'factcheck_stop').length, 1);
    const logged = lines.map((l) => JSON.parse(l)).find((e) => e.event === 'factcheck.capture_failed');
    assertEquals(logged?.settled, false);
  }
});

Deno.test('F493: a tab or element session whose route was not recorded runs on as unknown, and may be shared', async () => {
  for (const capture of ['tab', 'element']) {
    for (const [label, fail] of failures) {
      const h = sharing();
      fail(h);
      const res = await handleFactcheck(jsonRequest(startBody({ capture })), h.deps);
      assertEquals(res.status, 200, `${capture} ${label}`);
      const json = await res.json();
      assertEquals(json.capture_route, null, `${capture} ${label}`);
      assertEquals(json.shareable, true, `${capture} ${label}`);
      assertEquals([...calls(h, 'factcheck_settle'), ...calls(h, 'factcheck_stop')], [], `${capture} ${label}`);
      assertEquals(calls(h, 'factcheck_set_capture').length, 2, `${capture} ${label}`);
    }
  }
});

Deno.test('F493: if the database refuses to share a session as capture_not_shareable, it stays private and the start succeeds', async () => {
  const h = sharing();
  h.rpcResult.factcheck_mark_shareable = { data: { ok: false, reason: 'capture_not_shareable' }, error: null };
  const res = await handleFactcheck(jsonRequest(startBody({ capture: 'tab' })), h.deps);
  assertEquals(res.status, 200);
  assertEquals((await res.json()).shareable, false);
});

Deno.test('F493: a live microphone session records its route and never reaches the sharing step', async () => {
  const h = sharing();
  const res = await handleFactcheck(jsonRequest(startBody({ video_kind: 'live', capture: 'microphone' })), h.deps);
  assertEquals(res.status, 200);
  assertEquals((await res.json()).capture_route, 'microphone');
  assertEquals(calls(h, 'factcheck_share_on'), []);
});

// ---- F493: a phone cannot share a tab, so a tab route (or none) from a phone is not believed -------------------

const PHONE_HEADERS: Record<string, string>[] = [
  { 'sec-ch-ua-mobile': '?1' },
  { 'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36' },
  {
    'user-agent':
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Safari/604.1',
  },
  { 'user-agent': 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Safari/604.1' },
  { 'user-agent': 'SomeBrowser/1.0 Mobile' },
];
const DESKTOP_HEADERS: Record<string, string>[] = [
  {},
  { 'sec-ch-ua-mobile': '?0' },
  { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36' },
  { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15' },
];

Deno.test('F493: from a phone, a tab route or no route is stored as unknown and the start is never shared', async () => {
  for (const headers of PHONE_HEADERS) {
    for (const extra of [{ capture: 'tab' }, {}]) {
      const label = `${JSON.stringify(headers)} ${JSON.stringify(extra)}`;
      const h = sharing();
      const res = await handleFactcheck(jsonRequest(startBody(extra), headers), h.deps);
      assertEquals(res.status, 200, label);
      const json = await res.json();
      assertEquals(json.capture_route, null, label);
      assertEquals(Object.hasOwn(json, 'shareable'), false, label);
      assertEquals(calls(h, 'factcheck_set_capture'), [], label);
      assertEquals(calls(h, 'factcheck_share_on'), [], label);
      assertEquals(calls(h, 'factcheck_mark_shareable'), [], label);
      assertEquals(h.livetvCalls.length, 0, label);
    }
  }
});

Deno.test('F493: from a phone, an element or microphone route is recorded as before', async () => {
  for (const headers of PHONE_HEADERS) {
    for (const capture of ['element', 'microphone']) {
      const h = sharing();
      const res = await handleFactcheck(jsonRequest(startBody({ capture }), headers), h.deps);
      assertEquals(res.status, 200);
      const json = await res.json();
      assertEquals(json.capture_route, capture);
      assertEquals(json.shareable, capture === 'element' ? true : undefined);
    }
  }
});

Deno.test('F493: from a desktop, a tab route or no route is unchanged', async () => {
  for (const headers of DESKTOP_HEADERS) {
    const tab = sharing();
    const json = await (await handleFactcheck(jsonRequest(startBody({ capture: 'tab' }), headers), tab.deps)).json();
    assertEquals(json.capture_route, 'tab', JSON.stringify(headers));
    assertEquals(json.shareable, true, JSON.stringify(headers));
    const none = sharing();
    const json2 = await (await handleFactcheck(jsonRequest(startBody(), headers), none.deps)).json();
    assertEquals(json2.capture_route, null);
    assertEquals(json2.shareable, true);
    assertEquals(calls(none, 'factcheck_set_capture'), []);
  }
});
