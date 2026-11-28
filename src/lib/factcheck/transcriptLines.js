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

const AFTER_MS = 2000;

/**
 * Adds lineSeqs, atMs and videoS to each claim (a copy; inputs are not changed). The line is the one with the
 * latest atMs at or before the claim's spoken_at; failing that, the earliest line up to 2 s after it. No such
 * line: lineSeqs [], atMs = spoken_at (null when unreadable), videoS = position_s (3 decimals) or null.
 * There is no upper bound on how long after the line the claim may be.
 */
export function linkClaims(claims, lines) {
  const timed = (Array.isArray(lines) ? lines : []).filter(l => Number.isFinite(l?.atMs));
  return (Array.isArray(claims) ? claims : []).map(claim => {
    const t = typeof claim?.spoken_at === 'string' ? Date.parse(claim.spoken_at) : Number.NaN;
    let hit = null;
    if (Number.isFinite(t)) {
      for (const l of timed) {
        if (l.atMs <= t) { if (!hit || hit.atMs > t || l.atMs >= hit.atMs) hit = l; }
        else if (l.atMs - t <= AFTER_MS && (!hit || (hit.atMs > t && l.atMs < hit.atMs))) hit = l;
      }
    }
    if (hit) return { ...claim, lineSeqs: [hit.seq], atMs: hit.atMs, videoS: hit.videoS ?? null };
    const pos = Number(claim?.position_s);
    return {
      ...claim, lineSeqs: [], atMs: Number.isFinite(t) ? t : null,
      videoS: claim?.position_s != null && Number.isFinite(pos) ? round3(pos) : null,
    };
  });
}
