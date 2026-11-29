// F344 T6 / F427: the transcript tab of the fact-check panel (split out of FactCheckPanel.jsx, F439).
import { useEffect, useRef, useState } from 'react';
import { HighlightedText, TRANSCRIPT_TEXT, TranscriptBar, timesNote, useTranscriptTools } from './TranscriptTools.jsx';
import { useAnnounce } from './announce.jsx';
import { lineTime } from './timeline.js';

// How long a "See in transcript" highlight stays (it also clears on the next press, key, wheel or search).
const HIGHLIGHT_MS = 6000;

// F427: a time (the video time, or the time of day) before a line or on a claim card. A button that moves the video
// only when the page said it can (`seek` is then a function) and the time has a position; otherwise plain text.
export function TimeLabel({ label, seconds, seek, className, say }) {
  if (!label) return null;
  if (typeof seek === 'function' && typeof seconds === 'number') {
    return (
      <button
        type="button" className={`${className} fc-time-btn`} data-fc="seek" aria-label={`Go to ${label} in the video`}
        onClick={() => { seek(seconds); say(`Moved the video to ${label}.`); }}
      >
        {label}
      </button>
    );
  }
  return <span className={className}>{label}</span>;
}

// A line's text with the matching search text marked and, for a "See in transcript" line, the claim's quote marked.
export function LineText({ text, query, range }) {
  if (!range) return <HighlightedText text={text} query={query} />;
  return (
    <>
      <HighlightedText text={text.slice(0, range.start)} query={query} />
      <mark className="fc-mark fc-mark--claim">{text.slice(range.start, range.end)}</mark>
      <HighlightedText text={text.slice(range.end)} query={query} />
    </>
  );
}

// Keeps the newest line in view until the reader scrolls up; a button brings them back. A search box,
// Copy and Download work on the lines held here (B2): a typed phrase narrows the view only, and new lines
// keep arriving and keep being matched.
// F427: each line carries its time (kind: 'recorded' the video time, 'live' the time of day, the zone said once in
// the bar), the newest is marked while live, a line that produced a claim carries that claim's verdict marker
// (`markers`: seq -> [{ id, text, badge }]), and `target` ({ seq, range, token }, from "See in transcript") scrolls
// to a line, highlights it and puts focus on it until the next press, key, wheel, search or HIGHLIGHT_MS.
export function Transcript({
  lines, emptyText, listening = false, visible = true, title = '', date = null, kind = null, startedAt = null, timeZone = undefined,
  live = false, canSeek = false, onSeekTo = null, markers = null, onOpenClaim = null, target = null,
}) {
  const box = useRef(null);
  const follow = useRef(true);
  const [away, setAway] = useState(false);
  const [marked, setMarked] = useState(null);
  const times = lines.map((l) => lineTime(l, { kind, timeZone }));
  const rows = lines.map((l, i) => ({ key: l.seq, time: times[i].label, seconds: times[i].seconds, text: l.text, line: l }));
  const say = useAnnounce();
  const tools = useTranscriptTools({ lines: rows, title, date, say, timeZone, srt: lines.length ? { lines, kind, startedAt } : null });
  const searching = tools.query.trim() !== '';
  const shown = tools.shown;
  const seek = canSeek === true && kind === 'recorded' && typeof onSeekTo === 'function' ? onSeekTo : null;
  const newestSeq = lines.length ? lines[lines.length - 1].seq : null;
  const tail = shown.length ? `${shown.length}:${shown[shown.length - 1].text.length}:${listening && !searching ? 'l' : ''}:${searching ? tools.query : ''}` : `:${tools.query}`;
  useEffect(() => {
    const el = box.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [tail, visible]);
  const endMark = () => setMarked((m) => (m && m.on ? { ...m, on: false } : m));
  // A new "See in transcript" request: the search is cleared (it could hide the line) and the line is marked...
  const targetToken = target?.token;
  useEffect(() => {
    if (!target) return;
    tools.setQuery('');
    setMarked({ ...target, on: true });
    // Runs for a new request only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetToken]);
  // ...then, once it is drawn, centred in the box (the page does not move), given focus, and the mark timed out.
  const markToken = marked?.token;
  useEffect(() => {
    if (!marked) return undefined;
    const region = box.current;
    const el = region?.querySelector?.(`[data-seq="${marked.seq}"]`);
    if (el) {
      follow.current = false;
      region.scrollTop += el.getBoundingClientRect().top - region.getBoundingClientRect().top - (region.clientHeight - el.getBoundingClientRect().height) / 2;
      el.focus?.({ preventScroll: true });
    }
    const timer = setTimeout(endMark, HIGHLIGHT_MS);
    return () => clearTimeout(timer);
    // Runs for a new mark only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markToken]);
  useEffect(() => { if (searching) endMark(); }, [searching]);
  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    follow.current = near;
    setAway(!near);
  };
  const jump = () => {
    const el = box.current;
    follow.current = true;
    if (el) el.scrollTop = el.scrollHeight;
    setAway(false);
  };
  return (
    <>
      {lines.length > 0 ? <TranscriptBar tools={tools} total={lines.length} note={kind === 'live' ? timesNote(timeZone) : ''} /> : null}
      <div className="fc-transcript-wrap">
        <div
          className="fc-transcript" role="region" aria-label="Transcript" aria-live="off" tabIndex={0} ref={box} onScroll={onScroll}
          onPointerDown={endMark} onKeyDown={endMark} onWheel={endMark}
        >
          {lines.length === 0 ? <p className="fc-empty">{emptyText}</p> : null}
          {tools.noMatch ? <p className="fc-empty">{`${TRANSCRIPT_TEXT.noMatch}. Clear the search to see every line.`}</p> : null}
          {shown.map((l) => {
            const on = marked?.on === true && marked.seq === l.key;
            const classes = `fc-line${live && l.key === newestSeq ? ' fc-line--newest' : ''}${on ? ' fc-line--target' : ''}`;
            return (
              <p className={classes} dir="auto" key={l.key} data-seq={l.key} tabIndex={marked?.seq === l.key ? -1 : undefined}>
                <TimeLabel label={l.time} seconds={l.seconds} seek={seek} className="fc-line-time" say={say} />
                {(markers?.get(l.key) ?? []).map((m) => (
                  <button
                    type="button" key={m.id} className={`fc-line-mark fc-line-mark--${m.badge.key}`} data-fc="line-claim" data-claim={m.id}
                    aria-label={`${m.badge.label}: show the claim ${m.text}`} title="Show the claim" onClick={() => onOpenClaim?.(m.id)}
                  >
                    <span className="fc-glyph" aria-hidden="true">{m.badge.glyph}</span>
                  </button>
                ))}
                <LineText text={l.text} query={tools.query} range={on ? marked.range : null} />
              </p>
            );
          })}
          {lines.length > 0 && listening && !searching ? <p className="fc-listening" aria-hidden="true" key="listening">Listening…</p> : null}
        </div>
        {away ? <button type="button" className="ltv-action-btn fc-btn fc-jump" onClick={jump}>Jump to latest</button> : null}
      </div>
    </>
  );
}
