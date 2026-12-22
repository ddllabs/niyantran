// F555: the conversation as context, read from the session's own saved transcript (public.factcheck_lines).
// Extraction used to see about a minute of earlier speech that the browser sent, and the checker only the
// rewritten claim. Both now read the stored transcript on the server. Every read is scoped by user and session,
// and any failure gives no context: the step then runs exactly as it did before.
import { clip, clipEnd } from './claimText.ts';
import { joinPieces, mergeLines, normaliseWords } from './pieceText.ts';
import type { Ctx, LineRow, SessionRow } from './types.ts';

/** Extraction: up to 40 earlier lines (pieces of about 10 s), of which the last 9,000 characters (about 3 minutes). */
export const CONTEXT_LINES = 40;
export const CONTEXT_CHARS = 9000;
/** Checking: the claim is looked for in the 120 newest lines; the window around it is at most 1,500 characters. */
export const CHECK_LINES = 120;
export const CHECK_CHARS = 1500;
/** Lines kept before and after the line the claim's words were found in (about 30 s each way). */
const CHECK_BEFORE = 3;
const CHECK_AFTER = 2;
/** The claim's words are found by their first 6 words; a quote of fewer than 3 words is not looked for. */
const KEY_WORDS = 6;
const MIN_KEY_WORDS = 3;
/** The largest sequence number a line can have (the column's CHECK). */
const MAX_SEQ = 100_000;

/** A line sequence number from a request, or null when absent or not valid (never an error). */
export function lineSeq(v: unknown, maximum = MAX_SEQ): number | null {
  return Number.isInteger(v) && (v as number) >= 0 && (v as number) <= maximum ? (v as number) : null;
}

/** Newest-first rows as overlap-aware items, oldest first: a line overlaps the one before when it is the next seq. */
function items(newestFirst: LineRow[]): { text: string; overlaps: boolean }[] {
  const rows = [...newestFirst].reverse();
  return rows.map((r, i) => ({
    text: r.text,
    overlaps: i > 0 && r.seq === rows[i - 1].seq + 1 && r.overlap_ms > 0,
  }));
}

async function read(ctx: Ctx, sessionId: string, beforeSeq: number | null, limit: number): Promise<LineRow[]> {
  try {
    return await ctx.deps.store.lines(ctx.userId, sessionId, beforeSeq, limit);
  } catch {
    return [];
  }
}

/**
 * The speech before line `beforeSeq` as one text, its END kept (the newest speech matters most): sound tags
 * removed and overlap repeats dropped, as the browser shows the transcript. Empty when nothing is stored.
 */
export async function speechBefore(ctx: Ctx, sessionId: string, beforeSeq: number): Promise<string> {
  const rows = await read(ctx, sessionId, beforeSeq, CONTEXT_LINES);
  return rows.length ? clipEnd(joinPieces(items(rows)), CONTEXT_CHARS) : '';
}

/**
 * The speech around a claim: the newest stored line holding the start of its quote (alone or run on into the
 * next line), with three lines before and two after. Empty when the quote is too short or is not found.
 * A microphone session (or one whose route is unknown) gets none: its transcript may hold the room's own
 * speech, which is not sent to the checker's provider.
 */
export async function speechAround(ctx: Ctx, session: SessionRow, quote: string): Promise<string> {
  if (session.capture_route !== 'tab' && session.capture_route !== 'element') return '';
  const key = normaliseWords(quote).split(' ').filter(Boolean).slice(0, KEY_WORDS);
  if (key.length < MIN_KEY_WORDS) return '';
  const rows = await read(ctx, session.id, null, CHECK_LINES);
  if (!rows.length) return '';
  const lines = mergeLines(items(rows)).map((l) => l.text);
  const needle = ` ${key.join(' ')} `;
  for (let i = lines.length - 1; i >= 0; i--) {
    const here = ` ${normaliseWords(`${lines[i]} ${lines[i + 1] ?? ''}`)} `;
    if (here.includes(needle)) {
      return clip(lines.slice(Math.max(0, i - CHECK_BEFORE), i + CHECK_AFTER + 1).join(' '), CHECK_CHARS);
    }
  }
  return '';
}
