// F428: transcript lines, shared by the live panel (session.js) and the saved view (rebuilt from stored
// pieces), so the two cannot drift. Pure; no browser APIs.
import { mergeOverlap, stripSoundTags } from './pieces.js';

const round3 = n => Math.round(n * 1000) / 1000;

/**
 * Adds one transcribed piece to `lines`, in place (the live session keeps one array it publishes).
 * piece: { seq, text, startMs, overlapMs }: startMs is the piece's start including its overlap with the
 * previous piece, as sent to the server; the line's own startMs is startMs + overlapMs.
 * opts.videoS: a number, null, or a function of the line's startMs, stored on a NEW line only.
 *
 * Clean-up: sound tags are stripped; when the previous line is the previous piece and this piece overlaps it,
 * a repeated run of words is joined (mergeOverlap), which may shorten the previous line or remove it when
 * nothing is left; text that ends up empty adds no line.
 *
 * Returns { lines, clean, startMs, amended }:
 *   lines    the same array passed in
 *   clean    the piece's text after clean-up ('' when nothing is left; the turn builder wants it either way)
 *   startMs  the line start (piece.startMs + overlapMs)
 *   amended  { seq, text } when the previous line's text was changed (text '' = it was removed), else null
 */
export function applyPiece(lines, piece, { videoS = null } = {}) {
  const overlapMs = piece.overlapMs || 0;
  let clean = stripSoundTags(piece.text);
  let amended = null;
  const prev = lines.at(-1);
  if (clean && prev && prev.seq === piece.seq - 1 && overlapMs > 0) {
    const merged = mergeOverlap(prev.text, clean);
    if (merged.prev !== prev.text) {
      amended = { seq: prev.seq, text: merged.prev };
      if (merged.prev) prev.text = merged.prev; else lines.pop();
    }
    clean = merged.next;
  }
  const startMs = piece.startMs + overlapMs;
  if (clean) lines.push({ seq: piece.seq, text: clean, startMs, videoS: typeof videoS === 'function' ? videoS(startMs) : videoS });
  return { lines, clean, startMs, amended };
}

/**
 * Rebuilds a saved session's transcript from stored rows ({ seq, start_ms, overlap_ms, video_s, text }, as read
 * from factcheck_lines) with the live clean-up. Rows are taken in seq order; a gap in seq is fine (the overlap
 * join only applies to consecutive pieces); empty and non-text rows are skipped.
 * Returns [{ seq, text, startMs, atMs, videoS }]: atMs = startedAt + startMs (null when startedAt is not a
 * number); videoS only for a recorded session (3 decimals, null when unknown).
 */
export function rebuildTranscript(rows, { startedAt, videoKind } = {}) {
  const lines = [];
  const ordered = (Array.isArray(rows) ? rows : []).filter(r => r && typeof r.text === 'string').sort((a, b) => a.seq - b.seq);
  for (const r of ordered) {
    const v = videoKind === 'recorded' && r.video_s != null && Number.isFinite(Number(r.video_s)) ? round3(Number(r.video_s)) : null;
    applyPiece(lines, { seq: r.seq, text: r.text, startMs: r.start_ms, overlapMs: r.overlap_ms }, { videoS: v });
  }
  const base = Number.isFinite(startedAt) ? startedAt : null;
  return lines.map(l => ({ seq: l.seq, text: l.text, startMs: l.startMs, atMs: base === null ? null : base + l.startMs, videoS: l.videoS }));
}

const NEAR_MS = 3000;
const MAX_LINES = 3;

// Quote matching for the line choice: lower-cased, joiners and punctuation dropped, spaces collapsed. This is a
// plain includes, not the shell's quoteRange (lib code does not import shell code); it only has to tell which of
// a few neighbouring lines holds the quote.
const flat = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\u200B-\u200D\uFEFF]/g, '')
  .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

/**
 * Adds lineSeqs, atMs and videoS to each claim (a copy; inputs are not changed). Lines are taken in the order
 * given (seq order). The hit line is the one whose atMs is NEAREST the claim's spoken_at within 3 s (a turn
 * starts on a line start, and the two clocks may differ by a little); none that near: the latest line at or
 * before it (no upper bound); none: lineSeqs [], atMs = spoken_at (null when unreadable), videoS = position_s
 * (3 decimals) or null.
 * lineSeqs is the hit line and the lines after it up to, not including, the next claim's hit line, at most 3,
 * so a viewer can choose among them by the claim's quote. When the claim has a quote, atMs and videoS are those
 * of the first of those lines that contains it, else of the hit line.
 */
export function linkClaims(claims, lines) {
  const timed = (Array.isArray(lines) ? lines : []).filter(l => Number.isFinite(l?.atMs));
  const list = Array.isArray(claims) ? claims : [];
  const times = list.map(claim => (typeof claim?.spoken_at === 'string' ? Date.parse(claim.spoken_at) : Number.NaN));
  const hits = times.map(t => {
    if (!Number.isFinite(t)) return -1;
    let near = -1;
    let before = -1;
    timed.forEach((l, i) => {
      const d = Math.abs(l.atMs - t);
      if (d <= NEAR_MS && (near < 0 || d < Math.abs(timed[near].atMs - t))) near = i;
      if (l.atMs <= t && (before < 0 || l.atMs >= timed[before].atMs)) before = i;
    });
    return near >= 0 ? near : before;
  });
  return list.map((claim, k) => {
    const t = times[k];
    const h = hits[k];
    if (h >= 0) {
      let end = Math.min(h + MAX_LINES, timed.length);
      for (const o of hits) if (o > h && o < end) end = o;
      const win = timed.slice(h, end);
      const q = flat(claim?.quote);
      const pick = (q && win.find(l => flat(l.text).includes(q))) || win[0];
      return { ...claim, lineSeqs: win.map(l => l.seq), atMs: pick.atMs, videoS: pick.videoS ?? null };
    }
    const pos = Number(claim?.position_s);
    return {
      ...claim, lineSeqs: [], atMs: Number.isFinite(t) ? t : null,
      videoS: claim?.position_s != null && Number.isFinite(pos) ? round3(pos) : null,
    };
  });
}
