// F495: the hidden microphone check (shown only with `?fcmedia=1`). It finds out, on the device itself, which audio
// setup lets the phone's microphone hear the phone's own speaker playing the video. Each trial opens the microphone
// through the real capture pipeline (capture.js, the same 16 kHz mono path, low-pass and resampler a session uses),
// measures peak and RMS for a few seconds and tears everything down. Nothing is sent anywhere: no session, no server
// call, no credits; the results stay on the page until the tester copies them.
import { MICROPHONE_CONSTRAINTS, startCapture as realStartCapture } from './capture.js';

export const SETTLE_MS = 1000;
export const MEASURE_MS = 4000;
export const OTHER_MEASURE_MS = 5000;
export const GAP_MS = 500;
// F495: the whole run stays under a minute; trials not started by then are skipped with a reason.
export const RUN_LIMIT_MS = 50000;
export const MAX_EXTRA_MICROPHONES = 3;
// F495: a peak at or above this counts as hearing the speaker. Room noise with processing off is usually well below
// it and a phone speaker at volume well above; the raw figures are in the table either way.
export const HEARS_PEAK = 0.03;
// F495: after each trial's setup (an audio session change can interrupt the context) the shared context is resumed
// and awaited for up to this long, inside the settle time.
export const RUNNING_WAIT_MS = 1500;

const OFF = Object.freeze({ echoCancellation: false, noiseSuppression: false, autoGainControl: false });
const PRODUCTION = MICROPHONE_CONSTRAINTS;
const NO_SESSION = 'This browser has no navigator.audioSession';

// F495: the fixed trials. session: the audioSession type set before the microphone opens (null: left alone).
// needsSession: skipped (with that reason) where navigator.audioSession does not exist.
export const TRIALS = Object.freeze([
  { id: 'A', label: 'Production setup (play-and-record, processing off)', session: 'play-and-record', constraints: PRODUCTION },
  { id: 'B', label: 'Audio session untouched, processing off', session: null, constraints: PRODUCTION, needsSession: `${NO_SESSION}, so B would repeat A.` },
  { id: 'C', label: 'Audio session playback, processing off', session: 'playback', constraints: PRODUCTION, needsSession: `${NO_SESSION}.` },
  { id: 'D', label: 'play-and-record, call mode (processing on)', session: 'play-and-record', constraints: { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } } },
  { id: 'E', label: 'play-and-record, processing and voice isolation off, no channelCount', session: 'play-and-record', constraints: { audio: { ...OFF, voiceIsolation: false } } },
]);

const AUDIO_CONSTRAINT_KEYS = ['echoCancellation', 'noiseSuppression', 'autoGainControl', 'voiceIsolation', 'channelCount', 'sampleRate', 'sampleSize', 'latency', 'deviceId', 'restrictOwnAudio', 'suppressLocalAudioPlayback'];
const DEFAULT_IDS = new Set(['', 'default', 'communications']);

/** F495: peak (0-1) and RMS of every sample pushed. */
export function createMeter() {
  let peak = 0;
  let sum = 0;
  let n = 0;
  return {
    push(frame) {
      for (let i = 0; i < frame.length; i++) {
        const v = frame[i];
        const a = Math.abs(v);
        if (a > peak) peak = a;
        sum += v * v;
      }
      n += frame.length;
    },
    result: () => (n ? { peak: Math.min(1, peak), rms: Math.sqrt(sum / n), samples: n } : { peak: null, rms: null, samples: 0 }),
  };
}

const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };
const sessionNow = (nav) => {
  const s = safe(() => nav?.audioSession);
  return s ? { type: safe(() => s.type), state: safe(() => s.state) } : null;
};

function readSettings(track) {
  const all = safe(() => track?.getSettings?.(), null) || {};
  return {
    echoCancellation: all.echoCancellation, noiseSuppression: all.noiseSuppression, autoGainControl: all.autoGainControl,
    sampleRate: all.sampleRate, channelCount: all.channelCount, deviceId: Boolean(all.deviceId), label: safe(() => track?.label) || '',
  };
}

function readPlayerSafe(readPlayer) {
  const p = safe(() => readPlayer?.(), null);
  if (!p) return null;
  const el = p.element;
  return {
    muted: typeof p.muted === 'boolean' ? p.muted : null,
    playing: typeof p.playing === 'boolean' ? p.playing : null,
    element: el ? { muted: Boolean(el.muted), volume: typeof el.volume === 'number' ? el.volume : null, paused: Boolean(el.paused) } : null,
  };
}

function noteOf(trial, row, supported) {
  const notes = [];
  if (row.ended) notes.push('the microphone track ended during the trial');
  const asked = trial.constraints.audio;
  for (const [key, word] of [['echoCancellation', 'echo'], ['noiseSuppression', 'noise'], ['autoGainControl', 'gain']]) {
    const got = row.settings?.[key];
    if (typeof asked[key] === 'boolean' && typeof got === 'boolean' && got !== asked[key]) notes.push(`${word} asked ${asked[key] ? 'on' : 'off'}, applied ${got ? 'on' : 'off'}`);
  }
  if (Object.hasOwn(asked, 'voiceIsolation') && supported && supported.voiceIsolation !== true) notes.push('voiceIsolation not supported here');
  if (trial.session && row.session.during && row.session.during.type !== trial.session) notes.push(`session type became ${row.session.during.type}`);
  if (row.player?.muted === true || row.player?.element?.muted === true) notes.push('video muted');
  if (row.player?.playing === false || row.player?.element?.paused === true) notes.push('video not playing');
  if (row.samples === 0 && !row.notMeasured) notes.push('no audio frames arrived');
  if (typeof row.micOpenMs === 'number') notes.push(`microphone opened in ${row.micOpenMs} ms`);
  return notes.join('; ');
}

const blankRow = (trial, extra) => ({
  id: trial.id, label: trial.label, skipped: null, error: null, notMeasured: null, micOpenMs: null, peak: null, rms: null, samples: 0, ended: false,
  settings: null, session: { before: null, during: null, after: null }, context: null, player: null, note: '', ...extra,
});

/**
 * F495: runs the check. Returns { done, cancel } at once; `done` resolves with
 * { info, trials, refused, cancelled }. mode 'speaker': trials A-F with the video playing on this device; 'other':
 * trial A only, measured for OTHER_MEASURE_MS, with the sound coming from another device. Everything up to the first
 * trial's microphone request runs synchronously inside the user's tap. One AudioContext is made and resumed there and
 * reused by every trial (an iPhone may keep a context made later, outside a tap, suspended); it is closed when the run
 * ends or is cancelled. A trial whose context is not running when it is measured is "not measured".
 * env.navigator is read for the audio session, the device list and the supported constraints; env.AudioContext (or
 * webkitAudioContext) makes the context.
 */
export function runMicCheck({
  mode = 'speaker', env = globalThis, startCapture = realStartCapture, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = () => Date.now(), platform = 'desktop', readPlayer = null, onProgress = () => {},
} = {}) {
  const nav = env?.navigator;
  let cancelled = false;
  let wake = () => {};
  const cancelledSignal = new Promise((resolve) => { wake = resolve; });
  let current = null;
  const wait = (ms) => Promise.race([Promise.resolve().then(() => sleep(ms)), cancelledSignal]);
  // F495: the run's one context, made and resumed here, synchronously inside the user's tap.
  const AC = safe(() => env?.AudioContext || env?.webkitAudioContext);
  let ctx = null;
  if (typeof AC === 'function') { try { ctx = new AC(); } catch { ctx = null; } }
  const resumeCtx = () => { try { Promise.resolve(ctx?.resume?.()).catch(() => {}); } catch { /* the next trial tries again */ } };
  resumeCtx();
  let closed = false;
  const closeCtx = () => {
    if (closed || !ctx) return;
    closed = true;
    try { Promise.resolve(ctx.close?.()).catch(() => {}); } catch { /* already closed */ }
  };
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    wake();
    if (current) { const h = current; current = null; safe(() => Promise.resolve(h.stop({ flush: false })).catch(() => {})); }
    closeCtx();
  };
  // F495: resolves once the context is running, or after RUNNING_WAIT_MS, or on cancel.
  function untilRunning() {
    if (!ctx || ctx.state === 'running') return Promise.resolve();
    resumeCtx();
    return new Promise((resolve) => {
      let over = false;
      const end = () => { if (over) return; over = true; safe(() => ctx.removeEventListener?.('statechange', onState)); resolve(); };
      const onState = () => { if (ctx.state === 'running') end(); };
      safe(() => ctx.addEventListener?.('statechange', onState));
      void wait(RUNNING_WAIT_MS).then(end);
    });
  }

  const supportedAll = safe(() => nav?.mediaDevices?.getSupportedConstraints?.(), null);
  const info = {
    when: new Date(now()).toISOString(), mode, userAgent: String(safe(() => nav?.userAgent) || ''), platform, route: 'microphone',
    audioSession: sessionNow(nav),
    supported: supportedAll ? Object.fromEntries(AUDIO_CONSTRAINT_KEYS.map((k) => [k, supportedAll[k] === true])) : null,
    inputs: null, outputs: null,
  };
  const hasGum = typeof safe(() => nav?.mediaDevices?.getUserMedia) === 'function';
  const hasSession = Boolean(info.audioSession);

  async function measure(trial, measureMs) {
    const before = sessionNow(nav);
    const meter = createMeter();
    let measuring = false;
    const row = blankRow(trial, { session: { before, during: null, after: null } });
    let handle;
    resumeCtx(); // F495: before every trial
    const opening = now();
    try {
      handle = await startCapture({
        microphone: true,
        onPiece: () => {},
        onEnded: (reason) => { if (reason === 'ended') row.ended = true; },
        onError: () => {},
        probe: { sessionType: trial.session, constraints: trial.constraints, context: ctx, onSamples: (frame) => { if (measuring) meter.push(frame); } },
      });
    } catch (error) {
      if (cancelled) return null;
      row.micOpenMs = Math.max(0, Math.round(now() - opening));
      row.error = error?.errorName || error?.reason || error?.name || 'Error';
      row.refused = error?.reason === 'denied' || error?.reason === 'blocked';
      row.session.after = sessionNow(nav)?.type ?? null;
      row.note = noteOf(trial, row, info.supported);
      return row;
    }
    if (cancelled) { await safe(() => Promise.resolve(handle.stop({ flush: false })).catch(() => {})); return null; }
    // F495: the time the microphone took to open; a long one means the browser asked for permission again.
    row.micOpenMs = Math.max(0, Math.round(now() - opening));
    current = handle;
    row.settings = readSettings(handle.probe?.track);
    await Promise.all([wait(SETTLE_MS), untilRunning()]);
    if (!cancelled) {
      row.session.during = sessionNow(nav);
      row.player = readPlayerSafe(readPlayer);
      const c = handle.probe?.context || ctx;
      row.context = c ? { sampleRate: safe(() => c.sampleRate), state: safe(() => c.state) } : null;
      if (row.context && row.context.state !== 'running') row.notMeasured = `audio context ${row.context.state}`;
      else {
        measuring = true;
        await wait(measureMs);
        measuring = false;
      }
    }
    current = null;
    await safe(() => Promise.resolve(handle.stop({ flush: false })).catch(() => {}));
    row.session.after = sessionNow(nav)?.type ?? null;
    if (cancelled) return null;
    if (!row.notMeasured) Object.assign(row, meter.result());
    row.note = noteOf(trial, row, info.supported);
    return row;
  }

  async function listDevices() {
    const enumerate = safe(() => nav?.mediaDevices?.enumerateDevices);
    if (typeof enumerate !== 'function') return null;
    try { return await enumerate.call(nav.mediaDevices); } catch { return null; }
  }

  async function go() {
    const trials = [];
    let refused = false;
    let startedAt = null;
    const plan = mode === 'other' ? [TRIALS[0]] : [...TRIALS];
    let total = mode === 'other' ? 1 : TRIALS.length + 1;
    let devicesRead = false;
    for (let i = 0; i < plan.length || (!devicesRead && mode !== 'other' && !refused && !cancelled); i++) {
      if (i >= plan.length) {
        // F495: trial F, planned once the microphone has been allowed (labels are empty before that).
        devicesRead = true;
        const extra = await planMicrophones();
        plan.push(...extra.trials);
        total = TRIALS.length + Math.max(1, extra.trials.length);
        if (extra.skip) { trials.push(blankRow({ id: 'F', label: 'Each other microphone, production setup' }, { skipped: extra.skip })); break; }
        if (i >= plan.length) break;
      }
      if (cancelled) break;
      const trial = plan[i];
      const skip = !hasGum ? 'This browser has no getUserMedia.'
        : !ctx ? 'This browser has no Web Audio.'
        : trial.needsSession && !hasSession ? trial.needsSession
          : refused ? 'The microphone was not allowed.'
            : startedAt !== null && now() - startedAt > RUN_LIMIT_MS ? 'Skipped to keep the check under a minute.' : null;
      if (skip) { trials.push(blankRow(trial, { skipped: skip })); continue; }
      safe(() => onProgress({ step: trials.length + 1, total, id: trial.id, label: trial.label }));
      const row = await measure(trial, mode === 'other' ? OTHER_MEASURE_MS : MEASURE_MS);
      if (!row) break; // cancelled
      if (startedAt === null && !row.error) startedAt = now();
      trials.push(row);
      if (row.refused) { refused = true; break; }
      if (i === 0) await readDevices();
      await wait(GAP_MS);
      if (cancelled) break;
    }
    return { info, trials, refused, cancelled };
  }

  let deviceList = null;
  async function readDevices() {
    deviceList = await listDevices();
    if (!deviceList) return;
    const labels = (kind) => deviceList.filter((d) => d?.kind === kind).map((d) => d.label || '(no label)');
    info.inputs = labels('audioinput');
    info.outputs = labels('audiooutput');
  }
  async function planMicrophones() {
    if (!hasGum) return { trials: [], skip: 'This browser has no getUserMedia.' };
    if (!deviceList) return { trials: [], skip: typeof safe(() => nav?.mediaDevices?.enumerateDevices) === 'function' ? 'The device list could not be read.' : 'This browser has no enumerateDevices.' };
    const inputs = deviceList.filter((d) => d?.kind === 'audioinput');
    if (inputs.length <= 1) return { trials: [], skip: 'Only one microphone is listed.' };
    const others = inputs.filter((d) => !DEFAULT_IDS.has(String(d.deviceId ?? '')));
    if (!others.length) return { trials: [], skip: 'No microphone other than the default is listed.' };
    return {
      trials: others.slice(0, MAX_EXTRA_MICROPHONES).map((d, k) => ({
        id: `F${k + 1}`, label: `Microphone “${d.label || '(no label)'}”, production setup`, session: 'play-and-record',
        constraints: { audio: { ...PRODUCTION.audio, deviceId: { exact: d.deviceId } } },
      })),
      skip: null,
    };
  }

  // F495: the first trial is started before go() awaits anything, so it is still inside the user's tap.
  const done = go().finally(() => { current = null; closeCtx(); });
  return { done, cancel };
}

const fixed = (v, digits = 3) => (typeof v === 'number' ? v.toFixed(digits) : '–');

/** F495: { best, text }: the trial with the highest peak, and one sentence about it. */
export function micCheckVerdict(result) {
  const trials = result?.trials || [];
  const measured = trials.filter((t) => !t.skipped && !t.error && !t.notMeasured && typeof t.peak === 'number');
  if (!measured.length) {
    if (result?.refused) return { best: null, text: 'The microphone was not allowed, so nothing was measured.' };
    // F495: nothing measured is not the same as nothing heard; say why instead.
    const reasons = (pick) => [...new Set(trials.map(pick).filter(Boolean).map((r) => String(r).replace(/\.$/, '')))];
    const failed = reasons((t) => t.notMeasured || (t.error ? `error ${t.error}` : null));
    const why = failed.length ? failed : reasons((t) => t.skipped);
    return { best: null, text: `The test could not measure on this device: ${why.length ? why.join('; ') : 'no trial ran'}.` };
  }
  const best = measured.reduce((a, b) => (b.peak > a.peak ? b : a));
  if (result.info?.mode === 'other') {
    return best.peak >= HEARS_PEAK
      ? { best: best.id, text: `The microphone hears sound from another device (peak ${fixed(best.peak, 2)}).` }
      : { best: best.id, text: `The microphone did not hear sound from another device (peak ${fixed(best.peak)}).` };
  }
  return best.peak >= HEARS_PEAK
    ? { best: best.id, text: `Trial ${best.id} hears the speaker (peak ${fixed(best.peak, 2)})` }
    : { best: best.id, text: `No setup hears this device’s own speaker (best peak ${fixed(best.peak)}). Try with the sound playing on another device.` };
}

const onOff = (v) => (v === true ? 'on' : v === false ? 'off' : '?');
/** F495: the applied processing of a row, as the table shows it. */
export const appliedText = (s) => (s ? `echo ${onOff(s.echoCancellation)} · noise ${onOff(s.noiseSuppression)} · gain ${onOff(s.autoGainControl)}` : '–');
/** F495: the audio session of a row, as the table shows it. */
export const sessionText = (session) => {
  const d = session?.during || session?.before;
  if (!d) return '–';
  return `${d.type ?? '?'}${d.state ? ` (${d.state})` : ''}`;
};

function playerText(p) {
  if (!p) return 'player unknown';
  const parts = [`page ${p.playing === false ? 'not playing' : p.playing === true ? 'playing' : 'state unknown'}, ${p.muted === true ? 'muted' : p.muted === false ? 'unmuted' : 'mute unknown'}`];
  if (p.element) parts.push(`video element ${p.element.paused ? 'paused' : 'playing'}, ${p.element.muted ? 'muted' : 'unmuted'}, volume ${p.element.volume ?? '?'}`);
  return parts.join('; ');
}

/** F495: the plain-text block the tester copies. Device labels and the user agent only; nothing about the user. */
export function micCheckText(result) {
  const { info } = result;
  const verdict = micCheckVerdict(result);
  const supported = info.supported ? Object.entries(info.supported).map(([k, v]) => `${k}=${v ? 'yes' : 'no'}`).join(', ') : 'not readable';
  // F495: the verdict first, and short enough for a chat message (well under 40 lines).
  const lines = [
    `Verdict: ${verdict.text}`,
    `Microphone check (F495) · ${info.when} · ${info.mode === 'other' ? 'sound from another device, this video muted' : 'this device’s own speaker'}`,
    `Device: ${info.userAgent || 'unknown'}`,
    `Platform: ${info.platform} · route: ${info.route} · audio session: ${info.audioSession ? `${info.audioSession.type ?? '?'} (${info.audioSession.state ?? '?'})` : 'no navigator.audioSession'}`,
    `Inputs: ${info.inputs ? info.inputs.join('; ') || 'none' : 'not readable'} · outputs: ${info.outputs ? info.outputs.join('; ') || 'none' : 'not readable'}`,
    `Supported constraints: ${supported}`,
  ];
  if (result.refused) lines.push('Microphone permission: refused');
  if (result.cancelled) lines.push('Cancelled before the end.');
  for (const t of result.trials) {
    if (t.skipped) { lines.push(`${t.id} ${t.label}: skipped (${t.skipped})`); continue; }
    if (t.error) { lines.push(`${t.id} ${t.label}: error ${t.error} · session after ${t.session.after ?? '–'}${t.note ? ` · ${t.note}` : ''}`); continue; }
    const s = t.settings || {};
    lines.push([
      t.notMeasured ? `${t.id} ${t.label}: not measured (${t.notMeasured})` : `${t.id} ${t.label}: peak ${fixed(t.peak)}`,
      ...(t.notMeasured ? [] : [`rms ${fixed(t.rms, 4)}`]), appliedText(t.settings),
      `mic ${s.sampleRate ?? '?'} Hz ${s.channelCount ?? '?'} ch`, `device id ${s.deviceId ? 'given' : 'none'}`, `label ${s.label || '–'}`,
      `session ${t.session.before?.type ?? '–'} -> ${sessionText(t.session)} -> after ${t.session.after ?? '–'}`,
      `context ${t.context?.sampleRate ?? '?'} Hz ${t.context?.state ?? '?'}`, playerText(t.player),
      ...(t.note ? [t.note] : []),
    ].join(' · '));
  }
  return lines.join('\n');
}
