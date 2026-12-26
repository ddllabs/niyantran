const PREVIEW = '/api/livetv/preview';
const WORK = PREVIEW + '/work';
const CATALOGUE = '/api/livetv/channels';
export const GUEST_PREVIEW_OPTIONS = [2, 5];
export const GUEST_DEFAULT_MINUTES = 5;
const TERMINAL = new Set(['expired', 'ended', 'disabled', 'budget_exhausted']);
const STATUSES = new Set(['ready', 'active', 'rate_limited', 'refresh_required', 'challenge_required', 'unavailable', ...TERMINAL]);

const json = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const ignore = () => {};

export function createGuestLiveTvPlayer({
  changed, getMedia, getTap, iframePlaying, capture, fetcher = fetch, locks = globalThis.navigator?.locks, now = () => performance.now(),
}) {
  let view = { claims: [], lines: [], minutes: GUEST_DEFAULT_MINUTES };
  let disposed = false;
  const lifetime = new AbortController();
  let attempt = null;
  let deadline = null;
  let startedAt = null;
  let timer = null;
  let work = null;
  let queued = null;
  let lastSeq = 0;
  let sourceRequest = 0;

  function update(next) {
    if (!disposed) changed(view = { ...view, ...next });
  }

  async function request(url, options) {
    const response = await fetcher(url, { cache: 'no-store', credentials: 'same-origin', ...options });
    const body = await response.json();
    if (!response.ok && !body.status) throw new Error('Preview request failed');
    return body;
  }

  function mergeClaims(claims) {
    if (!Array.isArray(claims) || disposed) return;
    const byId = new Map(view.claims.map(claim => [claim.id, claim]));
    for (const claim of claims) {
      const id = claim.id || claim.claim_id;
      if (!id) continue;
      const previous = byId.get(id);
      if (previous?.status === 'checked' && claim.status !== 'checked') continue;
      byId.set(id, { ...previous, ...claim, id });
    }
    update({ claims: [...byId.values()] });
  }

  function mergeLines(lines) {
    if (!Array.isArray(lines) || !lines.length || disposed) return;
    const bySeq = new Map(view.lines.map(line => [line.seq, line]));
    for (const line of lines) {
      if (Number.isInteger(line?.seq) && line.seq >= 0 && typeof line.text === 'string') bySeq.set(line.seq, line);
    }
    update({ lines: [...bySeq.values()] });
  }

  async function loadResults() {
    try {
      const { claims, lines } = await request(WORK, { signal: lifetime.signal });
      mergeLines(lines);
      mergeClaims(claims);
    } catch { /* Keep results already shown. */ }
  }

  function release() {
    const old = attempt;
    attempt = null;
    queued = null;
    work?.abort();
    getMedia()?.pause();
    if (old?.handle) void old.handle.stop({ flush: false }).catch(ignore);
  }

  function finish(status, problem, notify = false) {
    clearTimeout(timer);
    release();
    update({ status, problem, seconds: 0, preparing: false, buffered: false, starting: false, playing: false, playBlocked: false });
    if (notify) void request(WORK, { ...json({ action: 'stop' }), keepalive: true }).catch(ignore);
  }

  function tick() {
    if (disposed || view.status !== 'active') return false;
    if (deadline <= now()) {
      finish('expired');
      void loadResults();
      return false;
    }
    const remaining = deadline - now();
    const seconds = Math.ceil(remaining / 1000);
    if (view.seconds !== seconds) update({ seconds });
    clearTimeout(timer);
    timer = setTimeout(tick, Math.min(remaining, 1000));
    return true;
  }

  function applyStatus(data, requestedAt) {
    const status = STATUSES.has(data.status) ? data.status : 'unavailable';
    const start = Date.parse(data.started_at);
    if (status === 'ready') {
      const channels = data.channels ?? [];
      const channel = channels.find((entry) => entry.id === (view.channel?.id ?? data.activeChannelId)) ?? channels[0];
      update({ status: channel ? status : 'unavailable', channels, lists: data.lists ?? [], channel, source: channel?.hlsUrl });
      return;
    }
    const minutes = GUEST_PREVIEW_OPTIONS.includes(data.minutes) ? data.minutes : view.minutes;
    // Keep the prepared metadata when admission signed off on exactly the same video.
    const selected = data.channel ?? view.channel;
    const source = data.stream_url || selected?.embedUrl;
    const channel = selected?.id === view.channel?.id && source === view.source ? view.channel : selected;
    if (status === 'active') {
      const serverNow = Date.parse(data.server_now);
      const expiry = Date.parse(data.expires_at);
      if (!channel || !source || !Number.isFinite(serverNow) || !Number.isFinite(expiry) || !Number.isFinite(start)) {
        finish('unavailable');
        return;
      }
      // Anchoring at request start charges network time against the display and can never extend the server deadline.
      const serverDeadline = requestedAt + Math.min(minutes * 60_000, expiry - serverNow);
      deadline = deadline === null ? serverDeadline : Math.min(deadline, serverDeadline);
      startedAt = requestedAt - Math.max(0, serverNow - start);
      update({ status, channel, minutes, source, startedAt: start, problem: null });
      if (tick()) void loadResults();
    } else {
      update({ status, channel, minutes, source: data.stream_url, startedAt: Number.isFinite(start) ? start : view.startedAt });
      if (status === 'expired' || status === 'ended') void loadResults();
    }
  }

  async function load() {
    const signal = lifetime.signal;
    const read = async () => {
      const requestedAt = now();
      const data = await request(PREVIEW, { signal });
      if (!disposed) applyStatus(data, requestedAt);
    };
    try {
      if (locks) await locks.request('nter-f556-preview-status', { signal }, read);
      else await read();
    } catch {
      update({ status: 'unavailable' });
    }
    if (!disposed && !view.channels?.length && ['active', 'ended', 'expired'].includes(view.status)) {
      try {
        const { channels, lists } = await request(CATALOGUE, { signal });
        if (Array.isArray(channels) && Array.isArray(lists)) update({ channels, lists });
      } catch { /* The admitted channel and its results are still usable. */ }
    }
  }

  async function prepare() {
    if (disposed || !view.channel || view.preparing || (view.status !== 'ready' && view.status !== 'active')) return;
    if (view.status === 'active' && !tick()) return;
    if (view.channel.hlsUrl || view.status === 'active') {
      update({ preparing: true, buffered: !view.channel.hlsUrl, problem: null });
      return;
    }
    const selection = ++sourceRequest;
    update({ preparing: true, problem: null });
    try {
      const requestedAt = now();
      const data = await request(`${PREVIEW}?channel_id=${encodeURIComponent(view.channel.id)}`, { signal: lifetime.signal });
      if (disposed || selection !== sourceRequest) return;
      if (data.status !== 'ready') {
        update({ preparing: false });
        applyStatus(data, requestedAt);
        return;
      }
      const channel = data.channel ?? view.channel;
      const source = data.channel?.embedUrl;
      update({ channel, source, preparing: Boolean(source), buffered: Boolean(source), problem: source ? null : 'external' });
    } catch {
      if (!disposed && selection === sourceRequest) failed('stream');
    }
  }

  function choosing() {
    return view.status === 'ready' && !view.preparing;
  }

  function chooseChannel(id) {
    if (view.status !== 'ready' || attempt) return;
    const channel = view.channels.find((entry) => entry.id === id);
    if (!channel || (view.preparing && channel.id === view.channel?.id)) return;
    cancelPreparation();
    update({ channel, source: channel.hlsUrl, problem: null });
  }

  function chooseMinutes(minutes) {
    if (choosing() && GUEST_PREVIEW_OPTIONS.includes(minutes)) update({ minutes });
  }

  function cancelPreparation() {
    if (view.status !== 'ready' || attempt || !view.preparing) return;
    sourceRequest++;
    update({ preparing: false, buffered: false, problem: null });
  }

  function buffered() {
    if (view.preparing && !view.buffered) update({ buffered: true });
  }

  function failed(problem) {
    if (attempt && view.starting && view.status !== 'active') {
      attempt.problem = problem;
      getMedia()?.pause();
      return;
    }
    if (view.status === 'active' && (view.playing || attempt?.admitted || problem === 'stream')) {
      finish('ended', problem, true);
    } else {
      release();
      update({ preparing: false, buffered: false, starting: false, problem });
    }
  }

  async function play() {
    const current = attempt;
    if (!current || !tick()) return;
    try {
      if (view.channel.hlsUrl) await getMedia().play();
      if (current === attempt && tick()) update({ playing: true, playBlocked: false });
    } catch (error) {
      if (current !== attempt || !tick()) return;
      if (error?.name === 'NotAllowedError') update({ playBlocked: true });
      else failed('stream');
    }
  }

  async function runWork(entry) {
    if (work || !view.playing || !tick()) return;
    work = new AbortController();
    const { signal } = work;
    const send = async (options) => {
      if (signal.aborted || !tick()) throw new Error('Preview stopped');
      const result = await request(WORK, { ...options, signal });
      if (signal.aborted || !tick()) throw new Error('Preview stopped');
      if (TERMINAL.has(result.status) || result.status === 'not_found') {
        finish(result.status === 'not_found' ? 'refresh_required' : result.status);
        throw new Error('Preview stopped');
      }
      if (result.error || ['unavailable', 'failed', 'rate_limited'].includes(result.status)) throw new Error('Preview work failed');
      return result;
    };
    try {
      const { seq, text } = await send({
        method: 'POST', body: entry.wav, headers: { 'Content-Type': 'audio/wav', 'x-f556-seq': String(entry.seq) },
      });
      if (text) {
        mergeLines([{ seq, text }]);
        const { claims } = await send(json({ action: 'extract', seq }));
        mergeClaims(claims);
        for (const claim of claims || []) {
          if (claim.status === 'pending') mergeClaims([await send(json({ action: 'check', claim_id: claim.id }))]);
        }
      }
      if (view.problem === 'checking') update({ problem: null });
    } catch {
      if (!signal.aborted) update({ problem: 'checking' });
    } finally {
      work = null;
      const next = queued;
      queued = null;
      if (next) void runWork(next);
    }
  }

  async function begin(getToken, captureRoute = 'element') {
    const hls = Boolean(view.channel?.hlsUrl);
    const media = getMedia();
    if (disposed || !view.buffered || !view.preparing || attempt || (hls && (!media || media.readyState < 3))) return;
    if (view.status === 'ready' && !getToken()) return;
    if (view.status === 'active' && !tick()) return;

    const current = {};
    const channelId = view.channel?.id;
    const source = view.source;
    attempt = current;
    update({ starting: true, problem: null });
    try {
      if (media) media.muted = false;
      current.handle = await capture({
        ...(captureRoute === 'element' ? { element: media, segments: getTap() } : {}),
        microphone: captureRoute === 'microphone',
        onPiece(piece) {
          if (attempt !== current || !view.playing || (hls ? media.paused : !iframePlaying?.()) || piece.silent || !tick()) return;
          const seq = Math.max(lastSeq + 1, Math.floor(now() - startedAt));
          if (seq > view.minutes * 60_000) return;
          lastSeq = seq;
          const entry = { seq, wav: piece.wav };
          if (work) queued = entry;
          else void runWork(entry);
        },
        onEnded(reason) { if (attempt === current && reason !== 'stopped') failed('capture'); },
        onError() { if (attempt === current) failed('capture'); },
      });
    } catch {
      if (attempt === current) {
        release();
        update({ starting: false, problem: 'capture' });
      }
      return;
    }
    if (attempt !== current) {
      void current.handle.stop({ flush: false }).catch(ignore);
      return;
    }
    if (current.problem || (hls && media.readyState < 3)) {
      release();
      update({ starting: false, preparing: false, buffered: false, problem: current.problem || 'stream' });
      return;
    }
    if (view.status === 'ready') {
      const token = getToken();
      if (!token) {
        release();
        update({ starting: false, problem: 'challenge' });
        return;
      }
      let requestedAt = now();
      let data;
      try {
        data = await request(PREVIEW, {
          ...json({ token, minutes: view.minutes, channel_id: channelId, ...(!hls ? { video_id: view.channel.defaultVideoId } : {}) }),
          signal: lifetime.signal,
        });
        if (data.status === 'unavailable') throw new Error('Admission response unavailable');
      } catch {
        if (disposed) return;
        requestedAt = now();
        try { data = await request(PREVIEW, { signal: lifetime.signal }); } catch { data = { status: 'unavailable' }; }
      }
      if (attempt !== current) return;
      if (data.status === 'source_changed') {
        release();
        update({ starting: false, preparing: false, buffered: false, problem: 'source_changed' });
        return;
      }
      if (data.status === 'challenge_required') update({ problem: 'challenge' });
      else applyStatus(data, requestedAt);
      if (view.status !== 'active') {
        release();
        update({ starting: false, challengeVersion: (view.challengeVersion || 0) + 1 });
        return;
      }
      // Another tab can win admission while this tab is buffering a different feed.
      if (view.channel.id !== channelId || view.source !== source) {
        release();
        update({ starting: false, preparing: false, buffered: false });
        return;
      }
    }
    if (attempt !== current || !tick()) return;
    current.admitted = true;
    update({ starting: false });
    if (current.problem) failed(current.problem);
    else await play();
  }

  return {
    load, chooseChannel, chooseMinutes, prepare, cancelPreparation, buffered, begin, play, tick,
    streamError() { if (view.preparing) failed('stream'); },
    stop() { if (view.status === 'active') finish('ended', null, true); },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      release();
      lifetime.abort();
    },
  };
}
