// F427 (T3): the pure time formatters, claim-to-line lookup and SubRip builder. Time zones are always passed in.
import { describe, expect, it } from 'vitest';
import {
  buildSrt, claimLineIndex, claimTime, excerptFor, formatClockTime, formatVideoTime, isSessionTime, lineTime, quoteRange, srtFileName, stretchHeard, zoneLabel,
} from './timeline.js';

const IST = 'Asia/Kolkata';
// 2026-11-29 09:02:05 UTC = 14:32:05 IST.
const T0 = Date.UTC(2026, 10, 29, 9, 2, 5);

describe('formatVideoTime', () => {
  it.each([
    [0, '0:00'], [5, '0:05'], [59.9, '0:59'], [60, '1:00'], [754, '12:34'], [3599, '59:59'], [3600, '1:00:00'], [3723, '1:02:03'], [36000, '10:00:00'],
  ])('%s -> %s', (s, out) => expect(formatVideoTime(s)).toBe(out));
  it.each([[NaN], [Infinity], [-Infinity], [null], [undefined], ['abc']])('gives "" for %s', (v) => expect(formatVideoTime(v)).toBe(''));
  it('clamps a negative to 0:00', () => expect(formatVideoTime(-4)).toBe('0:00'));
  it('accepts a numeric string', () => expect(formatVideoTime('754')).toBe('12:34'));
});

describe('formatClockTime', () => {
  it('is 24 hour time in the zone', () => {
    expect(formatClockTime(T0, IST)).toBe('14:32:05');
    expect(formatClockTime(T0, 'UTC')).toBe('09:02:05');
    expect(formatClockTime(T0, 'America/New_York')).toBe('04:02:05');
  });
  it('shows midnight as 00, never 24', () => {
    expect(formatClockTime(Date.UTC(2026, 10, 28, 18, 30, 0), IST)).toBe('00:00:00');
  });
  it('gives "" for a non-finite time or a bad zone', () => {
    expect(formatClockTime(NaN, IST)).toBe('');
    expect(formatClockTime(null, IST)).toBe('');
    expect(formatClockTime(T0, 'Not/AZone')).toBe('');
  });
  it('uses the browser zone when none is given', () => {
    expect(formatClockTime(T0)).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });
});

describe('zoneLabel', () => {
  it('is IST for both Kolkata names', () => {
    expect(zoneLabel('Asia/Kolkata')).toBe('IST');
    expect(zoneLabel('Asia/Calcutta')).toBe('IST');
  });
  it('is the Intl short name for another zone', () => {
    expect(zoneLabel('UTC')).toBe('UTC');
    expect(zoneLabel('America/New_York')).toMatch(/^(EST|EDT|GMT-[45])$/);
  });
  it('is "" for a bad zone, and a string for the default', () => {
    expect(zoneLabel('Not/AZone')).toBe('');
    expect(typeof zoneLabel()).toBe('string');
  });
});

describe('lineTime', () => {
  const line = { seq: 3, text: 'x', startMs: 61000, atMs: T0 + 61000, videoS: 754 };
  it('recorded: the video position', () => {
    expect(lineTime(line, { kind: 'recorded' })).toEqual({ label: '12:34', seconds: 754 });
  });
  it('recorded: the session time when the video position is unknown', () => {
    expect(lineTime({ ...line, videoS: null }, { kind: 'recorded' })).toEqual({ label: '1:01', seconds: null });
  });
  it('recorded with a zero position keeps 0:00 and seconds 0', () => {
    expect(lineTime({ ...line, videoS: 0 }, { kind: 'recorded' })).toEqual({ label: '0:00', seconds: 0 });
  });
  it('recorded with nothing known is an empty label', () => {
    expect(lineTime({ seq: 1, text: 'x' }, { kind: 'recorded' })).toEqual({ label: '', seconds: null });
  });
  it('live: the clock time in the zone, no seconds', () => {
    expect(lineTime(line, { kind: 'live', timeZone: IST })).toEqual({ label: '14:33:06', seconds: null });
    expect(lineTime(line, { kind: 'live', timeZone: 'UTC' }).label).toBe('09:03:06');
  });
  it('live with no atMs is an empty label', () => {
    expect(lineTime({ seq: 1, text: 'x', startMs: 5 }, { kind: 'live', timeZone: IST })).toEqual({ label: '', seconds: null });
  });
  it('tolerates a missing line and a missing kind', () => {
    expect(lineTime(null, { kind: 'live' })).toEqual({ label: '', seconds: null });
    expect(lineTime(line)).toEqual({ label: '12:34', seconds: 754 });
  });
});

describe('claimTime', () => {
  it('recorded: videoS', () => {
    expect(claimTime({ videoS: 185, atMs: T0 }, { kind: 'recorded' })).toEqual({ label: '3:05', seconds: 185 });
  });
  it('recorded: falls back to position_s, then to nothing', () => {
    expect(claimTime({ videoS: null, position_s: 185 }, { kind: 'recorded' })).toEqual({ label: '3:05', seconds: 185 });
    expect(claimTime({}, { kind: 'recorded' })).toEqual({ label: '', seconds: null });
  });
  it('live: the clock time of atMs', () => {
    expect(claimTime({ atMs: T0, videoS: null }, { kind: 'live', timeZone: IST })).toEqual({ label: '14:32:05', seconds: null });
    expect(claimTime({ videoS: 5 }, { kind: 'live', timeZone: IST })).toEqual({ label: '', seconds: null });
  });
  it('tolerates null', () => expect(claimTime(null, { kind: 'live' })).toEqual({ label: '', seconds: null }));
});

describe('zoneLabel at a given moment', () => {
  it('uses the given epoch for a zone with summer time, not today', () => {
    expect(zoneLabel('America/New_York', Date.UTC(2026, 0, 15))).toMatch(/^(EST|GMT-5)$/);
    expect(zoneLabel('America/New_York', Date.UTC(2026, 6, 15))).toMatch(/^(EDT|GMT-4)$/);
  });
  it('ignores a bad moment', () => expect(zoneLabel('UTC', 'nope')).toBe('UTC'));
});

describe('isSessionTime', () => {
  it('is true for a recorded line labelled from startMs, false with a videoS, live, or no time', () => {
    expect(isSessionTime({ startMs: 2500 }, { kind: 'recorded' })).toBe(true);
    expect(isSessionTime({ startMs: 2500, videoS: 5 }, { kind: 'recorded' })).toBe(false);
    expect(isSessionTime({ startMs: 2500, atMs: T0 }, { kind: 'live', timeZone: IST })).toBe(false);
    expect(isSessionTime({}, { kind: 'recorded' })).toBe(false);
  });
});

describe('quoteRange', () => {
  it('ignores ZWJ and ZWNJ differences, with indices into the original', () => {
    const withZwj = 'यह क्\u200Dष बात है';
    const r = quoteRange(withZwj, 'क्ष बात');
    expect(withZwj.slice(r.start, r.end)).toBe('क्\u200Dष बात');
    const plain = 'यह क्ष बात है';
    const r2 = quoteRange(plain, 'क्\u200Dष बात');
    expect(plain.slice(r2.start, r2.end)).toBe('क्ष बात');
    const zwnj = 'می\u200Cخواهم';
    expect(quoteRange(zwnj, 'میخواهم')).not.toBeNull();
  });
  it('matches curly and straight quotes and apostrophes either way', () => {
    const curly = 'He said \u201Cit\u2019s fine\u201D today';
    const r = quoteRange(curly, 'said "it\'s fine"');
    expect(curly.slice(r.start, r.end)).toBe('said \u201Cit\u2019s fine\u201D');
    const straight = 'He said "it\'s fine" today';
    expect(quoteRange(straight, 'said \u201Cit\u2019s fine\u201D')).toEqual({ start: 3, end: 19 });
  });
  it('a quote of only ZWJ is no quote', () => expect(quoteRange('abc', '\u200D')).toBeNull());
  it('finds an exact quote', () => expect(quoteRange('the tax is 18 percent here', 'tax is 18')).toEqual({ start: 4, end: 13 }));
  it('ignores case and runs of whitespace on both sides', () => {
    const text = 'The  TAX\n is   18 percent';
    const r = quoteRange(text, 'tax is 18');
    expect(text.slice(r.start, r.end)).toBe('TAX\n is   18');
  });
  it('trims the quote and gives null for empty or absent', () => {
    expect(quoteRange('abc def', '  def ')).toEqual({ start: 4, end: 7 });
    expect(quoteRange('abc', '')).toBeNull();
    expect(quoteRange('abc', '   ')).toBeNull();
    expect(quoteRange('abc', 'zzz')).toBeNull();
    expect(quoteRange('', 'a')).toBeNull();
    expect(quoteRange(null, 'a')).toBeNull();
    expect(quoteRange('abc', null)).toBeNull();
  });
  it('maps indices back into the original for Devanagari', () => {
    const text = 'आज  कर की दर अठारह प्रतिशत है';
    const r = quoteRange(text, 'कर की दर');
    expect(text.slice(r.start, r.end)).toBe('कर की दर');
    const r2 = quoteRange(text, 'अठारह  प्रतिशत');
    expect(text.slice(r2.start, r2.end)).toBe('अठारह प्रतिशत');
  });
  it('matches a decomposed quote against a composed text and the reverse, returning original indices', () => {
    const composed = 'café open'; // é as one character
    const decomposed = 'café open';
    const a = quoteRange(composed, decomposed.slice(0, 5));
    expect(composed.slice(a.start, a.end)).toBe('café');
    const b = quoteRange(decomposed, composed.slice(0, 4));
    expect(decomposed.slice(b.start, b.end)).toBe('café');
  });
  it('never splits a conjunct: a quote ending mid-cluster extends to the cluster end', () => {
    const text = 'क्षत्रिय राजा'; // क + virama + ष ...
    const r = quoteRange(text, 'क्ष');
    expect(r.start).toBe(0);
    expect(text.slice(r.start, r.end).startsWith('क्ष')).toBe(true);
  });
  it('folds case that changes length without shifting indices (Turkish dotted capital I)', () => {
    const text = 'xx İstanbul yy';
    const r = quoteRange(text, 'yy');
    expect(text.slice(r.start, r.end)).toBe('yy');
  });
  it('works for Tamil and Bengali too', () => {
    const t = 'இன்று வரி 18 சதவீதம்';
    const r = quoteRange(t, 'வரி 18');
    expect(t.slice(r.start, r.end)).toBe('வரி 18');
    const b = 'আজ কর আঠারো শতাংশ';
    const rb = quoteRange(b, 'কর আঠারো');
    expect(b.slice(rb.start, rb.end)).toBe('কর আঠারো');
  });
});

describe('claimLineIndex and excerptFor', () => {
  const lines = [
    { seq: 1, text: 'one' }, { seq: 2, text: 'the rate is 18 percent' }, { seq: 3, text: 'and the rate was 12 earlier' },
    { seq: 5, text: 'five' }, { seq: 6, text: 'six' },
  ];
  it('picks the line, among its turn pieces, that holds the quote', () => {
    expect(claimLineIndex({ lineSeqs: [2, 3], quote: 'rate was 12' }, lines)).toBe(2);
    expect(claimLineIndex({ lineSeqs: [2, 3], quote: 'RATE IS  18' }, lines)).toBe(1);
  });
  it('falls back to the first present line when the quote is not found or empty', () => {
    expect(claimLineIndex({ lineSeqs: [2, 3], quote: 'nowhere' }, lines)).toBe(1);
    expect(claimLineIndex({ lineSeqs: [3, 2] }, lines)).toBe(1);
    expect(claimLineIndex({ lineSeqs: [3, 2] }, lines)).not.toBe(2);
  });
  it('skips a merged-away seq', () => {
    expect(claimLineIndex({ lineSeqs: [4, 5], quote: '' }, lines)).toBe(3);
    expect(claimLineIndex({ lineSeqs: [4], quote: 'x' }, lines)).toBe(-1);
  });
  it('is -1 with no lineSeqs, no lines or no claim', () => {
    expect(claimLineIndex({ lineSeqs: [] }, lines)).toBe(-1);
    expect(claimLineIndex({}, lines)).toBe(-1);
    expect(claimLineIndex({ lineSeqs: [1] }, [])).toBe(-1);
    expect(claimLineIndex({ lineSeqs: [1] }, null)).toBe(-1);
    expect(claimLineIndex(null, lines)).toBe(-1);
  });
  it('excerpt: the line plus one each side by default, in order', () => {
    expect(excerptFor({ lineSeqs: [2] }, lines).map((l) => l.seq)).toEqual([1, 2, 3]);
  });
  it('excerpt: clipped at the ends, widened by `around`, empty by 0 around', () => {
    expect(excerptFor({ lineSeqs: [1] }, lines).map((l) => l.seq)).toEqual([1, 2]);
    expect(excerptFor({ lineSeqs: [6] }, lines).map((l) => l.seq)).toEqual([5, 6]);
    expect(excerptFor({ lineSeqs: [3] }, lines, 2).map((l) => l.seq)).toEqual([1, 2, 3, 5, 6]);
    expect(excerptFor({ lineSeqs: [3] }, lines, 0).map((l) => l.seq)).toEqual([3]);
  });
  it('excerpt: [] when no line is found', () => {
    expect(excerptFor({ lineSeqs: [4] }, lines)).toEqual([]);
    expect(excerptFor({}, lines)).toEqual([]);
  });
});

describe('buildSrt', () => {
  const rec = [
    { seq: 1, text: 'first', startMs: 0, videoS: 5 },
    { seq: 2, text: 'second', startMs: 4000, videoS: 8.5 },
    { seq: 3, text: 'third', startMs: 9000, videoS: 3723.25 },
  ];
  it('recorded: numbered cues on the video time, end at the next start, last cue 4 s', () => {
    expect(buildSrt({ lines: rec, kind: 'recorded' })).toBe([
      '1', '00:00:05,000 --> 00:00:08,500', 'first', '',
      '2', '00:00:08,500 --> 00:00:15,500', 'second', '',
      '3', '01:02:03,250 --> 01:02:07,250', 'third', '',
    ].join('\n'));
  });
  it('recorded: uses startMs when the video position is unknown', () => {
    const out = buildSrt({ lines: [{ seq: 1, text: 'a', startMs: 2500, videoS: null }], kind: 'recorded' });
    expect(out).toContain('00:00:02,500 --> 00:00:06,500\na');
  });
  it('caps a long gap at 7 s', () => {
    const out = buildSrt({ lines: [{ seq: 1, text: 'a', startMs: 0, videoS: 0 }, { seq: 2, text: 'b', startMs: 0, videoS: 100 }], kind: 'recorded' });
    expect(out).toContain('00:00:00,000 --> 00:00:07,000\na');
  });
  it('out-of-order times: starts are clamped up to the previous start, order kept, no empty or negative cue', () => {
    const out = buildSrt({ lines: [{ seq: 1, text: 'a', videoS: 50 }, { seq: 2, text: 'b', videoS: 10 }], kind: 'recorded' });
    expect(out).toBe(['1', '00:00:50,000 --> 00:00:51,000', 'a', '', '2', '00:00:50,000 --> 00:00:54,000', 'b', ''].join('\n'));
  });
  it('600, 120, 126: no zero-length first cue and starts never decrease', () => {
    const out = buildSrt({ lines: [{ seq: 1, text: 'a', videoS: 600 }, { seq: 2, text: 'b', videoS: 120 }, { seq: 3, text: 'c', videoS: 126 }], kind: 'recorded' });
    const cues = [...out.matchAll(/(\d+):(\d+):(\d+),(\d+) --> (\d+):(\d+):(\d+),(\d+)/g)].map((m) => {
      const t = (h, mi, s, ms) => Number(h) * 3600 + Number(mi) * 60 + Number(s) + Number(ms) / 1000;
      return { start: t(...m.slice(1, 5)), end: t(...m.slice(5, 9)) };
    });
    expect(cues).toHaveLength(3);
    cues.forEach((c, i) => {
      expect(c.end).toBeGreaterThan(c.start);
      if (i) expect(c.start).toBeGreaterThanOrEqual(cues[i - 1].start);
    });
    expect(out).not.toContain('00:10:00,000 --> 00:10:00,000');
  });
  it('mixed sources: a line without videoS keeps the previous start instead of mixing in session time', () => {
    const out = buildSrt({ lines: [{ seq: 1, text: 'a', videoS: 100, startMs: 0 }, { seq: 2, text: 'b', startMs: 9000 }, { seq: 3, text: 'c', videoS: 130, startMs: 20000 }], kind: 'recorded' });
    expect(out).toBe(['1', '00:01:40,000 --> 00:01:41,000', 'a', '', '2', '00:01:40,000 --> 00:01:47,000', 'b', '', '3', '00:02:10,000 --> 00:02:14,000', 'c', ''].join('\n'));
  });
  it('live: a first cue with the real start, then lines from the session start', () => {
    const out = buildSrt({ lines: [{ seq: 1, text: 'hello', startMs: 1000, atMs: T0 + 1000, videoS: null }, { seq: 2, text: 'again', startMs: 6000 }], kind: 'live', startedAt: T0, timeZone: IST });
    expect(out).toBe([
      '1', '00:00:00,000 --> 00:00:01,000', 'Recorded live from 14:32:05 IST on 2026-11-29', '',
      '2', '00:00:01,000 --> 00:00:06,000', 'hello', '',
      '3', '00:00:06,000 --> 00:00:10,000', 'again', '',
    ].join('\n'));
  });
  it('live: the intro lasts 3 s and ends where a later first line starts', () => {
    const out = buildSrt({ lines: [{ seq: 1, text: 'a', startMs: 5000 }], kind: 'live', startedAt: T0, timeZone: IST });
    expect(out.startsWith('1\n00:00:00,000 --> 00:00:03,000\nRecorded live')).toBe(true);
  });
  it('live: a first line before 1 s leaves no room, so the intro text goes above its text and nothing overlaps', () => {
    const out = buildSrt({ lines: [{ seq: 1, text: 'hello', startMs: 500 }, { seq: 2, text: 'again', startMs: 6000 }], kind: 'live', startedAt: T0, timeZone: IST });
    expect(out).toBe([
      '1', '00:00:00,500 --> 00:00:06,000', 'Recorded live from 14:32:05 IST on 2026-11-29', 'hello', '',
      '2', '00:00:06,000 --> 00:00:10,000', 'again', '',
    ].join('\n'));
  });
  it('live: the date is the date in the zone, not UTC', () => {
    const late = Date.UTC(2026, 10, 29, 20, 0, 0); // 01:30 on the 30th in IST
    const out = buildSrt({ lines: [{ seq: 1, text: 'a', startMs: 0 }], kind: 'live', startedAt: late, timeZone: IST });
    expect(out).toContain('Recorded live from 01:30:00 IST on 2026-11-30');
  });
  it('live without a known start has no intro cue', () => {
    const out = buildSrt({ lines: [{ seq: 1, text: 'a', startMs: 0 }], kind: 'live', startedAt: null, timeZone: IST });
    expect(out.startsWith('1\n00:00:00,000 --> 00:00:04,000\na')).toBe(true);
  });
  it('is plain \\n, one text line per cue, with no blank line or arrow inside text', () => {
    const out = buildSrt({ lines: [{ seq: 1, text: 'a\r\n\r\nb --> c', startMs: 0, videoS: 0 }], kind: 'recorded' });
    expect(out).not.toMatch(/\r/);
    expect(out).toBe('1\n00:00:00,000 --> 00:00:04,000\na b -> c\n');
  });
  it('keeps Devanagari as NFC text', () => {
    const out = buildSrt({ lines: [{ seq: 1, text: 'नमस्ते दुनिया', startMs: 0, videoS: 0 }], kind: 'recorded' });
    expect(out).toContain('नमस्ते दुनिया');
    expect(out).toBe(out.normalize('NFC'));
  });
  it('skips empty lines and renumbers; empty input is an empty string', () => {
    const out = buildSrt({ lines: [{ seq: 1, text: '  ', videoS: 0 }, { seq: 2, text: 'b', videoS: 1 }], kind: 'recorded' });
    expect(out.startsWith('1\n00:00:01,000')).toBe(true);
    expect(buildSrt({ lines: [], kind: 'recorded' })).toBe('');
    expect(buildSrt({ kind: 'recorded' })).toBe('');
  });
  it('hours roll past 99 without breaking the shape', () => {
    expect(buildSrt({ lines: [{ seq: 1, text: 'a', videoS: 360000 }], kind: 'recorded' })).toContain('100:00:00,000 --> 100:00:04,000');
  });
});

describe('srtFileName', () => {
  it('is transcript-<title>-<date>.srt', () => {
    expect(srtFileName({ title: 'DD News Live', date: '2026-11-29' })).toBe('transcript-DD-News-Live-2026-11-29.srt');
  });
  it('uses the day in the zone for a timestamp, and copes with nothing', () => {
    expect(srtFileName({ title: 'x', date: '2026-11-29T20:00:00Z', timeZone: IST })).toBe('transcript-x-2026-11-30.srt');
    expect(srtFileName({})).toBe('transcript.srt');
  });
  it('cleans a hostile title', () => {
    expect(srtFileName({ title: '../a\n.srt', date: '2026-11-29' })).toMatch(/^transcript-[^/\\.]+-2026-11-29\.srt$/);
  });
});

describe('stretchHeard', () => {
  const at = (...secs) => secs.map((videoS, i) => ({ seq: i + 1, text: 't', videoS }));
  it('worked example: one range from the first line to the last plus 10 s', () => {
    const lines = at(17.6, 28.8, 40.1, 50.0, 61.3, 72.2, 83.9, 94.4, 105.0, 116.1, 127.7, 138.2, 149.9, 160.3, 171.5, 182.8, 193.0, 204.4, 211.0, 221.2);
    expect(stretchHeard(lines, { kind: 'recorded' })).toBe('0:17 to 3:51');
  });
  it('worked example: a forward skip of more than 60 s gives two ranges', () => {
    expect(stretchHeard(at(6.2, 14.4, 25.5, 34.8, 45.0, 57.2, 69.1, 313.5, 323.2), { kind: 'recorded' })).toBe('0:06 to 1:19, 5:13 to 5:33');
  });
  it('a gap of 36 s does not split', () => {
    expect(stretchHeard(at(10, 46), { kind: 'recorded' })).toBe('0:10 to 0:56');
  });
  it('a rewind of more than 5 s starts a new range and overlapping ranges are merged', () => {
    expect(stretchHeard(at(100, 110, 120, 90, 100, 105), { kind: 'recorded' })).toBe('1:30 to 2:10');
  });
  it('a rewind of more than 5 s whose ranges do not overlap stays two ranges, sorted by start', () => {
    expect(stretchHeard(at(300, 310, 20, 30), { kind: 'recorded' })).toBe('0:20 to 0:40, 5:00 to 5:20');
  });
  it('a rewind of 3 s does not split', () => {
    expect(stretchHeard(at(100, 110, 107), { kind: 'recorded' })).toBe('1:40 to 2:00');
  });
  it('ignores lines with no video time (no fall back to session time)', () => {
    const lines = [{ seq: 1, text: 'a', startMs: 500000 }, { seq: 2, text: 'b', videoS: 30 }, { seq: 3, text: 'c', videoS: null }, { seq: 4, text: 'd', videoS: 40 }];
    expect(stretchHeard(lines, { kind: 'recorded' })).toBe('0:30 to 0:50');
  });
  it("is '' for a recorded session with no timed line, no lines, or no argument", () => {
    expect(stretchHeard([{ seq: 1, text: 'a', startMs: 1000 }], { kind: 'recorded' })).toBe('');
    expect(stretchHeard([], { kind: 'recorded' })).toBe('');
    expect(stretchHeard()).toBe('');
  });
  it('a gap of exactly 60 s does not split, 61 s does', () => {
    expect(stretchHeard(at(10, 70), { kind: 'recorded' })).toBe('0:10 to 1:20');
    expect(stretchHeard(at(10, 71), { kind: 'recorded' })).toBe('0:10 to 0:20, 1:11 to 1:21');
  });
  it('a rewind of exactly 5 s and of 6 s print the same stretch (a split that overlaps is merged back)', () => {
    expect(stretchHeard(at(100, 95), { kind: 'recorded' })).toBe('1:35 to 1:50');
    expect(stretchHeard(at(100, 94), { kind: 'recorded' })).toBe('1:34 to 1:50');
  });
  it('live: lines out of order still give an earliest-to-latest range, zone from the earliest', () => {
    const lines = [{ seq: 2, text: 'b', atMs: T0 + 600000 }, { seq: 1, text: 'a', atMs: T0 }, { seq: 3, text: 'c', atMs: T0 + 300000 }];
    expect(stretchHeard(lines, { kind: 'live', timeZone: IST })).toBe('14:32:05 to 14:42:15 IST');
  });
  it('live: one range of clock times with the zone', () => {
    const lines = [{ seq: 1, text: 'a', atMs: T0 }, { seq: 2, text: 'b', atMs: T0 + 600000 }];
    expect(stretchHeard(lines, { kind: 'live', timeZone: IST })).toBe('14:32:05 to 14:42:15 IST');
  });
  it("live: lines without atMs are ignored, and '' when none has one", () => {
    expect(stretchHeard([{ seq: 1, text: 'a', videoS: 5 }], { kind: 'live', timeZone: IST })).toBe('');
    expect(stretchHeard([{ seq: 1, text: 'a' }, { seq: 2, text: 'b', atMs: T0 }], { kind: 'live', timeZone: IST })).toBe('14:32:05 to 14:32:15 IST');
  });
});
