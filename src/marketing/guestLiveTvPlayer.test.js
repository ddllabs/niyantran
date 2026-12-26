import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGuestLiveTvPlayer } from './guestLiveTvPlayer.js';

const ENDPOINT = '/api/livetv/preview';
const WORK = ENDPOINT + '/work';
const CATALOGUE = '/api/livetv/channels';
const channels = [
  { id: 'sansad-tv', hlsUrl: 'https://example.test/channel.m3u8' },
  { id: 'sansad-tv-2', hlsUrl: 'https://example.test/second.m3u8' },
];
const ready = { status: 'ready', channels, lists: [], stream_url: channels[0].hlsUrl };
const start = Date.parse('2026-12-22T07:00:00Z');
const active = (elapsed = 0, minutes = 5, channel = channels[0]) => ({
  status: 'active', minutes, channel, stream_url: channel.hlsUrl, started_at: new Date(start).toISOString(),
  expires_at: new Date(start + minutes * 60000).toISOString(), server_now: new Date(start + elapsed).toISOString(),
});
const requestBody = (options) => JSON.parse(options.body);
const piece = { silent: false, wav: new Blob(['fixture'], { type: 'audio/wav' }) };
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });

function setup(request, capture) {
  const fetcher = vi.fn(request);
  const release = vi.fn(() => Promise.resolve());
  const startCapture = vi.fn(capture || (() => Promise.resolve({ stop: release })));
  const media = { readyState: 3, paused: false, pause: vi.fn(), play: vi.fn(() => Promise.resolve()) };
  const changed = vi.fn();
  const lock = vi.fn((_name, _options, run) => run());
  const player = createGuestLiveTvPlayer({
    fetcher, capture: startCapture, getMedia: () => media, getTap: () => null, changed,
    now: () => Date.now(), locks: { request: lock },
  });
  return { player, media, fetcher, startCapture, release, lock, view: () => changed.mock.lastCall[0] };
}

afterEach(() => vi.useRealTimers());

describe('guest Live TV player', () => {
  it('uses the catalogue default without starting media or consuming a trial', async () => {
    const t = setup(() => reply({ ...ready, activeChannelId: channels[1].id }));
    await t.player.load();
    expect(t.view()).toMatchObject({ status: 'ready', channel: channels[1], source: channels[1].hlsUrl });
    expect(t.fetcher).toHaveBeenCalledTimes(1);
    expect(t.media.play).not.toHaveBeenCalled();
    t.player.dispose();
  });

  it.each(['active', 'expired'])('loads channels again for a restored %s trial without changing its source', async (status) => {
    const lists = [{ id: 'parliament', name: 'Parliament', kind: 'seg' }];
    const t = setup((url) => {
      if (url === CATALOGUE) return reply({ channels, lists, activeChannelId: channels[0].id });
      if (url === WORK) return reply({ claims: [] });
      return reply({ ...active(90000, 2, channels[1]), status });
    });
    await t.player.load();
    await vi.waitFor(() => expect(t.view()).toMatchObject({ status, channels, lists, channel: channels[1], minutes: 2 }));
    t.player.chooseChannel(channels[0].id);
    expect(t.view().channel).toEqual(channels[1]);
    expect(t.fetcher.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(0);
    t.player.dispose();
  });

  it('switches the selected channel and discards the buffer before admission', async () => {
    const t = setup(() => reply(ready));
    await t.player.load();
    t.player.chooseMinutes(2);
    t.player.prepare();
    t.player.buffered();
    t.player.chooseChannel(channels[1].id);
    expect(t.view()).toMatchObject({
      status: 'ready', channel: channels[1], minutes: 2, preparing: false, buffered: false, source: channels[1].hlsUrl,
    });
    expect(t.fetcher).toHaveBeenCalledTimes(1);
    t.player.dispose();
  });

  it('loads status under a lock and admits only after media, challenge and capture are ready', async () => {
    const t = setup((url, options) => reply(url === WORK ? { claims: [] } : options.method === 'POST' ? active() : ready));
    await t.player.load();
    expect(t.lock).toHaveBeenCalledOnce();
    expect(t.fetcher).toHaveBeenCalledTimes(1);
    t.player.prepare();
    await t.player.begin(() => '');
    expect(t.startCapture).not.toHaveBeenCalled();
    await t.player.begin(() => 'verified');
    expect(t.startCapture).not.toHaveBeenCalled();
    t.player.buffered();
    await t.player.begin(() => 'verified', 'tab');
    expect(t.media.play).toHaveBeenCalledOnce();
    expect(t.view()).toMatchObject({ status: 'active', seconds: 300 });
    expect(t.startCapture.mock.calls[0][0]).not.toHaveProperty('element');
    expect(t.startCapture.mock.invocationCallOrder[0]).toBeLessThan(t.fetcher.mock.invocationCallOrder[1]);
    expect(requestBody(t.fetcher.mock.calls[1][1])).toEqual({ token: 'verified', minutes: 5, channel_id: channels[0].id });
    t.player.dispose();
  });

  it('sends the selected duration and channel, keeps them after admission and expires at two minutes', async () => {
    vi.useFakeTimers();
    const t = setup((url, options) => reply(url === WORK ? {} : options.method === 'POST' ? active(0, 2, channels[1]) : ready));
    await t.player.load();
    t.player.chooseChannel(channels[1].id);
    t.player.chooseMinutes(2);
    expect(t.view()).toMatchObject({ minutes: 2, source: channels[1].hlsUrl });
    t.player.prepare();
    t.player.buffered();
    t.player.cancelPreparation();
    expect(t.view()).toMatchObject({ preparing: false, buffered: false, minutes: 2 });
    t.player.prepare();
    t.player.buffered();
    await t.player.begin(() => 'verified');
    expect(requestBody(t.fetcher.mock.calls[1][1])).toEqual({ token: 'verified', minutes: 2, channel_id: channels[1].id });
    t.player.chooseChannel(channels[0].id);
    t.player.chooseMinutes(5);
    expect(t.view()).toMatchObject({ status: 'active', seconds: 120, minutes: 2, channel: channels[1] });
    await vi.advanceTimersByTimeAsync(120000);
    expect(t.view()).toMatchObject({ status: 'expired', seconds: 0, minutes: 2, channel: channels[1] });
    t.player.dispose();
  });

  it('releases mismatched capture when another tab already admitted a different channel', async () => {
    const t = setup((url, options) => reply(url === WORK ? {} : options.method === 'POST' ? active(45000, 2, channels[1]) : ready));
    await t.player.load();
    t.player.prepare();
    t.player.buffered();
    await t.player.begin(() => 'verified');
    expect(t.media.play).not.toHaveBeenCalled();
    expect(t.release).toHaveBeenCalledOnce();
    expect(t.view()).toMatchObject({ status: 'active', preparing: false, buffered: false, seconds: 75, channel: channels[1] });
    t.player.prepare();
    t.player.buffered();
    await t.player.begin(() => '');
    expect(t.media.play).toHaveBeenCalledOnce();
    expect(t.fetcher.mock.calls.filter(([url, options]) => url === ENDPOINT && options.method === 'POST')).toHaveLength(1);
    t.player.dispose();
  });

  it('never admits after capture setup fails', async () => {
    const t = setup(() => reply(ready), () => Promise.reject(new Error('capture refused')));
    await t.player.load();
    t.player.prepare();
    t.player.buffered();
    await t.player.begin(() => 'verified');
    expect(t.fetcher).toHaveBeenCalledTimes(1);
    expect(t.media.play).not.toHaveBeenCalled();
    expect(t.view()).toMatchObject({ status: 'ready', problem: 'capture' });
    t.player.dispose();
  });

  it('keeps the buffered stream available after the server asks for a new challenge', async () => {
    const t = setup((url, options) => {
      if (url === WORK) return reply({ claims: [] });
      if (options.method !== 'POST') return reply(ready);
      return requestBody(options).token === 'expired' ? reply({ status: 'challenge_required' }, 403) : reply(active());
    });
    await t.player.load();
    t.player.prepare();
    t.player.buffered();
    await t.player.begin(() => 'expired');
    expect(t.view()).toMatchObject({ status: 'ready', source: ready.stream_url, buffered: true, problem: 'challenge' });
    expect(t.release).toHaveBeenCalledOnce();
    await t.player.begin(() => 'new-token');
    expect(t.view().status).toBe('active');
    t.player.dispose();
  });

  it('resumes with the server time, stops pending work at the deadline and keeps claims', async () => {
    vi.useFakeTimers();
    let workSignal;
    const claim = { id: 'claim', claim_en: 'A claim already checked.', status: 'checked' };
    const line = { seq: 14000, overlap_ms: 0, text: 'A claim already checked.' };
    const t = setup((url, options) => {
      if (url === ENDPOINT) return reply(active(298000));
      if (options.method !== 'POST') return reply({ claims: [claim], lines: [line] });
      workSignal = options.signal;
      return new Promise(() => {});
    });
    await t.player.load();
    await vi.waitFor(() => expect(t.view()).toMatchObject({ status: 'active', seconds: 2, startedAt: start, claims: [claim], lines: [line] }));
    t.player.prepare();
    t.player.buffered();
    await t.player.begin(() => '');
    expect(t.startCapture.mock.calls[0][0]).toMatchObject({ element: t.media });
    const { onPiece } = t.startCapture.mock.calls[0][0];
    onPiece(piece);
    onPiece(piece);
    onPiece(piece);
    expect(t.fetcher.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(workSignal.aborted).toBe(true);
    expect(t.release).toHaveBeenCalledWith({ flush: false });
    expect(t.media.pause).toHaveBeenCalled();
    expect(t.view()).toMatchObject({ status: 'expired', seconds: 0, claims: [claim], lines: [line] });
    onPiece(piece);
    expect(t.fetcher.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
    t.player.dispose();
  });

  it.each([
    ['budget_exhausted', 429, 'budget_exhausted'],
    ['not_found', 404, 'refresh_required'],
  ])('stops playback when the work endpoint refuses the trial (%s)', async (status, code, expectedStatus) => {
    const t = setup((url, options) => {
      if (url === ENDPOINT) return reply(options.method === 'POST' ? active() : ready);
      if (options.method !== 'POST') return reply({ claims: [] });
      return reply({ status }, code);
    });
    await t.player.load();
    t.player.prepare();
    t.player.buffered();
    await t.player.begin(() => 'verified');
    t.startCapture.mock.calls[0][0].onPiece(piece);
    await vi.waitFor(() => expect(t.view().status).toBe(expectedStatus));
    expect(t.media.pause).toHaveBeenCalled();
    expect(t.release).toHaveBeenCalledWith({ flush: false });
    t.player.dispose();
  });

  it('shows verdicts from transcribe, extract and check and settles after losing capture', async () => {
    const claim = { id: 'claim', claim_en: 'Fixture claim.', status: 'pending' };
    const t = setup((url, options) => {
      if (url === ENDPOINT) return reply(options.method === 'POST' ? active() : ready);
      if (options.method !== 'POST') return reply({ claims: [] });
      if (options.headers['Content-Type'] === 'audio/wav') return reply({ seq: 1, text: 'Fixture claim.' });
      if (requestBody(options).action === 'extract') return reply({ claims: [claim] });
      if (requestBody(options).action === 'check') return reply({ claim_id: claim.id, status: 'checked', verdict: 'supported' });
      return reply({ status: 'ended' });
    });
    await t.player.load();
    t.player.prepare();
    t.player.buffered();
    await t.player.begin(() => 'verified');
    const { onPiece, onEnded } = t.startCapture.mock.calls[0][0];
    onPiece(piece);
    await vi.waitFor(() => expect(t.view().claims).toEqual([{ ...claim, status: 'checked', verdict: 'supported', claim_id: claim.id }]));
    expect(t.view().lines).toEqual([{ seq: 1, text: 'Fixture claim.' }]);
    onEnded('ended');
    expect(t.view()).toMatchObject({ status: 'ended', problem: 'capture' });
    expect(requestBody(t.fetcher.mock.lastCall[1])).toEqual({ action: 'stop' });
    t.player.dispose();
  });
});
