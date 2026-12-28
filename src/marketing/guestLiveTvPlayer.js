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
  changed, getMedia, getTap, setMuted, iframePlaying, capture, fetcher = fetch, locks = globalThis.navigator?.locks, now = () => performance.now(),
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

  // Without a pause the feed plays on, as muted as it was before the attempt.
  function release(pause = true) {
    const old = attempt;
    attempt = null;
    queued = null;
    work?.abort();
    if (pause) getMedia()?.pause();
    else if (old?.wasMuted) setMuted(true);
    if (old?.handle) void old.handle.stop({ flush: false }).catch(ignore);
  }

  function finish(status, problem, notify = false) {
    clearTimeout(timer);
    release();
    update({ status, problem, seconds: 0, watching: false, buffered: false, starting: false, playing: false, playBlocked: false });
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
      const kept = channels.some((entry) => entry.id === view.channel?.id);
      const channel = kept ? view.channel : channels.find((entry) => entry.id === data.activeChannelId) ?? channels[0];
      update({
        status: channel ? status : 'unavailable', channels, lists: data.lists ?? [], channel, source: kept ? view.source : channel?.hlsUrl,
      });
      return;
    }
    if (!['active', 'expired', 'ended'].includes(status)) {
      update({ status });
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
      update({ status, channel, minutes, watching: false, startedAt: Number.isFinite(start) ? start : view.startedAt });
      void loadResults();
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
    void watch();
    if (!disposed && !view.channels?.length && ['active', 'ended', 'expired'].includes(view.status)) {
      try {
        const { channels, lists } = await request(CATALOGUE, { signal });
        if (Array.isArray(channels) && Array.isArray(lists)) update({ channels, lists });
      } catch { /* The admitted channel and its results are still usable. */ }
    }
  }

  // Watching is free, so a refused start leaves the feeds available. A finished trial does not.
  const choosing = () => !attempt && (view.status === 'ready' || (view.channels?.length > 0 && view.status !== 'active' && !view.startedAt));

  // Puts the selected feed on the page, muted. Only begin() starts the clock, the audio capture and paid work.
  async function watch(problem = null) {
    if (disposed || !view.channel || (view.status === 'active' ? attempt || !tick() : !choosing())) return;
    const feed = ++sourceRequest;
    const { id, hlsUrl, playsOnYouTubeOnly } = view.channel;
    if (hlsUrl || view.status === 'active') {
      update({ watching: true, feed, buffered: !hlsUrl, problem });
      return;
    }
    update({ watching: !playsOnYouTubeOnly, feed, buffered: false, source: undefined, problem });
    if (playsOnYouTubeOnly) return;
    try {
      const requestedAt = now();
      const data = await request(`${PREVIEW}?channel_id=${encodeURIComponent(id)}`, { signal: lifetime.signal });
      if (disposed || feed !== sourceRequest) return;
      if (data.status !== 'ready') {
        update({ watching: false });
        applyStatus(data, requestedAt);
        if (view.status === 'active') void watch();
        return;
      }
      const source = data.channel?.embedUrl;
      update({
        channel: data.channel ?? view.channel, source, watching: Boolean(source), buffered: Boolean(source), problem: source ? problem : 'external',
      });
    } catch {
      if (!disposed && feed === sourceRequest) failed('stream');
    }
  }

  function chooseChannel(id) {
    if (!choosing()) return;
    const channel = view.channels.find((entry) => entry.id === id);
    if (!channel || (view.watching && channel.id === view.channel?.id)) return;
    update({ channel, source: channel.hlsUrl });
    void watch();
  }

  function chooseMinutes(minutes) {
    if (view.status === 'ready' && !attempt && GUEST_PREVIEW_OPTIONS.includes(minutes)) update({ minutes });
  }

  function buffered() {
    if (view.watching && !view.buffered) update({ buffered: true });
  }

  function waiting() {
    if (view.buffered && !view.playing) update({ buffered: false });
  }

  // Gives up a start the server has not admitted. The feed plays on unless it is what failed.
  function abandon(problem) {
    const lost = problem === 'stream';
    release(lost);
    update({ starting: false, problem, ...(lost ? { watching: false, buffered: false } : {}) });
  }

  function failed(problem) {
    if (attempt && view.starting && view.status !== 'active') {
      attempt.problem = problem;
      return;
    }
    if (view.status === 'active' && (view.playing || attempt?.admitted)) {
      finish('ended', problem, true);
    } else {
      abandon(problem);
    }
  }

  async function play() {
    const current = attempt;
    if (!current || !tick()) return;
    try {
      if (view.channel.hlsUrl) await getMedia().play();
      else setMuted(false);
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
    if (disposed || !view.buffered || !view.watching || attempt || (hls && (!media || media.readyState < 3))) return;
    if (view.status === 'ready' && !getToken()) return;
    if (view.status === 'active' && !tick()) return;

    const current = { wasMuted: hls && media.muted };
    const channelId = view.channel?.id;
    const source = view.source;
    attempt = current;
    update({ starting: true, problem: null });
    try {
      if (hls) setMuted(false);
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
      if (attempt === current) abandon(current.problem || 'capture');
      return;
    }
    if (attempt !== current) {
      void current.handle.stop({ flush: false }).catch(ignore);
      return;
    }
    if (current.problem) {
      abandon(current.problem);
      return;
    }
    if (hls && media.readyState < 3) {
      abandon(null);
      waiting();
      return;
    }
    if (view.status === 'ready') {
      const token = getToken();
      if (!token) {
        abandon('challenge');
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
        abandon('source_changed');
        void watch('source_changed');
        return;
      }
      if (data.status === 'challenge_required') update({ problem: 'challenge' });
      else applyStatus(data, requestedAt);
      if (view.status !== 'active') {
        abandon(current.problem || view.problem);
        update({ challengeVersion: (view.challengeVersion || 0) + 1 });
        return;
      }
      // Another tab can win admission while this tab is buffering a different feed.
      if (view.channel.id !== channelId || view.source !== source) {
        abandon(null);
        void watch();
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
    load, chooseChannel, chooseMinutes, watch, buffered, waiting, begin, play, tick,
    streamError() { if (view.watching) failed('stream'); },
    stop() { if (view.status === 'active') finish('ended', null, true); },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      release();
      lifetime.abort();
    },
  };
}
