import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => {
    throw new Error('tests must inject their clients');
  }),
}));

import { handleAnalyticsApi } from '../../server/analyticsApi.mjs';
import { resetGoogleInsightsCaches } from '../../server/googleInsights.mjs';

// F490: placeholder values only; nothing here is a real credential or identifier.
const OIDC = 'vercel-oidc-placeholder-jwt';
const FEDERATED = 'sts-federated-placeholder';
const ACCESS = 'sa-access-placeholder';
const ENV = {
  GOOGLE_WIF_AUDIENCE: '//iam.googleapis.com/projects/123/locations/global/workloadIdentityPools/vercel/providers/vercel',
  GOOGLE_SERVICE_ACCOUNT_EMAIL: 'insights@example-project.iam.gserviceaccount.com',
  GA4_PROPERTY_ID: '987654',
  GSC_SITE_URL: 'https://www.example.test/',
  // F490: the OIDC header is read only on Vercel.
  VERCEL: '1',
};
// 06:00 UTC on 1 Dec 2026: 11:30 on 1 Dec in India, 22:00 on 30 Nov in California.
const NOW = new Date('2026-12-01T06:00:00Z');

const STS_URL = 'https://sts.googleapis.com/v1/token';
const IAM_URL = `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${ENV.GOOGLE_SERVICE_ACCOUNT_EMAIL}:generateAccessToken`;
const GA_BATCH = 'https://analyticsdata.googleapis.com/v1beta/properties/987654:batchRunReports';
const GA_REALTIME = 'https://analyticsdata.googleapis.com/v1beta/properties/987654:runRealtimeReport';
const GSC_QUERY = 'https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fwww.example.test%2F/searchAnalytics/query';

function request(url, { authorization = 'Bearer admin-token', oidc = OIDC, keepEmpty = false } = {}) {
  const headers = { host: 'localhost' };
  if (authorization) headers.authorization = authorization;
  if (oidc || (keepEmpty && typeof oidc === 'string')) headers['x-vercel-oidc-token'] = oidc;
  return { method: 'GET', url, headers };
}

async function invoke(req, deps) {
  const res = { setHeader: vi.fn(), end: vi.fn() };
  await handleAnalyticsApi(req, res, vi.fn(), deps);
  const raw = res.end.mock.calls[0]?.[0];
  return { status: res.statusCode, raw, body: raw ? JSON.parse(raw) : undefined, res };
}

function fakeCaller({ admin = true } = {}) {
  return {
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: 'u1', email: 'caller@example.test' } }, error: null })) },
    rpc: vi.fn(async (name) => ({
      data: name === 'is_platform_admin' ? admin : { user_id: 'u1', role: admin ? 'admin' : 'user', status: 'active' },
      error: null,
    })),
  };
}

function deps({ admin = true } = {}) {
  const adminClient = vi.fn(() => {
    throw new Error('the Google routes never use the database');
  });
  return { adminClient, clientForToken: vi.fn(() => fakeCaller({ admin })) };
}

const row = (dims, mets) => ({ dimensionValues: dims.map((value) => ({ value })), metricValues: mets.map((value) => ({ value: String(value) })) });
const meta = { timeZone: 'Asia/Kolkata', currencyCode: 'INR' };

function gaBatch(body) {
  if (body.requests.length === 5) {
    return {
      kind: 'analyticsData#batchRunReports',
      reports: [
        { rows: [row([], ['120', '80', '150', '400', '7'])], metadata: meta },
        // Days: 26 Nov is missing (zero-filled), 24 Nov is outside the 7-day range and dropped.
        {
          rows: [
            row(['20261124'], [1, 1, 1]),
            row(['20261125'], ['10', '12', '30']),
            row(['20261127'], ['20', '22', '60']),
            row(['20261201'], ['5', '6', '9']),
          ],
          metadata: meta,
        },
        { rows: [row(['Organic Search'], ['40', '35', '2']), row(['Paid Social'], ['90', '70', '5'])], metadata: meta },
        { rows: [row(['instagram', 'paid', 'winter'], ['90', '70', '5'])], metadata: meta },
        { rows: [row(['/', 'Home'], ['200', '90']), row(['/pricing', 'Pricing'], ['300', '50'])], metadata: meta },
      ],
    };
  }
  return {
    reports: [
      { rows: [row(['mobile'], ['100', '80']), row(['desktop'], ['50', '40'])] },
      // No rows key at all: Google omits it for an empty report.
      { metadata: meta },
      { rows: [row(['page_view'], ['400']), row(['sign_up'], ['not-a-number'])] },
    ],
  };
}

function gscQuery(body) {
  if (body.dimensions[0] === 'date') {
    return {
      rows: [
        { keys: ['2026-11-21'], clicks: 2, impressions: 100, ctr: 0.02, position: 10 },
        { keys: ['2026-11-25'], clicks: 3, impressions: 300, ctr: 0.01, position: 4 },
        { keys: ['2026-11-28'], clicks: 50, impressions: 500, ctr: 0.1, position: 1 },
      ],
      responseAggregationType: 'byProperty',
      metadata: { first_incomplete_date: '2026-11-28' },
    };
  }
  const key = { query: 'niyantran terminal', page: 'https://www.example.test/', country: 'ind', device: 'MOBILE' }[body.dimensions[0]];
  return { rows: [{ keys: [key], clicks: 4, impressions: 40, ctr: 0.1, position: 2.345 }, { keys: [`${key}-b`], clicks: 9, impressions: 90, ctr: 0.1, position: 7.05 }] };
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A fetch fake for the five Google endpoints; `override(url, init)` may return a Response first. */
function installGoogle({ override, expireTime = '2026-12-01T07:00:00Z' } = {}) {
  const fetchMock = vi.fn(async (url, init) => {
    const replaced = override?.(url, init);
    if (replaced) return replaced;
    const body = JSON.parse(init.body);
    if (url === STS_URL) return json({ access_token: FEDERATED, issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'Bearer', expires_in: 3599 });
    if (url === IAM_URL) return json({ accessToken: ACCESS, expireTime });
    if (url === GA_BATCH) return json(gaBatch(body));
    if (url === GA_REALTIME) return json({ rows: [{ metricValues: [{ value: '3' }] }], rowCount: 1 });
    if (url === GSC_QUERY) return json(gscQuery(body));
    throw new Error(`unexpected URL ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function stubEnv(values = ENV) {
  for (const [k, v] of Object.entries(values)) vi.stubEnv(k, v);
}

let errorLog;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  resetGoogleInsightsCaches();
  stubEnv();
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(['/api/analytics/google?period=7d', '/api/analytics/search?period=28d'])('%s access', (path) => {
  it('answers 401 without a bearer and never calls Google', async () => {
    const fetchMock = installGoogle();
    const response = await invoke(request(path, { authorization: null }), deps());
    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 403 to a non-admin, never calls Google and never serves the cached answer', async () => {
    const fetchMock = installGoogle();
    const first = await invoke(request(path), deps());
    expect(first.status).toBe(200);
    expect(first.body.connected).toBe(true);
    fetchMock.mockClear();

    const response = await invoke(request(path), deps({ admin: false }));
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ ok: false, error: 'Internal admin access required' });
    expect(response.raw).not.toMatch(/connected|clicks|users/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('checks the admin before the period', async () => {
    const fetchMock = installGoogle();
    const response = await invoke(request(path.replace(/period=\w+/, 'period=1y')), deps({ admin: false }));
    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers not connected with no outbound call when any setting is missing or it is not running on Vercel', async () => {
    const fetchMock = installGoogle();
    for (const name of Object.keys(ENV)) {
      vi.unstubAllEnvs();
      stubEnv({ ...ENV, [name]: '' });
      const response = await invoke(request(path), deps());
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ ok: true, connected: false, reason: 'not_configured' });
    }
    vi.unstubAllEnvs();
    stubEnv({ ...ENV, VERCEL: 'true' });
    const notVercel = await invoke(request(path), deps());
    expect(notVercel.body).toEqual({ ok: true, connected: false, reason: 'not_configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('with full settings but no OIDC token answers 502, logs the step and makes no outbound call', async () => {
    const fetchMock = installGoogle();
    for (const oidc of [null, '', '   ']) {
      errorLog.mockClear();
      const response = await invoke(request(path, { oidc: oidc === null ? null : oidc, keepEmpty: true }), deps());
      expect(response.status).toBe(502);
      expect(response.body).toEqual({ ok: false, error: 'Google request failed' });
      expect(errorLog.mock.calls.map((c) => c.join(' ')).join('\n')).toContain('google-insights: no OIDC token on the request');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers not connected for an invalid setting instead of building a URL from it', async () => {
    const fetchMock = installGoogle();
    stubEnv({ ...ENV, GA4_PROPERTY_ID: '1/../../x', GOOGLE_SERVICE_ACCOUNT_EMAIL: 'a@b/evil?' });
    const response = await invoke(request(path), deps());
    expect(response.body).toEqual({ ok: true, connected: false, reason: 'not_configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends no-store', async () => {
    installGoogle();
    const response = await invoke(request(path), deps());
    expect(response.res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });
});

describe('periods', () => {
  it.each([
    ['/api/analytics/google', ''],
    ['/api/analytics/google', '?period=28d'],
    ['/api/analytics/google', '?period=7D'],
    ['/api/analytics/search', '?period=today'],
    ['/api/analytics/search', '?period=30d'],
    ['/api/analytics/search', '?period=toString'],
  ])('%s%s answers 400 and never calls Google', async (path, query) => {
    const fetchMock = installGoogle();
    const response = await invoke(request(`${path}${query}`), deps());
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ ok: false, error: 'Invalid period' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('sign-in to Google', () => {
  it('exchanges the Vercel token at the STS, then impersonates the service account', async () => {
    const fetchMock = installGoogle();
    await invoke(request('/api/analytics/google?period=7d'), deps());
    const [stsCall, iamCall] = fetchMock.mock.calls;

    expect(stsCall[0]).toBe(STS_URL);
    expect(stsCall[1].method).toBe('POST');
    expect(stsCall[1].headers.Authorization).toBeUndefined();
    expect(JSON.parse(stsCall[1].body)).toEqual({
      grantType: 'urn:ietf:params:oauth:grant-type:token-exchange',
      audience: ENV.GOOGLE_WIF_AUDIENCE,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token',
      subjectToken: OIDC,
      subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt',
    });

    expect(iamCall[0]).toBe(IAM_URL);
    expect(iamCall[1].method).toBe('POST');
    expect(iamCall[1].headers.Authorization).toBe(`Bearer ${FEDERATED}`);
    expect(JSON.parse(iamCall[1].body)).toEqual({
      scope: ['https://www.googleapis.com/auth/analytics.readonly', 'https://www.googleapis.com/auth/webmasters.readonly'],
    });

    for (const [url, init] of fetchMock.mock.calls.slice(2)) {
      expect(init.headers.Authorization).toBe(`Bearer ${ACCESS}`);
      expect(url).toMatch(/^https:\/\/analyticsdata\.googleapis\.com\//);
    }
    for (const [, init] of fetchMock.mock.calls) expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('sends the Vercel token to sts.googleapis.com only and never returns or logs it', async () => {
    const fetchMock = installGoogle();
    const google = await invoke(request('/api/analytics/google?period=30d'), deps());
    resetGoogleInsightsCaches();
    const search = await invoke(request('/api/analytics/search?period=90d'), deps());

    const carriers = fetchMock.mock.calls.filter(([url, init]) => `${url} ${JSON.stringify(init.headers)} ${init.body}`.includes(OIDC));
    expect(carriers.length).toBe(2);
    for (const [url] of carriers) expect(new URL(url).host).toBe('sts.googleapis.com');
    expect(google.raw).not.toContain(OIDC);
    expect(search.raw).not.toContain(OIDC);
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain(OIDC);
  });

  it('reuses the access token until 60 s before it expires, then signs in again', async () => {
    const fetchMock = installGoogle({ expireTime: '2026-12-01T06:10:00Z' });
    const signIns = () => fetchMock.mock.calls.filter(([url]) => url === STS_URL).length;

    await invoke(request('/api/analytics/google?period=7d'), deps());
    await invoke(request('/api/analytics/search?period=7d'), deps());
    expect(signIns()).toBe(1);

    vi.setSystemTime(new Date('2026-12-01T06:08:59Z'));
    await invoke(request('/api/analytics/google?period=30d'), deps());
    expect(signIns()).toBe(1);

    vi.setSystemTime(new Date('2026-12-01T06:09:00Z'));
    await invoke(request('/api/analytics/google?period=today'), deps());
    expect(signIns()).toBe(2);
    expect(fetchMock.mock.calls.filter(([url]) => url === IAM_URL).length).toBe(2);
  });
});

describe('GET /api/analytics/google', () => {
  it('maps the reports to the fixed shape', async () => {
    const fetchMock = installGoogle();
    const response = await invoke(request('/api/analytics/google?period=7d'), deps());
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      ok: true,
      connected: true,
      period: '7d',
      from: '2026-11-25',
      to: '2026-12-01',
      totals: { users: 120, new_users: 80, sessions: 150, views: 400, key_events: 7 },
      days: [
        { day: '2026-11-25', users: 10, sessions: 12, views: 30 },
        { day: '2026-11-26', users: 0, sessions: 0, views: 0 },
        { day: '2026-11-27', users: 20, sessions: 22, views: 60 },
        { day: '2026-11-28', users: 0, sessions: 0, views: 0 },
        { day: '2026-11-29', users: 0, sessions: 0, views: 0 },
        { day: '2026-11-30', users: 0, sessions: 0, views: 0 },
        { day: '2026-12-01', users: 5, sessions: 6, views: 9 },
      ],
      channels: [
        { channel: 'Paid Social', sessions: 90, users: 70, key_events: 5 },
        { channel: 'Organic Search', sessions: 40, users: 35, key_events: 2 },
      ],
      sources: [{ source: 'instagram', medium: 'paid', campaign: 'winter', sessions: 90, users: 70, key_events: 5 }],
      pages: [
        { path: '/pricing', title: 'Pricing', views: 300, users: 50 },
        { path: '/', title: 'Home', views: 200, users: 90 },
      ],
      devices: [
        { device: 'mobile', sessions: 100, users: 80 },
        { device: 'desktop', sessions: 50, users: 40 },
      ],
      countries: [],
      events: [
        { name: 'page_view', count: 400 },
        { name: 'sign_up', count: 0 },
      ],
      realtime: { users_30m: 3 },
    });
    // Sign-in (2) + two batches + one realtime report.
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('asks GA for the right ranges, reports and at most five requests a batch', async () => {
    const fetchMock = installGoogle();
    await invoke(request('/api/analytics/google?period=30d'), deps());
    const batches = fetchMock.mock.calls.filter(([url]) => url === GA_BATCH).map(([, init]) => JSON.parse(init.body));
    expect(batches.map((b) => b.requests.length).sort()).toEqual([3, 5]);
    const all = batches.flatMap((b) => b.requests);
    for (const r of all) expect(r.dateRanges).toEqual([{ startDate: '29daysAgo', endDate: 'today' }]);
    const dims = all.map((r) => (r.dimensions || []).map((d) => d.name).join(','));
    expect(dims.sort()).toEqual(
      ['', 'country', 'date', 'deviceCategory', 'eventName', 'pagePath,pageTitle', 'sessionDefaultChannelGroup', 'sessionSource,sessionMedium,sessionCampaignName'].sort(),
    );
    const sources = all.find((r) => r.dimensions?.[0]?.name === 'sessionSource');
    expect(sources.orderBys).toEqual([{ metric: { metricName: 'sessions' }, desc: true }]);
    expect(sources.limit).toBe(20);
    const realtime = fetchMock.mock.calls.find(([url]) => url === GA_REALTIME);
    expect(JSON.parse(realtime[1].body)).toEqual({ metrics: [{ name: 'activeUsers' }] });
  });

  it('uses today..today for today and keeps one zero-filled day when GA has no rows', async () => {
    installGoogle({
      override: (url, init) => {
        if (url !== GA_BATCH) return null;
        const n = JSON.parse(init.body).requests.length;
        return json({ reports: Array.from({ length: n }, () => ({ metadata: meta })) });
      },
    });
    const response = await invoke(request('/api/analytics/google?period=today'), deps());
    expect(response.body).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-01',
      totals: { users: 0, new_users: 0, sessions: 0, views: 0, key_events: 0 },
      days: [{ day: '2026-12-01', users: 0, sessions: 0, views: 0 }],
      channels: [],
      sources: [],
      pages: [],
    });
  });

  it('takes from, to and the days from the property time zone, not UTC', async () => {
    // 20:00 UTC on 30 Nov is already 01:30 on 1 Dec in India.
    vi.setSystemTime(new Date('2026-11-30T20:00:00Z'));
    installGoogle();
    const response = await invoke(request('/api/analytics/google?period=7d'), deps());
    expect(response.body).toMatchObject({ from: '2026-11-25', to: '2026-12-01' });
    expect(response.body.days.map((d) => d.day)).toEqual([
      '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01',
    ]);
    expect(response.body.days.at(-1)).toEqual({ day: '2026-12-01', users: 5, sessions: 6, views: 9 });
    expect(response.body.days[1]).toEqual({ day: '2026-11-26', users: 0, sessions: 0, views: 0 });
  });

  it('keeps the top 20 of a long list, largest first', async () => {
    installGoogle({
      override: (url, init) => {
        if (url !== GA_BATCH) return null;
        const body = JSON.parse(init.body);
        if (body.requests.length !== 3) return null;
        const events = { rows: Array.from({ length: 30 }, (_, i) => row([`e${i}`], [String(i)])) };
        return json({ reports: [{}, {}, events] });
      },
    });
    const response = await invoke(request('/api/analytics/google?period=7d'), deps());
    expect(response.body.events).toHaveLength(20);
    expect(response.body.events[0]).toEqual({ name: 'e29', count: 29 });
    expect(response.body.events[19]).toEqual({ name: 'e10', count: 10 });
  });
});

describe('GET /api/analytics/search', () => {
  it('ends the range the day before the first incomplete date and maps the shape', async () => {
    const fetchMock = installGoogle();
    const response = await invoke(request('/api/analytics/search?period=7d'), deps());
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      ok: true,
      connected: true,
      period: '7d',
      from: '2026-11-21',
      to: '2026-11-27',
      totals: { clicks: 5, impressions: 400, ctr: 5 / 400, position: 5.5 },
      days: [
        { day: '2026-11-21', clicks: 2, impressions: 100 },
        { day: '2026-11-22', clicks: 0, impressions: 0 },
        { day: '2026-11-23', clicks: 0, impressions: 0 },
        { day: '2026-11-24', clicks: 0, impressions: 0 },
        { day: '2026-11-25', clicks: 3, impressions: 300 },
        { day: '2026-11-26', clicks: 0, impressions: 0 },
        { day: '2026-11-27', clicks: 0, impressions: 0 },
      ],
      queries: [
        { query: 'niyantran terminal-b', clicks: 9, impressions: 90, ctr: 0.1, position: 7.1 },
        { query: 'niyantran terminal', clicks: 4, impressions: 40, ctr: 0.1, position: 2.3 },
      ],
      pages: [
        { page: 'https://www.example.test/-b', clicks: 9, impressions: 90, ctr: 0.1, position: 7.1 },
        { page: 'https://www.example.test/', clicks: 4, impressions: 40, ctr: 0.1, position: 2.3 },
      ],
      countries: [
        { country: 'ind-b', clicks: 9, impressions: 90 },
        { country: 'ind', clicks: 4, impressions: 40 },
      ],
      devices: [
        { device: 'MOBILE-b', clicks: 9, impressions: 90 },
        { device: 'MOBILE', clicks: 4, impressions: 40 },
      ],
    });

    const bodies = fetchMock.mock.calls.filter(([url]) => url === GSC_QUERY).map(([, init]) => JSON.parse(init.body));
    expect(bodies[0]).toEqual({ startDate: '2026-11-13', endDate: '2026-11-30', dimensions: ['date'], dataState: 'all', rowLimit: 500 });
    for (const body of bodies.slice(1)) {
      expect(body).toMatchObject({ startDate: '2026-11-21', endDate: '2026-11-27', rowLimit: 20 });
      expect(body.dataState).toBeUndefined();
    }
    expect(bodies.slice(1).map((b) => b.dimensions[0]).sort()).toEqual(['country', 'device', 'page', 'query']);
  });

  it('without an incomplete-date marker ends at the latest dated row', async () => {
    installGoogle({
      override: (url, init) => {
        if (url !== GSC_QUERY || JSON.parse(init.body).dimensions[0] !== 'date') return null;
        return json({ rows: [{ keys: ['2026-11-26'], clicks: '1', impressions: '10', ctr: 0.1, position: '3' }] });
      },
    });
    const response = await invoke(request('/api/analytics/search?period=7d'), deps());
    expect(response.body).toMatchObject({ from: '2026-11-20', to: '2026-11-26', totals: { clicks: 1, impressions: 10, ctr: 0.1, position: 3 } });
    expect(response.body.days.at(-1)).toEqual({ day: '2026-11-26', clicks: 1, impressions: 10 });
  });

  it.each(['garbage', '2026-13-45', '2026-02-30', 20261128])('treats a malformed first_incomplete_date (%s) as no marker', async (marker) => {
    installGoogle({
      override: (url, init) => {
        if (url !== GSC_QUERY || JSON.parse(init.body).dimensions[0] !== 'date') return null;
        return json({ rows: [{ keys: ['2026-11-26'], clicks: 1, impressions: 10, ctr: 0.1, position: 3 }], metadata: { first_incomplete_date: marker } });
      },
    });
    const response = await invoke(request('/api/analytics/search?period=7d'), deps());
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ from: '2026-11-20', to: '2026-11-26' });
  });

  it('with no rows ends three days ago, zero-fills and makes no further query', async () => {
    const fetchMock = installGoogle({
      override: (url) => (url === GSC_QUERY ? json({ responseAggregationType: 'byProperty' }) : null),
    });
    const response = await invoke(request('/api/analytics/search?period=28d'), deps());
    expect(response.body).toMatchObject({
      from: '2026-10-31',
      to: '2026-11-27',
      totals: { clicks: 0, impressions: 0, ctr: 0, position: 0 },
      queries: [],
      pages: [],
      countries: [],
      devices: [],
    });
    expect(response.body.days).toHaveLength(28);
    expect(fetchMock.mock.calls.filter(([url]) => url === GSC_QUERY)).toHaveLength(1);
  });
});

describe('Google 401 and sign-in sharing', () => {
  const unauthorised = () => json({ error: { code: 401, message: 'Request had invalid authentication credentials.', status: 'UNAUTHENTICATED' } }, 401);
  const count = (fetchMock, url) => fetchMock.mock.calls.filter(([u]) => u === url).length;

  it('a GA 401 drops the cached token, signs in again and retries that call once', async () => {
    let realtimeCalls = 0;
    const fetchMock = installGoogle({ override: (url) => url === GA_REALTIME && ++realtimeCalls === 1 && unauthorised() });
    const response = await invoke(request('/api/analytics/google?period=7d'), deps());
    expect(response.status).toBe(200);
    expect(response.body.realtime).toEqual({ users_30m: 3 });
    expect(count(fetchMock, STS_URL)).toBe(2);
    expect(count(fetchMock, GA_REALTIME)).toBe(2);
  });

  it('a second GA 401 answers 502 without a further retry, and the next request signs in again', async () => {
    const fetchMock = installGoogle({ override: (url) => url === GA_REALTIME && unauthorised() });
    const response = await invoke(request('/api/analytics/google?period=7d'), deps());
    expect(response.status).toBe(502);
    expect(response.body).toEqual({ ok: false, error: 'Google request failed' });
    expect(count(fetchMock, GA_REALTIME)).toBe(2);
    expect(count(fetchMock, STS_URL)).toBe(2);

    await invoke(request('/api/analytics/google?period=7d'), deps());
    expect(count(fetchMock, STS_URL)).toBe(3);
  });

  it('a Search Console 401 drops the cached token, signs in again and retries that call once', async () => {
    let dateCalls = 0;
    const fetchMock = installGoogle({
      override: (url, init) => url === GSC_QUERY && JSON.parse(init.body).dimensions[0] === 'date' && ++dateCalls === 1 && unauthorised(),
    });
    const response = await invoke(request('/api/analytics/search?period=7d'), deps());
    expect(response.status).toBe(200);
    expect(response.body.to).toBe('2026-11-27');
    expect(count(fetchMock, STS_URL)).toBe(2);
    expect(dateCalls).toBe(2);
  });

  it('a 403 is not retried', async () => {
    const fetchMock = installGoogle({ override: (url) => url === GA_REALTIME && json({ error: { code: 403, status: 'PERMISSION_DENIED' } }, 403) });
    expect((await invoke(request('/api/analytics/google?period=7d'), deps())).status).toBe(502);
    expect(count(fetchMock, GA_REALTIME)).toBe(1);
    expect(count(fetchMock, STS_URL)).toBe(1);
  });

  it('two requests on a cold start share one sign-in', async () => {
    const fetchMock = installGoogle();
    const [google, search] = await Promise.all([
      invoke(request('/api/analytics/google?period=7d'), deps()),
      invoke(request('/api/analytics/search?period=7d'), deps()),
    ]);
    expect(google.status).toBe(200);
    expect(search.status).toBe(200);
    expect(count(fetchMock, STS_URL)).toBe(1);
    expect(count(fetchMock, IAM_URL)).toBe(1);
  });

  it('a failed shared sign-in is not kept: the next request signs in again', async () => {
    let stsCalls = 0;
    const fetchMock = installGoogle({ override: (url) => url === STS_URL && ++stsCalls === 1 && json({ error: 'invalid_grant' }, 400) });
    const [a, b] = await Promise.all([
      invoke(request('/api/analytics/google?period=7d'), deps()),
      invoke(request('/api/analytics/search?period=7d'), deps()),
    ]);
    expect([a.status, b.status]).toEqual([502, 502]);
    expect(count(fetchMock, STS_URL)).toBe(1);
    const c = await invoke(request('/api/analytics/google?period=7d'), deps());
    expect(c.status).toBe(200);
    expect(count(fetchMock, STS_URL)).toBe(2);
  });
});

describe('Google failures', () => {
  const secretText = 'Permission denied on property 987654 for insights@example-project';
  const cases = [
    ['token exchange 400', (url) => url === STS_URL && json({ error: 'invalid_grant', error_description: secretText }, 400), 'token exchange', 'HTTP 400 invalid_grant'],
    ['impersonation 403', (url) => url === IAM_URL && json({ error: { code: 403, message: secretText, status: 'PERMISSION_DENIED' } }, 403), 'impersonation', 'HTTP 403 PERMISSION_DENIED'],
    ['GA 500', (url) => url === GA_BATCH && json({ error: { code: 500, message: secretText, status: 'INTERNAL' } }, 500), 'analytics batch', 'HTTP 500 INTERNAL'],
    ['GA 429', (url) => url === GA_REALTIME && json({ error: { code: 429, message: secretText, status: 'RESOURCE_EXHAUSTED' } }, 429), 'analytics realtime', 'HTTP 429 RESOURCE_EXHAUSTED'],
    ['STS malformed', (url) => url === STS_URL && json({ token: 'x' }), 'token exchange', 'malformed body'],
    ['IAM bad expiry', (url) => url === IAM_URL && json({ accessToken: ACCESS, expireTime: 'soon' }), 'impersonation', 'malformed body'],
    ['GA not JSON', (url) => url === GA_BATCH && new Response(`<html>${secretText}</html>`, { status: 200 }), 'analytics batch', 'unreadable body'],
    ['GA wrong report count', (url) => url === GA_BATCH && json({ reports: [] }), 'analytics batch', 'malformed body'],
    ['GA array body', (url) => url === GA_REALTIME && json([1, 2]), 'analytics realtime', 'malformed body'],
    ['network error', (url) => url === GA_BATCH && Promise.reject(new TypeError(secretText)), 'analytics batch', 'network error'],
  ];

  it.each(cases)('%s answers 502 with a fixed message and logs the step and status only', async (_name, override, step, detail) => {
    installGoogle({ override });
    const response = await invoke(request('/api/analytics/google?period=7d'), deps());
    expect(response.status).toBe(502);
    expect(response.body).toEqual({ ok: false, error: 'Google request failed' });
    const logged = errorLog.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logged).toContain(`F490: Google ${step}`);
    expect(logged).toContain(detail);
    expect(logged).not.toContain(secretText);
    expect(logged).not.toContain(OIDC);
    expect(logged).not.toContain(FEDERATED);
    expect(logged).not.toContain(ACCESS);
  });

  it('a Search Console failure answers 502 too', async () => {
    installGoogle({ override: (url) => url === GSC_QUERY && json({ error: { code: 403, message: secretText, status: 'PERMISSION_DENIED' } }, 403) });
    const response = await invoke(request('/api/analytics/search?period=90d'), deps());
    expect(response.status).toBe(502);
    expect(response.raw).not.toContain(secretText);
  });

  it('gives up after 8 s and answers 502', async () => {
    installGoogle({
      override: (url, init) =>
        url === GA_REALTIME &&
        new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
    });
    const pending = invoke(request('/api/analytics/google?period=7d'), deps());
    await vi.advanceTimersByTimeAsync(7999);
    let settled = false;
    pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const response = await pending;
    expect(response.status).toBe(502);
    expect(errorLog.mock.calls.map((c) => c.join(' ')).join('\n')).toContain('F490: Google analytics realtime failed (timeout)');
  });

  it('does not cache a failure', async () => {
    let failing = true;
    const fetchMock = installGoogle({ override: (url) => failing && url === GA_REALTIME && json({}, 503) });
    expect((await invoke(request('/api/analytics/google?period=7d'), deps())).status).toBe(502);
    failing = false;
    fetchMock.mockClear();
    expect((await invoke(request('/api/analytics/google?period=7d'), deps())).status).toBe(200);
    expect(fetchMock).toHaveBeenCalled();
  });
});

describe('answer cache', () => {
  it('serves a repeat within 60 s from memory, per route and period, and asks Google again after', async () => {
    const fetchMock = installGoogle();
    const first = await invoke(request('/api/analytics/google?period=7d'), deps());
    const calls = fetchMock.mock.calls.length;

    vi.setSystemTime(new Date(NOW.getTime() + 59_999));
    const again = await invoke(request('/api/analytics/google?period=7d'), deps());
    expect(again.body).toEqual(first.body);
    expect(fetchMock.mock.calls.length).toBe(calls);

    await invoke(request('/api/analytics/google?period=30d'), deps());
    expect(fetchMock.mock.calls.length).toBeGreaterThan(calls);
    const afterOther = fetchMock.mock.calls.length;

    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    await invoke(request('/api/analytics/google?period=7d'), deps());
    expect(fetchMock.mock.calls.length).toBeGreaterThan(afterOther);
  });
});
