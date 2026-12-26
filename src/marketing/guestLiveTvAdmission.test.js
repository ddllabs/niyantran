import { describe, expect, it, vi } from 'vitest';
import { handleGuestLiveTvAdmission, handleGuestLiveTvWork, verifyGuestChallenge } from '../../server/guestLiveTvApi.mjs';

const origin = 'https://preview.example.test';
const config = { origin, secret: 'local-fixture-cookie-key-at-least-32-bytes', challengeSecret: 'fixture-turnstile', vercel: false };
const channels = [
  { id: 'sansad-tv', hlsUrl: 'https://example.test/lok.m3u8' },
  { id: 'sansad-tv-2', hlsUrl: 'https://example.test/rajya.m3u8' },
  { id: 'dd-news' },
];
const video = { ...channels[2], defaultVideoId: 'abc123def45', embedUrl: 'https://www.youtube-nocookie.com/embed/abc123def45' };

function request(method, { cookie, from = origin, body } = {}) {
  return {
    method,
    body,
    headers: { origin: from, cookie, 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1' },
  };
}

async function send(req, dependencies, handle = handleGuestLiveTvAdmission) {
  const headers = new Map();
  let body;
  const res = { setHeader: (key, value) => headers.set(key.toLowerCase(), value), end: (raw) => { body = JSON.parse(raw); } };
  await handle(req, res, dependencies);
  return { body, status: res.statusCode, headers };
}

function setup() {
  const session = vi.fn(async () => ({ status: 'ready' }));
  const verify = vi.fn(async () => true);
  return {
    config, session, verify, channels, ready: vi.fn(async () => true),
    getCatalogue: async () => ({ channels, lists: [], activeChannelId: 'dd-news' }),
    resolveChannel: async () => video,
    restoreChannel: (_channel, id) => ({ ...video, defaultVideoId: id }),
  };
}

describe('F556 guest admission http', () => {
  it('bootstraps a secure http-only identity without admitting a trial', async () => {
    const deps = setup();
    const result = await send(request('GET'), deps);
    expect(result.body).toEqual({ status: 'ready', channels, lists: [], activeChannelId: 'dd-news', stream_url: channels[0].hlsUrl });
    expect(result.headers.get('set-cookie')).toMatch(/^__Host-nter_f556=[^;]+; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Strict; Secure$/);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(deps.session).toHaveBeenCalledWith({ p_browser_id: expect.any(String), p_start: false });
    expect(deps.verify).not.toHaveBeenCalled();
  });

  it('requires origin and an existing verified cookie before checking the challenge', async () => {
    const deps = setup();
    const boot = await send(request('GET'), deps);
    const cookie = boot.headers.get('set-cookie').split(';')[0];
    const body = { token: 'local-bot-token' };
    expect((await send(request('POST', { body }), deps)).status).toBe(409);
    expect((await send(request('POST', { cookie, body, from: 'https://elsewhere.example.test' }), deps)).status).toBe(403);
    expect((await send(request('POST', { cookie: cookie + 'x', body }), deps)).status).toBe(409);
    expect(deps.verify).not.toHaveBeenCalled();
    expect(deps.session).toHaveBeenCalledTimes(1);
  });

  it('reserves once only after verification and returns the existing deadline on retry', async () => {
    const deps = setup();
    const boot = await send(request('GET'), deps);
    const cookie = boot.headers.get('set-cookie').split(';')[0];
    const body = { token: 'local-bot-token', p_browser_id: 'ignored', p_network_key: 'ignored' };
    const active = { status: 'active', expires_at: '2026-12-22T00:05:00Z' };
    deps.session.mockResolvedValueOnce({ status: 'ready' }).mockResolvedValue(active);
    const expected = { ...active, channel: channels[0], stream_url: channels[0].hlsUrl };
    expect((await send(request('POST', { cookie, body }), deps)).body).toEqual(expected);
    expect((await send(request('POST', { cookie }), deps)).body).toEqual(expected);
    expect(deps.verify).toHaveBeenCalledTimes(1);
    const browser = deps.session.mock.calls[0][0].p_browser_id;
    expect(deps.session).toHaveBeenNthCalledWith(3, { p_browser_id: browser, p_start: true, p_network_key: expect.stringMatching(/^[a-f0-9]{64}$/), p_minutes: 5, p_channel_id: channels[0].id });
  });

  it('validates choices before verification and honours the database channel on a retry', async () => {
    const deps = setup();
    const boot = await send(request('GET'), deps);
    const cookie = boot.headers.get('set-cookie').split(';')[0];
    const start = (choices) => send(request('POST', { cookie, body: { token: 'fixture-token', ...choices } }), deps);
    for (const choices of [{ minutes: 3 }, { minutes: '2' }, { minutes: null }, { channel_id: 'dd-news' }, { channel_id: null }]) {
      expect((await start(choices)).status).toBe(400);
    }
    expect(deps.verify).not.toHaveBeenCalled();
    const active = { status: 'active', minutes: 2, channel_id: channels[1].id };
    deps.session.mockResolvedValueOnce({ status: 'ready' }).mockResolvedValue(active);
    expect((await start({ minutes: 2, channel_id: channels[1].id })).body).toMatchObject({ ...active, channel: channels[1], stream_url: channels[1].hlsUrl });
    expect(deps.session).toHaveBeenLastCalledWith(expect.objectContaining({ p_start: true, p_minutes: 2, p_channel_id: channels[1].id }));
    expect((await start({ minutes: 5, channel_id: channels[0].id })).body).toMatchObject(active);
    expect(deps.verify).toHaveBeenCalledOnce();
  });

  it('uses the canonical video for the chosen channel and restores that video on reload', async () => {
    const deps = setup();
    const boot = await send(request('GET'), deps);
    const cookie = boot.headers.get('set-cookie').split(';')[0];
    const prepared = await send(request('GET', { cookie }), { ...deps, selectedId: video.id });
    expect(prepared.body).toEqual({ status: 'ready', channel: video });
    const start = (videoId) => send(request('POST', {
      cookie, body: { token: 'fixture-token', minutes: 2, channel_id: video.id, video_id: videoId },
    }), deps);
    expect(await start('mismatched1')).toMatchObject({ status: 409, body: { status: 'source_changed' } });
    expect(deps.session.mock.calls.some(([args]) => args.p_start)).toBe(false);
    deps.session.mockResolvedValueOnce({ status: 'ready' }).mockResolvedValue({
      status: 'active', minutes: 2, channel_id: video.id, video_id: video.defaultVideoId,
    });
    expect((await start(video.defaultVideoId)).body.channel).toEqual(video);
    expect(deps.session).toHaveBeenLastCalledWith(expect.objectContaining({ p_start: true, p_channel_id: video.id, p_video_id: video.defaultVideoId }));
    expect((await send(request('GET', { cookie }), deps)).body.channel).toEqual(video);
  });

  it('refuses unverified bots and does not fall open when the provider or database is unavailable', async () => {
    const deps = setup();
    const { headers } = await send(request('GET'), deps);
    const cookie = headers.get('set-cookie').split(';')[0];
    const req = request('POST', { cookie, body: { token: 'denied' } });
    deps.verify.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('fixture outage'));
    expect((await send(req, deps)).status).toBe(403);
    expect((await send(req, deps)).status).toBe(503);
    deps.ready.mockResolvedValueOnce(false);
    expect((await send(req, deps)).status).toBe(503);
    expect(deps.session.mock.calls.every(([args]) => !args.p_start)).toBe(true);
    deps.session.mockRejectedValueOnce(new Error('fixture outage'));
    expect((await send(req, deps)).status).toBe(503);
  });

  it('accepts only a successful Turnstile response for this hostname and action', async () => {
    const fetcher = vi.fn(async () => Response.json({ success: true, hostname: 'preview.example.test', action: 'f556_preview' }));
    expect(await verifyGuestChallenge(config, 'fixture-token', '127.0.0.1', fetcher)).toBe(true);
    fetcher.mockResolvedValueOnce(Response.json({ success: true, hostname: 'another.example.test', action: 'f556_preview' }));
    expect(await verifyGuestChallenge(config, 'fixture-token', '127.0.0.1', fetcher)).toBe(false);
    fetcher.mockResolvedValueOnce(Response.json({ success: true, hostname: 'preview.example.test', action: 'other' }));
    expect(await verifyGuestChallenge(config, 'fixture-token', '127.0.0.1', fetcher)).toBe(false);
  });
});

it('forwards only the server-verified browser to guest work and keeps the proxy credentials server-side', async () => {
  const deps = setup();
  const { headers } = await send(request('GET'), deps);
  const cookie = headers.get('set-cookie').split(';')[0];
  const localConfig = { ...config, edgeKey: 'fixture-edge', serviceUrl: 'https://supabase.example.test', serviceKey: 'fixture-service' };
  const fetcher = vi.fn(async () => Response.json({ claims: [] }));
  const req = request('POST', { cookie, body: { action: 'extract', seq: 15000 } });
  req.headers['x-f556-browser'] = 'untrusted-value';
  req.headers['x-f556-edge-key'] = 'untrusted-edge';
  const result = await send(req, { config: localConfig, fetcher }, handleGuestLiveTvWork);
  expect(result.body).toEqual({ claims: [] });
  const [url, upstream] = fetcher.mock.calls[0];
  expect(url.href).toBe('https://supabase.example.test/functions/v1/guest-live-tv');
  expect(upstream.headers).toMatchObject({
    'x-f556-browser': deps.session.mock.calls[0][0].p_browser_id,
    'x-f556-edge-key': 'fixture-edge',
    apikey: 'fixture-service',
  });
  expect(result.headers.has('x-f556-edge-key')).toBe(false);
  expect((await send(request('POST', { body: {}, from: 'https://elsewhere.example.test' }),
    { config: localConfig, fetcher }, handleGuestLiveTvWork)).status).toBe(403);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('forwards WAV bytes intact and refuses oversized guest audio before contacting the worker', async () => {
  const deps = setup();
  const boot = await send(request('GET'), deps);
  const cookie = boot.headers.get('set-cookie').split(';')[0];
  const config = { ...deps.config, edgeKey: 'fixture-edge', serviceUrl: 'https://supabase.example.test', serviceKey: 'fixture-service' };
  const fetcher = vi.fn(async () => Response.json({ text: 'Fixture audio' }));
  const wav = Buffer.from([82, 73, 70, 70, 0, 192, 255]);
  const upload = (body) => {
    const req = request('POST', { cookie, body });
    req.headers['content-type'] = 'audio/wav';
    req.headers['x-f556-seq'] = '15000';
    return req;
  };
  const options = { config, fetcher };
  expect((await send(upload(wav), options, handleGuestLiveTvWork)).status).toBe(200);
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    body: wav,
    headers: { 'content-type': 'audio/wav', 'x-f556-seq': '15000' },
  });
  expect((await send(upload(Buffer.alloc(600001)), options, handleGuestLiveTvWork)).status).toBe(413);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
