import { log } from '../_shared/logging.ts';
import { ApiError, sqlError } from './apiError.ts';
import { settleWithDetail } from './stop.ts';
import type { Ctx } from './types.ts';
import { badRequest, isObject, type Obj, position } from './validate.ts';

const VIDEO_ID = /^[A-Za-z0-9_-]{1,32}$/;
const CHANNEL_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
/** F493: how the browser hears the audio (the table CHECK lists the same three). Absent: unknown, stored as NULL. */
type Capture = 'tab' | 'element' | 'microphone';
const CAPTURE_ROUTES: readonly unknown[] = ['tab', 'element', 'microphone'];
/** F496: the client platform (the table CHECK lists the same three). Absent: derived from the request headers. */
type Platform = 'ios' | 'android' | 'desktop';
const PLATFORMS: readonly unknown[] = ['ios', 'android', 'desktop'];
/** The session lengths, in minutes, that a user may buy (the same list as the SQL function and the table CHECK). */
const SESSION_MINUTES: readonly number[] = [1, 2, 5, 10, 15, 20, 30];
const BAD_MINUTES = 'minutes must be 1, 2, 5, 10, 15, 20 or 30.';

const CONFIRM_TIMEOUT_MS = 4000;
const MAX_CONFIRM_BYTES = 1_000_000;

/** True when the app's uploads list holds this video and says it is neither live nor upcoming. Never throws. */
/** The body as text, or null as soon as it passes the byte cap (the rest is never read). */
async function readCapped(res: Response): Promise<string | null> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_CONFIRM_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

async function confirmVideo(ctx: Ctx, videoId: string, channelId: string): Promise<boolean> {
  try {
    const base = (ctx.deps.livetvApiBase ?? '').replace(/\/+$/, '');
    if (!/^https?:\/\//.test(base)) return false;
    const res = await ctx.deps.fetch(`${base}/api/livetv/videos?channelId=${encodeURIComponent(channelId)}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(CONFIRM_TIMEOUT_MS),
    });
    if (res.status !== 200) {
      await res.body?.cancel();
      return false;
    }
    const raw = await readCapped(res);
    if (raw === null) return false;
    // Untrusted data: only the fields below are read. The answer must say it came from the YouTube API
    // itself ('youtube-api'); the curated fallback, a stale cache and a plain 'cache' (which can hold the
    // fallback, see liveTvApi.mjs) are refused. Both flags must be exactly false.
    const body = JSON.parse(raw) as Obj | null;
    if (!isObject(body) || body.ok !== true || body.dataOrigin !== 'youtube-api') return false;
    const list = body.recentVideos;
    if (!Array.isArray(list)) return false;
    return list.some((v) =>
      isObject(v) && (v.videoId ?? v.id) === videoId && v.isLive === false && v.isUpcoming === false
    );
  } catch {
    return false;
  }
}

/** Asks SQL whether sharing is on for this caller, so a start with sharing off costs no fetch and no quota. */
async function sharingOn(ctx: Ctx, isAdmin: boolean): Promise<boolean> {
  try {
    const { data, error } = await ctx.deps.rpc('factcheck_share_on', { p_is_admin: isAdmin === true });
    return !error && data === true;
  } catch {
    return false;
  }
}

async function confirmAndMark(ctx: Ctx, videoId: string, channelId: string, sessionId: string): Promise<boolean> {
  if (!await confirmVideo(ctx, videoId, channelId)) return false;
  try {
    const { data, error } = await ctx.deps.rpc('factcheck_mark_shareable', {
      p_user: ctx.userId,
      p_session: sessionId,
    });
    return !error && isObject(data) && data.ok === true;
  } catch {
    return false;
  }
}

/** F493: a phone, by its client hint or its User-Agent. Best effort: both headers are set by the client. */
const MOBILE_UA = /Android|iPhone|iPad|Mobile/;
function fromPhone(req: Request): boolean {
  return req.headers.get('sec-ch-ua-mobile')?.trim() === '?1' || MOBILE_UA.test(req.headers.get('user-agent') ?? '');
}

/**
 * F496: the platform the request headers name. ios when the Sec-CH-UA-Platform client hint says iOS or the User-Agent names
 * an iPhone, iPad or iPod; android when the hint says Android, the User-Agent names Android, or Sec-CH-UA-Mobile is ?1
 * with no system named (only Chromium sends client hints, and a Chromium phone is an Android one); otherwise desktop.
 * Best effort: the headers are the client's own.
 */
function headerPlatform(req: Request): Platform {
  const hint = (req.headers.get('sec-ch-ua-platform') ?? '').replace(/"/g, '').trim().toLowerCase();
  const ua = req.headers.get('user-agent') ?? '';
  if (hint === 'ios' || /iPhone|iPad|iPod/.test(ua)) return 'ios';
  if (hint === 'android' || /Android/.test(ua) || req.headers.get('sec-ch-ua-mobile')?.trim() === '?1') {
    return 'android';
  }
  return 'desktop';
}

/**
 * F496: the platform to record. A phone in the headers wins over the field (a phone cannot be a desktop); when the headers
 * say desktop the field wins (an iPad asking for the desktop site sends a Mac User-Agent); with no field, the headers.
 */
function clientPlatform(req: Request, stated: Platform | undefined): Platform {
  const fromHeaders = headerPlatform(req);
  return fromHeaders === 'desktop' && stated !== undefined ? stated : fromHeaders;
}

/** F496: records the platform on the session just started. Tried once; a failure is logged and never fails the start. */
async function setPlatform(ctx: Ctx, sessionId: string, platform: Platform): Promise<void> {
  let code: unknown = null;
  try {
    const { data, error } = await ctx.deps.rpc('factcheck_set_platform', {
      p_session_id: sessionId,
      p_user_id: ctx.userId,
      p_platform: platform,
    });
    if (!error && isObject(data) && data.ok === true && data.client_platform === platform) return;
    code = error?.code ?? null;
  } catch {
    code = 'exception';
  }
  log('factcheck.platform_failed', { session_id: sessionId, platform, code });
}

/** F493: records the route on the session just started. True only when the database confirms that exact route. */
async function setCaptureOnce(ctx: Ctx, sessionId: string, capture: Capture): Promise<boolean> {
  try {
    const { data, error } = await ctx.deps.rpc('factcheck_set_capture', {
      p_session_id: sessionId,
      p_user_id: ctx.userId,
      p_capture: capture,
    });
    return !error && isObject(data) && data.ok === true && data.capture_route === capture;
  } catch {
    return false;
  }
}

/** F493: one more try after a failure (a passing network or database error); the set is refused only when already done. */
async function setCapture(ctx: Ctx, sessionId: string, capture: Capture): Promise<boolean> {
  return await setCaptureOnce(ctx, sessionId, capture) || await setCaptureOnce(ctx, sessionId, capture);
}

/**
 * F493: a microphone session whose route could not be recorded is not left running unlabelled: it is settled through the
 * normal stop path (charged as any stop, one minute at least) so its hold is released and the user may start again. If the
 * settle fails too, the sweep (factcheck_settle_expired) settles the quiet session within minutes; the hold is never stranded.
 */
async function settleUnlabelled(ctx: Ctx, sessionId: string): Promise<Obj> {
  try {
    // F496: settled as a stop whose end detail is 'unrecorded' (the old settle if factcheck_stop is missing).
    const { data, error } = await settleWithDetail(ctx, sessionId, 'unrecorded');
    // The stop answer's fields, so the browser can show what was charged.
    if (
      !error && isObject(data) && data.ok === true && typeof data.minutes_used === 'number' &&
      typeof data.credits_charged === 'number' && (typeof data.balance === 'number' || data.balance === null)
    ) {
      return {
        settled: true,
        minutes_used: data.minutes_used,
        credits_charged: data.credits_charged,
        balance: data.balance,
      };
    }
  } catch {
    // Reported as settled: false below; the sweep settles the quiet session.
  }
  return { settled: false };
}

/** Starts a block: validates, asks the SQL function (which holds the credits), returns the session. */
export async function startAction(ctx: Ctx, body: Obj): Promise<Obj> {
  const { video_id, channel_id, video_kind, minutes, open_ended, capture, platform } = body;
  if (typeof video_id !== 'string' || !VIDEO_ID.test(video_id)) throw badRequest('video_id is not valid.');
  if (typeof channel_id !== 'string' || !CHANNEL_ID.test(channel_id)) throw badRequest('channel_id is not valid.');
  if (video_kind !== 'live' && video_kind !== 'recorded') throw badRequest('video_kind must be live or recorded.');
  // F480: either one of the lengths, or open_ended: true with minutes absent. Both, neither, or an open_ended that is
  // not a boolean is bad_minutes.
  const openEnded = open_ended === true;
  const lengthOk = openEnded
    ? minutes === undefined
    : (open_ended === undefined || open_ended === false) && typeof minutes === 'number' &&
      SESSION_MINUTES.includes(minutes);
  if (!lengthOk) throw new ApiError(400, BAD_MINUTES, { reason: 'bad_minutes' });
  const startPosition = position(body.start_position_s, 'start_position_s');
  // The price the browser showed; the SQL function refuses with price_changed if the flag now differs.
  const expected = body.expected_credits_per_minute;
  if (
    expected !== undefined && expected !== null &&
    (typeof expected !== 'number' || !Number.isFinite(expected) || expected <= 0 || expected > 5000)
  ) {
    throw badRequest('expected_credits_per_minute must be a number above 0 and at most 5000.');
  }
  // F493: absent is unknown (pages opened before the route was sent); null or any other value is a bad request.
  if (capture !== undefined && !CAPTURE_ROUTES.includes(capture)) {
    throw badRequest('capture must be tab, element or microphone.');
  }
  // F496: absent is derived from the headers; null or any other value is a bad request.
  if (platform !== undefined && !PLATFORMS.includes(platform)) {
    throw badRequest('platform must be ios, android or desktop.');
  }
  // F493: tab sharing does not exist on phones, so a tab route (or none) from a phone cannot be true. It is stored as
  // unknown and that start is never shared. A best-effort reduction: the headers are the client's own.
  const phoneTab = (capture === 'tab' || capture === undefined) && fromPhone(ctx.req);
  const route = phoneTab ? undefined : capture as Capture | undefined;

  // Asked with the caller's own token, so the answer is about this bearer. Never read from the request.
  let isAdmin: boolean;
  try {
    isAdmin = await ctx.deps.isAdmin(ctx.token);
  } catch {
    throw new ApiError(503, 'Account verification unavailable.', { reason: 'unavailable' });
  }

  const { data, error } = await ctx.deps.rpc('factcheck_start', {
    p_user: ctx.userId,
    p_video_id: video_id,
    p_channel_id: channel_id,
    p_video_kind: video_kind,
    p_start_position_s: startPosition,
    p_minutes: openEnded ? null : minutes,
    p_is_admin: isAdmin === true,
    p_expected_cpm: expected ?? null,
    // F480: sent only for an open-ended start, so a fixed start is the same call as before.
    ...(openEnded ? { p_open_ended: true } : {}),
  });
  if (error) throw sqlError(error);
  if (!isObject(data)) throw new Error('unexpected factcheck_start answer');
  if (data.ok === true) {
    const { session_id, credits_per_minute, credits_held, ends_at } = data;
    if (
      typeof session_id !== 'string' || typeof credits_per_minute !== 'number' || typeof credits_held !== 'number' ||
      typeof ends_at !== 'string'
    ) {
      throw new Error('unexpected factcheck_start answer');
    }
    const answer: Obj = { session_id, credits_per_minute, credits_held, ends_at };
    // F480: the fields the migrated function adds, passed through when present and well formed.
    if (data.open_ended !== undefined) {
      if (typeof data.open_ended !== 'boolean') throw new Error('unexpected factcheck_start answer');
      answer.open_ended = data.open_ended;
    }
    for (const k of ['minutes_bought', 'block_minutes', 'max_minutes'] as const) {
      if (data[k] === undefined) continue;
      if (!Number.isInteger(data[k])) throw new Error('unexpected factcheck_start answer');
      answer[k] = data[k];
    }
    // F496: the platform first, so a session settled below for an unrecorded route still says where it ran.
    await setPlatform(ctx, session_id, clientPlatform(ctx.req, platform as Platform | undefined));
    // F493: the route is recorded before the sharing step, so a session is never shared before its route is known.
    answer.capture_route = null;
    if (route !== undefined) {
      if (await setCapture(ctx, session_id, route)) {
        answer.capture_route = route;
      } else if (route === 'microphone') {
        const settle = await settleUnlabelled(ctx, session_id);
        log('factcheck.capture_failed', { session_id, capture: route, settled: settle.settled });
        throw new ApiError(503, 'The session could not record how it hears the audio and was stopped.', {
          reason: 'capture_unrecorded',
          session_id,
          ...settle,
        });
      } else {
        // A tab or element session left unknown loses only its label: unknown sessions are treated like them.
        log('factcheck.capture_failed', { session_id, capture: route, settled: false });
      }
    }
    // Sharing (slice 2): only a recorded video the app's own server confirms is shared; any failure leaves
    // the session private and the start unchanged. The field is present only when a confirmation was tried.
    // F493: a session heard through the microphone is never shared (factcheck_mark_shareable refuses it too).
    if (
      video_kind === 'recorded' && route !== 'microphone' && !phoneTab && ctx.deps.livetvApiBase &&
      await sharingOn(ctx, isAdmin)
    ) {
      answer.shareable = await confirmAndMark(ctx, video_id, channel_id, session_id);
    }
    return answer;
  }
  switch (data.reason) {
    case 'off':
      throw new ApiError(403, 'Fact-check is not available.', { reason: 'off' });
    case 'not_allowed':
      throw new ApiError(403, 'Fact-check is not available for this account.', { reason: 'not_allowed' });
    case 'bad_minutes':
      throw new ApiError(400, BAD_MINUTES, { reason: 'bad_minutes' });
    case 'already_active':
      throw new ApiError(409, 'A fact-check session is already running.', {
        reason: 'already_active',
        ...(typeof data.session_id === 'string' ? { session_id: data.session_id } : {}),
      });
    case 'price_changed':
      if (typeof data.credits_per_minute === 'number') {
        throw new ApiError(409, 'The price has changed.', {
          reason: 'price_changed',
          credits_per_minute: data.credits_per_minute,
        });
      }
      break;
    case 'insufficient':
      if (typeof data.needed === 'number' && typeof data.available === 'number') {
        throw new ApiError(402, 'Not enough credits.', {
          reason: 'insufficient',
          needed: data.needed,
          available: data.available,
        });
      }
  }
  throw new Error('unexpected factcheck_start answer');
}
