const PREVIEW = '/api/livetv/preview';
const WORK = PREVIEW + '/work';
export const GUEST_PREVIEW_MINUTES = 5;
const MAX_TRIAL_MS = GUEST_PREVIEW_MINUTES * 60_000;
const TERMINAL = new Set(['expired', 'ended', 'disabled', 'budget_exhausted']);
const STATUSES = new Set(['ready', 'active', 'rate_limited', 'refresh_required', 'challenge_required', 'unavailable', ...TERMINAL]);

const json = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const ignore = () => {};

export function createGuestLiveTvPlayer({
  changed, getMedia, getTap, capture, fetcher = fetch, locks = globalThis.navigator?.locks, now = () => performance.now(),
}) {
  let view = { claims: [], lines: [] };
  let disposed = false;
  const lifetime = new AbortController();
  let attempt = null;
  let deadline = null;
  let startedAt = null;
  let timer = null;
  let work = null;
  let queued = null;
  let lastSeq = 0;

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
    if (status === 'active') {
      const serverNow = Date.parse(data.server_now);
      const expiry = Date.parse(data.expires_at);
      if (!data.stream_url || !Number.isFinite(serverNow) || !Number.isFinite(expiry) || !Number.isFinite(start)) {
        finish('unavailable');
        return;
      }
      // Anchoring at request start charges network time against the display and can never extend the server deadline.
      const serverDeadline = requestedAt + Math.min(MAX_TRIAL_MS, expiry - serverNow);
      deadline = deadline === null ? serverDeadline : Math.min(deadline, serverDeadline);
      startedAt = requestedAt - Math.max(0, serverNow - start);
      update({ status, source: data.stream_url, startedAt: start, problem: null });
      if (tick()) void loadResults();
    } else {
      update({ status, source: data.stream_url, startedAt: Number.isFinite(start) ? start : view.startedAt });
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
  }

  function prepare() {
    if (!view.source || view.preparing || (view.status !== 'ready' && view.status !== 'active')) return;
    if (view.status === 'active' && !tick()) return;
    update({ preparing: true, problem: null });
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
      await getMedia().play();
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

  async function begin(getToken, shareTab = false) {
    const media = getMedia();
    if (disposed || !view.buffered || !view.preparing || attempt || !media || media.readyState < 3) return;
    if (view.status === 'ready' && !getToken()) return;
    if (view.status === 'active' && !tick()) return;

    const current = {};
    attempt = current;
    update({ starting: true, problem: null });
    try {
      media.muted = false;
      current.handle = await capture({
        ...(shareTab ? {} : { element: media, segments: getTap() }),
        onPiece(piece) {
          if (attempt !== current || !view.playing || media.paused || piece.silent || !tick()) return;
          const seq = Math.max(lastSeq + 1, Math.floor(now() - startedAt));
          if (seq > MAX_TRIAL_MS) return;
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
    if (current.problem || media.readyState < 3) {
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
        data = await request(PREVIEW, { ...json({ token }), signal: lifetime.signal });
        if (data.status === 'unavailable') throw new Error('Admission response unavailable');
      } catch {
        if (disposed) return;
        requestedAt = now();
        try { data = await request(PREVIEW, { signal: lifetime.signal }); } catch { data = { status: 'unavailable' }; }
      }
      if (attempt !== current) return;
      if (data.status === 'challenge_required') update({ problem: 'challenge' });
      else applyStatus(data, requestedAt);
      if (view.status !== 'active') {
        release();
        update({ starting: false, challengeVersion: (view.challengeVersion || 0) + 1 });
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
    load, prepare, buffered, begin, play, tick,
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
