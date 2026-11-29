// F428 P: what pressing things does in an opened past session (real state through hookHarness.js; children are
// not rendered, the elements the components return are read).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { elements, harness } from '../hookHarness.js';

const say = vi.fn();
vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('./announce.jsx', async (importOriginal) => ({ ...(await importOriginal()), useAnnounce: () => say }));
vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
const { Detail, PastTranscript } = await import('./PastSessions.jsx');
const { PdfButton, ExportButton } = await import('./ClaimExport.jsx');
const { TranscriptBar } = await import('./TranscriptTools.jsx');
const { ClaimCard } = await import('./FactCheckPanel.jsx');

const START = Date.parse('2026-11-18T10:00:00Z');
const session = (over = {}) => ({ id: 's1', video_id: 'abcdefghijk', channel_id: 'dd-news', video_kind: 'recorded', started_at: '2026-11-18T10:00:00Z', minutes_used: 5, ...over });
const lines = [
  { seq: 0, text: 'Good evening', startMs: 0, atMs: START, videoS: 5 },
  { seq: 1, text: 'GDP grew by 7 percent', startMs: 12000, atMs: START + 12000, videoS: 754 },
];
const claim = (over = {}) => ({
  id: 'c1', quote: 'grew by 7 percent', claim_en: 'GDP grew 7 percent', kind: 'claim', status: 'checked', verdict: 'supported', reason: 'r',
  sources: [], checked_at: null, lineSeqs: [1], atMs: START + 12000, videoS: 754, ...over,
});
const state = (over = {}) => ({ phase: 'ready', claims: [claim()], capped: false, lines, linesPhase: 'ready', ...over });
const all = (out) => [...elements(out)];
const find = (out, type) => all(out).find((e) => e.type === type);
const detail = (over = {}, s = session()) => harness.render(Detail, { session: s, state: state(over), past: {}, source: 'DD News' });

let files; let anchor;
beforeEach(() => {
  harness.reset(); say.mockClear(); files = [];
  anchor = { click: vi.fn(), remove: vi.fn(), style: {} };
  vi.stubGlobal('document', { createElement: () => { files.push(anchor); return anchor; }, body: { appendChild: vi.fn() }, getElementById: () => null });
  vi.stubGlobal('window', { dispatchEvent: () => true, matchMedia: () => ({ matches: false }) });
  vi.stubGlobal('URL', { createObjectURL: (b) => { anchor.blob = b; return 'blob:x'; }, revokeObjectURL: vi.fn() });
});
afterEach(() => { harness.refFactory = null; vi.unstubAllGlobals(); });

describe('the downloads of the saved transcript', () => {
  const tools = (kind, s = session({ video_kind: kind })) => {
    const out = harness.render(PastTranscript, { lines, kind, startedAt: START, title: 'DD News', date: s.started_at, timeZone: 'UTC' });
    return find(out, TranscriptBar).props.tools;
  };

  it('Download saves the timed text under the transcript file name, with the session day', async () => {
    tools('recorded').download();
    expect(anchor.download).toBe('transcript-DD-News-2026-11-18.txt');
    const body = await anchor.blob.text();
    expect(body).toContain('[0:05] Good evening');
    expect(body).toContain('[12:34] GDP grew by 7 percent');
    expect(say).toHaveBeenCalledWith('Transcript downloaded.');
  });

  it('Download subtitles saves a .srt with the recorded video times', async () => {
    tools('recorded').downloadSrt();
    expect(anchor.download).toBe('transcript-DD-News-2026-11-18.srt');
    const body = await anchor.blob.text();
    expect(body).toContain('00:00:05,000 -->');
    expect(body).toContain('Good evening');
    expect(say).toHaveBeenCalledWith('Subtitles downloaded.');
  });

  it('a live session\'s subtitles start with the "Recorded live from" cue', async () => {
    tools('live').downloadSrt();
    expect(await anchor.blob.text()).toContain('Recorded live from 10:00:00 UTC on 2026-11-18');
  });

  it('the bar carries the zone sentence for a live session only', () => {
    const note = (kind) => find(harness.render(PastTranscript, { lines, kind, startedAt: START, title: 'T', date: '2026-11-18', timeZone: 'UTC' }), TranscriptBar).props.note;
    expect(note('live')).toBe('Times are UTC');
    harness.reset();
    expect(note('recorded')).toBe('');
  });
});

describe('See in transcript', () => {
  it('marks the claim\'s line and its quote in the transcript', () => {
    let out = detail();
    const cardEl = all(out).find((e) => e.type === ClaimCard);
    expect(typeof cardEl.props.onSeeTranscript).toBe('function');
    cardEl.props.onSeeTranscript();
    out = detail();
    const t = all(out).find((e) => e.type === PastTranscript);
    expect(t.props.target).toMatchObject({ seq: 1, range: { start: 4, end: 21 }, token: 1 });
  });

  it('a claim without a line has no handler; the card is given the session kind for its time', () => {
    const out = detail({ claims: [claim({ lineSeqs: [] })] });
    const cardEl = all(out).find((e) => e.type === ClaimCard);
    expect(cardEl.props.onSeeTranscript).toBeNull();
    expect(cardEl.props.timing).toMatchObject({ kind: 'recorded' });
  });
});

describe('a failed read of the lines', () => {
  it('has a Try again button that re-reads the session through retryDetail', () => {
    const retryDetail = vi.fn();
    const out = harness.render(Detail, { session: session(), state: state({ lines: [], linesPhase: 'error' }), past: { retryDetail }, source: 'DD News' });
    const btns = all(out).filter((e) => e.props?.['data-pst'] === 'retry-lines');
    expect(btns).toHaveLength(1);
    expect(btns[0].type).toBe('button');
    btns[0].props.onClick();
    expect(retryDetail).toHaveBeenCalledWith('s1');
  });
});

describe('the PDF choice', () => {
  const pdfArgs = (out) => find(out, PdfButton).props.build();
  const box = (out) => all(out).find((e) => e.type === 'input' && e.props.type === 'checkbox');

  it('includes the transcript by default and not when the box is unticked', () => {
    let out = detail();
    expect(box(out).props.checked).toBe(true);
    expect(pdfArgs(out)).toMatchObject({ includeTranscript: true, kind: 'recorded', startedAt: START, lines });
    box(out).props.onChange({ target: { checked: false } });
    out = detail();
    expect(box(out).props.checked).toBe(false);
    expect(pdfArgs(out).includeTranscript).toBe(false);
  });

  it('the Export button builds the file with the claim time and lines', () => {
    const out = detail();
    const { name, text } = find(out, ExportButton).props.build();
    expect(name).toMatch(/^fact-check-DD-News-2026-11-18\.txt$/);
    expect(text).toContain('Transcript:');
  });

  it('the box is labelled with the live panel\'s words and classes', () => {
    const label = all(detail()).find((e) => e.type === 'label');
    expect(label.props.className).toBe('fc-check fc-check--row');
    expect(label.props.children).toContain('Include full transcript in the PDF');
  });
});
