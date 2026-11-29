// F427 (T3): pure helpers for the timed transcript: time labels, the claim-to-line link, the SubRip (.srt) text.
// No request, no browser state. Every time zone is an argument (the browser's when omitted) so tests can pin it.
import { cleanLine, dateStamp, transcriptFileName } from './transcriptTools.js';

const pad = (n, w = 2) => String(n).padStart(w, '0');
const num = (v) => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const IST_ZONES = new Set(['Asia/Kolkata', 'Asia/Calcutta']);

/** 5 -> '0:05', 754 -> '12:34', 3723 -> '1:02:03'; '' when the value is not a finite number. */
export function formatVideoTime(seconds) {
  const n = num(seconds);
  if (n === null) return '';
  const s = Math.max(0, Math.floor(n));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** The 24 hour time of day ('14:32:05') of an epoch ms in `timeZone` (the browser's when omitted); '' when unknown. */
export function formatClockTime(epochMs, timeZone = undefined) {
  const n = num(epochMs);
  if (n === null) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(n));
    const get = (t) => parts.find((p) => p.type === t)?.value ?? '';
    const hh = get('hour') === '24' ? '00' : get('hour');
    return `${hh}:${get('minute')}:${get('second')}`;
  } catch {
    return '';
  }
}

/**
 * 'IST' for Asia/Kolkata (and its old name Asia/Calcutta), else the short name Intl gives; '' for a bad zone. `atMs`
 * is the moment the label is for (the session's time, so a zone's summer or winter name is the one in force then);
 * today when omitted or not a number.
 */
export function zoneLabel(timeZone = undefined, atMs = undefined) {
  try {
    const zone = timeZone || new Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (IST_ZONES.has(zone)) return 'IST';
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(new Date(num(atMs) ?? Date.now()));
    return parts.find((p) => p.type === 'timeZoneName')?.value ?? '';
  } catch {
    return '';
  }
}

/** { label, seconds } of a transcript line. Recorded: the video time; live: the clock time, seconds null. */
export function lineTime(line, { kind = null, timeZone = undefined } = {}) {
  if (kind === 'live') return { label: formatClockTime(line?.atMs, timeZone), seconds: null };
  const seconds = num(line?.videoS);
  if (seconds !== null) return { label: formatVideoTime(seconds), seconds };
  const startMs = num(line?.startMs);
  return { label: startMs === null ? '' : formatVideoTime(startMs / 1000), seconds: null };
}

/**
 * True when a non-live line's label is a position from the start of the SESSION (startMs) because the line has no
 * video time (videoS): such a label is not a video time and exports mark it. False for live lines (a clock time) and
 * for a line with no time at all.
 */
export function isSessionTime(line, { kind = null, timeZone = undefined } = {}) {
  return kind !== 'live' && num(line?.videoS) === null && lineTime(line, { kind, timeZone }).label !== '';
}

/** { label, seconds } of a claim; the same shape as lineTime. A recorded claim without videoS falls back to position_s. */
export function claimTime(claim, { kind = null, timeZone = undefined } = {}) {
  if (kind === 'live') return { label: formatClockTime(claim?.atMs, timeZone), seconds: null };
  const seconds = num(claim?.videoS) ?? num(claim?.position_s);
  return { label: seconds === null ? '' : formatVideoTime(seconds), seconds };
}

const clusters = (s) => (typeof Intl !== 'undefined' && Intl.Segmenter
  ? Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s), (x) => ({ text: x.segment, start: x.index }))
  : (() => { let at = 0; return Array.from(s, (ch) => { const c = { text: ch, start: at }; at += ch.length; return c; }); })());

/**
 * Lower-cased text with the differences a transcript engine makes invisible removed: ZWJ and ZWNJ (U+200D, U+200C)
 * dropped, curly single quotes and apostrophes folded to ' and curly double quotes to ". Each replacement is one
 * UTF-16 unit or none, so quoteRange can map indices back to the original.
 */
const canon = (s) => s.replace(/[\u200C\u200D]/g, '').replace(/[\u2018\u2019\u201A\u201B]/g, "'").replace(/[\u201C\u201D\u201E\u201F]/g, '"');

/** Lower-cased, NFC, ZWJ/ZWNJ dropped, quotes straightened, runs of white space as one space, trimmed. */
const fold = (s) => canon(String(s ?? '').normalize('NFC').toLowerCase()).replace(/\s+/g, ' ').trim();

/**
 * Where `quote` sits in `text`, case and white space blind: { start, end } as indices into the ORIGINAL string (a
 * match that begins or ends inside a character cluster, such as a Devanagari conjunct, is widened to the cluster),
 * or null. Text is compared as NFC, so a composed and a decomposed form of a letter match; ZWJ and ZWNJ and the curly or
 * straight form of a quote or apostrophe do not matter.
 */
export function quoteRange(text, quote) {
  const q = fold(quote);
  if (!q || typeof text !== 'string' || !text) return null;
  const folded = [];
  const from = []; // for each UTF-16 unit of the folded text: the original start and end of its cluster
  for (const c of clusters(text)) {
    const end = c.start + c.text.length;
    if (/^\s+$/.test(c.text)) {
      if (folded.length && folded[folded.length - 1] === ' ') { from[from.length - 1].end = end; continue; }
      folded.push(' ');
      from.push({ start: c.start, end });
      continue;
    }
    for (const unit of canon(c.text.normalize('NFC').toLowerCase())) {
      for (let i = 0; i < unit.length; i += 1) { folded.push(unit[i]); from.push({ start: c.start, end }); }
    }
  }
  const at = folded.join('').indexOf(q);
  if (at < 0) return null;
  return { start: from[at].start, end: from[at + q.length - 1].end };
}

/** Index in `lines` of the line a claim came from, or -1: of the lines whose seq is in claim.lineSeqs, the one holding the quote, else the first. */
export function claimLineIndex(claim, lines) {
  if (!claim || !Array.isArray(claim.lineSeqs) || !Array.isArray(lines)) return -1;
  const wanted = new Set(claim.lineSeqs);
  const found = [];
  lines.forEach((l, i) => { if (wanted.has(l?.seq)) found.push(i); });
  if (!found.length) return -1;
  const quote = typeof claim.quote === 'string' ? claim.quote : '';
  return found.find((i) => quoteRange(lines[i].text, quote)) ?? found[0];
}

/** The claim's line plus `around` lines each side, in order; [] when the claim has no line. */
export function excerptFor(claim, lines, around = 1) {
  const i = claimLineIndex(claim, lines);
  if (i < 0) return [];
  const n = Math.max(0, Math.floor(num(around) ?? 1));
  return lines.slice(Math.max(0, i - n), i + n + 1);
}

const srtStamp = (seconds) => {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3600000);
  return `${pad(h)}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};
const MAX_CUE_S = 7;
const LAST_CUE_S = 4;
const MIN_CUE_S = 1;
const INTRO_CUE_S = 3;

/**
 * SubRip text for a transcript. Rules:
 * - Start of a cue. Recorded: videoS. A line without videoS takes startMs / 1000 only when NO line has a videoS (one
 *   time basis for the whole file); when others have one it keeps the previous cue's start, so video time and
 *   session time are never mixed. Live: startMs / 1000 (the previous start when unknown).
 * - Starts never go backwards: a start earlier than the previous cue's is clamped UP to it (the transcript order is
 *   kept; lines are not re-sorted or dropped).
 * - End of a cue: where the next begins, at most 7 s after its own start; the last lasts 4 s. A cue is never empty
 *   or negative: when the next cue starts at the very same moment (so the end would equal the start) it lasts 1 s,
 *   overlapping the next one, which is the only case where an end passes the next start.
 * - Live with a known start: an intro cue "Recorded live from ..." runs from 0 to min(3 s, the first line's start),
 *   so it never overlaps the first line. When the first line starts before 1 s there is no room for it, so the same
 *   text is put above the first line's own text in that cue instead.
 * Empty lines are skipped.
 */
export function buildSrt({ lines = [], kind = null, startedAt = null, timeZone = undefined } = {}) {
  const live = kind === 'live';
  const list = Array.isArray(lines) ? lines : [];
  const anyVideo = !live && list.some((l) => num(l?.videoS) !== null);
  let prev = 0;
  const cues = list.flatMap((l) => {
    const text = cleanLine(l?.text).replace(/-->/g, '->');
    if (!text) return [];
    const startMs = num(l?.startMs);
    const fromSession = startMs === null ? prev : startMs / 1000;
    const raw = live ? fromSession : (num(l?.videoS) ?? (anyVideo ? prev : fromSession));
    const start = Math.max(prev, raw);
    prev = start;
    return [{ start, text }];
  });
  const out = [];
  const startMs = num(startedAt);
  if (live && startMs !== null && cues.length) {
    const day = dateStamp(new Date(startMs), timeZone);
    const zone = zoneLabel(timeZone, startMs);
    const intro = `Recorded live from ${formatClockTime(startMs, timeZone)}${zone ? ` ${zone}` : ''}${day ? ` on ${day}` : ''}`;
    if (cues[0].start >= 1) out.push({ start: 0, end: Math.min(INTRO_CUE_S, cues[0].start), text: intro });
    else cues[0].text = `${intro}\n${cues[0].text}`;
  }
  cues.forEach((c, i) => {
    const next = cues[i + 1]?.start;
    let end = next === undefined ? c.start + LAST_CUE_S : Math.min(next, c.start + MAX_CUE_S);
    if (end <= c.start) end = c.start + MIN_CUE_S;
    out.push({ start: c.start, end, text: c.text });
  });
  return out.map((c, i) => `${i + 1}\n${srtStamp(c.start)} --> ${srtStamp(c.end)}\n${c.text}\n`).join('\n');
}

/** transcript-<title>-<date>.srt, built by the same rules as the text file name. */
export function srtFileName({ title = '', date = '', timeZone = undefined } = {}) {
  return transcriptFileName({ title, date, prefix: 'transcript', timeZone, ext: 'srt' });
}

const PIECE_S = 10; // a transcript piece is 8 to 12 s long, so a range ends 10 s after its last line starts
const REWIND_S = 5;
const SKIP_S = 60;

/**
 * An approximate "what was heard" for an export header. Live: the clock range of the lines (earliest to latest line
 * plus 10 s) with the zone. Otherwise: ranges of video time built from the lines that have a videoS, in the order
 * given; a range ends and a new one starts when the next line begins more than 5 s earlier than the one before (a
 * rewind) or more than 60 s later (a skip). Ranges are sorted, overlapping ones merged. Lines with no usable time
 * are ignored (session time is never used). '' when there is nothing to show.
 */
export function stretchHeard(lines, { kind = null, timeZone = undefined } = {}) {
  const list = Array.isArray(lines) ? lines : [];
  if (kind === 'live') {
    const times = list.map((l) => num(l?.atMs)).filter((v) => v !== null);
    if (!times.length) return '';
    const first = Math.min(...times);
    const last = Math.max(...times);
    const zone = zoneLabel(timeZone, first);
    return `${formatClockTime(first, timeZone)} to ${formatClockTime(last + PIECE_S * 1000, timeZone)}${zone ? ` ${zone}` : ''}`;
  }
  const ranges = [];
  let cur = null;
  let prev = 0;
  for (const l of list) {
    const v = num(l?.videoS);
    if (v === null) continue;
    if (cur && (prev - v > REWIND_S || v - prev > SKIP_S)) { ranges.push(cur); cur = null; }
    if (cur) { cur.from = Math.min(cur.from, v); cur.to = Math.max(cur.to, v); } else cur = { from: v, to: v };
    prev = v;
  }
  if (cur) ranges.push(cur);
  const merged = [];
  for (const r of ranges.map((x) => ({ from: x.from, to: x.to + PIECE_S })).sort((a, b) => a.from - b.from)) {
    const last = merged[merged.length - 1];
    if (last && r.from <= last.to) last.to = Math.max(last.to, r.to); else merged.push(r);
  }
  return merged.map((r) => `${formatVideoTime(r.from)} to ${formatVideoTime(r.to)}`).join(', ');
}
