// F427 T2: the timed transcript in the panel (static markup): times on lines, the zone said once, the newest line,
// claim times, "See in transcript", verdict markers, seek buttons only with canSeek and onSeekTo, the price line out
// of the body, the same head when a session ends, the "Include full transcript" box.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { FactCheckPanel } from './FactCheckPanel.jsx';

const START = Date.parse('2026-11-29T09:02:00Z'); // 14:32:00 IST
const lines = [
  { seq: 1, text: 'Good evening', startMs: 0, atMs: START, videoS: 5 },
  { seq: 2, text: 'GDP grew by 7 percent last year', startMs: 12000, atMs: START + 12000, videoS: 754 },
  { seq: 3, text: 'Thank you', startMs: 65000, atMs: START + 65000, videoS: 3723 },
];
const claim = (over = {}) => ({
  id: 'c1', quote: 'grew by 7 percent', claim_en: 'GDP grew 7 percent', kind: 'claim', status: 'checked', verdict: 'supported', reason: 'r',
  sources: [], checked_at: null, lineSeqs: [2], atMs: START + 12000, videoS: 754, ...over,
});
const session = (over = {}) => ({
  status: 'running', sessionId: 's', minutesBought: 5, creditsPerMinute: 500, creditsHeld: 2500, secondsLeft: 200, startedAt: START, videoKind: 'recorded',
  transcript: lines, claims: [claim()], silentFor: 0, skippedPieces: 0, droppedTurns: 0, budgetReached: false, final: null, endReason: null, error: null, ...over,
});
const view = (over = {}) => ({
  flag: { available: true, creditsPerMinute: 500, recheckCredits: null, userId: 'u' }, supported: true, ready: true, announcement: '', balance: 1000, rechecks: {},
  session: session(over),
});
const noop = () => {};
const render = (v, props = {}) => renderToStaticMarkup(
  <FactCheckPanel view={v} isMuted={false} onUnmute={noop} onConfirm={noop} onCancel={noop} onStop={noop} onRetry={noop} onDismiss={noop} {...props} />,
);
const part = (html, id) => { const at = html.indexOf(`id="fc-panel-${id}"`); const next = html.indexOf('class="fc-work"', at + 10); return html.slice(at, next < 0 ? undefined : next); };
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

describe('times on the transcript lines', () => {
  it('a recorded session shows the video time before each line, and no zone', () => {
    const t = part(render(view()), 'transcript');
    expect(t).toMatch(/<span class="fc-line-time">0:05<\/span>/);
    expect(t).toMatch(/<span class="fc-line-time">12:34<\/span>/);
    expect(t).toMatch(/<span class="fc-line-time">1:02:03<\/span>/);
    expect(text(t)).not.toContain('Times are');
  });
  it('a live session shows the time of day and says the zone once, in the transcript bar', () => {
    const t = part(render(view({ videoKind: 'live' }), { timeZone: 'Asia/Kolkata' }), 'transcript');
    expect(t).toMatch(/<span class="fc-line-time">14:32:00<\/span>/);
    expect(t).toMatch(/<span class="fc-line-time">14:32:12<\/span>/);
    expect(t.match(/Times are IST/g)).toHaveLength(1);
    expect(t.match(/>IST</g)).toBeNull(); // not on every line
  });
  it('marks only the newest line, only while the session runs', () => {
    const live = part(render(view({ videoKind: 'live' }), { timeZone: 'Asia/Kolkata' }), 'transcript');
    expect(live.match(/fc-line--newest/g)).toHaveLength(1);
    expect(live.indexOf('fc-line--newest')).toBeGreaterThan(live.indexOf('Thank you') - 200);
    expect(live.slice(live.indexOf('fc-line--newest'))).toContain('Thank you');
    expect(part(render(view({ status: 'ended', videoKind: 'live', endReason: 'time', final: { minutes_used: 1 } })), 'transcript')).not.toContain('fc-line--newest');
  });
  it('shows no label for a line with no known time', () => {
    const t = part(render(view({ videoKind: 'live', transcript: [{ seq: 1, text: 'Hello' }] })), 'transcript');
    expect(t).not.toContain('fc-line-time');
  });
});

describe('seek', () => {
  const seekButtons = (html) => html.match(/<button[^>]*data-fc="seek"[^>]*>[^<]*<\/button>/g) || [];
  it('with canSeek and onSeekTo a line time and a claim time are buttons', () => {
    const html = render(view(), { canSeek: true, onSeekTo: noop });
    const lineBtns = seekButtons(part(html, 'transcript'));
    expect(lineBtns).toHaveLength(3);
    expect(lineBtns[1]).toMatch(/aria-label="Go to 12:34 in the video"[^>]*>12:34</);
    expect(seekButtons(part(html, 'claims'))).toHaveLength(1);
  });
  it('without canSeek, or without onSeekTo, the times are plain text', () => {
    for (const props of [{}, { canSeek: false, onSeekTo: noop }, { canSeek: true }, { canSeek: true, onSeekTo: 'x' }]) {
      expect(seekButtons(render(view(), props))).toHaveLength(0);
    }
    expect(part(render(view(), { canSeek: true }), 'claims')).toContain('12:34');
  });
  it('a time with no video position has no button', () => {
    const html = render(view({ transcript: [{ seq: 1, text: 'Hello', startMs: 4000, atMs: START + 4000, videoS: null }], claims: [claim({ lineSeqs: [1], videoS: null })] }), { canSeek: true, onSeekTo: noop });
    expect(seekButtons(html)).toHaveLength(0);
    expect(part(html, 'transcript')).toContain('0:04');
  });
  it('a live session never has seek buttons, even when told it may', () => {
    expect(seekButtons(render(view({ videoKind: 'live' }), { canSeek: true, onSeekTo: noop }))).toHaveLength(0);
  });
});

describe('claim cards', () => {
  it('show their time for a recorded session and for a live one', () => {
    expect(text(part(render(view()), 'claims'))).toContain('At 12:34');
    expect(text(part(render(view({ videoKind: 'live' }), { timeZone: 'Asia/Kolkata' }), 'claims'))).toContain('At 14:32:12');
  });
  it('have "See in transcript" when the claim has a line, and not when it has none', () => {
    const withLine = part(render(view()), 'claims');
    // F549: an icon button in the card's foot, named by its label and titled "See in transcript".
    expect(withLine).toMatch(/<button[^>]*class="fc-toolbtn fc-see-btn"[^>]*data-fc="see-transcript"[^>]*data-claim="c1"[^>]*title="See in transcript"[^>]*><svg/);
    expect(withLine).toMatch(/aria-label="See in transcript: GDP grew 7 percent"/);
    expect(part(render(view({ claims: [claim({ lineSeqs: [99] })] })), 'claims')).not.toContain('see-transcript');
    expect(part(render(view({ claims: [claim({ lineSeqs: undefined })] })), 'claims')).not.toContain('see-transcript');
  });
  // F549: a card with nothing for its foot (Not checkable: no sources, no time checked, no Copy) keeps See in transcript
  // beside the claim, so the icon takes no row of its own; a checked card keeps it in the foot.
  it('sit beside the claim on a card that has no foot, and in the foot otherwise', () => {
    const quiet = part(render(view({ claims: [claim({ status: 'not_checkable', verdict: null, reason: null, sources: [], checked_at: null })] })), 'claims');
    expect(quiet).toMatch(/<div class="fc-claim-row"><p class="fc-claim"[^>]*>GDP grew 7 percent<\/p><button[^>]*data-fc="see-transcript"/);
    expect(quiet).not.toContain('fc-card-actions');
    const checked = part(render(view()), 'claims');
    expect(checked).not.toContain('fc-claim-row');
    expect(checked.indexOf('data-fc="see-transcript"')).toBeGreaterThan(checked.indexOf('class="fc-card-actions"'));
  });
});

describe('verdict markers on the lines', () => {
  it('the line that produced a claim has a marker with its verdict; the others have none', () => {
    const t = part(render(view()), 'transcript');
    expect(t.match(/data-fc="line-claim"/g)).toHaveLength(1);
    expect(t).toMatch(/<button[^>]*class="fc-line-mark fc-line-mark--supported"[^>]*data-claim="c1"/);
    expect(t).toMatch(/aria-label="Supported: show the claim GDP grew 7 percent"/);
    const row = t.slice(t.indexOf('data-seq="2"'), t.indexOf('data-seq="3"'));
    expect(row).toContain('line-claim');
    expect(t.slice(t.indexOf('data-seq="1"'), t.indexOf('data-seq="2"'))).not.toContain('line-claim');
  });
});

describe('the transcript downloads', () => {
  it('offers the subtitles beside the text download, only where there is a transcript', () => {
    const t = part(render(view()), 'transcript');
    expect(t).toMatch(/data-fc="tdownload"[^>]*>Download</);
    expect(t).toMatch(/data-fc="tsrt"[^>]*>Download subtitles \(\.srt\)</);
    expect(render(view({ transcript: [] }))).not.toContain('data-fc="tsrt"');
  });
});

describe('the price line', () => {
  it('is not in the scrolling body; it is Stop\'s title and description, and on the Summary tab', () => {
    const html = render(view());
    const body = html.slice(html.indexOf('class="fc-body"'), html.indexOf('class="fc-foot"'));
    const claimsAndTranscript = part(html, 'claims') + part(html, 'transcript');
    expect(claimsAndTranscript).not.toContain('credits a minute');
    expect(body.match(/credits a minute/g)).toHaveLength(1); // the summary tab only
    expect(part(html, 'summary')).toContain('500 credits a minute · 2,500 credits held');
    expect(html).toMatch(/<button[^>]*data-fc="stop"[^>]*title="500 credits a minute · 2,500 credits held"/);
    expect(html).toMatch(/<button[^>]*data-fc="stop"[^>]*aria-description="500 credits a minute · 2,500 credits held"/);
  });
  it('is not there at all before the server has priced the session', () => {
    expect(render(view({ creditsPerMinute: null, creditsHeld: null }))).not.toContain('credits a minute');
  });
});

describe('a session ending does not change the head', () => {
  const head = (html) => html.slice(html.indexOf('<header'), html.indexOf('</header>'));
  const ended = () => render(view({ status: 'ended', endReason: 'time', final: { minutes_used: 5, credits_charged: 2500, balance: 100 } }));
  it('keeps the compact head: a screen-reader-only title and status, the 3px line, no visible status or block text', () => {
    for (const html of [render(view()), ended()]) {
      const h = head(html);
      expect(h).toMatch(/^<header class="fc-head fc-head--live"><h3 id="fc-title" class="fc-title fc-sr"/);
      expect(h).toContain('class="fc-block fc-block--line"');
      expect(h).not.toContain('fc-block-text');
      expect(h).not.toMatch(/class="fc-status /);
      expect(h).toContain('<div class="fc-toprow">');
    }
  });
  it('the ended head says "Ended" in the slot the running controls had, once visibly', () => {
    const h = head(ended());
    expect(h).toMatch(/<span class="fc-ended-tag" aria-hidden="true">Ended<\/span>/);
    expect(h).not.toMatch(/data-fc="stop"|fc-clock|data-fc="link"/);
    expect(h).toContain('<p class="fc-sr">Ended</p>');
  });
  it('the progress bar still reads out the time used', () => {
    expect(head(ended())).toContain('aria-valuetext="5 of 5 minutes used"');
  });
});

describe('the ended exports', () => {
  const ended = (over = {}) => render(view({ status: 'ended', endReason: 'time', final: { minutes_used: 2 }, ...over }));
  // F549: the box became the first item of the Download list: "PDF with full transcript", then "PDF, claims only".
  it('Download offers the PDF with the full transcript first, then the claims only, then the text file', () => {
    const html = ended();
    expect(html).not.toContain('type="checkbox"');
    const order = ['data-fc="pdf-transcript"', 'data-fc="pdf"', 'data-fc="export"'].map((n) => html.indexOf(n));
    expect(order.every((i) => i > html.indexOf('data-fc="download"'))).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain('>PDF with full transcript<');
    expect(html).toContain('>PDF, claims only<');
  });
  it('offers a plain PDF when there is no transcript to include', () => {
    const html = ended({ transcript: [] });
    expect(html).not.toContain('full transcript');
    expect(html).toMatch(/data-fc="pdf">PDF</);
  });
});

describe('the start screen in the YouTube window mode (external)', () => {
  const choosing = () => view({ status: 'choosing', transcript: [], claims: [], creditsPerMinute: null, creditsHeld: null });
  it('says to choose the YouTube window\'s tab with "Also share tab audio" when external', () => {
    const t = text(render(choosing(), { external: true }));
    expect(t).toContain('Choose the YouTube window’s tab');
    expect(t).toContain('Also share tab audio');
    expect(t).not.toContain('share this tab’s audio');
  });
  it('keeps the old line otherwise', () => {
    for (const props of [{}, { external: false }]) expect(text(render(choosing(), props))).toContain('Your browser will ask to share this tab’s audio.');
  });
});
