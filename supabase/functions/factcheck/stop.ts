import { log } from '../_shared/logging.ts';
import { sessionNotFound, sqlError } from './apiError.ts';
import type { Ctx, RpcResult } from './types.ts';
import { isObject, type Obj, uuid } from './validate.ts';

const END_REASONS = new Set([
  'user_stop',
  'modal_close',
  'channel_change',
  'sharing_stopped',
  'time_up',
  'silence',
  'server',
  'error',
  'other',
]);

/** Why the browser ended the session. Logged only; an unknown or malformed value is ignored, never a 400. */
const endReason = (v: unknown): string | null => (typeof v === 'string' && END_REASONS.has(v) ? v : null);

/**
 * F496: why the session ended, as the browser states it; stored on the session when it is settled (factcheck_stop). An
 * unknown or malformed value is ignored (the old settle, end detail unknown), never a 400: an end must always succeed.
 * 'sweep' and 'unrecorded' are the server's own and are never taken from a request.
 */
const END_DETAILS = new Set([
  'user',
  'time_up',
  'no_speech',
  'no_sound',
  'silence',
  'interrupted',
  'stream_reloaded',
  'credits',
  'page_closed',
  'error',
]);
const endDetail = (v: unknown): string | null => (typeof v === 'string' && END_DETAILS.has(v) ? v : null);

/**
 * F496: the codes the Supabase client returns when factcheck_stop is not there: PostgREST's PGRST202 (not in its schema
 * cache) and Postgres's 42883 (PostgREST knew it, the database no longer has it). Matched on the code only.
 */
const MISSING_FUNCTION = new Set(['PGRST202', '42883']);

/**
 * F496: settles a session with an end detail through factcheck_stop, or (detail null) through the old factcheck_settle.
 * A stop never depends on release order: if factcheck_stop is missing (the Edge function deployed before the migration,
 * or after a rollback), it is logged once and the old factcheck_settle settles the session in the same request, its end
 * detail unknown. Any other error is returned as it is.
 */
export async function settleWithDetail(ctx: Ctx, sessionId: string, detail: string | null): Promise<RpcResult> {
  const settle = () => ctx.deps.rpc('factcheck_settle', { p_user: ctx.userId, p_session: sessionId });
  if (detail === null) return await settle();
  const res = await ctx.deps.rpc('factcheck_stop', { p_user: ctx.userId, p_session: sessionId, p_end_detail: detail });
  if (res.error && MISSING_FUNCTION.has(res.error.code ?? '')) {
    log('factcheck.stop_fallback', { session_id: sessionId, end_detail: detail, code: res.error.code });
    return await settle();
  }
  return res;
}

/** Settles the session (idempotent in SQL: a repeat returns the same figures). */
export async function stopAction(ctx: Ctx, body: Obj): Promise<Obj> {
  const sessionId = uuid(body.session_id, 'session_id');
  const detail = endDetail(body.end_detail);
  // F496: without a known end detail the call is exactly the old one.
  const { data, error } = await settleWithDetail(ctx, sessionId, detail);
  if (error) throw sqlError(error);
  if (isObject(data)) {
    if (
      data.ok === true && typeof data.minutes_used === 'number' && typeof data.credits_charged === 'number' &&
      (typeof data.balance === 'number' || data.balance === null)
    ) {
      log('factcheck.stop', {
        session_id: sessionId,
        end_reason: endReason(body.end_reason),
        end_detail: detail,
        minutes_used: data.minutes_used,
      });
      return { minutes_used: data.minutes_used, credits_charged: data.credits_charged, balance: data.balance };
    }
    if (data.ok === false && data.reason === 'not_found') throw sessionNotFound();
  }
  throw new Error('unexpected factcheck_settle answer');
}
