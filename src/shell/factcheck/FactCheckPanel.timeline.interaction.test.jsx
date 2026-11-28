// F427 T2: what pressing things does (real state and effects, hookHarness.js): seek, "See in transcript" and its
// highlight, the verdict marker, the subtitles download, "Include full transcript". Children are not rendered; the
// elements the components return are read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from '../hookHarness.js';

const say = vi.fn();
vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('./announce.jsx', async (importOriginal) => ({ ...(await importOriginal()), createAnnouncer: () => ({ say, attach: () => () => {} }), useAnnounce: () => say }));
vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
const { PanelBody, Claims, Transcript, ClaimCard, TimeLabel, LineText } = await import('./FactCheckPanel.jsx');
const { renderToStaticMarkup } = await import('react-dom/server');
const { RovingTabs } = await import('./FactCheckTabs.jsx');
const { ExportButton, PdfButton } = await import('./ClaimExport.jsx');
const { TranscriptBar, useTranscriptTools, TRANSCRIPT_TEXT } = await import('./TranscriptTools.jsx');

const noop = () => {};
const START = Date.parse('2026-11-29T09:02:00Z');
const lines = [
  { seq: 1, text: 'Good evening', startMs: 0, atMs: START, videoS: 5 },
  { seq: 2, text: 'GDP grew by 7 percent last year', startMs: 12000, atMs: START + 12000, videoS: 754 },
  { seq: 3, text: 'Thank you', startMs: 65000, atMs: START + 65000, videoS: null },
];
const claim = (over = {}) => ({
  id: 'c1', quote: 'grew by 7 percent', claim_en: 'GDP grew 7 percent', kind: 'claim', status: 'checked', verdict: 'supported', reason: 'r',
  sources: [], checked_at: null, lineSeqs: [2], atMs: START + 12000, videoS: 754, ...over,
});
const view = (over = {}) => ({
  flag: { available: true, creditsPerMinute: 500, recheckCredits: null, userId: 'u' }, supported: true, ready: true, announcement: '', balance: 1000, rechecks: {},
  session: {
    status: 'running', sessionId: 's', minutesBought: 5, creditsPerMinute: 500, creditsHeld: 2500, secondsLeft: 200, startedAt: START, videoKind: 'recorded',
    transcript: lines, claims: [claim()], silentFor: 0, skippedPieces: 0, droppedTurns: 0, budgetReached: false, final: null, endReason: null, error: null, ...over,
  },
});
const props = (v, extra = {}) => ({ view: v, isMuted: false, onUnmute: noop, onConfirm: noop, onCancel: noop, onStop: noop, onRetry: noop, onDismiss: noop, ...extra });
const all = (out) => [...elements(out)];
const find = (out, type) => all(out).find((e) => e.type === type);
const byFc = (out, name) => all(out).find((e) => e.props?.['data-fc'] === name);
const card = { focus: vi.fn(), scrollIntoView: vi.fn() };

beforeEach(() => {
  harness.reset(); say.mockClear(); card.focus.mockClear(); card.scrollIntoView.mockClear();
  vi.useFakeTimers();
  globalThis.document = { getElementById: (id) => (id === 'fc-claim-c1' ? card : null), activeElement: null };
  globalThis.window = { matchMedia: () => ({ matches: false }), dispatchEvent: () => true };
});
afterEach(() => { harness.refFactory = null; vi.useRealTimers(); vi.unstubAllGlobals(); delete globalThis.document; delete globalThis.window; });

describe('seek', () => {
  const tProps = (extra = {}) => ({ lines, kind: 'recorded', visible: true, emptyText: '', title: 'T', date: '2026-11-29', timeZone: 'Asia/Kolkata', ...extra });
  // TimeLabel is a child component: its element is found, then drawn, to reach the button it makes.
  const seekBtns = (out) => all(out).filter((e) => e.type === TimeLabel).map((e) => TimeLabel(e.props)).filter((b) => b.props?.['data-fc'] === 'seek');
  it('pressing a line time moves the video to that second and says so', () => {
    const seeks = [];
    const out = harness.render(Transcript, tProps({ canSeek: true, onSeekTo: (s) => seeks.push(s) }));
    const btns = seekBtns(out);
    expect(btns).toHaveLength(2); // the third line has no video position
    btns[1].props.onClick();
    expect(seeks).toEqual([754]);
    expect(say).toHaveBeenCalledWith('Moved the video to 12:34.');
  });
  it('never seeks, and draws no button, without both canSeek and onSeekTo', () => {
    const seeks = [];
    for (const extra of [{}, { canSeek: true }, { onSeekTo: (s) => seeks.push(s) }, { canSeek: false, onSeekTo: (s) => seeks.push(s) }]) {
      harness.reset();
      expect(seekBtns(harness.render(Transcript, tProps(extra)))).toHaveLength(0);
    }
    expect(seeks).toEqual([]);
  });
  it('a claim time seeks to the claim\'s second', () => {
    const seeks = [];
    const out = harness.render(ClaimCard, { claim: claim(), timing: { kind: 'recorded', seek: (s) => seeks.push(s) } });
    seekBtns(out)[0].props.onClick();
    expect(seeks).toEqual([754]);
  });
  it('the panel passes the seek only when told it may', () => {
    const seeks = [];
    let out = harness.render(PanelBody, props(view(), { canSeek: true, onSeekTo: (s) => seeks.push(s) }));
    find(out, Claims).props.timing.seek(61);
    expect(seeks).toEqual([61]);
    harness.reset();
    out = harness.render(PanelBody, props(view(), { canSeek: false, onSeekTo: (s) => seeks.push(s) }));
    expect(find(out, Claims).props.timing.seek).toBeNull();
    expect(find(out, Transcript).props.onSeekTo).toBeFalsy();
  });
});

describe('See in transcript', () => {
  it('opens the Transcript tab and hands the line and the quote to the transcript', () => {
    let out = harness.render(PanelBody, props(view()));
    expect(find(out, RovingTabs).props.active).toBe('claims');
    find(out, Claims).props.onSeeInTranscript(claim());
    out = harness.render(PanelBody, props(view()));
    expect(find(out, RovingTabs).props.active).toBe('transcript');
    expect(find(out, Transcript).props.target).toEqual({ seq: 2, range: { start: 4, end: 21 }, token: 1 });
  });
  it('a quote that cannot be found highlights the whole line (no range)', () => {
    let out = harness.render(PanelBody, props(view()));
    find(out, Claims).props.onSeeInTranscript(claim({ quote: 'nothing like it' }));
    out = harness.render(PanelBody, props(view()));
    expect(find(out, Transcript).props.target).toMatchObject({ seq: 2, range: null });
  });
  it('is offered by a card only when the claim has a line', () => {
    const seeable = harness.render(ClaimCard, { claim: claim(), onSeeTranscript: noop });
    expect(byFc(seeable, 'see-transcript')).toBeTruthy();
    harness.reset();
    expect(byFc(harness.render(ClaimCard, { claim: claim() }), 'see-transcript')).toBeUndefined();
  });

  describe('in the transcript', () => {
    const box = { querySelector: vi.fn(), clientHeight: 100, scrollTop: 0, scrollHeight: 0, // the stub's rectangles do not move with scrollTop, so following the tail (scrollHeight) is 0 here
     getBoundingClientRect: () => ({ top: 0 }) };
    const lineEl = { focus: vi.fn(), getBoundingClientRect: () => ({ top: 300, height: 20 }) };
    const tProps = (extra = {}) => ({ lines, kind: 'recorded', visible: true, emptyText: '', title: 'T', date: '2026-11-29', live: false, ...extra });
    const target = { seq: 2, range: { start: 4, end: 21 }, token: 1 };
    beforeEach(() => {
      box.scrollTop = 0; box.querySelector.mockReset(); lineEl.focus.mockReset();
      box.querySelector.mockImplementation((q) => (q === '[data-seq="2"]' ? lineEl : null));
      harness.refFactory = () => box;
    });
    const html = (out) => all(out).filter((e) => typeof e.type === 'string');
    // The quote is drawn by LineText (a child component): its element for the marked line carries the range.
    const mark = (out) => all(out).find((e) => e.type === LineText && e.props.range);
    const lineP = (out, seq) => html(out).find((e) => e.type === 'p' && e.props['data-seq'] === seq);

    it('highlights the quote, scrolls the line to the middle and focuses it', () => {
      const out = harness.render(Transcript, tProps({ target }));
      expect(renderToStaticMarkup(<LineText {...mark(out).props} />)).toBe('GDP <mark class="fc-mark fc-mark--claim">grew by 7 percent</mark> last year');
      expect(lineP(out, 2).props.className).toContain('fc-line--target');
      expect(lineP(out, 2).props.tabIndex).toBe(-1);
      expect(box.scrollTop).toBe(300 - (100 - 20) / 2);
      expect(lineEl.focus).toHaveBeenCalledWith({ preventScroll: true });
    });
    it('marks the whole line when there is no range', () => {
      const out = harness.render(Transcript, tProps({ target: { ...target, range: null } }));
      expect(mark(out)).toBeUndefined();
      expect(lineP(out, 2).props.className).toContain('fc-line--target');
    });
    it('clears after a few seconds, keeping the line focusable so focus is not lost', () => {
      let out = harness.render(Transcript, tProps({ target }));
      vi.advanceTimersByTime(6000);
      out = harness.render(Transcript, tProps({ target }));
      expect(mark(out)).toBeUndefined();
      expect(lineP(out, 2).props.className).not.toContain('fc-line--target');
      expect(lineP(out, 2).props.tabIndex).toBe(-1);
    });
    it('clears on the next interaction: a press, a key, the wheel or typing a search', () => {
      for (const handler of ['onPointerDown', 'onKeyDown', 'onWheel']) {
        harness.reset();
        let out = harness.render(Transcript, tProps({ target }));
        const region = html(out).find((e) => e.props?.role === 'region');
        region.props[handler]({});
        out = harness.render(Transcript, tProps({ target }));
        expect(mark(out)).toBeUndefined();
      }
      harness.reset();
      let out = harness.render(Transcript, tProps({ target }));
      find(out, TranscriptBar).props.tools.setQuery('gdp');
      out = harness.render(Transcript, tProps({ target }));
      expect(mark(out)).toBeUndefined();
    });
    it('shows the line even when a search had hidden it, and stops following the newest line', () => {
      let out = harness.render(Transcript, tProps({ lines }));
      find(out, TranscriptBar).props.tools.setQuery('evening');
      out = harness.render(Transcript, tProps({ lines }));
      expect(html(out).filter((e) => e.type === 'p' && e.props['data-seq'] !== undefined)).toHaveLength(1);
      box.scrollTop = 0;
      out = harness.render(Transcript, tProps({ lines, target }));
      expect(find(out, TranscriptBar).props.tools.query).toBe('');
      expect(lineP(out, 2)).toBeTruthy();
      expect(box.scrollTop).toBe(300 - (100 - 20) / 2);
    });
    it('a second request for the same line highlights it again', () => {
      harness.render(Transcript, tProps({ target }));
      vi.advanceTimersByTime(6000);
      harness.render(Transcript, tProps({ target }));
      const out = harness.render(Transcript, tProps({ target: { ...target, token: 2 } }));
      expect(mark(out)).toBeTruthy();
    });
  });
});

describe('the verdict marker', () => {
  it('shows that claim in the Claims tab and brings its card into view', () => {
    let out = harness.render(PanelBody, props(view()));
    find(out, RovingTabs).props.onChange('transcript');
    out = harness.render(PanelBody, props(view()));
    const markers = find(out, Transcript).props.markers;
    expect(markers.get(2)).toEqual([expect.objectContaining({ id: 'c1' })]);
    expect(markers.has(1)).toBe(false);
    find(out, Transcript).props.onOpenClaim('c1');
    out = harness.render(PanelBody, props(view()));
    expect(find(out, RovingTabs).props.active).toBe('claims');
    expect(card.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(card.focus).toHaveBeenCalledTimes(1);
  });
  it('the marker button carries the claim\'s verdict label and calls onOpenClaim', () => {
    const opened = [];
    const markers = new Map([[2, [{ id: 'c1', text: 'GDP grew 7 percent', badge: { key: 'supported', glyph: '✓', label: 'Supported' } }]]]);
    const out = harness.render(Transcript, { lines, kind: 'recorded', visible: true, emptyText: '', markers, onOpenClaim: (id) => opened.push(id) });
    const btn = byFc(out, 'line-claim');
    expect(btn.props['aria-label']).toBe('Supported: show the claim GDP grew 7 percent');
    btn.props.onClick();
    expect(opened).toEqual(['c1']);
  });
});

describe('subtitles', () => {
  const Probe = (p) => useTranscriptTools({ lines: [{ key: 1, time: '0:05', text: 'Good evening' }], title: 'DD News', date: '2026-11-29', say, ...p });
  const stubDownload = () => {
    const a = { click: vi.fn(), remove: vi.fn(), style: {} };
    const Blob = vi.fn(function B(parts) { this.parts = parts; });
    vi.stubGlobal('document', { createElement: () => a, body: { appendChild: vi.fn() } });
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:1'), revokeObjectURL: vi.fn() });
    vi.stubGlobal('Blob', Blob);
    return { a, Blob };
  };
  it('saves a .srt of the timed lines named from the title and day', () => {
    const { a, Blob } = stubDownload();
    const tools = harness.render(Probe, { srt: { lines, kind: 'recorded', startedAt: START } });
    tools.downloadSrt();
    expect(a.download).toBe('transcript-DD-News-2026-11-29.srt');
    const srt = Blob.mock.calls[0][0][0];
    expect(srt.startsWith('1\n00:00:05,000 --> 00:00:12,000\nGood evening\n')).toBe(true);
    expect(srt).toContain('GDP grew by 7 percent last year');
    expect(say).toHaveBeenCalledWith(TRANSCRIPT_TEXT.srtDownloaded);
  });
  it('a live session starts with the cue that says when it was recorded', () => {
    const { Blob } = stubDownload();
    harness.render(Probe, { srt: { lines, kind: 'live', startedAt: START }, timeZone: 'Asia/Kolkata' }).downloadSrt();
    expect(Blob.mock.calls[0][0][0]).toContain('Recorded live from 14:32:00 IST on 2026-11-29');
  });
  it('is offered by the bar only when the hook has lines to make it from', () => {
    const plain = harness.render(Probe, {});
    expect(plain.downloadSrt).toBeUndefined();
    expect(all(TranscriptBar({ tools: { ...plain, shown: [] }, total: 1 })).some((e) => e.props?.['data-fc'] === 'tsrt')).toBe(false);
    harness.reset();
    const timed = harness.render(Probe, { srt: { lines, kind: 'recorded', startedAt: START } });
    const btn = all(TranscriptBar({ tools: { ...timed, shown: [] }, total: 1 })).find((e) => e.props?.['data-fc'] === 'tsrt');
    expect(btn.props.children).toBe('Download subtitles (.srt)');
  });
  it('the bar says the zone once for a live transcript', () => {
    const tools = { query: '', setQuery() {}, shown: [], noMatch: false, copy() {}, download() {} };
    const note = all(TranscriptBar({ tools, total: 1, note: 'Times are IST' })).find((e) => e.props?.className === 'fc-tsearch-note');
    expect(note.props.children).toBe('Times are IST');
  });
  it('the panel hands the hook the lines, the kind and the start', () => {
    const out = harness.render(PanelBody, props(view({ videoKind: 'live' })));
    expect(find(out, Transcript).props).toMatchObject({ lines, kind: 'live', startedAt: START });
  });
});

describe('the ended exports', () => {
  const ended = () => view({ status: 'ended', endReason: 'time', final: { minutes_used: 2 } });
  const build = (out) => find(out, PdfButton).props.build();
  it('the PDF gets the lines, the kind, the start and includeTranscript true by default', () => {
    const out = harness.render(PanelBody, props(ended()));
    expect(build(out)).toMatchObject({ lines, kind: 'recorded', startedAt: START, includeTranscript: true });
  });
  it('unticking "Include full transcript" turns includeTranscript off, and ticking it again on', () => {
    let out = harness.render(PanelBody, props(ended()));
    const box = () => all(out).find((e) => e.type === 'input' && e.props.type === 'checkbox');
    expect(box().props.checked).toBe(true);
    box().props.onChange({ target: { checked: false } });
    out = harness.render(PanelBody, props(ended()));
    expect(box().props.checked).toBe(false);
    expect(build(out).includeTranscript).toBe(false);
    box().props.onChange({ target: { checked: true } });
    out = harness.render(PanelBody, props(ended()));
    expect(build(out).includeTranscript).toBe(true);
  });
  it('the text export has the times: video time recorded, clock time live', () => {
    const exported = (v, extra) => find(harness.render(PanelBody, props(v, extra)), ExportButton).props.build();
    expect(exported(ended()).text).toContain('0:05');
    harness.reset();
    const live = exported({ ...ended(), session: { ...ended().session, videoKind: 'live' } }, { timeZone: 'Asia/Kolkata' });
    expect(live.text).toContain('14:32:12');
  });
});
