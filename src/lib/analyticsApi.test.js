import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => {
    throw new Error('tests must inject their clients');
  }),
}));

import { handleAnalyticsApi } from '../../server/analyticsApi.mjs';

const USER_ID = '00000000-0000-4000-8000-0000000000a1';

function request(method, url, { body, authorization, headers = {} } = {}) {
  return {
    method,
    url,
    headers: { host: 'localhost', ...headers, ...(authorization == null ? {} : { authorization }) },
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield typeof body === 'string' ? body : JSON.stringify(body);
    },
  };
}

async function invoke(req, deps) {
  const res = { setHeader: vi.fn(), end: vi.fn() };
  const next = vi.fn();
  await handleAnalyticsApi(req, res, next, deps);
  const raw = res.end.mock.calls[0]?.[0];
  return { status: res.statusCode, body: raw ? JSON.parse(raw) : undefined, next };
}

function fakeAdmin({ insertError = null, rows = [], summary = { total: 0, byName: [] }, rate = { data: true, error: null } } = {}) {
  const inserts = [];
  const selects = [];
  const admin = {
    inserts,
    selects,
    from: vi.fn((table) => ({
      insert: vi.fn(async (row) => {
        inserts.push({ table, row });
        return { data: null, error: insertError };
      }),
      select: vi.fn((columns) => {
        const query = { table, columns };
        selects.push(query);
        const chain = {
          order: vi.fn((column, options) => {
            query.order = [column, options];
            return chain;
          }),
          limit: vi.fn(async (n) => {
            query.limit = n;
            return { data: rows, error: null };
          }),
        };
        return chain;
      }),
    })),
    rpc: vi.fn(async (name) => {
      if (name === 'analytics_rate_hit') {
        if (rate instanceof Error) throw rate;
        return rate;
      }
      return { data: summary, error: null };
    }),
  };
  return admin;
}

function fakeCaller({ userId = USER_ID, admin = false, valid = true } = {}) {
  return {
    auth: {
      getUser: vi.fn(async () =>
        valid
          ? { data: { user: { id: userId, email: 'caller@example.test' } }, error: null }
          : { data: { user: null }, error: { message: 'invalid JWT' } },
      ),
    },
    rpc: vi.fn(async (name) => ({
      data: name === 'is_platform_admin' ? admin : { user_id: userId, role: admin ? 'admin' : 'user', status: 'active' },
      error: null,
    })),
  };
}

function setup({ admin = fakeAdmin(), caller = fakeCaller() } = {}) {
  return {
    admin,
    caller,
    deps: { adminClient: vi.fn(() => admin), clientForToken: vi.fn(() => caller) },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/analytics/event', () => {
  it('records an anonymous event with a null user and no email', async () => {
    const { admin, deps } = setup();
    const response = await invoke(
      request('POST', '/api/analytics/event', {
        body: { name: 'home_open', props: { deskId: 'home' }, sessionId: 's-abc-123', userEmail: 'Victim@Example.test' },
      }),
      deps,
    );
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ok: true, stored: true });
    expect(typeof response.body.at).toBe('string');
    expect(admin.inserts).toEqual([
      {
        table: 'analytics_events',
        row: { name: 'home_open', props: { deskId: 'home' }, session_id: 's-abc-123', user_id: null },
      },
    ]);
    expect(JSON.stringify(admin.inserts)).not.toMatch(/example\.test/i);
    expect(deps.clientForToken).not.toHaveBeenCalled();
  });

  it('records the verified user for a valid bearer', async () => {
    const { admin, caller, deps } = setup();
    const response = await invoke(
      request('POST', '/api/analytics/event', { body: { name: 'tour_done' }, authorization: 'Bearer good-token' }),
      deps,
    );
    expect(response.status).toBe(200);
    expect(deps.clientForToken).toHaveBeenCalledWith('good-token');
    expect(caller.auth.getUser).toHaveBeenCalledWith('good-token');
    expect(admin.inserts[0].row).toEqual({ name: 'tour_done', props: {}, session_id: null, user_id: USER_ID });
  });

  it('still records an invalid bearer anonymously instead of failing the page', async () => {
    const { admin, deps } = setup({ caller: fakeCaller({ valid: false }) });
    const response = await invoke(
      request('POST', '/api/analytics/event', { body: { name: 'tour_done' }, authorization: 'Bearer expired' }),
      deps,
    );
    expect(response.status).toBe(200);
    expect(admin.inserts[0].row.user_id).toBeNull();
  });

  it('accepts a body the host already parsed', async () => {
    const { admin, deps } = setup();
    const req = request('POST', '/api/analytics/event');
    req.body = { name: 'plan_selected', props: { plan: 'pro' } };
    const response = await invoke(req, deps);
    expect(response.status).toBe(200);
    expect(admin.inserts[0].row).toMatchObject({ name: 'plan_selected', props: { plan: 'pro' } });
  });

  it.each([
    ['a missing name', {}],
    ['an empty name', { name: '' }],
    ['a non-string name', { name: 42 }],
    ['an uppercase name', { name: 'Home_Open' }],
    ['a name with spaces', { name: 'home open' }],
    ['a name with markup', { name: '<script>' }],
    ['a name over 64 characters', { name: 'a'.repeat(65) }],
    ['array props', { name: 'home_open', props: ['x'] }],
    ['string props', { name: 'home_open', props: 'x' }],
    ['oversize props', { name: 'home_open', props: { blob: 'x'.repeat(4096) } }],
    ['a non-string session id', { name: 'home_open', sessionId: { id: 1 } }],
    ['a session id over 64 characters', { name: 'home_open', sessionId: 's'.repeat(65) }],
  ])('rejects %s with 400 and never writes', async (_label, body) => {
    const { admin, deps } = setup();
    const response = await invoke(request('POST', '/api/analytics/event', { body }), deps);
    expect(response.status).toBe(400);
    expect(response.body.ok).toBe(false);
    expect(admin.inserts).toEqual([]);
    expect(deps.adminClient).not.toHaveBeenCalled();
  });

  it.each([
    ['malformed JSON', '{"name":'],
    ['a JSON array', '["home_open"]'],
    ['JSON null', 'null'],
  ])('rejects %s with 400 and never writes', async (_label, body) => {
    const { admin, deps } = setup();
    const response = await invoke(request('POST', '/api/analytics/event', { body }), deps);
    expect(response.status).toBe(400);
    expect(admin.inserts).toEqual([]);
  });

  it('rejects an oversize body with 413 and never writes', async () => {
    const { admin, deps } = setup();
    const body = JSON.stringify({ name: 'home_open', props: { blob: 'x'.repeat(64 * 1024) } });
    const response = await invoke(request('POST', '/api/analytics/event', { body }), deps);
    expect(response.status).toBe(413);
    expect(admin.inserts).toEqual([]);
  });

  it('maps a database bound violation to 400', async () => {
    const { deps } = setup({ admin: fakeAdmin({ insertError: { code: '23514', message: 'check violation detail' } }) });
    const response = await invoke(request('POST', '/api/analytics/event', { body: { name: 'home_open' } }), deps);
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).not.toContain('check violation detail');
  });

  it('returns 503 without throwing when Supabase is not configured', async () => {
    const deps = {
      adminClient: vi.fn(() => {
        throw new Error('SUPABASE_SECRET_KEY is required');
      }),
      clientForToken: vi.fn(),
    };
    const response = await invoke(request('POST', '/api/analytics/event', { body: { name: 'home_open' } }), deps);
    expect(response.status).toBe(503);
    expect(response.body.ok).toBe(false);
    expect(JSON.stringify(response.body)).not.toContain('SUPABASE_SECRET_KEY');
  });

  it('returns 503 when the insert fails', async () => {
    const { deps } = setup({ admin: fakeAdmin({ insertError: { code: 'PGRST000', message: 'connection refused' } }) });
    const response = await invoke(request('POST', '/api/analytics/event', { body: { name: 'home_open' } }), deps);
    expect(response.status).toBe(503);
    expect(JSON.stringify(response.body)).not.toContain('connection refused');
  });
});

describe('graceful routes', () => {
  it('describes the event endpoint on GET without touching storage', async () => {
    const { deps } = setup();
    const response = await invoke(request('GET', '/api/analytics/event'), deps);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, endpoint: 'event', methods: ['POST'] });
    expect(deps.adminClient).not.toHaveBeenCalled();
  });

  it('answers OPTIONS with 204', async () => {
    const { deps } = setup();
    const res = { setHeader: vi.fn(), end: vi.fn() };
    await handleAnalyticsApi(request('OPTIONS', '/api/analytics/event'), res, vi.fn(), deps);
    expect(res.statusCode).toBe(204);
    expect(deps.adminClient).not.toHaveBeenCalled();
  });

  it('passes other paths to next', async () => {
    const { deps } = setup();
    const next = vi.fn();
    await handleAnalyticsApi(request('GET', '/api/other'), { setHeader: vi.fn(), end: vi.fn() }, next, deps);
    expect(next).toHaveBeenCalled();
  });
});

describe.each(['/api/analytics/events', '/api/analytics/summary'])('GET %s', (path) => {
  it('rejects a request without a bearer before reading', async () => {
    const { deps } = setup();
    const response = await invoke(request('GET', path), deps);
    expect(response.status).toBe(401);
    expect(deps.adminClient).not.toHaveBeenCalled();
  });

  it('rejects a signed-in non-admin before reading', async () => {
    const { deps } = setup({ caller: fakeCaller({ admin: false }) });
    const response = await invoke(request('GET', path, { authorization: 'Bearer user-token' }), deps);
    expect(response.status).toBe(403);
    expect(deps.adminClient).not.toHaveBeenCalled();
  });
});

describe('admin reads', () => {
  it('lists recent events for an internal admin', async () => {
    const admin = fakeAdmin({
      rows: [
        { id: 7, name: 'home_open', props: { a: 1 }, session_id: 's-1', user_id: USER_ID, created_at: '2026-09-28T00:00:00Z' },
      ],
    });
    const { caller, deps } = setup({ admin, caller: fakeCaller({ admin: true }) });
    const response = await invoke(request('GET', '/api/analytics/events?limit=5000', { authorization: 'Bearer admin-token' }), deps);
    expect(response.status).toBe(200);
    expect(caller.rpc.mock.calls).toEqual([['get_my_profile'], ['is_platform_admin']]);
    expect(admin.selects[0]).toMatchObject({ table: 'analytics_events', order: ['id', { ascending: false }], limit: 500 });
    expect(response.body.ok).toBe(true);
    expect(response.body.rows).toEqual([
      {
        id: 7,
        name: 'home_open',
        props: { a: 1 },
        sessionId: 's-1',
        userId: USER_ID,
        userEmail: null,
        createdAt: '2026-09-28T00:00:00Z',
      },
    ]);
  });

  it('summarises counts for an internal admin', async () => {
    const admin = fakeAdmin({ summary: { total: 3, byName: [{ name: 'home_open', n: 2 }, { name: 'tour_done', n: 1 }] } });
    const { deps } = setup({ admin, caller: fakeCaller({ admin: true }) });
    const response = await invoke(request('GET', '/api/analytics/summary', { authorization: 'Bearer admin-token' }), deps);
    expect(response.status).toBe(200);
    expect(admin.rpc).toHaveBeenCalledWith('analytics_event_summary', { p_limit: 50 });
    expect(response.body).toMatchObject({
      ok: true,
      total: 3,
      byName: [
        { name: 'home_open', n: 2 },
        { name: 'tour_done', n: 1 },
      ],
    });
  });
});

// Wave-1 follow-up 6 (owner decision 2026-09-28): 60 events a minute per
// client, counted in Postgres so the limit holds across Vercel instances, and
// keyed by an HMAC of the IP so no raw address is stored.
describe('POST /api/analytics/event rate limit', () => {
  const event = { name: 'home_open', props: {}, sessionId: 's-1' };
  const rateCalls = (admin) => admin.rpc.mock.calls.filter(([name]) => name === 'analytics_rate_hit');

  it('counts each event against a hashed-IP bucket, 60 a minute', async () => {
    const { admin, deps } = setup();
    const response = await invoke(request('POST', '/api/analytics/event', { body: event, headers: { 'x-real-ip': '203.0.113.7' } }), deps);
    expect(response.status).toBe(200);
    const [[, args]] = rateCalls(admin);
    expect(args).toMatchObject({ p_limit: 60, p_window_seconds: 60 });
    expect(args.p_bucket).toMatch(/^ip:[0-9a-f]{64}$/);
    expect(args.p_bucket).not.toContain('203.0.113.7');
  });

  it('gives the same client the same bucket and another client another', async () => {
    const buckets = [];
    for (const ip of ['203.0.113.7', '203.0.113.7', '198.51.100.9']) {
      const { admin, deps } = setup();
      await invoke(request('POST', '/api/analytics/event', { body: event, headers: { 'x-real-ip': ip } }), deps);
      buckets.push(rateCalls(admin)[0][1].p_bucket);
    }
    expect(buckets[0]).toBe(buckets[1]);
    expect(buckets[2]).not.toBe(buckets[0]);
  });

  it('uses the first x-forwarded-for address when x-real-ip is absent', async () => {
    const a = setup();
    await invoke(request('POST', '/api/analytics/event', { body: event, headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' } }), a.deps);
    const b = setup();
    await invoke(request('POST', '/api/analytics/event', { body: event, headers: { 'x-real-ip': '203.0.113.7' } }), b.deps);
    expect(rateCalls(a.admin)[0][1].p_bucket).toBe(rateCalls(b.admin)[0][1].p_bucket);
  });

  it('refuses an event over the limit with 429 and stores nothing', async () => {
    const { admin, deps } = setup({ admin: fakeAdmin({ rate: { data: false, error: null } }) });
    const response = await invoke(request('POST', '/api/analytics/event', { body: event, headers: { 'x-real-ip': '203.0.113.7' } }), deps);
    expect(response.status).toBe(429);
    expect(response.body).toEqual({ ok: false, error: 'Too many events' });
    expect(admin.inserts).toEqual([]);
  });

  it('still records the event when the limiter itself fails', async () => {
    for (const rate of [{ data: null, error: { message: 'down' } }, new Error('network')]) {
      const { admin, deps } = setup({ admin: fakeAdmin({ rate }) });
      const response = await invoke(request('POST', '/api/analytics/event', { body: event }), deps);
      expect(response.status).toBe(200);
      expect(admin.inserts).toHaveLength(1);
    }
  });

  it('checks the limit only for a well-formed event', async () => {
    const { admin, deps } = setup();
    const response = await invoke(request('POST', '/api/analytics/event', { body: { name: 'Bad Name!' } }), deps);
    expect(response.status).toBe(400);
    expect(rateCalls(admin)).toEqual([]);
  });
});

// F485: page_view props are checked key by key; every other event is unchanged.
describe('POST /api/analytics/event page_view', () => {
  const post = (props, extra = {}) =>
    request('POST', '/api/analytics/event', { body: { name: 'page_view', props, sessionId: 's-1', ...extra } });

  it.each([
    ['a plain page', { page: '/' }],
    ['a desk module with spaces', { page: '#/national/Bills & Acts' }],
    ['a full landing', {
      page: '/privacy', landing: true, ref: 'l.instagram.com', click: 'fbclid', first: 's-abc-123',
      utm: { source: 'instagram', medium: 'paid', campaign: 'launch', content: 'a', term: 'b', id: '1' },
    }],
    ['a landing with only a flag', { page: '#/home', landing: true }],
  ])('stores %s', async (_label, props) => {
    const { admin, deps } = setup();
    const response = await invoke(post(props), deps);
    expect(response.status).toBe(200);
    expect(admin.inserts[0].row).toMatchObject({ name: 'page_view', props, session_id: 's-1' });
  });

  it.each([
    ['no props', undefined],
    ['no page', { landing: true }],
    ['a page that is not a key', { page: '/some/typed/path' }],
    ['a page with markup', { page: '#/national/<script>' }],
    ['a non-string page', { page: 7 }],
    ['an extra key', { page: '/', title: 'Typed title' }],
    ['the page title', { page: '/', page_title: 'Bills' }],
    ['landing false', { page: '/', landing: false }],
    ['a ref without landing', { page: '/', ref: 'l.instagram.com' }],
    ['a utm without landing', { page: '/', utm: { source: 'ig' } }],
    ['a click without landing', { page: '/', click: 'fbclid' }],
    ['a first without landing', { page: '/', first: 's-1' }],
    ['landing as a string', { page: '/', landing: 'true' }],
    ['a ref with a path', { page: '/', landing: true, ref: 'l.instagram.com/x?token=1' }],
    ['a ref in upper case', { page: '/', landing: true, ref: 'L.Instagram.com' }],
    ['an empty ref', { page: '/', landing: true, ref: '' }],
    ['a ref over 253 characters', { page: '/', landing: true, ref: 'a'.repeat(254) }],
    ['a non-string ref', { page: '/', landing: true, ref: 1 }],
    ['utm that is not an object', { page: '/', landing: true, utm: 'x' }],
    ['utm as an array', { page: '/', landing: true, utm: ['x'] }],
    ['an empty utm', { page: '/', landing: true, utm: {} }],
    ['a utm key outside the six', { page: '/', landing: true, utm: { source: 'a', gclid: 'b' } }],
    ['a utm value over 100 characters', { page: '/', landing: true, utm: { campaign: 'c'.repeat(101) } }],
    ['an empty utm value', { page: '/', landing: true, utm: { campaign: '' } }],
    ['a non-string utm value', { page: '/', landing: true, utm: { campaign: 5 } }],
    ['a click outside the list', { page: '/', landing: true, click: 'sessionid' }],
    ['a click id value instead of a name', { page: '/', landing: true, click: 'fbclid=abc' }],
    ['a first over 64 characters', { page: '/', landing: true, first: 's'.repeat(65) }],
    ['an empty first', { page: '/', landing: true, first: '' }],
    ['a non-string first', { page: '/', landing: true, first: 3 }],
  ])('rejects %s with 400 and never writes', async (_label, props) => {
    const { admin, deps } = setup();
    const response = await invoke(post(props), deps);
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ ok: false, error: 'Invalid event props' });
    expect(admin.inserts).toEqual([]);
    expect(admin.rpc.mock.calls.filter(([n]) => n === 'analytics_rate_hit')).toEqual([]);
  });

  it('leaves the props of other events unvalidated, as before', async () => {
    const { admin, deps } = setup();
    const props = { page: '/anything/goes', title: 'x', utm: 'whatever' };
    const response = await invoke(request('POST', '/api/analytics/event', { body: { name: 'desk_open', props } }), deps);
    expect(response.status).toBe(200);
    expect(admin.inserts[0].row.props).toEqual(props);
  });
});

// F485: the two Insights reads. The database functions are stubbed.
describe('GET /api/analytics/realtime and /insights', () => {
  const REALTIME = { at: '2026-12-01T10:00:00.000Z', last5: { sessions: 2, users: 1 }, last30: { sessions: 5, users: 2 }, pages: [{ page: '/', sessions: 2 }] };
  const TRAFFIC = { period: '7d', from: 'a', to: 'b', views: 9, sessions: 4, users: 1, days: [], top_pages: [], top_landings: [] };
  const FLOWS = { period: '7d', from: 'a', to: 'b', transitions: [{ from: '/', to: '#/home', n: 2 }], exits: [] };
  const FUNNEL = { period: '7d', from: 'a', to: 'b', rows: [], totals: { sessions: 4, signups: 1, asked: 1, paid: 0 }, truncated: false };
  const DATA = { admin_insights_realtime: REALTIME, admin_insights_traffic: TRAFFIC, admin_insights_flows: FLOWS, admin_insights_funnel: FUNNEL };

  function insightsAdmin({ failing = null, throwing = null } = {}) {
    const admin = fakeAdmin();
    admin.rpc = vi.fn(async (name, args) => {
      if (name === failing) return { data: null, error: { code: 'XX000', message: 'secret provider detail' } };
      if (name === throwing) throw new Error('network down');
      return { data: DATA[name] ?? null, error: null };
    });
    return admin;
  }
  const adminCaller = () => fakeCaller({ admin: true });
  const get = (path, authorization = 'Bearer admin-token') => request('GET', path, { authorization });

  describe.each(['/api/analytics/realtime', '/api/analytics/insights?period=7d'])('%s', (path) => {
    it('answers 401 without a bearer and never reads', async () => {
      const { admin, deps } = setup({ admin: insightsAdmin() });
      const response = await invoke(request('GET', path), deps);
      expect(response.status).toBe(401);
      expect(admin.rpc).not.toHaveBeenCalled();
    });

    it('answers 403 for a signed-in non-admin and never reads', async () => {
      const { admin, deps } = setup({ admin: insightsAdmin(), caller: fakeCaller({ admin: false }) });
      const response = await invoke(get(path, 'Bearer user-token'), deps);
      expect(response.status).toBe(403);
      expect(admin.rpc).not.toHaveBeenCalled();
    });

    it('answers 503 with a fixed message when a database function fails or throws', async () => {
      const names = path.includes('realtime')
        ? ['admin_insights_realtime']
        : ['admin_insights_traffic', 'admin_insights_flows', 'admin_insights_funnel'];
      for (const name of names) {
        for (const options of [{ failing: name }, { throwing: name }]) {
          const { deps } = setup({ admin: insightsAdmin(options), caller: adminCaller() });
          const response = await invoke(get(path), deps);
          expect(response.status).toBe(503);
          expect(response.body).toEqual({ ok: false, error: 'Analytics storage unavailable' });
          expect(JSON.stringify(response.body)).not.toContain('secret provider detail');
        }
      }
    });

    it('sends no-store', async () => {
      const { deps } = setup({ admin: insightsAdmin(), caller: adminCaller() });
      const res = { setHeader: vi.fn(), end: vi.fn() };
      await handleAnalyticsApi(get(path), res, vi.fn(), deps);
      expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    });
  });

  it('realtime returns the function JSON unchanged next to ok', async () => {
    const admin = insightsAdmin();
    const { deps } = setup({ admin, caller: adminCaller() });
    const response = await invoke(get('/api/analytics/realtime'), deps);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, ...REALTIME });
    expect(admin.rpc.mock.calls).toEqual([['admin_insights_realtime']]);
  });

  it('a function result can never overwrite ok', async () => {
    const admin = insightsAdmin();
    const real = admin.rpc;
    admin.rpc = vi.fn(async (name, args) => (name === 'admin_insights_realtime' ? { data: { ok: false, last5: {} }, error: null } : real(name, args)));
    const { deps } = setup({ admin, caller: adminCaller() });
    const response = await invoke(get('/api/analytics/realtime'), deps);
    expect(response.body).toEqual({ ok: true, last5: {} });
  });

  it.each(['today', '7d', '30d'])('insights for %s calls the three functions with the period', async (period) => {
    const admin = insightsAdmin();
    const { deps } = setup({ admin, caller: adminCaller() });
    const response = await invoke(get(`/api/analytics/insights?period=${period}`), deps);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, period, traffic: TRAFFIC, flows: FLOWS, funnel: FUNNEL });
    expect(admin.rpc.mock.calls.sort()).toEqual([
      ['admin_insights_flows', { p_period: period }],
      ['admin_insights_funnel', { p_period: period }],
      ['admin_insights_traffic', { p_period: period }],
    ]);
  });

  it.each([['missing', ''], ['empty', '?period='], ['unknown', '?period=90d'], ['upper case', '?period=TODAY'], ['injected', '?period=7d%27%3Bdrop']])(
    'answers 400 for a %s period after the admin check, and never reads',
    async (_label, query) => {
      const admin = insightsAdmin();
      const { deps } = setup({ admin, caller: adminCaller() });
      const response = await invoke(get(`/api/analytics/insights${query}`), deps);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ ok: false, error: 'Invalid period' });
      expect(admin.rpc).not.toHaveBeenCalled();
    },
  );

  it('checks the admin before the period', async () => {
    const { deps } = setup({ admin: insightsAdmin() });
    const response = await invoke(request('GET', '/api/analytics/insights?period=bad'), deps);
    expect(response.status).toBe(401);
  });

  it('answers 404 to a POST on the read routes', async () => {
    const { deps } = setup({ admin: insightsAdmin(), caller: adminCaller() });
    const response = await invoke(request('POST', '/api/analytics/realtime', { authorization: 'Bearer admin-token' }), deps);
    expect(response.status).toBe(404);
  });
});

// F496: how fact-check sessions ended. The database function is stubbed.
describe('GET /api/analytics/factcheck-sessions', () => {
  const FC = {
    period: '7d', from: '2026-11-25T00:00:00Z', to: '2026-12-02T00:00:00Z',
    totals: { sessions: 3, minutes: 7, claims: 4, users: 2 },
    groups: [{ platform: 'ios', route: 'microphone', end: 'no_speech', sessions: 2, minutes: 0, claims: 0, no_claims: 2 }],
    recent: [{ started_at: '2026-12-01T10:00:00Z', ended_at: '2026-12-01T10:01:00Z', seconds: 60, channel_id: 'UC1', video_kind: 'live', route: 'microphone', platform: 'ios', end: 'no_speech', status: 'ended', minutes_used: 0, claims: 0 }],
  };
  const PATH = '/api/analytics/factcheck-sessions';
  const adminCaller = () => fakeCaller({ admin: true });
  const get = (path, authorization = 'Bearer admin-token') => request('GET', path, { authorization });
  function fcAdmin({ result = { data: FC, error: null }, throwing = false } = {}) {
    const admin = fakeAdmin();
    admin.rpc = vi.fn(async () => {
      if (throwing) throw new Error('network down');
      return result;
    });
    return admin;
  }

  it('answers 401 without a bearer and never reads', async () => {
    const admin = fcAdmin();
    const { deps } = setup({ admin });
    const response = await invoke(request('GET', `${PATH}?period=7d`), deps);
    expect(response.status).toBe(401);
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it('answers 403 for a signed-in non-admin and never reads', async () => {
    const admin = fcAdmin();
    const { deps } = setup({ admin, caller: fakeCaller({ admin: false }) });
    const response = await invoke(get(`${PATH}?period=7d`, 'Bearer user-token'), deps);
    expect(response.status).toBe(403);
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it('checks the admin before the period', async () => {
    const { deps } = setup({ admin: fcAdmin() });
    expect((await invoke(request('GET', `${PATH}?period=bad`), deps)).status).toBe(401);
  });

  it('F496: the admin check runs before the database function is called', async () => {
    const order = [];
    const admin = fcAdmin();
    admin.rpc = vi.fn(async () => { order.push('rpc'); return { data: FC, error: null }; });
    const caller = adminCaller();
    const rpc = caller.rpc;
    caller.rpc = vi.fn(async (...a) => { order.push('admin-check'); return rpc(...a); });
    const { deps } = setup({ admin, caller });
    await invoke(get(`${PATH}?period=7d`), deps);
    expect(order[0]).toBe('admin-check');
    expect(order).toContain('rpc');
  });

  it.each([['missing', ''], ['empty', '?period='], ['unknown', '?period=90d'], ['upper case', '?period=TODAY'], ['injected', '?period=7d%27%3Bdrop']])(
    'answers 400 for a %s period and never reads',
    async (_label, query) => {
      const admin = fcAdmin();
      const { deps } = setup({ admin, caller: adminCaller() });
      const response = await invoke(get(`${PATH}${query}`), deps);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ ok: false, error: 'Invalid period' });
      expect(admin.rpc).not.toHaveBeenCalled();
    },
  );

  it('answers 503 with a fixed message when the function fails, throws or returns no object', async () => {
    const cases = [
      fcAdmin({ result: { data: null, error: { code: 'XX000', message: 'secret provider detail' } } }),
      fcAdmin({ throwing: true }),
      fcAdmin({ result: { data: null, error: null } }),
    ];
    for (const admin of cases) {
      const { deps } = setup({ admin, caller: adminCaller() });
      const response = await invoke(get(`${PATH}?period=7d`), deps);
      expect(response.status).toBe(503);
      expect(response.body).toEqual({ ok: false, error: 'Analytics storage unavailable' });
      expect(JSON.stringify(response.body)).not.toContain('secret provider detail');
    }
  });

  it.each(['today', '7d', '30d'])('returns the function JSON unchanged next to ok for %s', async (period) => {
    const admin = fcAdmin();
    const { deps } = setup({ admin, caller: adminCaller() });
    const response = await invoke(get(`${PATH}?period=${period}`), deps);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, ...FC });
    expect(admin.rpc.mock.calls).toEqual([['admin_factcheck_sessions', { p_period: period }]]);
  });

  it('a function result can never overwrite ok', async () => {
    const admin = fcAdmin({ result: { data: { ok: false, totals: {} }, error: null } });
    const { deps } = setup({ admin, caller: adminCaller() });
    const response = await invoke(get(`${PATH}?period=7d`), deps);
    expect(response.body).toEqual({ ok: true, totals: {} });
  });

  it('sends no-store', async () => {
    const { deps } = setup({ admin: fcAdmin(), caller: adminCaller() });
    const res = { setHeader: vi.fn(), end: vi.fn() };
    await handleAnalyticsApi(get(`${PATH}?period=7d`), res, vi.fn(), deps);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  it('answers 404 to a POST', async () => {
    const { deps } = setup({ admin: fcAdmin(), caller: adminCaller() });
    expect((await invoke(request('POST', PATH, { authorization: 'Bearer admin-token' }), deps)).status).toBe(404);
  });
});

// F554: factcheck_capture props are checked key by key (closed sets and bounded numbers); every other event is unchanged.
describe('POST /api/analytics/event factcheck_capture', () => {
  const post = (props) => request('POST', '/api/analytics/event', { body: { name: 'factcheck_capture', props, sessionId: 's-1' } });
  const BASE = { route: 'element', platform: 'ios', outcome: 'ok' };
  const DIAG = {
    path: 'segments', rate: 48000, pieces: 12, silentPieces: 1, peak: 0.257, ec: null, ns: null, agc: null, micRate: null,
    audioSession: 'auto', muted: false, volume: 0.5, paused: false, speed: 1, playback: 'hls', os: 18, browser: 'safari',
  };
  const MIC = {
    path: 'microphone', rate: 44100, pieces: 0, silentPieces: 0, peak: null, ec: false, ns: true, agc: false, micRate: 48000,
    audioSession: 'play-and-record', muted: null, volume: null, paused: true, speed: null, playback: 'youtube', os: 17.1, browser: 'chrome',
  };

  it.each([
    ['the three props an older cached page sends', BASE],
    ['a stream session with diag', { ...BASE, diag: DIAG }],
    ['a microphone session with diag', { route: 'microphone', platform: 'android', outcome: 'silent', diag: MIC }],
    ['a refused start (nothing measured)', { route: 'microphone', platform: 'desktop', outcome: 'refused', diag: { ...Object.fromEntries(Object.keys(DIAG).map((k) => [k, null])), pieces: 0, silentPieces: 0, playback: 'other', browser: 'other' } }],
    ['a diag with only some keys', { ...BASE, diag: { path: 'captureStream', pieces: 3 } }],
    ['the bounds themselves', { ...BASE, diag: { ...DIAG, os: 999, speed: 16, peak: 1, volume: 0, pieces: 100000 } }],
  ])('stores %s', async (_label, props) => {
    const { admin, deps } = setup();
    const response = await invoke(post(props), deps);
    expect(response.status).toBe(200);
    expect(admin.inserts[0].row).toMatchObject({ name: 'factcheck_capture', props });
  });

  it('accepts every listed outcome, route, platform, path, audio session, playback and browser', async () => {
    const lists = {
      outcome: ['ok', 'silent', 'no_speech', 'reloaded', 'interrupted', 'refused', 'error'],
      route: ['element', 'microphone'], platform: ['ios', 'android', 'desktop'],
    };
    const diagLists = {
      path: ['captureStream', 'mediaElementSource', 'microphone', 'segments'],
      audioSession: ['auto', 'playback', 'transient', 'transient-solo', 'ambient', 'play-and-record', 'other'],
      playback: ['hls', 'native', 'youtube', 'other'],
      browser: ['safari', 'chrome', 'firefox', 'edge', 'samsung', 'other'],
    };
    const { deps } = setup();
    for (const [key, values] of Object.entries(lists)) for (const v of values) expect((await invoke(post({ ...BASE, [key]: v }), deps)).status).toBe(200);
    for (const [key, values] of Object.entries(diagLists)) for (const v of values) expect((await invoke(post({ ...BASE, diag: { ...DIAG, [key]: v } }), deps)).status).toBe(200);
  });

  it.each([
    ['no props', undefined],
    ['no outcome', { route: 'element', platform: 'ios' }],
    ['a route outside the list', { ...BASE, route: 'display' }],
    ['a platform outside the list', { ...BASE, platform: 'windows phone' }],
    ['an outcome outside the list', { ...BASE, outcome: 'fine' }],
    ['an extra key', { ...BASE, videoId: 'abcdefghijk' }],
    ['free text beside the props', { ...BASE, note: 'the user said hello' }],
    ['props as an array', [BASE]],
  ])('rejects %s with 400 and never writes', async (_label, props) => {
    const { admin, deps } = setup();
    const response = await invoke(post(props), deps);
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ ok: false, error: 'Invalid event props' });
    expect(admin.inserts).toHaveLength(0);
  });

  // The session's one event is never lost to its diagnostics: with the three props valid, a diag that fails any
  // check is left out and the event is stored without it.
  it.each([
    ['diag that is not an object', { ...BASE, diag: 'segments' }],
    ['diag as an array', { ...BASE, diag: [1] }],
    ['a diag key outside the list', { ...BASE, diag: { ...DIAG, userAgent: 'Mozilla/5.0' } }],
    ['a nested object in diag', { ...BASE, diag: { ...DIAG, path: { a: 1 } } }],
    ['a path outside the list', { ...BASE, diag: { ...DIAG, path: 'my own path' } }],
    ['an audio session outside the list', { ...BASE, diag: { ...DIAG, audioSession: 'free text' } }],
    ['a playback outside the list', { ...BASE, diag: { ...DIAG, playback: 'https://example.test/x.m3u8' } }],
    ['a browser outside the list', { ...BASE, diag: { ...DIAG, browser: 'Mozilla/5.0 (iPhone)' } }],
    ['null written as text', { ...BASE, diag: { ...DIAG, browser: 'null' } }],
    ['a key of Object.prototype', { ...BASE, diag: { ...DIAG, constructor: 1 } }],
    ['pieces below zero', { ...BASE, diag: { ...DIAG, pieces: -1 } }],
    ['pieces not a whole number', { ...BASE, diag: { ...DIAG, pieces: 1.5 } }],
    ['pieces out of bounds', { ...BASE, diag: { ...DIAG, pieces: 1e9 } }],
    ['pieces as text', { ...BASE, diag: { ...DIAG, pieces: '12' } }],
    ['silentPieces out of bounds', { ...BASE, diag: { ...DIAG, silentPieces: 100001 } }],
    ['a peak above 1', { ...BASE, diag: { ...DIAG, peak: 2 } }],
    ['a negative peak', { ...BASE, diag: { ...DIAG, peak: -0.1 } }],
    ['a volume above 1', { ...BASE, diag: { ...DIAG, volume: 3 } }],
    ['a rate out of bounds', { ...BASE, diag: { ...DIAG, rate: 10000000 } }],
    ['a micRate as text', { ...BASE, diag: { ...DIAG, micRate: '48000' } }],
    ['an os out of bounds', { ...BASE, diag: { ...DIAG, os: 5000 } }],
    ['an os as text', { ...BASE, diag: { ...DIAG, os: '18.0' } }],
    ['ec as text', { ...BASE, diag: { ...DIAG, ec: 'yes' } }],
    ['muted as a number', { ...BASE, diag: { ...DIAG, muted: 1 } }],
    ['paused as text', { ...BASE, diag: { ...DIAG, paused: 'false' } }],
    ['a speed above 16', { ...BASE, diag: { ...DIAG, speed: 17 } }],
    ['a negative speed', { ...BASE, diag: { ...DIAG, speed: -1 } }],
    ['a speed as text', { ...BASE, diag: { ...DIAG, speed: '1x' } }],
    ['an os just past the bound', { ...BASE, diag: { ...DIAG, os: 999.5 } }],
  ])('stores the event without diag for %s', async (_label, props) => {
    const { admin, deps } = setup();
    const response = await invoke(post(props), deps);
    expect(response.status).toBe(200);
    expect(admin.inserts).toHaveLength(1);
    expect(admin.inserts[0].row.props).toEqual(BASE);
  });

  it('another event name keeps its free props', async () => {
    const { admin, deps } = setup();
    const response = await invoke(request('POST', '/api/analytics/event', { body: { name: 'factcheck_other', props: { anything: 'goes' } } }), deps);
    expect(response.status).toBe(200);
    expect(admin.inserts).toHaveLength(1);
  });
});
