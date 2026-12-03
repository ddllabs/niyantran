// F428 P: the saved transcript in "My sessions", as static markup (no network, no browser).
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
const { PastSessionsView, pastExport, pastPdfArgs } = await import('./PastSessions.jsx');

const START = Date.parse('2026-11-18T10:00:00Z');
const session = (over = {}) => ({
  id: 's1', video_id: 'abcdefghijk', channel_id: 'dd-news', video_kind: 'recorded', started_at: '2026-11-18T10:00:00Z',
  minutes_used: 5, credits_charged: 2500, status: 'settled', ...over,
});
const claim = (id, over = {}) => ({
  id, session_id: 's1', spoken_at: '2026-11-18T10:00:12Z', checked_at: '2026-11-18T10:01:00Z', position_s: 12, quote: 'grew by 7 percent',
  claim_en: `Claim ${id}`, kind: 'claim', status: 'checked', verdict: 'supported', reason: `Reason ${id}`, sources: [], supersedes: null, hidden_at: null,
  lineSeqs: [1], atMs: START + 12000, videoS: 754, ...over,
});
const lines = [
  { seq: 0, text: 'Good evening', startMs: 0, atMs: START, videoS: 5 },
  { seq: 1, text: 'GDP grew by 7 percent', startMs: 12000, atMs: START + 12000, videoS: 754 },
];
const noop = () => {};
const detail = (over = {}) => ({ phase: 'ready', claims: [claim('a')], capped: false, lines, linesPhase: 'ready', ...over });
const past = (state, sessionOver = {}) => ({
  phase: 'ready', rows: [session(sessionOver)], hasMore: false, moreBusy: false, moreFailed: false, openId: 's1', details: { s1: state }, removal: null, notice: '',
  retry: noop, showMore: noop, toggle: noop, retryDetail: noop, askDelete: noop, cancelDelete: noop, confirmDelete: noop,
});
const render = (state, sessionOver) => renderToStaticMarkup(<PastSessionsView past={past(state, sessionOver)} channels={[{ id: 'dd-news', name: 'DD News' }]} />);
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

describe('the transcript of an opened session', () => {
  it('is a labelled Transcript region with each line and its video time, search, Copy, Download and subtitles', () => {
    const html = render(detail());
    expect(html).toMatch(/role="region"[^>]*aria-label="Transcript"/);
    expect(html).toContain('Good evening');
    expect(html).toContain('GDP grew by 7 percent');
    expect(html).toMatch(/<span class="fc-line-time">0:05<\/span>/);
    expect(html).toMatch(/<span class="fc-line-time">12:34<\/span>/);
    expect(html).toContain('aria-label="Search the transcript"');
    expect(html).toContain('data-fc="tcopy"');
    expect(html).toContain('data-fc="tdownload"');
    expect(html).toContain('data-fc="tsrt"');
    expect(text(html)).toContain('Download subtitles (.srt)');
  });

  it('has no seek: a time is plain text, never a button', () => {
    const html = render(detail());
    expect(html).not.toContain('data-fc="seek"');
    expect(html).not.toContain('fc-time-btn');
  });

  it('a live session shows the time of day and says the zone once, in the bar', () => {
    const html = render(detail(), { video_kind: 'live' });
    const times = [...html.matchAll(/<span class="fc-line-time">([^<]*)<\/span>/g)].map((m) => m[1]);
    expect(times).toHaveLength(2);
    for (const t of times) expect(t).toMatch(/^\d\d:\d\d:\d\d$/);
    expect(html.match(/Times are /g)).toHaveLength(1);
  });

  it('a recorded session does not carry the zone sentence', () => {
    expect(render(detail())).not.toContain('Times are');
  });

  it('claim cards show their time and offer See in transcript when the line is known', () => {
    const html = render(detail());
    // F549: the time sits in the card's head ("At" read, not shown), See in transcript is an icon in the foot.
    expect(html).toMatch(/<span class="fc-sr">At <\/span><span class="fc-when-time">12:34<\/span>/);
    expect(html).toContain('data-fc="see-transcript"');
  });

  it('a claim with no line has its time but no See in transcript', () => {
    const html = render(detail({ claims: [claim('a', { lineSeqs: [] })] }));
    expect(html).toMatch(/<span class="fc-sr">At <\/span><span class="fc-when-time">12:34<\/span>/);
    expect(html).not.toContain('data-fc="see-transcript"');
  });

  it('shows the transcript even when the session has no claims', () => {
    const t = text(render(detail({ claims: [] })));
    expect(t).toContain('No verdicts were saved');
    expect(t).toContain('Good evening');
  });
});

describe('when there are no lines', () => {
  const NOT_SAVED = 'No transcript was saved for this session.';
  it('says it was not saved, with no transcript controls', () => {
    const html = render(detail({ lines: [] }));
    expect(text(html)).toContain(NOT_SAVED);
    expect(html).not.toContain('data-fc="tcopy"');
    expect(html).not.toContain('fc-check');
  });
  it('does not say it while the session is still loading', () => {
    const html = render({ phase: 'loading', claims: [], capped: false, lines: [], linesPhase: 'loading' });
    expect(text(html)).not.toContain('not saved');
  });
  it('says only that the transcript could not be loaded when that read failed, and still shows the claims', () => {
    const html = render(detail({ lines: [], linesPhase: 'error' }));
    expect(text(html)).toContain('The transcript could not be loaded.');
    expect(text(html)).not.toContain('not saved');
    expect(html).toContain('Claim a');
    expect(html).toContain('data-pst="export"');
  });
  it('offers Try again on a failed lines read, and not on a good one', () => {
    const bad = render(detail({ lines: [], linesPhase: 'error' }));
    expect(bad).toMatch(/<button[^>]*data-pst="retry-lines"[^>]*>Try again<\/button>/);
    expect(render(detail())).not.toContain('retry-lines');
  });
  it('an older state without the line fields shows no message at all', () => {
    const t = text(render({ phase: 'ready', claims: [claim('a', { lineSeqs: [] })], capped: false }));
    expect(t).not.toContain('not saved');
    expect(t).not.toContain('could not be loaded');
  });
});

describe('landmarks', () => {
  it('names the transcript landmark once', () => {
    const html = render(detail());
    expect(html.match(/aria-label="Transcript"/g)).toHaveLength(1);
  });
});

describe('the PDF option', () => {
  it('is a checked box with the same words and classes as the live panel, only when lines exist', () => {
    const html = render(detail());
    expect(html).toMatch(/<label class="fc-check fc-check--row"><input type="checkbox" checked=""[^>]*\/>Include full transcript in the PDF<\/label>/);
    expect(render(detail({ lines: [] }))).not.toContain('Include full transcript');
  });
  it('is not offered when there are no claims to export', () => {
    expect(render(detail({ claims: [] }))).not.toContain('Include full transcript');
  });
});

describe('the files of a past session', () => {
  const sess = session({ started_at: '2026-11-18T10:00:00Z' });
  const state = detail();
  it('the text export carries the claim time and the lines around it', () => {
    const { text: t } = pastExport({ session: sess, source: 'DD News', state, timeZone: 'UTC' });
    expect(t).toContain('Time: 12:34');
    expect(t).toContain('Transcript:');
    expect(t).toContain('> [12:34] GDP grew by 7 percent');
  });
  it('the PDF input carries the lines, kind, start and the choice (default: include)', () => {
    const a = pastPdfArgs({ session: sess, source: 'DD News', state, timeZone: 'UTC' });
    expect(a.lines).toBe(lines);
    expect(a).toMatchObject({ kind: 'recorded', startedAt: START, includeTranscript: true, link: 'https://www.youtube.com/watch?v=abcdefghijk' });
    expect(pastPdfArgs({ session: sess, source: 'DD News', state, includeTranscript: false }).includeTranscript).toBe(false);
  });
  it('a session without lines passes none and never asks for a transcript', () => {
    const a = pastPdfArgs({ session: sess, source: 's', state: detail({ lines: [] }) });
    expect(a.lines).toEqual([]);
    expect(a.includeTranscript).toBe(false);
  });
});
