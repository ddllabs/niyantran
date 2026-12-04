// F344 T6: the modal's side of the fact-check session. No React: the hook is a thin shell around
// this, so what ends a session (a new channel, a new video, closing the modal) is tested here.
//
// The session itself (src/lib/factcheck/session.js) is created only when the user first presses
// the button, so an account without the feature does no work beyond one flag read.
import { createFactCheckClient } from '../../lib/factcheck/client.js';
import { createFactCheckSession } from '../../lib/factcheck/session.js';
import { CaptureError, capturePlatform, isElementCaptureSupported, isMicrophoneSupported, isSupported } from '../../lib/factcheck/capture.js';
import { readMediaTestSwitch } from '../../lib/factcheck/mediaTestSwitch.js';
import { micCheckText, micCheckVerdict, runMicCheck } from '../../lib/factcheck/micCheck.js';
import { trackProductEvent } from '../../lib/productAnalytics.js';
import { creditsText, refreshCredits, serverCredits, subscribeCredits } from '../../lib/creditsStore.js';
import { readFactCheckFlag } from './factCheckFlag.js';
import {
  MIC_CHECK_CANCELLED_TEXT, MIC_CHECK_NO_UNMUTE_TEXT, MIC_CHECK_REFUSED_TEXT, RECHECK_ALREADY, RECHECK_FAILED, THREE_HOUR_NOTICE, VERDICTS, errorMessage, lowCreditsNoticeText, priceChangedText, reanalyzeLength, recheckAnswerLost, recheckErrorText, recheckPriceChangedText,
} from './factCheckText.js';
import {
  coveringPart, partModel, reportErrorText, unlockErrorText, viewErrorText,
} from './factCheckShare.js';

// F363: after "Re-analyze this block" moves the player, it must report a position this close to the
// block's start within this time, or the start screen asks the user to move the video themselves.
export const SEEK_WAIT_MS = 3000;
export const SEEK_POLL_MS = 250;
export const SEEK_TOLERANCE_S = 5;
// Pressing Start seeks again, then waits at most this long for a position read after that seek.
export const PREPARE_WAIT_MS = 1500;
// F491: the end reason of a session whose stream <video> was replaced or removed (sent to the server as 'other').
export const STREAM_RELOADED = 'stream_reloaded';
// F492: the end reason of a microphone session that captured sound but got no words back for this long (sent to the
// server as 'other'). The session's own silence rule measures loudness, which room noise always has.
export const NO_SPEECH = 'no_speech';
export const NO_SPEECH_MS = 90000;
// F493: the end reason of a phone-route session (microphone or stream) that has captured no piece at all this long
// after it started running (sent to the server as 'other'). A suspended AudioContext produces no pieces, and the
// session's own silence rule runs only when a piece arrives, so without this the whole block would be charged.
export const NO_SOUND = 'no_sound';
export const NO_SOUND_MS = 20000;
// F496: the end reason of a session on the microphone or stream route whose pieces captured while the video played
// with sound were all silent (at least NOT_HEARD_MIN_PIECES of them, none audible) for this long from the first such
// piece (sent to the server as 'other', with end_detail 'no_sound'). Pieces captured while the video is paused or muted
// do not count. Any audible piece cancels it for the rest of the session. Never on tab sharing.
export const NOT_HEARD = 'not_heard';
export const NOT_HEARD_MS = 30000;
export const NOT_HEARD_MIN_PIECES = 2;
// F493: field evidence for the phone routes, one event per session. Props are exactly { route, platform, outcome },
// each from a closed set; no video id and no text. F554: plus `diag`, an object of fixed keys holding only numbers,
// booleans and words from closed sets (the server refuses anything else: server/analyticsApi.mjs).
export const CAPTURE_EVENT = 'factcheck_capture';
export const CAPTURE_EVENT_SEND = Object.freeze({ keepalive: true, retryMs: 2000 }); // F496
// F493: capture failures that are a refusal (the user, the browser or the page said no) rather than a fault.
const REFUSED = new Set(['denied', 'blocked', 'no_microphone', 'mic_busy', 'cross_origin', 'unsupported', 'no_audio']);
const ROUTE_NAME = { element: 'element', microphone: 'microphone' };
// F554: the closed sets of the diag object. A value outside them is sent as 'other' or null, never as it came.
const DIAG_PATHS = new Set(['captureStream', 'mediaElementSource', 'microphone', 'segments']);
const AUDIO_SESSION_TYPES = new Set(['auto', 'playback', 'transient', 'transient-solo', 'ambient', 'play-and-record']);
const YOUTUBE_ID = /^[\w-]{11}$/;
const flagOrNull = (v) => (typeof v === 'boolean' ? v : null);
const numberOrNull = (v, max) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null);

/**
 * F554: { os, browser } from the user agent, for the capture event. os is the phone's major.minor as a number
 * (iOS 17.1 -> 17.1, Android 14 -> 14), null on a desktop or when it cannot be read; browser is one of safari, chrome,
 * firefox, edge, samsung, other. Nothing else of the user agent is kept.
 */
export function captureClientInfo(nav) {
  const ua = String(nav?.userAgent || '');
  const version = (m) => numberOrNull(m ? Number(`${m[1]}.${m[2] || 0}`) : NaN, 999); // the server's bound
  let os = null;
  if (/iPhone|iPad|iPod/i.test(ua)) os = version(/OS (\d+)[_.](\d+)/.exec(ua));
  // iPadOS asks for desktop pages as a Mac; Safari's own version there is the system's.
  else if (/Macintosh/i.test(ua) && Number(nav?.maxTouchPoints) > 1) os = version(/Version\/(\d+)\.(\d+)/.exec(ua));
  else if (/Android/i.test(ua)) os = version(/Android (\d+)(?:\.(\d+))?/.exec(ua));
  let browser = 'other';
  if (/Edg(e|A|iOS)?\//.test(ua)) browser = 'edge';
  else if (/SamsungBrowser\//.test(ua)) browser = 'samsung';
  else if (/Firefox\/|FxiOS\//.test(ua)) browser = 'firefox';
  else if (/Chrome\/|CriOS\/|Chromium\//.test(ua)) browser = 'chrome';
  else if (/Safari\//.test(ua)) browser = 'safari';
  return { os, browser };
}

const OFF = { available: false, creditsPerMinute: null, recheckCredits: null, sharing: null, userId: null };
const IDLE = {
  status: 'idle', sessionId: null, minutesBought: 0, creditsPerMinute: null, creditsHeld: null, secondsLeft: 0, openEnded: false,
  transcript: [], claims: [], silentFor: 0, skippedPieces: 0, droppedTurns: 0, final: null, endReason: null, error: null,
};
const ACTIVE = new Set(['sharing', 'starting', 'running', 'ending']);
const FINISHED = new Set(['ended', 'error']);

export const INITIAL_VIEW = Object.freeze({
  flag: OFF, flagKnown: false, supported: false, ready: false, session: IDLE, announcement: '', priceNotice: '', orphanNotice: '', orphanFailed: false, rechecks: {}, recheckNotices: [], shared: null, balance: null, captureFailures: 0,
});

const defaultCredits = {
  available: (userId) => serverCredits(userId)?.available ?? null,
  refresh: () => refreshCredits(),
  subscribe: (fn) => subscribeCredits(fn),
};

export function createFactCheckController({
  createSession = createFactCheckSession,
  startCapture = null, // F426: the capture function to wrap; null leaves the session's own capture alone (the hook passes the real one)
  readFlag = readFactCheckFlag,
  supported = isSupported,
  credits = defaultCredits,
  client = null,
  getPosition = null,
  seek = null,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onChange = () => {},
  // F493: `?fcmedia=1` now turns on only the diagnostic line and console lines; it decides no route.
  mediaTest = readMediaTestSwitch,
  // F491: the page's own <video> while a direct-stream (HLS) channel plays it, else null.
  getMediaElement = null,
  elementSupported = isElementCaptureSupported,
  // F554: the page player's audio fragment tap while hls.js plays the stream (iPhone and iPad), else null.
  getSegmentTap = null,
  // F492: the microphone, for devices without tab sharing; and where the screen wake lock is asked for
  // (navigator.wakeLock, document) on both phone routes.
  microphoneSupported = isMicrophoneSupported,
  wakeEnv = globalThis,
  now = () => Date.now(),
  // F493: 'ios' | 'android' | 'desktop', for the per-platform off switches and the field evidence.
  platform = capturePlatform,
  track = trackProductEvent,
  // F495: the hidden microphone check, and the page's player as { muted, playing, setMuted(next) } (or null).
  runCheck = runMicCheck,
  player = () => null,
} = {}) {
  let flag = OFF;
  let mediaTestOn = false; // F493: the diagnostic switch (?fcmedia=1): the diagnostic line and console lines only
  let mediaDiag = null; // F491: { path, sampleRate, pieces, peak, silent } of the element or microphone capture now running
  let lastCapture = null; // F491: 'element' | 'display' | 'microphone' (F492) | 'none' (F493), the route of the newest capture (the panel words errors by it)
  let micHere = false; // F492: the microphone can be read here (only captureRoute() acts on it)
  let platformHere = 'desktop'; // F493
  let report = null; // F493: { route, audible, sent } of the phone-route session now running, for its one event
  let wake = null; // F492: the screen wake lock held for a phone-route session
  let speech = null; // F492: { since, size } of a running microphone session: when its transcript last changed
  let soundWatch = null; // F493: { since, fired } of a running phone-route session, for the no-sound stop
  let shownRoute = null; // F493: the route the start screen last showed ('display' | 'element' | 'microphone' | 'none')
  let confirmedRoute = null; // F493: the route shown when Start was pressed; the capture must take that route
  let seenElement = null; // F491: the page's <video> as last reported
  // F495: the microphone check on the start screen: { phase: 'ready' | 'running' | 'done', mode, step, total, label,
  // message, speaker, other, cancel, restore }. speaker / other: { trials, verdict, text } of the last run of each mode.
  let check = null;
  let captureElement = null; // F491: the <video> the running session reads
  let flagKnown = false; // the first flag read is over (the page lays itself out by this)
  let isSupportedHere = false;
  let session = null;
  let sessionState = IDLE;
  let startId = 0;       // bumped when the user leaves the start screen (cancel, close, target change)
  let target;            // undefined until the first setTarget; null = nothing playing
  let announcement = '';
  let priceNotice = '';
  let orphanNotice = '';
  let orphanFailed = false;
  // Capture failures in a row (the panel stops offering the same Try again after two). Cleared by a
  // session that really starts, another kind of error, and dismissing the panel.
  let captureFailures = 0;
  let chooseId = 0;
  // Re-check state by claim id: { phase: 'idle'|'confirming'|'running', results (newest first), error, notice }.
  // Independent of the session; cleared with the panel.
  const rechecks = new Map();
  let recheckEpoch = 0;
  // Panel-level messages that must outlive a reset: a re-check that finished after the user left, or
  // the feature being switched off. Cleared by the user or when a new session starts.
  let recheckNotices = [];
  let clientRef = client;
  const getClient = () => (clientRef ??= createFactCheckClient());
  // Shared results of a recorded video ("Checked parts"): null unless sharing is on and a recorded
  // video is playing. unlocks and reports are keyed by stretch id and claim id.
  let video = { videoId: null, videoKind: null, external: false };
  let shared = null;
  let loadEpoch = 0;   // the newest load; an older answer is ignored
  let viewEpoch = 0;   // bumped when the video or target changes; late answers are dropped
  let announced = new Map();
  let unsubscribe = null;
  let loadId = 0;
  // F363: set while the start screen was opened by "Re-analyze this block":
  // { stretchId, minutes (preselected length), fromS, seek: 'pending'|'ok'|'late', token }.
  let reanalysis = null;
  let reanalysisToken = 0;
  let seekPoll = null;
  let seekDeadline = null;
  let seekSentAt = 0;
  let startedFor = null; // the stretch whose re-analysis the last start came from (kept across a price change)

  const balance = () => {
    try { return credits.available(flag.userId); } catch { return null; }
  };
  const view = () => { const route = captureRoute(); if (sessionState.status === 'choosing') shownRoute = route.kind; return {
    flag, flagKnown, supported: flagKnown && route.kind !== 'none', ready: Boolean(target), session: sessionState, announcement, priceNotice, orphanNotice, orphanFailed, rechecks: recheckView(), recheckNotices: [...recheckNotices], recheckActions, shared: sharedView(), shareActions, balance: balance(), captureFailures,
    // F493: present only on a device without tab sharing, once the flag is known; on desktop Chromium the view is
    // exactly what it was. route: 'element' | 'microphone' | null (not offered); external: the channel plays in its
    // own window.
    // capable: this device could use a phone route at all (a microphone API or a readable <video>), whatever the
    // remote switches say.
    // F496: platform: 'ios' | 'android' | 'desktop', for the iPhone line of the microphone notice; audible: the newest
    // microphone or stream capture has given an audible piece (the running notice words the 30-second stop until then).
    ...(flagKnown && !isSupportedHere ? { capture: { route: ROUTE_NAME[route.kind] ?? null, lastCapture, external: video.external, capable: micHere || Boolean(readableElement()), platform: platformHere, audible: Boolean(report?.audible) } } : {}),
    // F491: the diagnostic line, only with the ?fcmedia=1 switch on and while a phone-route capture runs.
    ...(mediaTestOn && mediaDiag ? { mediaDiag: { ...mediaDiag } } : {}),
    // F495: the microphone check, only with the ?fcmedia=1 switch on, on the start screen of the microphone route.
    ...(checkOffered(route.kind) ? { micCheck: checkView() } : {}),
  }; };
  const pageElement = () => { try { return getMediaElement?.() ?? null; } catch { return null; } };
  const pageTap = () => { try { return getSegmentTap?.() ?? null; } catch { return null; } };

  // ---- F495: the microphone check. It starts no session, makes no server call and holds nothing. ----
  function checkOffered(kind) {
    if (!mediaTestOn || !flagKnown || isSupportedHere || sessionState.status !== 'choosing') return false;
    return kind === 'microphone' || check?.phase === 'running';
  }
  const pagePlayer = () => { try { return player?.() ?? null; } catch { return null; } };
  function checkView() {
    const c = check || { phase: 'ready' };
    const copy = (r) => (r ? { trials: r.trials.map((t) => ({ ...t })), verdict: { ...r.verdict }, text: r.text } : null);
    return {
      phase: c.phase, mode: c.mode ?? null, step: c.step ?? 0, total: c.total ?? 0, label: c.label ?? '', message: c.message ?? '',
      speaker: copy(c.speaker), other: copy(c.other),
      text: [c.speaker?.text, c.other?.text].filter(Boolean).join('\n\n'),
      actions: checkActions,
    };
  }
  // F495: the player is put in the state the mode needs inside the tap (speaker: unmuted, as Start does; other: muted),
  // and put back as it was when the check ends in any way.
  function setPlayerMuted(want) {
    const p = pagePlayer();
    const el = pageElement();
    const before = { muted: typeof p?.muted === 'boolean' ? p.muted : null, el, elMuted: el ? Boolean(el.muted) : null };
    let ok = true;
    if (before.muted !== want) {
      if (typeof p?.setMuted === 'function') { try { p.setMuted(want); } catch { ok = false; } } else ok = false;
    }
    if (el && before.elMuted !== want) { try { el.muted = want; } catch { /* the page's own state still applies */ } }
    return {
      ok,
      restore() {
        if (before.muted !== null && before.muted !== want) { try { pagePlayer()?.setMuted?.(before.muted); } catch { /* left as it is */ } }
        if (el && before.elMuted !== null && before.elMuted !== want) { try { el.muted = before.elMuted; } catch { /* left as it is */ } }
      },
    };
  }
  const readPlayerState = () => {
    const p = pagePlayer();
    const el = pageElement();
    return {
      muted: typeof p?.muted === 'boolean' ? p.muted : null, playing: typeof p?.playing === 'boolean' ? p.playing : null,
      element: el ? { muted: el.muted, volume: el.volume, paused: el.paused } : null,
    };
  };
  function checkStart(mode = 'speaker') {
    if (check?.phase === 'running' || sessionState.status !== 'choosing' || !checkOffered(captureRoute().kind)) return false;
    const m = mode === 'other' ? 'other' : 'speaker';
    const prev = check;
    const mute = setPlayerMuted(m === 'other');
    const own = {
      phase: 'running', mode: m, step: 0, total: 0, label: '', message: !mute.ok && m === 'speaker' ? MIC_CHECK_NO_UNMUTE_TEXT : '',
      speaker: prev?.speaker ?? null, other: prev?.other ?? null, cancel: () => {}, restore: () => {},
    };
    check = own;
    const doc = wakeEnv?.document;
    const onHidden = () => { if (doc?.visibilityState === 'hidden') checkCancel(); };
    // F495: the check's first microphone request is made here, synchronously inside the user's tap.
    let run;
    try {
      run = runCheck({
        mode: m, platform: platformHere, readPlayer: readPlayerState,
        onProgress: ({ step, total, label }) => { if (check !== own) return; Object.assign(own, { step, total, label }); emit(); },
      });
    } catch {
      mute.restore();
      check = prev;
      emit();
      return false;
    }
    let restored = false;
    own.restore = () => {
      if (restored) return;
      restored = true;
      mute.restore();
      try { doc?.removeEventListener?.('visibilitychange', onHidden); } catch { /* gone */ }
    };
    own.cancel = () => { try { run.cancel(); } catch { /* already over */ } };
    try { doc?.addEventListener?.('visibilitychange', onHidden); } catch { /* no document events */ }
    emit();
    Promise.resolve(run.done).then((result) => {
      own.restore();
      if (check !== own) return;
      const verdict = micCheckVerdict(result);
      const text = micCheckText(result);
      try { console.info(text); } catch { /* no console */ }
      own.phase = 'done';
      if (result.refused) own.message = MIC_CHECK_REFUSED_TEXT;
      else own[m] = { trials: result.trials, verdict, text };
      emit();
    }, () => {
      own.restore();
      if (check !== own) return;
      own.phase = own.speaker || own.other ? 'done' : 'ready';
      own.message = MIC_CHECK_CANCELLED_TEXT;
      emit();
    });
    return true;
  }
  // F495: Cancel, the page being hidden, leaving the start screen, a channel change or closing Live TV: the run is
  // cancelled (its microphone, context and audio session are released by the run) and the player put back.
  function checkCancel({ clear = false, quiet = false } = {}) {
    const c = check;
    if (c?.phase === 'running') {
      c.cancel();
      c.restore();
      check = clear ? null : { ...c, phase: c.speaker || c.other ? 'done' : 'ready', message: MIC_CHECK_CANCELLED_TEXT };
    } else if (clear) check = null;
    if (!quiet) emit();
  }
  const checkActions = {
    start: (mode) => checkStart(mode),
    cancel: () => checkCancel(),
    clear: () => { if (check?.phase !== 'running') { check = null; emit(); } },
  };
  // F491: "Reload stream" or a stream failure replaces or removes the <video> without changing the target. A session
  // reading the old element would hear nothing and keep charging, so it is ended through the ordinary stop.
  function stopIfElementReplaced() {
    if (!captureElement || !session || !ACTIVE.has(sessionState.status)) return;
    if (captureElement.isConnected !== false && pageElement() === captureElement) return;
    captureElement = null;
    void session.stop(STREAM_RELOADED);
  }
  // F491: the page's <video> when this browser can read it, else null. Only captureRoute() uses it.
  function readableElement() {
    if (typeof getMediaElement !== 'function') return null;
    let el = null;
    try { el = getMediaElement() ?? null; } catch { el = null; }
    try { return el && elementSupported(el) ? el : null; } catch { return null; }
  }
  // F493: the remote off switches (the flag's phoneCapture; absent means on) for this platform.
  function phoneAllows() {
    const pc = flag.phoneCapture || {};
    const on = pc.enabled !== false
      && !(platformHere === 'ios' && pc.ios === false)
      && !(platformHere === 'android' && pc.android === false);
    return { element: on && pc.element !== false, microphone: on && pc.microphone !== false };
  }
  // F493: the one function that decides the capture route. Where tab sharing is supported (desktop Chromium) it is
  // tab sharing on every channel, HLS included, exactly as before. Elsewhere: the page's readable <video> (an HLS
  // channel), else the microphone where its API exists (not for a channel playing in its own window, which the
  // microphone cannot be relied on to hear), else none. Each phone route can be switched off remotely.
  function captureRoute() {
    if (isSupportedHere) return { kind: 'display' };
    const allows = phoneAllows();
    const element = allows.element ? readableElement() : null;
    if (element) return { kind: 'element', element };
    if (allows.microphone && micHere && !video.external) return { kind: 'microphone' };
    return { kind: 'none' };
  }
  // F492: the screen wake lock of a phone-route session (microphone or element): asked for when the session starts,
  // asked again when the page comes back into view (the browser lets it go when the page is hidden), let go when the
  // session is over. A refusal or a missing API is ignored. Never used for tab sharing.
  function holdScreen() {
    const nav = wakeEnv?.navigator;
    const doc = wakeEnv?.document;
    if (wake || typeof nav?.wakeLock?.request !== 'function') return;
    const w = { sentinel: null, over: false, onVisible: null };
    const ask = () => {
      if (w.over) return;
      try {
        Promise.resolve(nav.wakeLock.request('screen')).then((s) => {
          if (w.over) { try { Promise.resolve(s?.release?.()).catch(() => {}); } catch { /* gone */ } return; }
          w.sentinel = s;
        }, () => {});
      } catch { /* not allowed here */ }
    };
    w.onVisible = () => {
      if (w.over || doc?.visibilityState !== 'visible') return;
      if (!w.sentinel || w.sentinel.released) ask();
    };
    try { doc?.addEventListener?.('visibilitychange', w.onVisible); } catch { /* no document events */ }
    wake = w;
    ask();
  }
  function releaseScreen() {
    if (!wake) return;
    const w = wake;
    wake = null;
    w.over = true;
    try { wakeEnv?.document?.removeEventListener?.('visibilitychange', w.onVisible); } catch { /* gone */ }
    try { Promise.resolve(w.sentinel?.release?.()).catch(() => {}); } catch { /* already released */ }
  }
  // F496: the video is playing with sound right now. Stream route: the <video> itself. Microphone route: the page's
  // player as the page reports it and, for a recorded video, the player's own state; unknown counts as not playing.
  function soundOn(element) {
    if (element) return !element.paused && !element.muted && element.volume > 0;
    const p = pagePlayer();
    if (p?.playing !== true || p?.muted !== false) return false;
    if (video.videoKind !== 'recorded' || video.external) return true;
    let pos = null;
    try { pos = getPosition?.() ?? null; } catch { pos = null; }
    return !pos || typeof pos.playerState !== 'number' || pos.playerState === 1;
  }
  // F554: what the session measured and the state it ended in, for its event. Fixed keys; numbers, booleans and
  // words from closed sets only (null where unknown), so nothing typed or identifying can ride along.
  function reportDiag(r) {
    const nav = wakeEnv?.navigator;
    const el = r.element || pageElement();
    const p = el ? null : pagePlayer();
    let sessionType = null;
    try { sessionType = nav?.audioSession ? String(nav.audioSession.type) : null; } catch { sessionType = null; }
    let playback = 'other';
    if (el) playback = r.hls || String(el.currentSrc || el.src || '').startsWith('blob:') ? 'hls' : 'native';
    else if (YOUTUBE_ID.test(String(video.videoId || ''))) playback = 'youtube';
    return {
      path: DIAG_PATHS.has(r.path) ? r.path : null,
      rate: numberOrNull(r.rate, 1000000),
      pieces: r.pieces,
      silentPieces: r.silentPieces,
      peak: r.peak === null ? null : Math.round(r.peak * 1000) / 1000,
      ec: flagOrNull(r.settings?.echoCancellation),
      ns: flagOrNull(r.settings?.noiseSuppression),
      agc: flagOrNull(r.settings?.autoGainControl),
      micRate: numberOrNull(r.settings?.sampleRate, 1000000),
      audioSession: sessionType === null ? null : AUDIO_SESSION_TYPES.has(sessionType) ? sessionType : 'other',
      muted: flagOrNull(el ? el.muted : p?.muted),
      volume: el ? numberOrNull(el.volume, 1) : null,
      paused: el ? flagOrNull(el.paused) : typeof p?.playing === 'boolean' ? !p.playing : null,
      speed: el ? numberOrNull(el.playbackRate, 16) : null,
      playback,
      ...captureClientInfo(nav),
    };
  }
  // F493: the session's one factcheck_capture event. Never throws; sent once per session.
  function sendReport(outcome) {
    if (!report || report.sent) return;
    report.sent = true;
    // F496: a keepalive request with one retry after 2 s, so a session's only record is not lost to one failed send
    // or to the page navigating away as it ends.
    // F554: diag is built on its own: if that throws, the session's one event still goes, without it.
    let diag = null;
    try { diag = reportDiag(report); } catch { diag = null; }
    try { track(CAPTURE_EVENT, { route: report.route, platform: platformHere, outcome, ...(diag ? { diag } : {}) }, CAPTURE_EVENT_SEND); } catch { /* analytics never blocks */ }
  }
  function outcomeOf(state) {
    if (state.status === 'error') {
      const e = state.error;
      return e?.source === 'capture' && REFUSED.has(e.reason) ? 'refused' : 'error';
    }
    if (state.endReason === 'stream_reloaded') return 'reloaded';
    if (state.endReason === 'browser') return 'interrupted';
    if (state.endReason === 'no_speech') return 'no_speech';
    if (state.endReason === NOT_HEARD) return 'silent';
    return report?.audible ? 'ok' : 'silent';
  }
  // F491: the session's pieces pass through unchanged; the diagnostic only counts them and keeps the last peak.
  // "Silent" is the last three pieces all below 0.001. F492: the microphone route uses the same diagnostic
  // (element null, `microphone: true` passed to the capture). F493: the counts are kept on every phone-route
  // session (the no-speech stop and the field evidence use them); the view and the console get them only with
  // the ?fcmedia=1 switch.
  async function captureWithDiag(opts, element) {
    const diag = { path: null, sampleRate: null, pieces: 0, peak: null, silent: false };
    const recent = [];
    mediaDiag = diag;
    captureElement = element;
    // F496: heard: { since, pieces } of the pieces captured while the video played with sound (the 30-second stop).
    // F554: read now, so a reloaded stream gives its new tap. The capture decides whether it is used (capture.js).
    const tap = element ? pageTap() : null;
    // F554: element, hls, path, rate, settings, pieces, silentPieces and peak (the highest piece peak) are for diag.
    report = {
      route: element ? 'element' : 'microphone', audible: false, sent: false, heard: { since: null, pieces: 0 },
      element, hls: Boolean(tap), path: null, rate: null, settings: null, pieces: 0, silentPieces: 0, peak: null,
    };
    const own = report;
    holdScreen();
    const onPiece = (piece) => {
      const peak = typeof piece?.peak === 'number' ? piece.peak : null;
      diag.pieces += 1;
      diag.peak = peak;
      if (piece?.silent !== true) own.audible = true;
      own.pieces += 1;
      if (piece?.silent === true) own.silentPieces += 1;
      if (peak !== null && Number.isFinite(peak)) own.peak = Math.min(1, Math.max(own.peak ?? 0, peak, 0));
      if (soundOn(element)) { own.heard.pieces += 1; own.heard.since ??= now(); }
      recent.push(peak ?? 0);
      if (recent.length > 3) recent.shift();
      diag.silent = recent.length === 3 && recent.every((p) => p < 0.001);
      if (mediaTestOn) console.info(element ? 'F491 fact-check audio' : 'F492 fact-check audio', { path: diag.path, sampleRate: diag.sampleRate, pieces: diag.pieces, peak: peak === null ? null : Math.round(peak * 100) / 100, ...(diag.settings ? { settings: diag.settings } : {}) });
      opts.onPiece(piece);
      if (element && captureElement === element) stopIfElementReplaced(); // backstop: no render may have reported the change
      if (mediaTestOn && mediaDiag === diag) emit();
    };
    let handle;
    try {
      handle = await startCapture(element ? { ...opts, onPiece, element, ...(tap ? { segments: tap } : {}) } : { ...opts, onPiece, microphone: true });
    } catch (error) {
      releaseScreen();
      if (report === own) sendReport(REFUSED.has(error?.reason) ? 'refused' : 'error');
      throw error;
    }
    diag.path = handle?.path ?? null;
    diag.sampleRate = handle?.sampleRate ?? null;
    if (handle?.settings) diag.settings = { ...handle.settings }; // F492: what the browser applied to the microphone
    own.path = diag.path;
    own.rate = diag.sampleRate;
    own.settings = diag.settings ?? null;
    if (mediaDiag === diag) emit();
    return handle;
  }
  const recheckView = () => Object.fromEntries([...rechecks].map(([id, r]) => [id, { ...r, results: [...r.results] }]));
  const emit = () => onChange(view());
  function clearRechecks() { recheckEpoch++; rechecks.clear(); }

  function stopSeekTimers() {
    if (seekPoll !== null) clearInterval(seekPoll);
    if (seekDeadline !== null) clearTimeout(seekDeadline);
    seekPoll = null;
    seekDeadline = null;
  }
  function clearReanalysis() { stopSeekTimers(); reanalysis = null; }

  function noteVerdicts(state) {
    if (state.status === 'sharing' && !ACTIVE.has(sessionState.status)) { announced = new Map(); announcement = ''; }
    const fresh = [];
    for (const c of state.claims) {
      if (c.status === 'checked' && Object.hasOwn(VERDICTS, c.verdict) && announced.get(c.id) !== c.verdict) {
        announced.set(c.id, c.verdict);
        fresh.push(`${VERDICTS[c.verdict].label}: ${c.claim_en}`);
      }
    }
    if (fresh.length) announcement = fresh.join('. ');
  }

  // F480: each open-ended notice is said once, when the session first carries it.
  function noteNotices(state, prev) {
    const said = [];
    if (state.lowCredits === true && prev.lowCredits !== true) said.push(lowCreditsNoticeText(state.secondsLeft));
    if (state.ceilingNotice === true && prev.ceilingNotice !== true) said.push(THREE_HOUR_NOTICE);
    if (said.length) announcement = said.join(' ');
  }

  const finished = (state, prev) => FINISHED.has(state.status) && !FINISHED.has(prev.status);

  function handle(state) {
    const prev = sessionState;
    noteVerdicts(state);
    noteNotices(state, prev);
    sessionState = state;
    if (state.status !== 'choosing') clearReanalysis(); // the start screen is gone
    if (state.status === 'idle' || (state.status === 'sharing' && !ACTIVE.has(prev.status))) clearRechecks();
    if (state.status === 'sharing' && !ACTIVE.has(prev.status)) recheckNotices = [];
    if (state.status === 'idle') mediaDiag = null;
    if (state.status !== 'choosing' && check) checkCancel({ clear: true, quiet: true }); // F495: the start screen is gone
    // F493: the session's event, once, when it is over (a cancel while the browser's prompt is open is a refusal).
    if (report && !report.sent) {
      if (FINISHED.has(state.status)) sendReport(outcomeOf(state));
      else if (state.status === 'idle' && ACTIVE.has(prev.status)) sendReport('refused');
    }
    if (!ACTIVE.has(state.status)) { captureElement = null; releaseScreen(); speech = null; soundWatch = null; }
    watchSpeech(state);
    watchSound(state);
    if (state.status === 'running' || state.status === 'ending') captureFailures = 0;
    else if (state.status === 'error' && prev.status !== 'error') {
      const e = state.error;
      // Only real failures count. A decline or no audio is the user's doing: neither adds nor resets.
      // F492: no microphone or a microphone held by another app is, like a decline, the device's state, not a failure.
      if (e?.source === 'capture' && (e.reason === 'blocked' || e.reason === 'failed')) captureFailures += 1;
      else if (!(e?.source === 'capture' && ['denied', 'no_audio', 'no_microphone', 'mic_busy'].includes(e.reason))) captureFailures = 0;
    }
    if (finished(state, prev) && state.sessionId) void loadShared(); // the new part is shared now
    if (state.status === 'sharing' || state.status === 'idle') { priceNotice = ''; orphanNotice = ''; orphanFailed = false; }
    // The charge is settled on the server; the header balance catches up once. A start that got no
    // answer may have created a session, so it asks too.
    const finishedNow = FINISHED.has(state.status) && !FINISHED.has(prev.status);
    // F493: capture_unrecorded means the server settled the session it had started, so a charge may exist.
    if (finishedNow && (state.sessionId || (state.error?.source === 'start' && (state.error.status === 0 || state.error.reason === 'capture_unrecorded')))) {
      Promise.resolve(credits.refresh()).catch(() => {});
    }
    emit();
    // The server refused the start because the price moved: no session exists. Back to choosing, at
    // the fresh price, so the user decides again knowing it.
    const e = state.error;
    if (state.status === 'error' && !state.sessionId && e?.source === 'start' && e.reason === 'price_changed'
      && typeof e.creditsPerMinute === 'number' && e.creditsPerMinute > 0 && e.creditsPerMinute <= 5000) {
      flag = { ...flag, creditsPerMinute: e.creditsPerMinute };
      session.reset();
      session.choose();
      const again = startedFor ? stretchById(startedFor) : null;
      if (again) openReanalysis(again);
      priceNotice = priceChangedText(e.creditsPerMinute);
      emit();
    }
  }

  // F492: on the microphone route, sound captured but no words back for NO_SPEECH_MS ends the session through the
  // ordinary stop. Words are any change of the transcript's text (a piece's words may join the last line).
  function watchSpeech(state) {
    if (lastCapture !== 'microphone' || state.status !== 'running' || !session) return;
    const lines = Array.isArray(state.transcript) ? state.transcript : [];
    const size = `${lines.length}:${lines.reduce((n, l) => n + String(l?.text ?? '').length, 0)}`;
    const at = now();
    if (!speech || speech.size !== size) { speech = { since: at, size, fired: speech?.fired ?? false }; return; }
    if (!speech.fired && (mediaDiag?.pieces ?? 0) > 0 && at - speech.since >= NO_SPEECH_MS) {
      speech.fired = true;
      void session.stop(NO_SPEECH);
    }
  }

  // F493: on a phone route, no piece at all within NO_SOUND_MS of the session running ends it through the ordinary
  // stop. Checked on every session update (the session publishes once a second while running).
  function watchSound(state) {
    if (state.status !== 'running' || !session || !report || (lastCapture !== 'microphone' && lastCapture !== 'element')) return;
    const at = now();
    if (!soundWatch) { soundWatch = { since: at, fired: false }; return; }
    const pieces = mediaDiag?.pieces ?? 0;
    if (!soundWatch.fired && pieces === 0 && at - soundWatch.since >= NO_SOUND_MS) {
      soundWatch.fired = true;
      void session.stop(NO_SOUND);
    } else if (!soundWatch.fired && !report.audible && report.heard.pieces >= NOT_HEARD_MIN_PIECES && at - report.heard.since >= NOT_HEARD_MS) {
      // F496: every piece captured while the video played with sound was silent: this device cannot hear the video,
      // so stop before the 90-second rules.
      soundWatch.fired = true;
      void session.stop(NOT_HEARD);
    }
  }

  function ensureSession() {
    if (!session) {
      session = createSession({
        onChange: handle,
        // Where the player is, for recorded videos only.
        getPosition: () => (video.videoKind === 'recorded' && !video.external ? getPosition?.() ?? null : null),
        // F426: a channel playing in its own YouTube window is captured from another tab. Read when the capture
        // starts; the normal call is unchanged.
        ...(startCapture ? { capture: (opts) => {
          mediaDiag = null;
          captureElement = null;
          report = null;
          // F493: the route is chosen here, once per start, by captureRoute(). A refused or silent element capture
          // never falls back to the microphone.
          let route = captureRoute();
          // F493: the route must be the one the start screen showed when Start was pressed (its notice, its lengths);
          // if it has changed since (the stream's <video> dropped, say), nothing is captured and nothing started.
          const confirmed = confirmedRoute;
          confirmedRoute = null;
          if (confirmed && route.kind !== confirmed) route = { kind: 'none' };
          lastCapture = route.kind;
          // F492: the wording on screen (waiting for the prompt, errors, the end) follows the capture taken now.
          if (route.kind !== 'display') emit();
          if (route.kind === 'element') return captureWithDiag(opts, route.element);
          if (route.kind === 'microphone') return captureWithDiag(opts, null);
          // F493: switched off (or nothing this device can hear): no capture, so no start call and nothing held.
          if (route.kind === 'none') return Promise.reject(new CaptureError('unsupported'));
          return startCapture(video.external ? { ...opts, external: true } : opts);
        } } : {}),
      });
    }
    return session;
  }

  async function load() {
    const id = ++loadId;
    let result;
    try { result = await readFlag(); } catch { result = OFF; }
    if (id !== loadId) return;
    flag = result?.available === true ? result : { ...OFF, userId: result?.userId ?? null };
    isSupportedHere = Boolean(supported());
    try { mediaTestOn = mediaTest() === true; } catch { mediaTestOn = false; }
    try { micHere = microphoneSupported() === true; } catch { micHere = false; }
    try { platformHere = platform() || 'desktop'; } catch { platformHere = 'desktop'; }
    flagKnown = true;
    if (flag.available && !unsubscribe) unsubscribe = credits.subscribe(emit);
    emit();
  }

  // Closing the modal ends what is running but keeps the ended or error view, so a charge or a stop
  // warning is still there when Live TV is opened again.
  async function close() {
    if (check) checkCancel({ clear: true, quiet: true }); // F495
    loadId++; // a flag read still in flight is dropped
    chooseId++;
    startId++;
    clearReanalysis();
    if (unsubscribe) { unsubscribe(); unsubscribe = null; }
    if (!session) return;
    const status = sessionState.status;
    if (status === 'choosing') session.cancelChoice();
    else if (ACTIVE.has(status)) {
      try { await session.stop('modal_close'); } catch { /* the session reports its own failure */ }
    }
  }

  function setTarget(next) {
    const changed = target !== undefined && next !== target;
    target = next;
    if (changed) { startId++; clearRechecks(); resetShared(); if (check) checkCancel({ clear: true, quiet: true }); }
    if (changed && session) {
      const status = sessionState.status;
      if (status === 'choosing') session.cancelChoice();
      else if (ACTIVE.has(status)) void session.stop('channel_change');
      else if (FINISHED.has(status)) session.reset();
    }
    emit();
  }

  // The price on screen is the price charged: re-read the flag past the cache on entering the step.
  async function choose() {
    if (!flag.available) return;
    ensureSession().choose();
    Promise.resolve(credits.refresh()).catch(() => {});
    void loadShared();
    const id = ++chooseId;
    let fresh;
    try { fresh = await readFlag({ fresh: true }); } catch { return; }
    if (id !== chooseId || sessionState.status !== 'choosing') return;
    flag = fresh?.available === true ? fresh : { ...OFF, userId: fresh?.userId ?? flag.userId };
    // F493: a phone route switched off since the screen opened closes it too.
    if (!flag.available || captureRoute().kind === 'none') session.cancelChoice();
    else if (flag.sharing && !shared) void loadShared();
    else if (!flag.sharing && shared) { resetShared(); }
    emit();
  }
  function startToken() { return startId; }
  function cancel() { chooseId++; startId++; session?.cancelChoice(); }
  // expected: the per-minute price the user saw; the server refuses the start if it has moved.
  // token: from startToken(), taken before waiting on prepareStart(); a cancel, close or target change since
  // then makes the start a no-op, so no share prompt or session opens after the user left.
  async function start(params, minutes, expected, token) {
    if (!flag.available) return;
    if (token !== undefined && token !== startId) return;
    if (check?.phase === 'running') return; // F495: no session starts while the microphone check runs
    // F492: "Until I stop" is never started on the microphone route (room noise is never silent, so nothing would end
    // it but the three-hour ceiling). The picker does not offer it; this refuses it even if asked: no start, no hold.
    const now_ = captureRoute().kind;
    // F493: the route the start screen showed is the one the user agreed to; the capture is held to it.
    const route = sessionState.status === 'choosing' && shownRoute ? shownRoute : now_;
    if (minutes === null && (route === 'microphone' || now_ === 'microphone')) return;
    // F493: nothing offered here (a remote off switch, or a channel this device cannot hear): no start, no hold.
    if (route === 'none') return;
    confirmedRoute = route;
    chooseId++;
    startedFor = reanalysis?.stretchId ?? null;
    const expectedCreditsPerMinute = typeof expected === 'number' ? expected : flag.creditsPerMinute;
    // F480: null minutes is "Until I stop": no length is sent.
    const length = minutes === null ? { openEnded: true } : { minutes };
    // F496: the detected platform goes with every start, tab sharing included.
    try { await ensureSession().start({ ...params, ...length, expectedCreditsPerMinute, platform: platformHere }); } catch { /* shown through the session's state */ }
  }
  function stop() { return session ? session.stop('user') : Promise.resolve(); }
  function dismiss() { captureFailures = 0; session?.reset(); }
  // Another session of this account is still active on the server (409 already_active): end it, show
  // what it cost, and let the user choose again.
  async function endOrphan() {
    const id = sessionState.error?.sessionId;
    if (!session || !id) return;
    try {
      const done = await session.stopOrphan(id);
      Promise.resolve(credits.refresh()).catch(() => {});
      session.reset();
      session.choose();
      const used = typeof done?.minutes_used === 'number' ? done.minutes_used : null;
      const charged = typeof done?.credits_charged === 'number' ? done.credits_charged : null;
      orphanNotice = used !== null && charged !== null
        ? `The other session was ended. Used ${used} ${used === 1 ? 'minute' : 'minutes'}, charged ${creditsText(charged)}.`
        : 'The other session was ended.';
      orphanFailed = false;
    } catch {
      orphanFailed = true;
    }
    emit();
  }
  const rechecksEnabled = () => flag.available && typeof flag.recheckCredits === 'number';
  // Only a claim of the session on screen can be checked again. A claim in a part (even the user's own)
  // is the original row with the newest result, which the server would refuse to check again.
  const findClaim = (id) => sessionState.claims.find((c) => c.id === id);
  const settle = (id, patch) => { const r = rechecks.get(id); if (r) Object.assign(r, patch); };

  function recheckAsk(id) {
    const claim = findClaim(id);
    if (!rechecksEnabled() || !claim || (claim.status !== 'checked' && claim.status !== 'error')) return;
    const shown = rechecks.get(id)?.results?.[0] ?? claim; // the newest result on the card
    if (shown.status === 'error' && shown.fail_reason === 'no_sources') return; // the same check would answer the same
    const r = rechecks.get(id) || { phase: 'idle', results: [], error: null, notice: '' };
    if (r.phase === 'running' || r.locked) return;
    rechecks.set(id, { ...r, phase: 'confirming', error: null, notice: '' });
    emit();
  }
  function recheckCancel(id) {
    const r = rechecks.get(id);
    if (!r || r.phase !== 'confirming') return;
    if (r.results.length === 0 && !r.locked) rechecks.delete(id); else Object.assign(r, { phase: 'idle', error: null });
    emit();
  }
  const CANCELLED = Symbol('panel reset');
  // One retry after a rate limit, at the wait the server gave (capped). Never after a reset of the
  // panel, and never after too_many_failures.
  async function recheckCall(claimId, price, epoch) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await getClient().recheck({ claimId, expectedRecheckCredits: price });
      } catch (e) {
        if (e?.status === 429 && e.reason !== 'too_many_failures' && attempt === 0) {
          await sleep(Math.min(e.retryAfterMs ?? 5000, 30000));
          if (epoch !== recheckEpoch) throw CANCELLED;
          continue;
        }
        throw e;
      }
    }
  }
  const refreshCredits_ = () => Promise.resolve(credits.refresh()).catch(() => {});
  const chargeText = (out, price) => (typeof out.creditsCharged === 'number' && !out.chargePending
    ? `Charged ${creditsText(out.creditsCharged)}` : `${creditsText(price)} will be charged.`);
  const addNotice = (text) => { recheckNotices = [...recheckNotices, text].slice(-5); };
  // price: the amount the user saw in the confirmation; exactly that is sent for the server to check.
  async function recheckConfirm(id, shownPrice) {
    const r = rechecks.get(id);
    const claim = findClaim(id);
    if (!r || r.phase !== 'confirming' || r.locked || !rechecksEnabled() || !claim) return;
    const epoch = recheckEpoch;
    const price = typeof shownPrice === 'number' ? shownPrice : flag.recheckCredits;
    const latest = r.results[0]?.id ?? id;
    Object.assign(r, { phase: 'running', error: null, notice: '' });
    announcement = `Checking again: ${claim.claim_en}`;
    emit();
    const say = (text) => { announcement = text; };
    let out;
    try {
      out = await recheckCall(latest, price, epoch);
    } catch (e) {
      if (e === CANCELLED) return;
      const lost = recheckAnswerLost(e?.status ?? 0);
      if (lost) void refreshCredits_(); // the server finishes a started check; it may have charged
      if (epoch !== recheckEpoch) {
        if (lost) { addNotice('A re-check may have finished after you left and been charged. Check your balance.'); emit(); }
        return;
      }
      const newer = e?.reason === 'not_recheckable' ? e.claim : null;
      if (newer && newer.status === 'checked' && Object.hasOwn(VERDICTS, newer.verdict)) {
        // Already checked again (another tab, or an answer that was lost): that result is paid for.
        const results = r.results.some((x) => x.id === newer.id) ? r.results : [newer, ...r.results];
        settle(id, { phase: 'idle', results, error: null, notice: RECHECK_ALREADY });
        say(`${VERDICTS[newer.verdict].label}: ${claim.claim_en} (checked again)`);
      } else if (e?.reason === 'price_changed' && typeof e.recheckCredits === 'number' && e.recheckCredits > 0 && e.recheckCredits <= 1000) {
        flag = { ...flag, recheckCredits: e.recheckCredits };
        settle(id, { phase: 'confirming', error: recheckPriceChangedText(e.recheckCredits) });
        say(recheckPriceChangedText(e.recheckCredits));
      } else if (e?.status === 403 && (e.reason === 'off' || e.reason === 'not_allowed')) {
        // Not available any more: no price, no buttons anywhere, one message for the panel.
        flag = { ...flag, recheckCredits: null };
        rechecks.delete(id);
        addNotice(recheckErrorText(e));
        say(recheckErrorText(e));
      } else {
        const text = recheckErrorText(e);
        settle(id, { phase: 'idle', error: text, ...(e?.reason === 'too_many_failures' ? { locked: true } : {}) });
        say(text);
      }
      emit();
      return;
    }
    const c = out.claim;
    const good = c.status === 'checked' && Object.hasOwn(VERDICTS, c.verdict);
    if (good) void refreshCredits_(); // charged now, or about to be
    if (epoch !== recheckEpoch) {
      // The panel was reset while this ran. It was charged on the server, so say so.
      if (good) {
        const charge = chargeText(out, price);
        addNotice(`A re-check finished after you left: ${VERDICTS[c.verdict].label}. ${charge}${charge.endsWith('.') ? '' : '.'}`);
        emit();
      }
      return;
    }
    if (good) {
      settle(id, { phase: 'idle', results: [c, ...r.results], error: null, notice: chargeText(out, price) });
      say(`${VERDICTS[c.verdict].label}: ${claim.claim_en} (checked again)`);
    } else {
      settle(id, { phase: 'idle', error: RECHECK_FAILED });
      say(RECHECK_FAILED);
    }
    emit();
  }


  // ---- shared results: "Checked parts of this video" ----
  const validStretch = (s) => s && typeof s === 'object' && typeof s.stretch_id === 'string' && Number.isFinite(s.from_s) && Number.isFinite(s.to_s);
  const sharingNow = () => flag.available && flag.sharing && video.videoKind === 'recorded' && !video.external && Boolean(video.videoId);
  function sharedView() {
    if (!shared) return null;
    return {
      ...shared,
      ...(reanalysis ? { reanalysis: { ...reanalysis } } : {}),
      stretches: [...shared.stretches],
      unlocks: Object.fromEntries(Object.entries(shared.unlocks).map(([k, v]) => [k, { ...v }])),
      reports: Object.fromEntries(Object.entries(shared.reports).map(([k, v]) => [k, { ...v }])),
    };
  }
  function resetShared() { viewEpoch++; loadEpoch++; shared = null; clearReanalysis(); }
  function switchSharingOff(text) {
    flag = { ...flag, sharing: null };
    resetShared();
    if (text) recheckNotices = [...recheckNotices, text].slice(-5);
  }
  function setVideo(next) {
    const videoId = next?.videoId ?? null;
    const videoKind = next?.videoKind ?? null;
    const external = next?.external === true;
    if (videoId === video.videoId && videoKind === video.videoKind && external === video.external) return;
    video = { videoId, videoKind, external };
    resetShared();
    emit();
  }
  async function loadShared() {
    if (!sharingNow()) { if (shared) { resetShared(); emit(); } return; }
    const epoch = ++loadEpoch;
    const view = viewEpoch;
    const keep = shared;
    shared = {
      phase: 'loading', error: null, unlockCreditsPerMinute: flag.sharing.unlockCreditsPerMinute,
      stretches: keep?.stretches ?? [], unlocks: keep?.unlocks ?? {}, reports: keep?.reports ?? {}, covering: null,
    };
    emit();
    let res;
    try {
      res = await getClient().videoView({ videoId: video.videoId });
    } catch (e) {
      if (epoch !== loadEpoch || view !== viewEpoch) return;
      if (e?.status === 403 && (e.reason === 'off' || e.reason === 'not_allowed')) switchSharingOff();
      else shared = { ...shared, phase: 'error', error: viewErrorText(e), stretches: [] };
      emit();
      return;
    }
    if (epoch !== loadEpoch || view !== viewEpoch) return;
    const stretches = Array.isArray(res?.stretches) ? res.stretches.filter(validStretch) : [];
    const here = getPosition?.()?.positionS;
    shared = {
      ...shared, phase: 'ready', error: null, stretches,
      unlockCreditsPerMinute: typeof res?.unlock_credits_per_minute === 'number' ? res.unlock_credits_per_minute : shared.unlockCreditsPerMinute,
      covering: coveringPart(stretches, typeof here === 'number' ? here : null)?.stretch_id ?? null,
    };
    emit();
  }

  const stretchById = (id) => shared?.stretches.find((s) => s.stretch_id === id);
  function unlockAsk(id) {
    const st = stretchById(id);
    if (!st || partModel(st).readable) return;
    const u = shared.unlocks[id];
    if (u?.phase === 'running') return;
    shared.unlocks[id] = { phase: 'confirming', error: null, notice: '' };
    emit();
  }
  function unlockCancel(id) {
    const u = shared?.unlocks[id];
    if (!u || u.phase !== 'confirming') return;
    delete shared.unlocks[id];
    emit();
  }
  // shownPrice: the price in the confirmation; exactly that is sent for the server to check.
  async function unlockConfirm(id, shownPrice) {
    const st = stretchById(id);
    const u = shared?.unlocks[id];
    if (!st || !u || u.phase !== 'confirming') return;
    const view = viewEpoch;
    const price = typeof shownPrice === 'number' ? shownPrice : st.price;
    Object.assign(u, { phase: 'running', error: null, notice: '' });
    emit();
    const refresh = () => Promise.resolve(credits.refresh()).catch(() => {});
    try {
      await getClient().unlock({ stretchId: id, expectedCredits: price });
    } catch (e) {
      if ((e?.status ?? 0) === 0 || e?.status >= 500) void refresh(); // a charge may have happened
      if (view !== viewEpoch) return;
      if (e?.status === 403 && (e.reason === 'off' || e.reason === 'not_allowed')) { switchSharingOff(unlockErrorText(e)); emit(); return; }
      if (e?.reason === 'price_changed' || e?.reason === 'own' || e?.reason === 'not_found' || e?.reason === 'claim_not_found') {
        await loadShared();
        if (view !== viewEpoch || !shared) return;
        const now = stretchById(id);
        if (e.reason === 'price_changed' && now && !partModel(now).readable) {
          shared.unlocks[id] = {
            phase: 'confirming', notice: '',
            error: typeof (e.price ?? now.price) === 'number'
              ? `The price changed to ${creditsText(e.price ?? now.price)}. Review it and unlock again.` : unlockErrorText(e),
          };
        } else if (e.reason === 'own' && now && partModel(now).readable) delete shared.unlocks[id];
        else shared.unlocks[id] = { phase: 'idle', notice: '', error: unlockErrorText(e) };
        emit();
        return;
      }
      shared.unlocks[id] = { phase: 'idle', notice: '', error: unlockErrorText(e) };
      emit();
      return;
    }
    void refresh();
    if (view !== viewEpoch) return;
    await loadShared();
    if (view !== viewEpoch || !shared) return;
    shared.unlocks[id] = { phase: 'idle', error: null, notice: 'Unlocked.' };
    emit();
  }

  const reportableClaim = (claimId) => {
    for (const st of shared?.stretches ?? []) {
      if (!partModel(st).reportable) continue;
      const c = (st.claims || []).find((x) => x.id === claimId);
      if (c) return c.reported === true ? null : c;
    }
    return null;
  };
  function reportAsk(claimId) {
    if (!reportableClaim(claimId) || shared.reports[claimId]?.phase === 'running' || shared.reports[claimId]?.phase === 'done') return;
    shared.reports[claimId] = { phase: 'asking', error: null };
    emit();
  }
  function reportCancel(claimId) {
    if (shared?.reports[claimId]?.phase !== 'asking') return;
    delete shared.reports[claimId];
    emit();
  }
  async function reportSend(claimId, reason) {
    const r = shared?.reports[claimId];
    if (!r || r.phase !== 'asking') return;
    const view = viewEpoch;
    const text = String(reason ?? '').trim().slice(0, 300);
    Object.assign(r, { phase: 'running', error: null });
    emit();
    try {
      await getClient().report({ claimId, reason: text });
      r.phase = 'done';
    } catch (e) {
      if (view !== viewEpoch) return;
      if (e?.reason === 'already') r.phase = 'done';
      else if (e?.status === 403 && (e.reason === 'off' || e.reason === 'not_allowed')) { switchSharingOff(reportErrorText(e)); emit(); return; }
      else Object.assign(r, { phase: 'asking', error: reportErrorText(e) });
    }
    emit();
  }

  // ---- F363: re-analyze a block ----
  // true / false when the player reports a position (near the block start, allowing for the video playing
  // on since the seek was sent); null when there is no reading. A reading taken before the seek was sent
  // is never offered: the bridge drops it when it sends the command.
  const nearTarget = (fromS) => {
    let p = null;
    try { p = getPosition?.()?.positionS; } catch { p = null; }
    if (typeof p !== 'number' || !Number.isFinite(p)) return null;
    const played = Math.max(0, Date.now() - seekSentAt) / 1000;
    return p >= fromS - SEEK_TOLERANCE_S && p <= fromS + 2 * played + SEEK_TOLERANCE_S;
  };
  const sendSeek = (fromS) => {
    seekSentAt = Date.now();
    if (video.external) return;
    try { seek?.(fromS); } catch { /* the check below tells the user */ }
  };
  // Opens the re-analysis state for a stretch and moves the player. Starts nothing, charges nothing.
  function openReanalysis(st) {
    stopSeekTimers();
    const token = ++reanalysisToken;
    reanalysis = { stretchId: st.stretch_id, minutes: reanalyzeLength(st.minutes), fromS: st.from_s, seek: 'pending', token };
    sendSeek(st.from_s);
    const check = (final) => {
      if (!reanalysis || reanalysis.token !== token) return;
      const near = nearTarget(st.from_s);
      let next = reanalysis.seek;
      if (near === true) next = 'ok';
      else if (near === false && reanalysis.seek === 'ok') next = 'late';
      else if (final && reanalysis.seek === 'pending') next = 'late';
      if (next !== reanalysis.seek) { reanalysis.seek = next; emit(); }
    };
    seekPoll = setInterval(() => check(false), SEEK_POLL_MS);
    seekDeadline = setTimeout(() => { seekDeadline = null; check(true); }, SEEK_WAIT_MS);
    const first = nearTarget(st.from_s);
    if (first === true) { reanalysis.seek = 'ok'; clearTimeout(seekDeadline); seekDeadline = null; }
    emit();
  }
  // The user pressed "Re-analyze this block" on a part they can read. This moves the player and opens the
  // ordinary start screen with the length preselected. It starts nothing and charges nothing: the start
  // is the unchanged start() above, called by the confirm control.
  function reanalyze(id) {
    const st = stretchById(id);
    const status = sessionState.status;
    if (!st || !shared || !sharingNow() || !partModel(st).readable) return false;
    if (status !== 'choosing' && !FINISHED.has(status)) return false;
    // After an error the panel offers a new start only where it offers Try again; the rest keep their warning.
    if (status === 'error' && !errorMessage(sessionState.error, { captureFailures }).retry) return false;
    if (typeof flag.creditsPerMinute !== 'number') return false;
    clearReanalysis();
    if (status !== 'choosing') { session.reset(); void choose(); }
    openReanalysis(st);
    return true;
  }
  // Called by the confirm control just before start(): moves the video to the block start again and waits
  // (briefly) for a position read after that, so the start position is not the one from before. null when
  // the start screen was not opened by "Re-analyze this block".
  function prepareStart() {
    if (!reanalysis || sessionState.status !== 'choosing') return null;
    const { fromS } = reanalysis;
    sendSeek(fromS);
    return new Promise((resolve) => {
      const began = Date.now();
      const tick = () => {
        if (nearTarget(fromS) === true || Date.now() - began >= PREPARE_WAIT_MS) resolve();
        else setTimeout(tick, 50);
      };
      tick();
    });
  }

  const shareActions = { reload: () => { void loadShared(); }, reanalyze, unlockAsk, unlockCancel, unlockConfirm, reportAsk, reportCancel, reportSend };

  // Carried in the published view so the panel needs no extra props from the modal.
  const recheckActions = {
    ask: recheckAsk, confirm: recheckConfirm, cancel: recheckCancel,
    dismissNotices: () => { recheckNotices = []; emit(); },
  };

  function retry() { session?.reset(); void choose(); }

  // F491: the page's <video> appeared or went away; support is read again. F493: only where tab sharing is not
  // supported (on desktop Chromium it changes nothing). The page calls it after every render; it acts only when the
  // element really changed.
  function mediaChanged() {
    if (!flagKnown || isSupportedHere) return;
    const el = pageElement();
    if (el === seenElement) return;
    seenElement = el;
    stopIfElementReplaced();
    emit();
  }

  return { load, close, setTarget, mediaChanged, setVideo, choose, cancel, startToken, start, stop, dismiss, retry, endOrphan, recheckAsk, recheckCancel, recheckConfirm,
    unlockAsk, unlockCancel, unlockConfirm, reportAsk, reportCancel, reportSend, reanalyze, prepareStart,
  };
}
