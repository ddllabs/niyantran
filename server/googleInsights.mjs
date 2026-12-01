/**
 * F490: live Google Analytics 4 and Search Console figures for the admin Insights tabs.
 *   GET /api/analytics/google?period=today|7d|30d   (internal admin; routed from analyticsApi.mjs)
 *   GET /api/analytics/search?period=7d|28d|90d     (internal admin; routed from analyticsApi.mjs)
 *
 * Sign-in is keyless: the Vercel OIDC token of the incoming request (header
 * `x-vercel-oidc-token`) is exchanged at Google's Security Token Service, and the
 * federated token impersonates the service account for a read-only access token.
 * The caller (analyticsApi.mjs) checks the internal admin before calling in here.
 *
 * Docs:
 *   https://docs.cloud.google.com/iam/docs/reference/sts/rest/v1/TopLevel/token
 *   https://docs.cloud.google.com/iam/docs/reference/credentials/rest/v1/projects.serviceAccounts/generateAccessToken
 *   https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/batchRunReports
 *   https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/runRealtimeReport
 *   https://developers.google.com/webmaster-tools/v1/searchanalytics/query
 *   https://vercel.com/docs/oidc/access-other-services
 */

const STS_URL = 'https://sts.googleapis.com/v1/token';
const IAM_BASE = 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/';
const GA_BASE = 'https://analyticsdata.googleapis.com/v1beta/properties/';
const GSC_BASE = 'https://www.googleapis.com/webmasters/v3/sites/';

const SCOPES = ['https://www.googleapis.com/auth/analytics.readonly', 'https://www.googleapis.com/auth/webmasters.readonly'];
const TIMEOUT_MS = 8000;
const TOKEN_MARGIN_MS = 60 * 1000;
const ANSWER_TTL_MS = 60 * 1000;
const TOP = 20;

// F490: period -> days before today that the range starts (GA) or the range length (Search Console).
const GA_PERIODS = { today: 0, '7d': 6, '30d': 29 };
const GSC_PERIODS = { '7d': 7, '28d': 28, '90d': 90 };
// F490: how far back the first Search Console call looks for the latest served date.
const GSC_LAG_WINDOW = 10;

const NOT_CONFIGURED = Object.freeze({ ok: true, connected: false, reason: 'not_configured' });
const FAILED = Object.freeze({ ok: false, error: 'Google request failed' });
const INVALID_PERIOD = Object.freeze({ ok: false, error: 'Invalid period' });

let tokenCache = null;
// F490: one in-flight sign-in shared by concurrent requests; cleared when it settles.
let signingIn = null;
const answerCache = new Map();

/** Clears the access-token and answer caches (tests only). */
export function resetGoogleInsightsCaches() {
  tokenCache = null;
  signingIn = null;
  answerCache.clear();
}

class GoogleFailure extends Error {
  constructor(step, status = 0) {
    super(step);
    this.status = status;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * F490: the four env values, validated, and the OIDC header. Returns null when not configured
 * (a value missing or malformed, or not running on Vercel). Only these values (never the
 * query or other headers) go into an outbound URL, so they are checked here.
 */
function readConfig(headers) {
  // F490: the OIDC header is trusted only on Vercel, which sets it; elsewhere it is not read.
  if (process.env.VERCEL !== '1') return null;
  const audience = process.env.GOOGLE_WIF_AUDIENCE;
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const property = process.env.GA4_PROPERTY_ID;
  const site = process.env.GSC_SITE_URL;
  if (![audience, email, property, site].every((v) => typeof v === 'string' && v.trim())) return null;
  const oidc = headers?.['x-vercel-oidc-token'];
  const config = {
    oidc: typeof oidc === 'string' ? oidc.trim() : '',
    audience: audience.trim(),
    email: email.trim(),
    property: property.trim(),
    site: site.trim(),
  };
  const valid =
    config.audience.startsWith('//iam.googleapis.com/') &&
    /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$/.test(config.email) &&
    /^\d{1,20}$/.test(config.property) &&
    (/^https?:\/\/[^\s]+$/.test(config.site) || /^sc-domain:[^\s/]+$/.test(config.site));
  if (!valid) {
    console.error('F490: Google insights config is invalid; answering not connected');
    return null;
  }
  return config;
}

/** Google's error code word (`PERMISSION_DENIED`, `invalid_grant`), never its message text. */
function googleCode(body) {
  const code = isPlainObject(body?.error) ? body.error.status : body?.error;
  return typeof code === 'string' && /^[A-Za-z_]{1,64}$/.test(code) ? code : '';
}

function fail(step, detail, status = 0) {
  console.error(`F490: Google ${step} failed (${detail})`);
  return new GoogleFailure(step, status);
}

/** One POST with an 8 s timeout covering the response body. Returns the parsed JSON object. */
async function post(step, url, body, accessToken) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    let response;
    try {
      const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
      if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
      response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
    } catch {
      throw fail(step, controller.signal.aborted ? 'timeout' : 'network error');
    }
    let data;
    try {
      data = await response.json();
    } catch {
      throw fail(step, controller.signal.aborted ? 'timeout' : `HTTP ${response.status}, unreadable body`);
    }
    if (!response.ok) {
      const code = googleCode(data);
      throw fail(step, `HTTP ${response.status}${code ? ` ${code}` : ''}`, response.status);
    }
    if (!isPlainObject(data)) throw fail(step, `HTTP ${response.status}, malformed body`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * F490: a service-account access token, cached in memory until 60 s before it expires.
 * Concurrent callers share one sign-in. The Vercel OIDC token is sent to the STS only and
 * is never cached.
 */
async function accessToken(config) {
  const key = `${config.audience}|${config.email}`;
  if (tokenCache && tokenCache.key === key && Date.now() < tokenCache.expiresAt - TOKEN_MARGIN_MS) return tokenCache.token;
  if (signingIn && signingIn.key === key) return signingIn.promise;
  const promise = signIn(config, key).finally(() => {
    if (signingIn?.promise === promise) signingIn = null;
  });
  signingIn = { key, promise };
  return promise;
}

async function signIn(config, key) {
  const sts = await post('token exchange', STS_URL, {
    grantType: 'urn:ietf:params:oauth:grant-type:token-exchange',
    audience: config.audience,
    scope: 'https://www.googleapis.com/auth/cloud-platform',
    requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token',
    subjectToken: config.oidc,
    subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt',
  });
  if (typeof sts.access_token !== 'string' || !sts.access_token) throw fail('token exchange', 'malformed body');

  const iam = await post('impersonation', `${IAM_BASE}${config.email}:generateAccessToken`, { scope: SCOPES }, sts.access_token);
  const expiresAt = typeof iam.expireTime === 'string' ? Date.parse(iam.expireTime) : NaN;
  if (typeof iam.accessToken !== 'string' || !iam.accessToken || !Number.isFinite(expiresAt)) {
    throw fail('impersonation', 'malformed body');
  }
  tokenCache = { key, token: iam.accessToken, expiresAt };
  return iam.accessToken;
}

/**
 * F490: one Google data call. On a 401 the cached token is dropped (only if it is still the
 * one that failed), and the sign-in and this call are retried once; a second failure stands.
 */
async function googleCall(step, url, body, config) {
  const token = await accessToken(config);
  try {
    return await post(step, url, body, token);
  } catch (err) {
    if (!(err instanceof GoogleFailure) || err.status !== 401) throw err;
    if (tokenCache?.token === token) tokenCache = null;
    return post(step, url, body, await accessToken(config));
  }
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function text(value) {
  return value == null ? '' : String(value);
}

function rowsOf(report) {
  return Array.isArray(report?.rows) ? report.rows : [];
}

/** YYYY-MM-DD of `ms` in an IANA time zone (UTC when the zone is unknown). */
function dayIn(ms, timeZone) {
  let zone = 'UTC';
  try {
    if (typeof timeZone === 'string' && timeZone) {
      new Intl.DateTimeFormat('en-CA', { timeZone });
      zone = timeZone;
    }
  } catch {
    zone = 'UTC';
  }
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

/** True for a real calendar date written YYYY-MM-DD. */
function isDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

function addDays(day, n) {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + n);
  return at.toISOString().slice(0, 10);
}

/** Every day from `from` to `to`, oldest first, each from `byDay` or zero-filled. */
function fillDays(from, to, byDay, zero) {
  const days = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push({ day, ...(byDay.get(day) || zero) });
  return days;
}

function top(list, key) {
  return list.sort((a, b) => b[key] - a[key]).slice(0, TOP);
}

// ---------------------------------------------------------------- Analytics

function gaReport(range, dimensions, metrics, { orderBy = metrics[0], limit = TOP } = {}) {
  const request = {
    dateRanges: [range],
    metrics: metrics.map((name) => ({ name })),
    limit,
  };
  if (dimensions.length) {
    request.dimensions = dimensions.map((name) => ({ name }));
    request.orderBys = [orderBy === 'date' ? { dimension: { dimensionName: 'date' } } : { metric: { metricName: orderBy }, desc: true }];
  }
  return request;
}

function reportsOf(batch, count, step) {
  if (!Array.isArray(batch.reports) || batch.reports.length !== count) throw fail(step, 'malformed body');
  return batch.reports;
}

async function buildGoogle(period, config) {
  const back = GA_PERIODS[period];
  const range = { startDate: back === 0 ? 'today' : `${back}daysAgo`, endDate: 'today' };
  const base = `${GA_BASE}${config.property}`;

  // F490: eight reports in two batches (at most five per batch) and one realtime report, in parallel.
  const [first, second, live] = await Promise.all([
    googleCall('analytics batch 1', `${base}:batchRunReports`, {
      requests: [
        gaReport(range, [], ['activeUsers', 'newUsers', 'sessions', 'screenPageViews', 'keyEvents'], { limit: 1 }),
        gaReport(range, ['date'], ['activeUsers', 'sessions', 'screenPageViews'], { orderBy: 'date', limit: 100 }),
        gaReport(range, ['sessionDefaultChannelGroup'], ['sessions', 'activeUsers', 'keyEvents']),
        gaReport(range, ['sessionSource', 'sessionMedium', 'sessionCampaignName'], ['sessions', 'activeUsers', 'keyEvents']),
        gaReport(range, ['pagePath', 'pageTitle'], ['screenPageViews', 'activeUsers']),
      ],
    }, config),
    googleCall('analytics batch 2', `${base}:batchRunReports`, {
      requests: [
        gaReport(range, ['deviceCategory'], ['sessions', 'activeUsers']),
        gaReport(range, ['country'], ['activeUsers']),
        gaReport(range, ['eventName'], ['eventCount']),
      ],
    }, config),
    googleCall('analytics realtime', `${base}:runRealtimeReport`, { metrics: [{ name: 'activeUsers' }] }, config),
  ]);
  const [totalsReport, daysReport, channelsReport, sourcesReport, pagesReport] = reportsOf(first, 5, 'analytics batch 1');
  const [devicesReport, countriesReport, eventsReport] = reportsOf(second, 3, 'analytics batch 2');

  // F490: GA resolves 'today' in the property's time zone; the report metadata names it.
  const to = dayIn(Date.now(), totalsReport?.metadata?.timeZone ?? daysReport?.metadata?.timeZone);
  const from = addDays(to, -back);

  const d = (row, i) => text(row?.dimensionValues?.[i]?.value);
  const m = (row, i) => num(row?.metricValues?.[i]?.value);

  const totalsRow = rowsOf(totalsReport)[0];
  const byDay = new Map();
  for (const row of rowsOf(daysReport)) {
    const raw = d(row, 0);
    if (!/^\d{8}$/.test(raw)) continue;
    byDay.set(`${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`, { users: m(row, 0), sessions: m(row, 1), views: m(row, 2) });
  }

  return {
    ok: true,
    connected: true,
    period,
    from,
    to,
    totals: {
      users: m(totalsRow, 0),
      new_users: m(totalsRow, 1),
      sessions: m(totalsRow, 2),
      views: m(totalsRow, 3),
      key_events: m(totalsRow, 4),
    },
    days: fillDays(from, to, byDay, { users: 0, sessions: 0, views: 0 }),
    channels: top(rowsOf(channelsReport).map((r) => ({ channel: d(r, 0), sessions: m(r, 0), users: m(r, 1), key_events: m(r, 2) })), 'sessions'),
    sources: top(
      rowsOf(sourcesReport).map((r) => ({ source: d(r, 0), medium: d(r, 1), campaign: d(r, 2), sessions: m(r, 0), users: m(r, 1), key_events: m(r, 2) })),
      'sessions',
    ),
    pages: top(rowsOf(pagesReport).map((r) => ({ path: d(r, 0), title: d(r, 1), views: m(r, 0), users: m(r, 1) })), 'views'),
    devices: top(rowsOf(devicesReport).map((r) => ({ device: d(r, 0), sessions: m(r, 0), users: m(r, 1) })), 'sessions'),
    countries: top(rowsOf(countriesReport).map((r) => ({ country: d(r, 0), users: m(r, 0) })), 'users'),
    events: top(rowsOf(eventsReport).map((r) => ({ name: d(r, 0), count: m(r, 0) })), 'count'),
    realtime: { users_30m: m(rowsOf(live)[0], 0) },
  };
}

// ---------------------------------------------------------------- Search Console

function position(value) {
  return Math.round(num(value) * 10) / 10;
}

async function buildSearch(period, config) {
  const length = GSC_PERIODS[period];
  const url = `${GSC_BASE}${encodeURIComponent(config.site)}/searchAnalytics/query`;

  // F490: Search Console dates are Pacific Time. The first call asks for every date of a window
  // ending today with dataState 'all'; Google then names the first incomplete date, and the range
  // ends the day before it (the latest finalised date). Without that marker the latest date with
  // rows ends it (a malformed marker counts as none); with no rows at all, three days ago.
  const todayPt = dayIn(Date.now(), 'America/Los_Angeles');
  const probe = await googleCall('search dates', url, {
    startDate: addDays(todayPt, -(length + GSC_LAG_WINDOW)),
    endDate: todayPt,
    dimensions: ['date'],
    dataState: 'all',
    rowLimit: 500,
  }, config);
  const meta = isPlainObject(probe.metadata) ? probe.metadata : {};
  const incomplete = meta.first_incomplete_date ?? meta.firstIncompleteDate;
  const dated = rowsOf(probe)
    .map((r) => ({ day: text(r?.keys?.[0]), clicks: num(r?.clicks), impressions: num(r?.impressions), position: num(r?.position) }))
    .filter((r) => isDay(r.day));
  let to;
  if (isDay(incomplete)) to = addDays(incomplete, -1);
  else if (dated.length) to = dated.reduce((max, r) => (r.day > max ? r.day : max), dated[0].day);
  else to = addDays(todayPt, -3);
  const from = addDays(to, -(length - 1));

  const inRange = dated.filter((r) => r.day >= from && r.day <= to);
  const byDay = new Map(inRange.map((r) => [r.day, { clicks: r.clicks, impressions: r.impressions }]));
  // F490: totals from the property-level daily rows: sums, ctr = clicks / impressions,
  // position = the impression-weighted mean of the daily average positions.
  const clicks = inRange.reduce((s, r) => s + r.clicks, 0);
  const impressions = inRange.reduce((s, r) => s + r.impressions, 0);
  const weighted = inRange.reduce((s, r) => s + r.position * r.impressions, 0);

  const query = (dimension) => googleCall(`search ${dimension}`, url, { startDate: from, endDate: to, dimensions: [dimension], rowLimit: TOP }, config);
  const [queries, pages, countries, devices] = inRange.length
    ? await Promise.all(['query', 'page', 'country', 'device'].map(query))
    : [{}, {}, {}, {}];
  const full = (key) => (r) => ({ [key]: text(r?.keys?.[0]), clicks: num(r?.clicks), impressions: num(r?.impressions), ctr: num(r?.ctr), position: position(r?.position) });
  const short = (key) => (r) => ({ [key]: text(r?.keys?.[0]), clicks: num(r?.clicks), impressions: num(r?.impressions) });

  return {
    ok: true,
    connected: true,
    period,
    from,
    to,
    totals: {
      clicks,
      impressions,
      ctr: impressions ? clicks / impressions : 0,
      position: impressions ? position(weighted / impressions) : 0,
    },
    days: fillDays(from, to, byDay, { clicks: 0, impressions: 0 }),
    queries: top(rowsOf(queries).map(full('query')), 'clicks'),
    pages: top(rowsOf(pages).map(full('page')), 'clicks'),
    countries: top(rowsOf(countries).map(short('country')), 'clicks'),
    devices: top(rowsOf(devices).map(short('device')), 'clicks'),
  };
}

// ---------------------------------------------------------------- Entry point

const ROUTES = {
  google: { periods: GA_PERIODS, build: buildGoogle },
  search: { periods: GSC_PERIODS, build: buildSearch },
};

/**
 * F490: the answer for `kind` ('google' or 'search') as { status, body }. Never throws.
 * The caller must have checked the internal admin first: the 60 s answer cache is read here.
 */
export async function googleInsightsAnswer(kind, period, headers) {
  const route = ROUTES[kind];
  if (!route || typeof period !== 'string' || !Object.hasOwn(route.periods, period)) return { status: 400, body: INVALID_PERIOD };
  const config = readConfig(headers);
  if (!config) return { status: 200, body: NOT_CONFIGURED };
  // F490: fully configured on Vercel but the request carries no token: a failure, not "not connected".
  if (!config.oidc) {
    console.error('google-insights: no OIDC token on the request');
    return { status: 502, body: FAILED };
  }

  const key = `${kind}:${period}`;
  const cached = answerCache.get(key);
  if (cached && Date.now() - cached.at < ANSWER_TTL_MS) return { status: 200, body: cached.body };

  try {
    const body = await route.build(period, config);
    answerCache.set(key, { at: Date.now(), body });
    return { status: 200, body };
  } catch (err) {
    if (!(err instanceof GoogleFailure)) console.error(`F490: Google ${kind} answer failed (internal error)`);
    return { status: 502, body: FAILED };
  }
}
