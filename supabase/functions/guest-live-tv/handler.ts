import { timingSafeEqual } from 'node:crypto';
import { HttpError, json } from '../_shared/http.ts';
import { ApiError } from '../factcheck/apiError.ts';
import { readCapped } from '../factcheck/body.ts';
import { checkAction } from '../factcheck/check.ts';
import { extractAction } from '../factcheck/extract.ts';
import type { Purpose } from '../factcheck/modelCall.ts';
import { transcribeAction } from '../factcheck/transcribe.ts';
import type { ClaimStore, Ctx, FactcheckDeps, LineRow } from '../factcheck/types.ts';
import { badRequest, isObject, uuid } from '../factcheck/validate.ts';
import { MAX_WAV_BYTES } from '../factcheck/wav.ts';

interface Trial {
  status: string;
  id?: string;
  started_at?: string;
  remaining_ms?: number;
}

export interface GuestDeps extends Pick<FactcheckDeps, 'apiKey' | 'fetch' | 'logModelCall' | 'now' | 'waitUntil'> {
  edgeKey: string;
  store: ClaimStore;
  access(browser: string, operation: 'view' | 'stop' | Purpose, session?: string): Promise<Trial>;
  saveLine(line: LineRow & { session_id: string; user_id: string }): Promise<void>;
}

const HEADERS = { 'Cache-Control': 'no-store' };
const encoder = new TextEncoder();

function trustedProxy(key: string, presented: string | null): boolean {
  const secret = encoder.encode(key);
  if (secret.length < 32 || !presented) return false;
  const candidate = encoder.encode(presented);
  return secret.length === candidate.length && timingSafeEqual(secret, candidate);
}

function refusal(status: string): Response {
  const code = status === 'not_found' ? 404 : status === 'disabled' ? 403 : status === 'budget_exhausted' ? 429 : 409;
  return json({ status }, code, HEADERS);
}

function audioSeq(seq: unknown): number {
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0 || seq > 300_000) {
    throw badRequest('An audio sequence is required.');
  }
  return seq;
}

function makeContext(req: Request, deps: GuestDeps, browser: string, session: string, trial: Trial): Ctx {
  const now = deps.now ?? Date.now;
  return {
    req,
    userId: browser,
    token: '',
    now,
    deps: {
      ...deps,
      active: () => Promise.resolve(false),
      isAdmin: () => Promise.resolve(false),
      beforeProvider: async (purpose, sessionId) => {
        if (sessionId !== session || purpose === 'claim_recheck') throw badRequest('Invalid guest work.');
        const answer = await deps.access(browser, purpose, session);
        if (answer.status !== 'active') throw new ApiError(409, 'Guest work unavailable.', { reason: answer.status });
        return answer.remaining_ms ?? 0;
      },
      rpc: async (name, args) => {
        if (args.p_session !== session || args.p_user !== browser) return { data: null, error: { code: '22023' } };
        if (name === 'factcheck_touch') {
          return { data: { ok: true, seconds_left: Math.floor((trial.remaining_ms ?? 0) / 1000) }, error: null };
        }
        if (name === 'factcheck_line_store' && typeof args.p_text === 'string') {
          await deps.saveLine({
            seq: audioSeq(args.p_seq),
            text: args.p_text,
            overlap_ms: 0,
            session_id: session,
            user_id: browser,
          });
          return { data: { ok: true }, error: null };
        }
        return { data: null, error: { code: '22023' } };
      },
    },
  };
}

export async function handleGuestLiveTv(req: Request, deps: GuestDeps): Promise<Response> {
  if (!trustedProxy(deps.edgeKey, req.headers.get('x-f556-edge-key'))) {
    return json({ status: 'unauthorized' }, 401, HEADERS);
  }
  if (req.method === 'HEAD') return new Response(null, { status: deps.apiKey ? 204 : 503, headers: HEADERS });
  if (req.method !== 'GET' && req.method !== 'POST') return json({ status: 'method_not_allowed' }, 405, HEADERS);
  try {
    const browser = uuid(req.headers.get('x-f556-browser'), 'browser');
    const trial = await deps.access(browser, 'view');
    if (!trial.id) return refusal(trial.status);
    const session = trial.id;

    if (req.method === 'GET') {
      const [claims, lines] = await Promise.all([
        deps.store.claims(browser, session, 100),
        deps.store.lines(browser, session, null, 120),
      ]);
      return json(
        {
          claims: claims.reverse().map(({ user_id: _user, session_id: _session, ...claim }) => claim),
          lines: lines.reverse(),
        },
        200,
        HEADERS,
      );
    }

    const type = req.headers.get('content-type')?.split(';')[0].trim();
    if (type === 'application/json') {
      let body: unknown;
      const bytes = await readCapped(req, 4096);
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        throw badRequest('Invalid JSON.');
      }
      if (!isObject(body)) throw badRequest('Invalid action.');
      if (body.action === 'stop') {
        const ended = await deps.access(browser, 'stop', session);
        return json({ status: ended.status }, 200, HEADERS);
      }
      if (trial.status !== 'active') return refusal(trial.status);
      const ctx = makeContext(req, deps, browser, session, trial);
      if (body.action === 'check') {
        return json(await checkAction(ctx, { session_id: session, claim_id: body.claim_id }), 200, HEADERS);
      }
      if (body.action !== 'extract') throw badRequest('Invalid action.');
      const seq = audioSeq(body.seq);
      const [line] = await deps.store.lines(browser, session, seq + 1, 1);
      if (!line || line.seq !== seq) return json({ claims: [] }, 200, HEADERS);
      const extracted = await extractAction(ctx, {
        session_id: session,
        turn: {
          text: line.text,
          spoken_at: new Date(Date.parse(trial.started_at ?? '') + seq).toISOString(),
          seq_from: seq,
        },
        recent: [],
        ledger: { entries: [] },
        seed: { channel: 'Sansad TV 1 · Lok Sabha' },
      }, 300_000);
      return json({ claims: extracted.claims }, 200, HEADERS);
    }

    if (type !== 'audio/wav') throw badRequest('Send WAV audio or JSON.');
    if (trial.status !== 'active') return refusal(trial.status);
    const value = req.headers.get('x-f556-seq');
    if (!value || !/^\d{1,6}$/.test(value)) throw badRequest('An audio sequence is required.');
    const seq = audioSeq(Number(value));
    const form = new FormData();
    form.set('session_id', session);
    form.set('seq', String(seq));
    form.set('start_ms', String(seq));
    form.set('file', new Blob([await readCapped(req, MAX_WAV_BYTES) as BlobPart], { type: 'audio/wav' }), 'guest.wav');
    const result = await transcribeAction(makeContext(req, deps, browser, session, trial), form);
    return json(result, 200, HEADERS);
  } catch (error) {
    if (error instanceof ApiError) {
      const reason = String(error.body.reason || '');
      if (['expired', 'disabled', 'ended', 'budget_exhausted', 'not_found'].includes(reason)) return refusal(reason);
      return json({ status: 'failed', reason, error: error.message }, error.status, HEADERS);
    }
    if (error instanceof HttpError) return json({ status: 'failed', error: error.message }, error.status, HEADERS);
    return json({ status: 'unavailable' }, 503, HEADERS);
  }
}
