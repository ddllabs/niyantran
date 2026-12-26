import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { getSupabaseAdminClient } from './authEmailProvider.mjs';

const COOKIE_TTL = 30 * 24 * 60 * 60;
const SIGNED_BROWSER = /^([a-f0-9-]{36})\.([A-Za-z0-9_-]{43})$/;
const MAX_BODY_BYTES = 4096;
const TURNSTILE_ACTION = 'f556_preview';

export function guestLiveTvConfig(env = process.env) {
  let url;
  try { url = new URL(env.F556_GUEST_ORIGIN); } catch { return null; }
  const secret = env.F556_GUEST_COOKIE_SECRET || '';
  const challengeSecret = env.F556_TURNSTILE_SECRET || '';
  const edgeKey = env.F556_GUEST_EDGE_KEY || '';
  const serviceUrl = env.SUPABASE_URL;
  const serviceKey = env.SUPABASE_SECRET_KEY;
  if (Buffer.byteLength(edgeKey) < 32 || !serviceUrl || !serviceKey) return null;
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.origin !== env.F556_GUEST_ORIGIN || Buffer.byteLength(secret) < 32 || !challengeSecret) return null;
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback && env.VERCEL !== '1')) return null;
  return { origin: url.origin, secret, challengeSecret, edgeKey, serviceUrl, serviceKey, vercel: env.VERCEL === '1' };
}

function digest(config, namespace, value, encoding) {
  return createHmac('sha256', config.secret).update(`${namespace}:${value}`).digest(encoding);
}

function cookieName(config) {
  return config.origin.startsWith('https:') ? '__Host-nter_f556' : 'nter_f556_local';
}

export function guestBrowser(req, config) {
  const prefix = `${cookieName(config)}=`;
  const raw = String(req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
  const match = raw && SIGNED_BROWSER.exec(raw.slice(prefix.length));
  if (!match) return null;
  const [, id, signature] = match;
  const expected = digest(config, 'guest-browser-v1', id, 'base64url');
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? id : null;
}

function browserCookie(config, id) {
  const signature = digest(config, 'guest-browser-v1', id, 'base64url');
  const secure = config.origin.startsWith('https:') ? '; Secure' : '';
  return `${cookieName(config)}=${id}.${signature}; Path=/; Max-Age=${COOKIE_TTL}; HttpOnly; SameSite=Strict${secure}`;
}

export async function verifyGuestChallenge(config, token, address, fetcher = fetch) {
  const reply = await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret: config.challengeSecret, response: token, remoteip: address }),
    signal: AbortSignal.timeout(5000),
  });
  if (!reply.ok) throw new Error('Guest challenge unavailable');
  const result = await reply.json();
  return result.success === true && result.hostname === new URL(config.origin).hostname && result.action === TURNSTILE_ACTION;
}

export async function guestSession(args) {
  const { data, error } = await getSupabaseAdminClient().rpc('guest_live_tv_session', args);
  if (error || typeof data?.status !== 'string') throw new Error('Guest session unavailable');
  return data;
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readBytes(req, max, allowObject = false) {
  if (Number(req.headers['content-length']) > max) return null;
  const parsed = req.body;
  if (parsed !== undefined) {
    const raw = typeof parsed === 'string' || Buffer.isBuffer(parsed) ? Buffer.from(parsed)
      : allowObject ? Buffer.from(JSON.stringify(parsed)) : null;
    return raw && raw.length <= max ? raw : null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readStart(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return null;
  const bytes = await readBytes(req, MAX_BODY_BYTES, true);
  if (!bytes) return null;
  let value;
  try { value = JSON.parse(bytes.toString()); } catch { return null; }
  const token = value?.token;
  return typeof token === 'string' && token.length > 0 && token.length <= 2048 ? value : null;
}

function guestEdge(config, init, fetcher = fetch) {
  const url = new URL('/functions/v1/guest-live-tv', config.serviceUrl);
  return fetcher(url, {
    ...init,
    redirect: 'error',
    headers: { apikey: config.serviceKey, 'x-f556-edge-key': config.edgeKey, ...init.headers },
  });
}

const guestEdgeReady = async (config) => (await guestEdge(config, {
  method: 'HEAD', signal: AbortSignal.timeout(5000),
})).ok;

const PILOT_CHANNEL = 'sansad-tv';

export async function handleGuestLiveTvAdmission(req, res, {
  config = guestLiveTvConfig(), session = guestSession, verify = verifyGuestChallenge, ready = guestEdgeReady,
  channels = [], getCatalogue, resolveChannel, restoreChannel, selectedId,
} = {}) {
  if (!config) return json(res, 200, { status: 'disabled' });
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return json(res, 405, { status: 'method_not_allowed' });
  }

  const start = req.method === 'POST';
  if ((start || req.headers.origin) && req.headers.origin !== config.origin) return json(res, 403, { status: 'origin' });
  const known = guestBrowser(req, config);
  if (start && !known) return json(res, 409, { status: 'refresh_required' });

  const findChannel = (id) => channels.find((entry) => entry.id === id);
  const respond = (status) => {
    if (!['active', 'ended', 'expired'].includes(status.status)) return json(res, 200, status);
    const entry = findChannel(status.channel_id ?? PILOT_CHANNEL);
    const channel = entry && status.video_id ? restoreChannel(entry, status.video_id) : entry;
    return json(res, 200, { ...status, channel, stream_url: status.status === 'active' ? channel?.hlsUrl : undefined });
  };

  try {
    const id = known || randomUUID();
    const status = await session({ p_browser_id: id, p_start: false });
    if (!start && !known && status.status === 'ready') res.setHeader('Set-Cookie', browserCookie(config, id));
    if (status.status !== 'ready') return respond(status);
    if (!start) {
      if (selectedId !== null && selectedId !== undefined) {
        const channel = findChannel(selectedId);
        if (!channel) return json(res, 400, { status: 'invalid_choice' });
        return json(res, 200, { ...status, channel: await resolveChannel(channel) });
      }
      const catalogue = await getCatalogue();
      return json(res, 200, {
        ...status, channels: catalogue.channels, lists: catalogue.lists, activeChannelId: catalogue.activeChannelId,
        stream_url: findChannel(PILOT_CHANNEL)?.hlsUrl,
      });
    }

    const address = config.vercel ? req.headers['x-vercel-forwarded-for'] : req.socket?.remoteAddress;
    if (typeof address !== 'string' || !isIP(address)) return json(res, 503, { status: 'unavailable' });
    const input = await readStart(req);
    if (!input) return json(res, 403, { status: 'challenge_required' });
    // Older clients send only the challenge. Keep their original five-minute channel.
    const { token, minutes = 5, channel_id = PILOT_CHANNEL, video_id = null } = input;
    const entry = findChannel(channel_id);
    if (![2, 5].includes(minutes) || !entry || (entry.hlsUrl ? video_id !== null : typeof video_id !== 'string')) {
      return json(res, 400, { status: 'invalid_choice' });
    }
    if (!await verify(config, token, address)) return json(res, 403, { status: 'challenge_required' });
    if (!entry.hlsUrl) {
      const source = await resolveChannel(entry);
      if (!source.embedUrl || source.defaultVideoId !== video_id) return json(res, 409, { status: 'source_changed' });
    }
    if (!await ready(config)) return json(res, 503, { status: 'unavailable' });
    const result = await session({
      p_browser_id: id,
      p_start: true,
      p_network_key: digest(config, 'guest-network-v1', address, 'hex'),
      p_minutes: minutes,
      p_channel_id: channel_id,
      ...(video_id === null ? {} : { p_video_id: video_id }),
    });
    return respond(result);
  } catch {
    return json(res, 503, { status: 'unavailable' });
  }
}

export async function handleGuestLiveTvWork(req, res, { config = guestLiveTvConfig(), fetcher = fetch } = {}) {
  if (!config) return json(res, 403, { status: 'disabled' });
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return json(res, 405, { status: 'method_not_allowed' });
  }
  const post = req.method === 'POST';
  if ((post || req.headers.origin) && req.headers.origin !== config.origin) return json(res, 403, { status: 'origin' });
  const browser = guestBrowser(req, config);
  if (!browser) return json(res, 404, { status: 'not_found' });

  const connection = new AbortController();
  const disconnect = () => connection.abort();
  res.once?.('close', disconnect);
  try {
    const headers = { 'x-f556-browser': browser };
    let body;
    if (post) {
      const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!['application/json', 'audio/wav'].includes(type)) return json(res, 415, { status: 'failed' });
      const seq = req.headers['x-f556-seq'];
      if (type === 'audio/wav' && (typeof seq !== 'string' || !/^\d{1,6}$/.test(seq))) {
        return json(res, 400, { status: 'failed' });
      }
      body = await readBytes(req, type === 'audio/wav' ? 600_000 : MAX_BODY_BYTES, type === 'application/json');
      if (!body) return json(res, 413, { status: 'failed' });
      headers['content-type'] = type;
      if (type === 'audio/wav') headers['x-f556-seq'] = seq;
    }

    const result = await guestEdge(config, {
      method: req.method,
      headers,
      body,
      signal: AbortSignal.any([connection.signal, AbortSignal.timeout(55_000)]),
    }, fetcher);
    return json(res, result.status, await result.json());
  } catch {
    if (!connection.signal.aborted) return json(res, 503, { status: 'unavailable' });
  } finally {
    res.removeListener?.('close', disconnect);
  }
}
