// F344 T6: the words and small pure helpers of the fact-check panel. Nothing here touches React,
// the network or the browser, so every sentence can be tested.
import { creditsText } from '../../lib/creditsStore.js';
import { OPEN_ENDED } from '../../lib/factcheck/session.js';

export const MINUTE_CHOICES = [1, 2, 5, 10, 15, 20, 30];

/** Measured on 2026-11-17: the transcript runs a median 13.2 s behind the speaker, rounded up. */
export const DELAY_SECONDS = 14;

/** "1 minute", "2 minutes". */
export const minutesText = (n) => `${n} ${n === 1 ? 'minute' : 'minutes'}`;

export const VERDICTS = {
  supported: { label: 'Supported', glyph: '✓' },
  contradicted: { label: 'Contradicted', glyph: '✕' },
  partly_true: { label: 'Partly true', glyph: '◐' },
  no_evidence: { label: 'No evidence found', glyph: '?' },
  opinion: { label: 'Opinion', glyph: '“' },
};

const STATUSES = {
  pending: { label: 'Checking…', glyph: '…' },
  needs_context: { label: 'Needs context, not checked', glyph: '…' },
  not_checkable: { label: 'Not checkable', glyph: '–' },
  unchecked: { label: 'Not checked', glyph: '–' },
  error: { label: 'Check failed', glyph: '!' },
};

/** Shown on a claim whose check found an answer but no source to show for it. */
export const NO_SOURCES_TEXT = 'The check found an answer but no source to show for it, so no verdict is given.';
const NO_SOURCES = { label: 'No sources found', glyph: '?' };

const KIND_TAGS = { opinion: 'Opinion', prediction: 'Prediction', question: 'Question' };

/**
 * What a claim card shows as its badge: { key, label, glyph }. Only the five verdict labels are
 * ever shown as a verdict; a checked claim with anything else is a failed check.
 */
export function claimBadge(claim) {
  if (claim?.status === 'checked') {
    const verdict = Object.hasOwn(VERDICTS, claim.verdict) ? VERDICTS[claim.verdict] : null;
    if (verdict) return { key: claim.verdict, ...verdict };
    return { key: 'error', ...STATUSES.error };
  }
  if (claim?.status === 'error' && claim.fail_reason === 'no_sources') return { key: 'no_sources', ...NO_SOURCES };
  const status = Object.hasOwn(STATUSES, claim?.status) ? claim.status : 'error';
  return { key: status, ...STATUSES[status] };
}

/** "Prediction", "Question" or "Opinion" for a claim that is not a plain claim and has no verdict of that name. */
export function kindTag(claim, badge) {
  const tag = Object.hasOwn(KIND_TAGS, claim?.kind) ? KIND_TAGS[claim.kind] : null;
  return tag && tag !== badge.label ? tag : null;
}

/** An http(s) address from a provider, normalised, or null. Anything else is shown as text only. */
export function safeSourceUrl(url) {
  if (typeof url !== 'string') return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

/** A link's text: the provider's title, else the host of its (already checked) address. */
export function sourceLabel(source) {
  const title = typeof source?.title === 'string' ? source.title.trim() : '';
  return title || new URL(source.url).hostname;
}

export function formatClock(seconds) {
  const s = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The blocks with their price; `affordable` is true when the balance is unknown (the server decides). */
export function blockOptions(creditsPerMinute, balance) {
  return MINUTE_CHOICES.map((minutes) => {
    const price = Math.round(minutes * creditsPerMinute * 10000) / 10000;
    return { minutes, price, affordable: typeof balance !== 'number' || balance >= price };
  });
}

/**
 * F480: "Until I stop", offered beside the fixed lengths. `price` is the ceiling (three hours); `blockPrice` is the one
 * block held to start, and the one the balance must cover, as for the fixed 5 minute choice. It has no `minutes`.
 */
export function openEndedOption(creditsPerMinute, balance) {
  const round = (n) => Math.round(n * 10000) / 10000;
  const blockPrice = round(OPEN_ENDED.blockMinutes * creditsPerMinute);
  return {
    openEnded: true, minutes: null, price: round(OPEN_ENDED.maxMinutes * creditsPerMinute), blockPrice,
    affordable: typeof balance !== 'number' || balance >= blockPrice,
  };
}
// F481: the server refused extract or check calls for budget; the session pauses them and goes on, so this is brief.
export const BUDGET_PAUSED_TEXT = 'Checking is briefly paused: this session reached its limit for now. It resumes within a minute.';
export const BUDGET_ENDED_TEXT = 'Checking was paused: this session reached its limit for now, so some claims may not have been checked.';
export const OPEN_ENDED_LABEL = 'Until I stop';
/** The two lines under "Until I stop" once it is chosen: the ceiling and how much is held at a time. */
export const OPEN_ENDED_LINES = (ceilingPrice) => [
  `Up to ${OPEN_ENDED.maxMinutes / 60} hours · at most ${creditsText(ceilingPrice)}`,
  `${OPEN_ENDED.blockMinutes} minutes held at a time`,
];
/** Shown while an open-ended check runs and the server could not extend it for want of credits. */
export const lowCreditsNoticeText = (secondsLeft) => `Credits are running low. This check ends in ${formatClock(secondsLeft)}.`;
export const THREE_HOUR_NOTICE = 'This check ends at 3 hours.';

const DEFAULT_MINUTES = 5;

/**
 * The block selected before the user chooses: 5 minutes when affordable, else the longest affordable
 * one below 5, else the first affordable one; null when nothing is affordable (Start is then disabled).
 */
export function defaultBlock(options) {
  const ok = options.filter((o) => o.affordable && !o.openEnded); // F480: never the open-ended choice
  return ok.find((o) => o.minutes === DEFAULT_MINUTES)
    || ok.filter((o) => o.minutes < DEFAULT_MINUTES).pop()
    || ok[0]
    || null;
}

/**
 * F363: the length a re-analysis of a stretch starts with: the shortest offered length that covers the
 * stretch's minutes, or the longest offered one when the stretch is longer. null (no preselection) when
 * the minutes are not a positive number or nothing is offered.
 */
export function reanalyzeLength(minutes, choices = MINUTE_CHOICES) {
  if (typeof minutes !== 'number' || Number.isNaN(minutes) || minutes <= 0 || !Array.isArray(choices) || choices.length === 0) return null;
  const sorted = [...choices].sort((a, b) => a - b);
  return sorted.find((c) => c >= minutes) ?? sorted[sorted.length - 1];
}

/** B7: shown under the length "Check to the end" preselects on a recorded video. */
export const COVERS_REST_TEXT = 'Covers the rest of this video';

/**
 * B7: the shortest offered length that covers the seconds left in a recorded video (the re-analysis rule,
 * reanalyzeLength), or null when the figure is unknown or unusable, or more than the longest offered length is left.
 */
export function coverLength(remainingSeconds, choices = MINUTE_CHOICES) {
  if (typeof remainingSeconds !== 'number' || !Number.isFinite(remainingSeconds) || remainingSeconds <= 0) return null;
  const minutes = Math.ceil(remainingSeconds / 60);
  return minutes > Math.max(...choices) ? null : reanalyzeLength(minutes, choices);
}

export const REANALYZE_LABEL = 'Re-analyze this block';
/** Shown at the top of the start screen when it was opened from "Re-analyze this block". */
// F493: `phone` (a device without tab sharing, where nothing is shared) words the start without sharing.
export const reanalyzeIntroText = (position, { phone = false } = {}) => `Re-analyzing the block that starts at ${position}. The check starts where the video is when ${phone ? 'listening' : 'audio sharing'} begins, and the video is moved to ${position} again when you press Start. Choose how much to check.`;
/** While the player is being moved (Start waits, at most 3 seconds). */
export const seekPendingText = (position) => `Moving the video to ${position}…`;
/** The video did not move to the block's start in time (3 seconds). Start stays available. */
export const seekLateText = (position) => `The video could not be moved. Move it to ${position} yourself, then press Start.`;
/** The mark on a stretch that a newer analysis overlaps. */
export const earlierAnalysisText = (date) => (date ? `Earlier analysis, checked on ${date}` : 'Earlier analysis');

const END_REASONS = {
  time: 'Time is up.',
  user: 'You stopped the session.',
  browser: 'Sharing ended in the browser.',
  silent: 'No speech for 90 seconds, so the session ended.',
  channel_change: 'The channel or video changed.',
  modal_close: 'You left Live TV.',
  off: 'Fact-check was switched off. You were charged only for the time used.',
  server: 'The server ended the session.',
};

// A 409 that ended the session: what the server said (see touch.ts: settled, ended).
const SERVER_END_DETAILS = {
  settled: 'This session was ended elsewhere: from another tab or window, or after a long pause.',
  ended: 'This session had already ended on the server.',
};

export function endReasonText(reason, detail = null) {
  if (reason === 'server' && typeof detail === 'string' && Object.hasOwn(SERVER_END_DETAILS, detail)) return SERVER_END_DETAILS[detail];
  return Object.hasOwn(END_REASONS, reason) ? END_REASONS[reason] : 'The session ended.';
}

/**
 * The silence notice: how long without speech raises it, and how long ends the session (both come from the
 * caller: SILENT_NOTICE_MS in panelStatus.js and LIMITS.silentMs in lib/factcheck/session.js).
 */
export function silenceNoticeText(noticeMs, endMs, { microphone = false } = {}) {
  // F496: on the microphone route the closing question is replaced by what to check.
  return `No speech heard for ${Math.round(noticeMs / 1000)} seconds. The session ends by itself if this goes on for ${Math.round(endMs / 1000)} seconds, and the time is still charged. ${microphone ? MIC_GUIDANCE_TEXT : 'Is the video muted or paused?'}`;
}

// F496: what to check when the microphone hears nothing useful (the no-speech warning and the 30-second stop).
export const MIC_GUIDANCE_TEXT = 'Turn the volume up, disconnect headphones or Bluetooth, and check the video is not muted inside the player. The channel can also be playing on another screen near this device.';
// F496: one more line of the microphone notice, on iPhone and iPad only.
export const IOS_UNMUTE_TEXT = 'On iPhone, unmute the video inside the player first.';
// F496: the running notice on the microphone and stream routes before anything audible has been captured (the
// 30-second stop applies then, so the 90-second wording would be untrue).
export const NO_SOUND_YET_TEXT = 'No sound heard yet. The session stops by itself after 30 seconds without sound, and one minute is charged.';
// F496: a session on the microphone or stream route whose pieces were all silent for 30 seconds while the video played.
export const NOT_HEARD_TEXT = 'Fact-check stopped because this device could not hear the video.';
/** F496: the 30-second stop: what happened, the minutes charged as the stop answer gives them (none if it gave none),
 * and on the microphone route the guidance. */
export function notHeardText(final, { microphone = false } = {}) {
  const used = final?.minutes_used;
  const charged = Number.isInteger(used) && used >= 1 ? ` You were charged for ${used === 1 ? 'one minute' : `${used} minutes`}.` : '';
  return `${NOT_HEARD_TEXT}${charged}${microphone ? ` ${MIC_GUIDANCE_TEXT}` : ''}`;
}

export function priceChangedText(creditsPerMinute) {
  return typeof creditsPerMinute === 'number'
    ? `The price changed to ${creditsText(creditsPerMinute)} a minute. Review and start again.`
    : 'The price changed. Review and start again.';
}

// F492: the microphone route. None of these mention tab sharing: on this route the browser asks for the microphone,
// not for a tab. F493: public on devices without tab sharing; the start screen's notice is shown before the
// browser's own prompt.
export const MIC_STEPS_TEXT = 'Fact-check will listen through this device’s microphone. It also picks up other sound near the device, including people talking. The sound is sent for transcription and is not stored. Turn the volume up, do not use headphones and keep the screen on.';
export const MIC_WAITING_TEXT = 'Waiting for your browser’s microphone prompt. Allow the microphone to start.';
export const MIC_SILENT_TEXT = 'No sound is reaching the microphone. Turn the volume up and check headphones are not connected.';
export const MIC_ENDED_TEXT = 'The microphone stopped or was interrupted for more than 5 seconds (permission withdrawn, another app or a call took it, or the page was put away), so fact-check stopped.';
export const MIC_FIXED_TEXT = 'Listening through the microphone is offered for a fixed length only.';
export const NO_SPEECH_TEXT = 'Fact-check stopped because no speech was heard for 90 seconds.';
// F493: a session heard through the microphone is labelled wherever it is shown, and is never shared publicly.
export const MIC_LABEL_TEXT = 'Heard through the microphone. The transcript may contain errors or pick up other voices.';
export const MIC_NOT_SHAREABLE_TEXT = 'Sessions heard through the microphone cannot be shared publicly.';
// F493: on a device without tab sharing. The own-window channel (F426) is not playing on this page, so neither the
// stream nor the microphone can be relied on to hear it.
export const NEEDS_COMPUTER_EXTERNAL_TEXT = 'Fact-check for this channel needs a computer: it plays in its own YouTube window, and on this device fact-check can only listen to a video playing on this page.';
export const NEEDS_COMPUTER_CARD_TEXT = 'Fact-check for this channel needs a computer. On this device fact-check can only listen to a video playing on this page.';
export const NOT_OFFERED_HERE_TEXT = 'Fact-check is not available on this device at the moment';
export const NOT_AVAILABLE_HERE_TEXT = 'Fact-check is not available on this device at the moment. Nothing was charged.';
export const STREAM_WAITING_TEXT = 'Starting to read the stream’s audio…';
export const NO_SOUND_TEXT = 'Fact-check stopped because no sound could be read on this device.';
export const CAPTURE_UNRECORDED_TEXT = 'Fact-check could not start on this device. One minute may have been charged; check your credits.';
export const AUDIO_ENDED_TEXT = 'The audio stopped, so fact-check stopped.';
export const STREAM_ENDED_TEXT = 'The stream’s audio stopped, so fact-check stopped.';
/** F492: the microphone track settings the browser applied, compactly: `echo off · noise off · gain off · mic 48000 Hz`. */
export function micSettingsText(settings) {
  const word = (v) => (v === true ? 'on' : v === false ? 'off' : '?');
  const rate = typeof settings.sampleRate === 'number' ? ` · mic ${settings.sampleRate} Hz` : '';
  return `echo ${word(settings.echoCancellation)} · noise ${word(settings.noiseSuppression)} · gain ${word(settings.autoGainControl)}${rate}`;
}

// F495: the hidden microphone check (only with ?fcmedia=1, only on the microphone route). Free: no session, no server.
export const MIC_CHECK_BUTTON_TEXT = 'Test this device’s microphone (free)';
export const MIC_CHECK_OTHER_BUTTON_TEXT = 'Test with sound from another device';
export const MIC_CHECK_INTRO_TEXT = 'Keep the video playing with the volume up and no headphones. The test takes about a minute, starts no fact-check session and sends nothing.';
export const MIC_CHECK_OTHER_INTRO_TEXT = 'Play the channel on a TV or computer next to this phone. This video is muted for 5 seconds while the microphone listens.';
export const MIC_CHECK_REFUSED_TEXT = 'The microphone was not allowed, so the test could not run.';
export const MIC_CHECK_CANCELLED_TEXT = 'The microphone test was cancelled.';
export const MIC_CHECK_NO_UNMUTE_TEXT = 'The player could not be unmuted from the page; unmute the video yourself and run the test again.';
export const MIC_CHECK_COPIED_TEXT = 'Results copied. Paste them into a message.';
export const MIC_CHECK_COPY_FAILED_TEXT = 'Copying failed. Select the results below and copy them.';
/** F495: the progress line while the test runs. */
export const micCheckProgressText = (step, total, label) => `Trial ${step} of ${total}… ${label}`;

/** F492: { text, retry } for a capture error on the microphone route. */
export function microphoneErrorMessage(e, captureFailures = 0) {
  const free = 'Nothing was charged.';
  switch (e?.reason) {
    case 'handler': return { text: 'Processing the microphone’s sound failed, so the session ended. You were charged only for the time used.', retry: true };
    case 'denied': return { text: `The microphone was not allowed. ${free} Fact-check listens through this device’s microphone: allow it when the browser asks, or in this site’s settings.`, retry: true };
    case 'blocked': return { text: `This page is not allowed to use the microphone. ${free}`, retry: false };
    case 'no_microphone': return { text: `No microphone was found on this device. ${free}`, retry: true };
    case 'mic_busy': return { text: `The microphone is in use by another app or a call. ${free} Close it and try again.`, retry: true };
    case 'unsupported': return { text: `This browser cannot use the microphone on this page. ${free}`, retry: false };
    default:
      if (captureFailures >= 2) return { text: `Listening through the microphone failed twice in a row, so trying again is unlikely to help. ${free}`, retry: false };
      return { text: `Fact-check could not use the microphone. ${free}`, retry: true };
  }
}

/** The confirm button: when the player is muted it is unmuted first, then the session is started. */
export function confirmStart({ isMuted, onUnmute, onConfirm }, minutes, creditsPerMinute) {
  if (isMuted) onUnmute();
  onConfirm(minutes, creditsPerMinute);
}

const SHARE_STEPS = 'Use Chrome on a computer. When the browser asks, choose this tab and allow tab audio.';
const SHARE_STEPS_EXTERNAL = 'Use Chrome on a computer. When the browser asks, choose the YouTube window’s tab and tick “Also share tab audio”.';

/**
 * { text, retry } for a session error. `retry` means choosing a block again can help.
 * captureFailures: how many capture failures in a row (the panel counts them).
 * A capture error before the session starts never charges: the server session is started only
 * after the browser has granted the audio (session.js begin()).
 */
export function errorMessage(error, { captureFailures = 0, external = false } = {}) {
  const e = error || {};
  const status = e.status ?? 0;
  if (e.reason === 'price_changed') return { text: priceChangedText(e.creditsPerMinute), retry: true };
  if (e.source === 'start' && status === 0) {
    return {
      text: 'The server did not answer. If the session started, one minute may be charged. Wait a few minutes before trying again.',
      retry: false,
    };
  }
  if (e.source === 'stop') {
    return { text: 'The server could not confirm the end of the session. Check your balance before starting another.', retry: false };
  }
  if (e.source === 'capture') {
    // The audio stopped being processed after the session had started: that session is charged for its time.
    if (e.reason === 'handler') {
      return { text: 'Processing the tab’s audio failed, so the session ended. You were charged only for the time used.', retry: true };
    }
    const free = 'Nothing was charged.';
    if (e.reason === 'denied') {
      return { text: external
        ? `Sharing was declined. ${free} Fact-check needs the YouTube window’s audio: when Chrome asks, choose that window’s tab and tick “Also share tab audio”.`
        : `Sharing was declined. ${free} Fact-check needs this tab’s audio: when Chrome asks, choose “This tab” and allow tab audio.`, retry: true };
    }
    if (e.reason === 'unsupported') return { text: `This browser cannot share tab audio. Use Chrome on a computer. ${free}`, retry: false };
    if (e.reason === 'no_audio') {
      return { text: external
        ? `No audio was shared. ${free} In Chrome’s prompt choose the YouTube window’s tab and tick “Also share tab audio”.`
        : `No audio was shared. ${free} In Chrome’s prompt choose “This tab” and turn tab audio on.`, retry: true };
    }
    const twice = captureFailures >= 2;
    const lead = e.reason === 'blocked'
      ? 'Your browser did not allow tab sharing.'
      : 'Capturing the tab’s audio failed.';
    if (twice) {
      return { text: `${lead} It has failed twice in a row, so trying again is unlikely to help. ${free} ${external ? SHARE_STEPS_EXTERNAL : SHARE_STEPS}`, retry: false };
    }
    return { text: `${lead} ${free} ${external ? SHARE_STEPS_EXTERNAL : SHARE_STEPS}`, retry: true };
  }
  if (e.reason === 'insufficient' || status === 402) {
    const needs = typeof e.needed === 'number' ? `this block needs ${creditsText(e.needed)}` : '';
    const has = typeof e.available === 'number' ? `you have ${creditsText(e.available)}` : '';
    const detail = [needs, has].filter(Boolean).join(' and ');
    return { text: detail ? `Not enough credits: ${detail}.` : 'Not enough credits.', retry: true };
  }
  // F493: the server could not record a microphone session's route and settled the session it had started (at least
  // one minute charged). Its own text is never shown; no immediate Try again (the start screen is there after Close).
  if (e.reason === 'capture_unrecorded') {
    // F493: settled with a known amount says what was charged; otherwise a charge may exist.
    if (e.settled === true && Number.isFinite(e.creditsCharged)) {
      const amount = creditsText(e.creditsCharged);
      return { text: `Fact-check could not start on this device. ${amount} ${amount.endsWith(' credit') ? 'was' : 'were'} charged for the minute it ran.`, retry: false };
    }
    return { text: CAPTURE_UNRECORDED_TEXT, retry: false };
  }
  if (e.reason === 'already_active' || status === 409) {
    return { text: 'A fact-check session is already running on your account (perhaps in another tab).', retry: !e.sessionId };
  }
  if (status === 401) return { text: 'Your sign-in has expired. Sign in again.', retry: false };
  if (status === 403) return { text: 'Fact-check is not available for this account.', retry: false };
  if (status === 0) return { text: 'The network connection failed.', retry: true };
  return { text: 'The fact-check service had a problem.', retry: true };
}

const EMBED_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);

/** The YouTube id in an embed address, or null (another host, no id, or a placeholder such as "undefined"). */
export function embedVideoId(embedUrl) {
  let url;
  try { url = new URL(embedUrl); } catch { return null; }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !EMBED_HOSTS.has(url.hostname)) return null;
  const m = url.pathname.match(/^\/embed\/([A-Za-z0-9_-]{1,32})\/?$/);
  return m && m[1] !== 'undefined' && m[1] !== 'live_stream' ? m[1] : null;
}

/** What is playing, as one string; null when nothing can be captured. A change of it ends a session. */
export function playingTarget(channelId, playbackMode, videoId) {
  return channelId && videoId ? `${channelId}|${playbackMode}|${videoId}` : null;
}

/** F426: the card of a channel that plays only on YouTube, once its video was opened in a window of its own. */
export const externalWindowText = (name) => `${name || 'The channel'} is playing in its own window. Start the fact-check and, in the browser's prompt, choose that YouTube tab with 'Also share tab audio' on.`;
/** F426: the panel may move the video only for a recorded YouTube video playing in the page (not live, not an official stream, not the YouTube window). */
export const canSeekVideo = ({ live, hls, external, videoId }) => !live && !hls && !external && Boolean(videoId);
export const WINDOW_BLOCKED_TEXT = 'Your browser blocked the window';

export const RECHECK_FAILED = 'The new check failed. Nothing was charged.';
export const RECHECK_LOST = 'The answer did not arrive. The check may have finished and been charged. Press Check again to see it.';
export const RECHECK_ALREADY = 'This verdict was already checked again. Showing that result.';
export const RECHECK_LOCKED = 'Checking again is unavailable for now after repeated failures.';

/** The answer may never have reached us although the server finished (and charged) the check. */
export const recheckAnswerLost = (status) => status === 0 || (status >= 500 && status !== 502 && status !== 503);

/** Plain words for a re-check that did not produce a result (the price_changed case is handled by the caller). */
export function recheckErrorText(error) {
  const e = error || {};
  const status = e.status ?? 0;
  if (e.reason === 'insufficient' || status === 402) {
    const needs = typeof e.needed === 'number' ? `this needs ${creditsText(e.needed)}` : '';
    const has = typeof e.available === 'number' ? `you have ${creditsText(e.available)}` : '';
    const detail = [needs, has].filter(Boolean).join(' and ');
    return detail ? `Not enough credits: ${detail}.` : 'Not enough credits.';
  }
  if (e.reason === 'not_recheckable') return 'This verdict cannot be checked again.';
  if (e.reason === 'claim_not_found') return 'This claim could no longer be found, so it cannot be checked again.';
  if (e.reason === 'off') return 'Checking again is switched off.';
  if (e.reason === 'not_allowed' || status === 403) return 'Checking again is not available for this account.';
  if (e.reason === 'too_many_failures') return RECHECK_LOCKED;
  if (e.reason === 'in_progress') return 'This claim is already being checked again.';
  if (e.reason === 'rate_limited' || status === 429) return 'Too many checks just now. Wait a minute and try again.';
  if (status === 401) return 'Your sign-in has expired. Sign in again.';
  if (recheckAnswerLost(status)) return RECHECK_LOST;
  return RECHECK_FAILED;
}

export function recheckPriceChangedText(price) {
  return `The price changed to ${creditsText(price)}. Check again to confirm.`;
}

// F360: "Past sessions" on the Live TV page. Server error text is never shown: every failure is one of these.
export const PAST_TEXT = {
  heading: 'Past sessions',
  intro: 'Your finished fact-check sessions. Newer sessions also keep their transcript; older ones keep their verdicts only.',
  loading: 'Loading past sessions…',
  empty: 'No past sessions yet.',
  loadError: 'Could not load your past sessions.',
  tryAgain: 'Try again',
  showMore: 'Show more',
  showingMore: 'Loading…',
  moreError: 'Could not load more sessions.',
  detailLoading: 'Loading verdicts…',
  detailError: 'Could not load the verdicts for this session.',
  endedUnchecked: 'The session ended before this claim was checked.',
  detailEmpty: 'No verdicts were saved for this session.',
  capped: (n) => `Showing the first ${n} results of this session.`,
  live: 'Live',
  recorded: 'Recorded',
  recordedKept: 'Results on recorded videos are kept.',
  delete: 'Delete',
  deleteAsk: 'Delete this session and its verdicts? This cannot be undone.',
  deleteNoRefund: 'Credits already charged are not refunded.',
  deleteConfirm: 'Delete',
  deleteKeep: 'Keep',
  deleting: 'Deleting…',
  deleteError: 'Could not delete this session. Nothing was changed.',
  deleted: 'Session deleted.',
  unknownChannel: 'Unknown channel',
};
