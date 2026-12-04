import { speechAround } from './context.ts';
import { ApiError, sessionNotFound } from './apiError.ts';
import { log } from '../_shared/logging.ts';
import { clip } from './claimText.ts';
import { chatCompletion, ProviderError } from './modelCall.ts';
import { CHECK_MODEL } from './models.ts';
import { CHECK_SYSTEM, checkUser } from './prompts.ts';
import { touch } from './touch.ts';
import type { CheckResult, ClaimRow, Ctx, FailReason, SessionRow, Source, Verdict } from './types.ts';
import { isObject, type Obj, uuid } from './validate.ts';

/** A check that started longer ago than this is presumed dead, and another request may take over. */
export const CHECK_LEASE_MS = 90_000;
const MAX_SOURCES = 8;
const MAX_URL = 2000;
const IN_PROGRESS_RETRY_S = 3;
const IST_OFFSET_MS = 5.5 * 3_600_000;
/** At most this many model calls for one check: the first and up to two more when a reply cannot be read. */
const MAX_ATTEMPTS = 3;
/** A further call starts only if less than this has passed since the first began (a call can take 25 s). */
const REASK_WINDOW_MS = 15_000;

const VERDICTS = new Map<string, Verdict>([
  ['Supported', 'supported'],
  ['Contradicted', 'contradicted'],
  ['Partly true', 'partly_true'],
  ['No evidence found', 'no_evidence'],
  ['Opinion', 'opinion'],
]);

const norm = (label: string) => label.replace(/[*_`"'.]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const BY_NORMALISED = new Map([...VERDICTS].map(([label, v]) => [norm(label), v]));

/**
 * The one label reader, shared by replyFailure and parseVerdict. Every "LABEL:" line counts, as before. Only
 * when the reply has none, its first non-empty line may be a bare label: one of the five labels alone, or
 * followed by a colon and anything (the word "LABEL:" is sometimes dropped). Prose that merely starts with a
 * label word, and a dash after the label, are not labels. `rest` is the text after a bare label.
 */
const readLabels = (reply: string): { labels: (Verdict | undefined)[]; rest?: string } => {
  const labels = [...reply.matchAll(/^[\s*_#>-]*label[\s*_]*:[\s*_]*(.+)$/gim)].map((m) =>
    BY_NORMALISED.get(norm(m[1]))
  );
  if (labels.length) return { labels };
  const lines = reply.split(/\r?\n/);
  const at = lines.findIndex((l) => l.trim());
  const m = at < 0 ? null : /^[\s*_#>-]*([^:]*)(?::[\s*_]*(.*))?$/.exec(lines[at]);
  const verdict = m && BY_NORMALISED.get(norm(m[1]));
  return verdict ? { labels: [verdict], rest: [m[2] ?? '', ...lines.slice(at + 1)].join('\n') } : { labels: [] };
};

/**
 * Why a reply cannot be saved as a verdict, as exactly one code (null when it can). Beside parseVerdict and
 * agreeing with it: the label rules are the same, then a label other than "No evidence found" needs a source.
 * Looks at the reply only; nothing of it is returned.
 */
export function replyFailure(reply: string | null, sourceCount: number): FailReason | null {
  const { labels } = readLabels(reply ?? '');
  if (!labels.length) return 'no_label';
  if (labels.some((l) => l === undefined)) return 'bad_label';
  if (new Set(labels).size !== 1) return 'label_conflict';
  return labels[0] !== 'no_evidence' && sourceCount === 0 ? 'no_sources' : null;
}

/**
 * The label and reason from the fixed two-line reply. Read leniently (case, markdown, a trailing full stop,
 * "[1]" citation marks and "**" bold marks, an extra SOURCES line, a bare label with no "LABEL:" word) but
 * accepted only when every LABEL line names the same one of the five labels. Anything else is undefined.
 */
export function parseVerdict(reply: string): { verdict: Verdict; reason: string | null } | undefined {
  const { labels, rest } = readLabels(reply);
  if (!labels.length || labels.some((l) => l === undefined) || new Set(labels).size !== 1) return undefined;
  const m = /^[\s*_#>-]*reason[\s*_]*:[\s*_]*([\s\S]*?)(?=^[\s*_#>-]*(?:sources?|label)[\s*_]*:|$(?![\s\S]))/im.exec(
    reply,
  );
  // With no REASON line, a bare label's reason is the text after it, up to a SOURCES or LABEL line.
  const text = m ? m[1] : (rest ?? '').split(/^[\s*_#>-]*(?:sources?|label)[\s*_]*:/im)[0];
  const reason = clip(text.replace(/\[\d+\]/g, '').replace(/\*\*/g, '').replace(/\s{2,}/g, ' '), 400);
  return { verdict: labels[0]!, reason: reason || null };
}

function addSource(out: Source[], seen: Set<string>, rawUrl: unknown, rawTitle: unknown): void {
  if (out.length >= MAX_SOURCES || typeof rawUrl !== 'string' || rawUrl.length > MAX_URL) return;
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return; // relative or malformed
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return;
  url.hash = '';
  if (seen.has(url.href)) return;
  seen.add(url.href);
  const title = typeof rawTitle === 'string' ? clip(rawTitle, 200) : '';
  out.push({ url: url.href, title: title || url.hostname });
}

/** Sources from the provider's own annotations and citations: http(s) only, de-duplicated, at most 8. */
export function parseSources(payload: Obj): Source[] {
  const out: Source[] = [];
  const seen = new Set<string>();
  const choice = Array.isArray(payload.choices) && isObject(payload.choices[0]) ? payload.choices[0] : null;
  const annotations = isObject(choice?.message) && Array.isArray(choice.message.annotations)
    ? choice.message.annotations
    : [];
  for (const a of annotations) {
    if (!isObject(a)) continue;
    const c = isObject(a.url_citation) ? a.url_citation : a;
    addSource(out, seen, c.url, c.title);
  }
  if (Array.isArray(payload.citations)) { for (const url of payload.citations) addSource(out, seen, url, null); }
  return out;
}

/** 'aaj-tak' -> 'Aaj Tak'. The channel's own name is not stored with the session; the id's words are. */
const channelName = (id: string) =>
  id.split(/[-_.:]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || id;

const stored = (c: ClaimRow): Obj => ({
  id: c.id,
  status: c.status,
  verdict: c.verdict,
  reason: c.reason,
  sources: c.sources ?? [],
  checked_at: c.checked_at,
  fail_reason: c.fail_reason ?? null,
});

/**
 * The model call, parsing and source rules shared by check and recheck: asks sonar about the claim's stored
 * text and returns what to save. A reply that cannot be read as a verdict (no_label, bad_label or
 * label_conflict) is asked again, same prompt, up to MAX_ATTEMPTS calls and only within REASK_WINDOW_MS of the
 * first; the first readable reply is kept, else the last attempt's error. Throws ProviderError (502) when the
 * provider fails, times out or the client goes away (not retried here: the browser retries). `citations` is
 * how many sources the provider gave (kept for the log: an error result stores none); `attempts` is the
 * number of model calls made.
 */
export async function verdictFor(
  ctx: Ctx,
  p: { purpose: 'claim_check' | 'claim_recheck'; claim: ClaimRow; session: SessionRow; detached?: boolean },
): Promise<{ result: CheckResult; citations: number; attempts: number }> {
  const now = ctx.now();
  // F555: the speech the claim came from, read once from the session's saved transcript (none for a microphone
  // session, or when the quote is not found); the stored quote is the speaker's own words.
  const speech = await speechAround(ctx, p.session, p.claim.quote ?? '');
  for (let attempts = 1;; attempts++) {
    const { payload, text } = await chatCompletion(ctx, {
      purpose: p.purpose,
      detached: p.detached,
      model: CHECK_MODEL,
      sessionId: p.session.id,
      system: CHECK_SYSTEM,
      user: checkUser({
        date: new Date(now + IST_OFFSET_MS).toISOString().slice(0, 10),
        claim: p.claim.claim_en,
        claimant: p.claim.claimant,
        reportedBy: p.claim.reported_by,
        channel: channelName(p.session.channel_id),
        kind: p.session.video_kind,
        topic: p.claim.topic ?? null,
        said: p.claim.quote ?? null,
        speech,
      }),
      maxTokens: 700,
      // The call is logged as an error row ("unusable: <code>") when the reply cannot be saved, not as a success.
      unusable: (payload, reply) => replyFailure(reply, parseSources(payload).length),
      // No provider block: perplexity/sonar returns 404 under require_parameters (live probe 2026-11-16),
      // and data_collection: 'deny' for it was not probed, so no data-collection setting applies to this model. It
      // has always received the claim, the claimant, who reported it and the channel name. It now also receives one
      // line a model wrote (the topic), which can draw on the video title, the ledger and the transcript (on a
      // private session the browser supplies the first two), and under D7 the claim itself can carry the
      // subject's name from that line. F555: it also receives the stored quote (the speaker's words) and up to
      // 1,500 characters of the saved transcript around it, never for a microphone session.
    });
    const parsed = text === null ? undefined : parseVerdict(text);
    const sources = parseSources(payload);
    const at = new Date(now).toISOString();
    // Anything but one of the five labels is an error, never a verdict, and its text is not kept. So is a
    // verdict with no source, unless it says no evidence was found. The error carries one reason code.
    const fail = replyFailure(text, sources.length);
    const result: CheckResult = parsed && !fail
      ? {
        status: 'checked',
        verdict: parsed.verdict,
        reason: parsed.reason,
        sources,
        checked_at: at,
        fail_reason: null,
      }
      : {
        status: 'error',
        verdict: null,
        reason: null,
        sources: [],
        checked_at: at,
        fail_reason: fail ?? 'no_label',
      };
    const unreadable = result.fail_reason === 'no_label' || result.fail_reason === 'bad_label' ||
      result.fail_reason === 'label_conflict';
    if (!unreadable || attempts >= MAX_ATTEMPTS || ctx.now() - now >= REASK_WINDOW_MS) {
      return { result, citations: sources.length, attempts };
    }
  }
}

/**
 * Checks one pending claim. The text sent to the model is read from the database by claim, session and
 * user; nothing but the two ids is taken from the request. A conditional update claims the row before the
 * model is called, so two simultaneous requests cannot both spend. The reply is plain text in a fixed format
 * (see CHECK_SYSTEM); sources come from the provider's citations.
 */
export async function checkAction(ctx: Ctx, body: Obj): Promise<Obj> {
  const sessionId = uuid(body.session_id, 'session_id');
  const claimId = uuid(body.claim_id, 'claim_id');
  if (!ctx.deps.apiKey) throw new ApiError(503, 'Fact-check is not configured yet.', { reason: 'unavailable' });

  await touch(ctx, sessionId, 'check');
  const store = ctx.deps.store;
  const claim = await store.claim(ctx.userId, sessionId, claimId);
  if (!claim) throw new ApiError(404, 'Claim not found.', { reason: 'claim_not_found' });
  // Whatever state it is in, a claim that is not pending returns as stored: the browser shows it as it is
  // (a 409 would end the whole session in the browser).
  if (claim.status !== 'pending') return stored(claim);
  const session = await store.session(ctx.userId, sessionId);
  if (!session) throw sessionNotFound();

  const now = ctx.now();
  const at = new Date(now).toISOString();
  if (!await store.lockForCheck(ctx.userId, sessionId, claimId, at, new Date(now - CHECK_LEASE_MS).toISOString())) {
    const again = await store.claim(ctx.userId, sessionId, claimId);
    if (again && (again.status === 'checked' || again.status === 'error')) return stored(again);
    // The browser retries a 429 after Retry-After, and then reads the stored result.
    throw new ApiError(429, 'This claim is already being checked.', { reason: 'in_progress' }, {
      'Retry-After': String(IN_PROGRESS_RETRY_S),
    });
  }

  let row: ClaimRow | null;
  let citations: number | null = null;
  let attempts: number | null = null;
  try {
    const outcome = await verdictFor(ctx, { purpose: 'claim_check', claim, session });
    citations = outcome.citations;
    attempts = outcome.attempts;
    row = await store.finishCheck(ctx.userId, sessionId, claimId, outcome.result);
  } catch (error) {
    // A client that went away keeps the lease: the provider may well have been paid, and a retry within
    // the lease must not pay again. Every other failure hands the claim back so a retry can run; a failed
    // release only means the lease expires.
    if (!(error instanceof ProviderError && error.aborted)) {
      try {
        await store.releaseCheck(ctx.userId, sessionId, claimId);
      } catch { /* the lease will expire */ }
    }
    throw error;
  }
  log('factcheck.check', {
    session_id: sessionId,
    claim_id: claimId,
    status: row?.status ?? 'unknown',
    fail_reason: row?.fail_reason ?? null,
    citations,
    attempts,
  });
  if (row) return stored(row);
  const current = await store.claim(ctx.userId, sessionId, claimId);
  if (!current) throw new ApiError(404, 'Claim not found.', { reason: 'claim_not_found' });
  return stored(current);
}
