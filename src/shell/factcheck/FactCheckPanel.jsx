// F344 T6: the Live TV fact-check panel. A function of the view the controller publishes, so every
// state can be rendered without a network or a browser capture. ADR 0006 holds: the panel shows
// only text a provider returned and verdicts a check returned; where there is nothing it says so.
// Styles: factCheck.css is pulled in by liveTv.css (@import), because a lazy chunk may not carry a
// stylesheet of its own (scripts/check-bundle.mjs) and terminalStyles.js is generated.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { creditsText, formatCredits } from '../../lib/creditsStore.js';
import {
  COVERS_REST_TEXT, DELAY_SECONDS, NO_SOURCES_TEXT, PAST_TEXT, VERDICTS, blockOptions, claimBadge, confirmStart, coverLength, defaultBlock, endReasonText, errorMessage, formatClock, kindTag, minutesText, silenceNoticeText, reanalyzeIntroText, safeSourceUrl, seekLateText, seekPendingText, sourceLabel,
} from './factCheckText.js';
import { CoveredBanner, Parts, ReportControls } from './FactCheckParts.jsx';
import { formatPosition, partModel } from './factCheckShare.js';
import { badgeOf, filterClaims, shownResult, verdictCounts } from './claimFilter.js';
import { RovingTabs, VerdictTiles } from './FactCheckTabs.jsx';
import { SILENT_NOTICE_MS, blockLine, rateLine, statusLine } from './panelStatus.js';
import { claimLineIndex, claimTime, lineTime, quoteRange } from './timeline.js';
import { LIMITS } from '../../lib/factcheck/session.js';
import { SummaryTab } from './SummaryTab.jsx';
import { CopyClaimButton, ExportButton, PdfButton, videoWatchLink } from './ClaimExport.jsx';
import { AnnounceProvider, AnnouncerRegion, createAnnouncer, useAnnounce } from './announce.jsx';
import { claimCopyText, exportFileName, sessionExportText, sessionStartOf } from './claimExport.js';
import { HighlightedText, TRANSCRIPT_TEXT, TranscriptBar, timesNote, useTranscriptTools } from './TranscriptTools.jsx';

const LINK_SLOT_ID = 'fc-linkslot';
// How long the Transcript tab's dot pulses after a new line (the CSS animation is of the same length).
const PULSE_MS = 1200;
// How long a "See in transcript" highlight stays (it also clears on the next press, key, wheel or search).
const HIGHLIGHT_MS = 6000;
// The panel stacks below the player at this width and under (factCheck.css, same number).
const STACKED_QUERY = '(max-width: 1080px)';

// Brings the panel into view when it is stacked below the player, where it may open off screen.
// Instant when the reader prefers reduced motion. Quietly nothing where the browser lacks the APIs.
function revealPanel(el) {
  try {
    if (!el || typeof el.scrollIntoView !== 'function' || typeof window.matchMedia !== 'function') return;
    if (!window.matchMedia(STACKED_QUERY).matches) return;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
  } catch { /* a missing scroll never blocks the panel */ }
}

// Brings a claim card into view and gives it focus (the latest-claim strip's "See why"). Instant when the
// reader prefers reduced motion. Quietly nothing when the card is not there.
function showCard(el) {
  if (!el) return;
  try {
    const calm = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
    el.focus({ preventScroll: true });
  } catch { /* a missing scroll never blocks the panel */ }
}

/**
 * The "Fact-check" button with its price; a quiet note when the browser cannot do it or the video is
 * not playing; null when the feature is off, nothing is playing, or a session is on screen.
 */
export function FactCheckEntry({ view, playable = true, nothingPlaying = false, onChoose }) {
  if (!view?.flag?.available || !view.ready || view.session.status !== 'idle') return null;
  // F382: with nothing playing the intro says so in one line; no check is offered that cannot start.
  if (nothingPlaying) return null;
  if (!view.supported) {
    return <span className="fc-note" role="note">Fact-check is available on Chrome on a computer</span>;
  }
  if (!playable) return <span className="fc-note" role="note">Play the video to fact-check it</span>;
  return (
    <button
      type="button"
      id="fc-entry"
      className="ltv-action-btn fc-entry"
      data-fc="open"
      onClick={onChoose}
      title="Check the claims made in this video, live"
    >
      {`Fact-check · ${creditsText(view.flag.creditsPerMinute)} a minute`}
    </button>
  );
}

function MutedWarning({ onUnmute }) {
  return (
    <div className="fc-warning" role="alert">
      <p><strong>The video is muted.</strong> Fact-check listens to the tab’s sound, so unmute the video first.</p>
      <button type="button" className="ltv-action-btn fc-btn" data-fc="unmute" onClick={onUnmute}>Unmute video</button>
    </div>
  );
}

// `reanalysis` is set when "Re-analyze this block" opened this screen (F363): the length is preselected,
// the already-covered banner is skipped, and focus moves here. The panel mounts it again for each press.
export function Choose({ view, isMuted, onUnmute, onConfirm, onCancel, covered, onShowPart, sharing, reanalysis = null, remainingSeconds = null, external = false }) {
  // B7: on a recorded video whose remaining time the page knows, the shortest length that covers it is
  // preselected and marked. Worked out when the screen opens, so it does not move as the video plays. If the
  // figure was still unknown then, the first one to arrive is applied unless the user has already picked a
  // length (a picked length is never changed). A re-analysis keeps priority.
  const [cover, setCover] = useState(() => (reanalysis ? null : coverLength(remainingSeconds)));
  const figureKnown = useRef(typeof remainingSeconds === 'number' && Number.isFinite(remainingSeconds));
  useEffect(() => {
    if (figureKnown.current || reanalysis || typeof remainingSeconds !== 'number' || !Number.isFinite(remainingSeconds)) return;
    figureKnown.current = true;
    setCover(coverLength(remainingSeconds));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remainingSeconds]);
  const [preferred, setPreferred] = useState(reanalysis?.minutes ?? null);
  const intro = useRef(null);
  const pressToken = reanalysis?.token;
  useEffect(() => { if (pressToken !== undefined) intro.current?.focus(); }, [pressToken]);
  const [anyway, setAnyway] = useState(false);
  const balance = typeof view.balance === 'number' ? view.balance : null;
  const options = blockOptions(view.flag.creditsPerMinute, balance);
  // A re-analysis keeps its preselected length even when it is not affordable (D11): it shows the
  // "Needs ..." line and Start is disabled until the user picks a length they can pay for.
  const keepsPreselect = (o) => o.affordable || (reanalysis != null && o.minutes === reanalysis.minutes);
  const wanted = preferred ?? cover;
  const chosen = options.find((o) => o.minutes === wanted && keepsPreselect(o)) || defaultBlock(options);
  return (
    <div className="fc-choose">
      {reanalysis ? (
        <>
          <p className="fc-reanalyze-intro" tabIndex={-1} ref={intro}>{reanalyzeIntroText(formatPosition(reanalysis.fromS))}</p>
          <div className="fc-reanalyze-status" role="status" aria-live="polite">
            {reanalysis.seek === 'late' ? <p className="fc-notice">{seekLateText(formatPosition(reanalysis.fromS))}</p> : null}
            {reanalysis.seek === 'pending' ? <p>{seekPendingText(formatPosition(reanalysis.fromS))}</p> : null}
          </div>
        </>
      ) : null}
      <p className="fc-balance">
        {balance === null ? 'Your balance could not be read.' : `Available credits: ${formatCredits(balance)}`}
      </p>
      {view.priceNotice ? <p className="fc-notice" role="status">{view.priceNotice}</p> : null}
      {view.orphanNotice ? <p className="fc-notice" role="status">{view.orphanNotice}</p> : null}
      {isMuted ? <MutedWarning onUnmute={onUnmute} /> : null}
      {covered && !anyway && !reanalysis ? (
        <CoveredBanner model={covered} onShow={(id) => { setAnyway(true); onShowPart(id); }} onAnyway={() => setAnyway(true)} onCancel={onCancel} />
      ) : (
      <>
      <div className="fc-options" role="group" aria-label="Block length">
        {options.map((o) => (
          <button
            type="button"
            key={o.minutes}
            className="fc-option"
            data-minutes={o.minutes}
            aria-pressed={chosen?.minutes === o.minutes}
            disabled={!o.affordable}
            onClick={() => setPreferred(o.minutes)}
          >
            <span className="fc-option-minutes">{minutesText(o.minutes)}</span>
            <span className="fc-option-price">{creditsText(o.price)}</span>
            {o.minutes === cover ? <span className="fc-option-hint">{COVERS_REST_TEXT}</span> : null}
            {o.affordable ? null : (
              <span className="fc-option-why">{`Needs ${creditsText(o.price)}; you have ${formatCredits(balance)}`}</span>
            )}
          </button>
        ))}
      </div>
      <ul className="fc-facts">
        <li>{external ? 'Your browser will ask what to share. Choose the YouTube window’s tab and switch “Also share tab audio” on.' : 'Your browser will ask to share this tab’s audio.'}</li>
        <li>The whole block is held from your credits when you start.</li>
        <li>Each minute that starts is charged in full, with a one-minute minimum. Silence counts as use.</li>
        <li>Unused whole minutes are released when the session ends.</li>
        <li>Closing Live TV ends the session.</li>
        <li>The video must be unmuted.</li>
        <li>Fact-check needs Chrome on a computer.</li>
        {sharing ? <li>Other users of this video will be able to pay to see the transcript and verdicts of this block.</li> : null}
      </ul>
      <div className="fc-actions">
        <button
          type="button"
          className="ltv-action-btn primary fc-btn"
          data-fc="confirm"
          disabled={!chosen || !chosen.affordable || reanalysis?.seek === 'pending'}
          onClick={() => chosen && chosen.affordable && confirmStart({ isMuted, onUnmute, onConfirm }, chosen.minutes, view.flag.creditsPerMinute)}
        >
          {chosen ? `${isMuted ? 'Unmute and start' : 'Start'} ${minutesText(chosen.minutes)} · ${creditsText(chosen.price)}` : 'Start'}
        </button>
        <button type="button" className="ltv-action-btn fc-btn" data-fc="cancel" onClick={onCancel}>Cancel</button>
      </div>
      </>
      )}
    </div>
  );
}

function Waiting({ status, onStop }) {
  return (
    <div className="fc-waiting">
      {status === 'sharing' ? (
        <>
          <p>Waiting for your browser’s sharing prompt.</p>
          <p>In Chrome’s prompt choose “This tab” and keep tab audio switched on.</p>
        </>
      ) : (
        <>
          <p>Starting the session…</p>
          <p>Cancelling now may still be charged the one-minute minimum.</p>
        </>
      )}
      <div className="fc-actions">
        <button type="button" className="ltv-action-btn fc-btn" data-fc="cancel" onClick={onStop}>
          {status === 'sharing' ? 'Cancel' : 'Stop (one-minute minimum)'}
        </button>
      </div>
    </div>
  );
}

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

function checkedTime(iso, withDate = false) {
  const d = new Date(iso);
  if (typeof iso !== 'string' || Number.isNaN(d.getTime())) return null;
  return withDate
    ? d.toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function sourceItems(result) {
  return (Array.isArray(result.sources) ? result.sources : []).flatMap((s, i) => {
    const href = safeSourceUrl(s?.url);
    const title = typeof s?.title === 'string' ? s.title.trim() : '';
    if (href) {
      return [<li key={i}><a href={href} target="_blank" rel="noopener noreferrer">{sourceLabel(s)}</a></li>];
    }
    return title ? [<li key={i}><span>{title}</span></li>] : [];
  });
}

function SourceList({ result }) {
  const items = sourceItems(result);
  return items.length ? <ul className="fc-sources fc-sources--pills" aria-label="Sources">{items}</ul> : null;
}

// F417: on a claim card the sources fold behind a "N sources" button (closed until pressed); a card with none
// shows no button. The older results under "Earlier result" keep their pills (they are already folded).
function SourcesDisclosure({ result }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const items = sourceItems(result);
  if (!items.length) return null;
  return (
    <div className="fc-sources-fold">
      <button type="button" className="fc-sources-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        {items.length === 1 ? '1 source' : `${items.length} sources`}
        <span className="fc-caret" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      <ul className="fc-sources fc-sources--pills" id={id} aria-label="Sources" hidden={!open}>{items}</ul>
    </div>
  );
}

// A re-checked card and its earlier results show the date too: they were checked at different times.
function CheckedAt({ result, withDate = false }) {
  const time = result.checked_at ? checkedTime(result.checked_at, withDate) : null;
  return time ? <p className="fc-time"><time dateTime={result.checked_at}>{`Checked ${time}`}</time></p> : null;
}

// The "Earlier result" disclosure: a button that shows or hides the older results, newest first.
function Earlier({ id, items }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="fc-earlier-toggle" aria-expanded={open} aria-controls={`fc-earlier-${id}`} onClick={() => setOpen((o) => !o)}>
        {items.length === 1 ? 'Earlier result' : `Earlier results (${items.length})`}
      </button>
      <ol className="fc-earlier" id={`fc-earlier-${id}`} hidden={!open}>
        {items.map((r) => {
          const b = claimBadge(r);
          return (
            <li className="fc-earlier-item" key={r.id}>
              <span className={`fc-badge fc-badge--${b.key}`}>
                <span className="fc-glyph" aria-hidden="true">{b.glyph}</span>
                {` ${b.label}`}
              </span>
              {r.reason ? <p className="fc-reason" dir="auto">{r.reason}</p> : null}
              <SourceList result={r} />
              <CheckedAt result={r} withDate />
            </li>
          );
        })}
      </ol>
    </>
  );
}

// "Check again": a button, an inline confirmation with the price and the balance, progress, and the
// outcome. Focus goes to Confirm when the confirmation opens and back to the button when it closes.
function RecheckControls({ id, price, balance, recheck, onAsk, onConfirm, onCancel }) {
  const phase = recheck?.phase || 'idle';
  const button = useRef(null);
  const confirmButton = useRef(null);
  const previous = useRef(phase);
  useEffect(() => {
    if (phase === 'confirming') confirmButton.current?.focus();
    else if (previous.current === 'confirming') button.current?.focus();
    previous.current = phase;
  }, [phase]);
  const known = typeof balance === 'number';
  const short = known && balance < price;
  if (recheck?.locked) {
    return <div className="fc-recheck">{recheck.error ? <p className="fc-recheck-note fc-recheck-note--error">{recheck.error}</p> : null}</div>;
  }
  return (
    <div className="fc-recheck">
      {recheck?.notice ? <p className="fc-recheck-note">{recheck.notice}</p> : null}
      {recheck?.error ? <p className="fc-recheck-note fc-recheck-note--error">{recheck.error}</p> : null}
      {phase === 'running' ? <p className="fc-rechecking">Checking again…</p> : null}
      {phase === 'confirming' ? (
        <div className="fc-confirm" role="group" aria-label="Check this claim again">
          <p>{`Check this claim again for ${creditsText(price)}?`}</p>
          <p>{known ? `Your balance is ${creditsText(balance)}.` : 'Your balance could not be read.'}</p>
          {short ? <p className="fc-confirm-why">{`Needs ${creditsText(price)}; you have ${creditsText(balance)}.`}</p> : null}
          <div className="fc-actions">
            <button type="button" className="ltv-action-btn primary fc-btn" data-fc="recheck-confirm" disabled={short} ref={confirmButton} onClick={() => onConfirm(id, price)}>Check again</button>
            <button type="button" className="ltv-action-btn fc-btn" data-fc="recheck-cancel" onClick={() => onCancel(id)}>Cancel</button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          id={`fc-recheck-${id}`}
          className="ltv-action-btn fc-btn fc-recheck-btn"
          data-fc="recheck"
          data-claim={id}
          aria-disabled={phase === 'running' ? 'true' : undefined}
          ref={button}
          onClick={() => { if (phase !== 'running') onAsk(id); }}
        >
          {`Check again · ${creditsText(price)}`}
        </button>
      )}
    </div>
  );
}

// `anchor` marks a card of the live Claims list: it gets an id and can take focus (the latest-claim strip's
// "See why"). Cards inside a shared part do not, as their ids may repeat the live ones.
function Card({ claim, price, balance, recheck, onAsk, onConfirm, onCancel, share, anchor = false, source = '', copyKey = 'fc', timing = {}, onSeeTranscript = null }) {
  const say = useAnnounce();
  // F427: the claim's time (a shared part's claim is always from a recorded video); the "See in transcript" control.
  const when = claimTime(claim, { kind: share ? 'recorded' : timing.kind ?? null, timeZone: timing.timeZone });
  // With no re-check price the card is exactly what it was before re-checks existed.
  const priced = typeof price === 'number';
  const chain = priced && recheck?.results?.length ? [...recheck.results, claim] : [claim];
  const shown = shownResult(claim, recheck, priced);
  const badge = claimBadge(shown);
  const noSources = badge.key === 'no_sources';
  const tag = kindTag(claim, badge);
  const showCopy = Object.hasOwn(VERDICTS, badge.key);
  const showRecheck = priced && !noSources && (shown.status === 'checked' || shown.status === 'error');
  const by = [claim.claimant && `Claim by ${claim.claimant}`, claim.reported_by && `reported by ${claim.reported_by}`]
    .filter(Boolean).join(', ');
  return (
    <li className={`fc-card fc-card--${badge.key}`} id={anchor ? `fc-claim-${claim.id}` : undefined} tabIndex={anchor ? -1 : undefined}>
      <div className="fc-card-head">
        <span className={`fc-badge fc-badge--${badge.key}`}>
          <span className="fc-glyph" aria-hidden="true">{badge.glyph}</span>
          {` ${badge.label}`}
        </span>
        {tag ? <span className="fc-kind">{tag}</span> : null}
      </div>
      <p className="fc-claim" dir="auto">{claim.claim_en}</p>
      {by ? <p className="fc-by">{by}</p> : null}
      {when.label || onSeeTranscript ? (
        <p className="fc-by fc-when">
          {when.label ? <span>At <TimeLabel label={when.label} seconds={when.seconds} seek={timing.seek} className="fc-when-time" say={say} /></span> : null}
          {onSeeTranscript ? (
            <button
              type="button" className="fc-see-btn" data-fc="see-transcript" data-claim={claim.id}
              aria-label={`See in transcript: ${String(claim.claim_en ?? '').slice(0, 60)}`} onClick={onSeeTranscript}
            >
              See in transcript
            </button>
          ) : null}
        </p>
      ) : null}
      {noSources ? <p className="fc-reason fc-nosources" dir="auto">{NO_SOURCES_TEXT}</p> : null}
      {shown.ended_unchecked === true ? <p className="fc-reason" dir="auto">{PAST_TEXT.endedUnchecked}</p> : null}
      {shown.reason ? <p className="fc-reason" dir="auto">{shown.reason}</p> : null}
      <SourcesDisclosure result={shown} />
      {/* F417: Copy, Check again and the time checked share one row; it wraps only where there is no room. */}
      {showCopy || showRecheck || checkedTime(shown.checked_at, false) ? (
        <div className="fc-card-actions">
          {showCopy ? (
            <CopyClaimButton dataKey={copyKey} say={say} label={`Copy this claim: ${String(claim.claim_en ?? '').slice(0, 60)}`} text={() => claimCopyText({ claim, shown, source })} />
          ) : null}
          {showRecheck ? (
            <RecheckControls id={claim.id} price={price} balance={balance} recheck={recheck} onAsk={onAsk} onConfirm={onConfirm} onCancel={onCancel} />
          ) : null}
          <CheckedAt result={shown} withDate={chain.length > 1 || Boolean(share)} />
        </div>
      ) : null}
      {claim.reported === true ? <p className="fc-reported">Reported</p> : null}
      {share?.report && claim.reported !== true ? <ReportControls id={claim.id} {...share.report} /> : null}
      {chain.length > 1 ? <Earlier id={claim.id} items={chain.slice(1)} /> : null}
    </li>
  );
}

/** The claim card, for read-only reuse (no price, no share: no Check again, share or report controls). */
export { Card as ClaimCard };

// F424: while a session is live and has no claims yet, the Claims tab says it is listening and shows the newest
// transcript lines, so the panel is never blank. Not a live region: the Transcript tab is the accessible text.
// `hearing` is 'hearing' | 'muted' | 'silent' | 'ending' (hearingState below): the heading and the dot follow it.
const LIVE_HEADS = {
  hearing: { text: 'Listening to the video', dot: 'fc-status--on' },
  muted: { text: 'Muted · not hearing', dot: 'fc-live-dot--quiet' },
  silent: { text: 'Not hearing anything', dot: 'fc-live-dot--quiet' },
  ending: { text: 'Finishing…', dot: 'fc-live-dot--steady' },
};
function LiveEmpty({ lines, onOpenTranscript, hearing = 'hearing' }) {
  const recent = lines.slice(-4);
  const head = LIVE_HEADS[hearing] || LIVE_HEADS.hearing;
  return (
    <div className="fc-live-empty" data-fc="live-empty">
      <p className="fc-live-head"><span className={`${head.dot} fc-live-dot`} aria-hidden="true"><span className="fc-dot" /></span>{head.text}</p>
      <p className="fc-live-note">{`Claims appear here as they are checked. Speech shows about ${DELAY_SECONDS} seconds after it is said.`}</p>
      {recent.length ? (
        <div className="fc-live-lines">
          {recent.map((l) => <p className="fc-live-text" dir="auto" key={l.seq}>{l.text}</p>)}
        </div>
      ) : null}
      <button type="button" className="ltv-action-btn fc-btn fc-live-full" data-fc="full-transcript" onClick={onOpenTranscript}>Full transcript</button>
    </div>
  );
}

// F424: with at least one claim, one line at the top of the list (it scrolls with the list) shows the newest
// transcript line, clipped to two lines. Not a live region.
function NowHearing({ line, onOpenTranscript, hearing = 'hearing' }) {
  return (
    <div className="fc-now" data-fc="now-hearing">
      <p className="fc-now-text"><span className="fc-now-label">{hearing === 'hearing' ? 'Now hearing:' : 'Last heard:'}</span>{' '}<bdi dir="auto" className="fc-now-line">{line.text}</bdi></p>
      <button type="button" className="ltv-action-btn fc-btn fc-live-full" data-fc="full-transcript" onClick={onOpenTranscript}>Full transcript</button>
    </div>
  );
}

/**
 * The Claims tab: the verdict tiles, then the cards (newest first) that pass the filter. Controlled.
 * `live` (a running or ending session) with no claims shows the listening state instead of the tiles and the
 * empty text; with claims it adds the "Now hearing" line above the list. Not live: as before (tiles always).
 */
export function Claims({ claims, emptyText, recheck, filters, onToggle, onClear, source = '', live = false, lines = [], onOpenTranscript = () => {}, hearing = 'hearing', timing = {}, onSeeInTranscript = null }) {
  const ctx = { rechecks: recheck.states, price: recheck.price };
  const shown = filterClaims(claims, filters, ctx);
  if (live && claims.length === 0) return <LiveEmpty lines={lines} onOpenTranscript={onOpenTranscript} hearing={hearing} />;
  const newest = live ? lines[lines.length - 1] : null;
  return (
    <>
      <VerdictTiles counts={verdictCounts(claims, ctx)} active={filters} onToggle={onToggle} onClear={onClear} />
      {newest ? <NowHearing line={newest} onOpenTranscript={onOpenTranscript} hearing={hearing} /> : null}
      {claims.length === 0 ? <p className="fc-empty">{emptyText}</p> : shown.length === 0 ? (
        <p className="fc-empty">No claims match these filters yet.</p>
      ) : (
        <ol className="fc-claims" aria-label="Claims">
          {[...shown].reverse().map((c) => (
            <Card key={c.id} claim={c} anchor source={source} price={recheck.price} balance={recheck.balance} recheck={recheck.states[c.id]}
              timing={timing} onSeeTranscript={onSeeInTranscript && claimLineIndex(c, lines) >= 0 ? () => onSeeInTranscript(c) : null}
              onAsk={recheck.onAsk} onConfirm={recheck.onConfirm} onCancel={recheck.onCancel} />
          ))}
        </ol>
      )}
    </>
  );
}

function Final({ final, sessionId }) {
  if (!final) {
    return sessionId ? <p className="fc-final-note">The final amount is not shown here. Check your balance.</p> : null;
  }
  const rows = [];
  if (typeof final.minutes_used === 'number') rows.push(['Used', minutesText(final.minutes_used)]);
  if (typeof final.credits_charged === 'number') rows.push(['Charged', creditsText(final.credits_charged)]);
  if (typeof final.balance === 'number') rows.push(['New balance', creditsText(final.balance)]);
  return (
    <dl className="fc-final">
      {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
    </dl>
  );
}

const DISCLAIMER = 'Verdicts are automated, may be wrong, can change if a claim is checked again, and should be checked against the sources shown.';

// F366: the heading and the one sentence about the price, shown while nothing is running (the idle view and
// above the start screen). The price is the flag's, never a literal.
// F382: a pasted video is named by its title on a line of its own ("on <title>" read wrongly), and with no
// channel and no pasted video the panel says nothing is playing instead of offering a check.
function IdleIntro({ view, channelName, pasted = false, videoTitle = '', loadingChannels = false }) {
  const price = view.flag.creditsPerMinute;
  // Not while the channel list is still loading: the line would flash on every page load.
  if (!loadingChannels && !pasted && !channelName) {
    return (
      <div className="fc-idle">
        <p className="fc-idle-text fc-idle-nothing">Nothing is playing. Choose a channel or paste a video link to fact-check it.</p>
      </div>
    );
  }
  return (
    <div className="fc-idle">
      <h4 className="fc-idle-title">{pasted ? "Check what's being said in this video" : channelName ? `Check what's being said on ${channelName}` : "Check what's being said"}</h4>
      {pasted && videoTitle ? <p className="fc-idle-video">{videoTitle}</p> : null}
      {typeof price === 'number' ? (
        <p className="fc-idle-text">{`${creditsText(price)} a minute, held up front. Unused whole minutes are returned.`}</p>
      ) : null}
    </div>
  );
}

// F366: the title and the status line (a dot and words) of the panel header.
function HeadTitle({ session, heading = null }) {
  const st = statusLine(session);
  return (
    <div className="fc-headtext">
      <h3 id="fc-title" className="fc-title" tabIndex={heading ? -1 : undefined} ref={heading}>Fact-check</h3>
      <p className={`fc-status fc-status--${st.tone}`}><span className="fc-dot" aria-hidden="true" />{st.text}</p>
    </div>
  );
}

// F366: the thin bar and the block's line under the header, from figures the session view carries.
// F417: while a session runs (`line`) only the 3px line is drawn; the words are the bar's aria-valuetext.
function BlockLine({ session, line = false }) {
  const block = blockLine(session);
  if (!block) return null;
  const pct = Math.round(block.fraction * 100);
  return (
    <div className={`fc-block${block.low ? ' fc-block--low' : ''}${line ? ' fc-block--line' : ''}`}>
      <div
        className="fc-bar" role="progressbar" aria-label="Block time used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}
        aria-valuetext={line ? block.text : undefined}
      >
        <span className="fc-bar-fill" style={{ width: `${pct}%` }} />
      </div>
      {line ? null : <p className="fc-block-text">{block.text}</p>}
    </div>
  );
}

// F417: the "Paste a video link" icon button of the running row (an inline link icon).
function LinkIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5" />
      <path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5" />
    </svg>
  );
}

// F417: the controls that follow the tabs in the top row while a session runs: the dot (the normal checking state
// shows as the dot alone), the time left (or "Finishing…"), Stop, then the link button. The row itself, the
// heading and the status line are in PanelBody, the same in every state, so focus survives the session's end.
export function RunningControls({ session, onStop, linkOpen, onToggleLink, linkButton, rate = null }) {
  const st = statusLine(session);
  const low = session.status === 'running' && blockLine(session)?.low === true;
  return (
    <>
      {st.tone === 'on' ? <span className={`fc-livedot fc-status--${st.tone}`} aria-hidden="true"><span className="fc-dot" /></span> : null}
      <span className={`fc-clock${low ? ' fc-clock--low' : ''}`}>{session.status === 'ending' ? 'Finishing…' : `${formatClock(session.secondsLeft)} left`}</span>
      <button
        type="button" className="ltv-action-btn fc-btn" data-fc="stop" disabled={session.status === 'ending'} onClick={onStop}
        title={rate || undefined} aria-description={rate || undefined}
      >
        Stop
      </button>
      <button
        type="button" className="ltv-action-btn fc-btn fc-iconbtn" data-fc="link" ref={linkButton}
        aria-label="Paste a video link" title="Paste a video link" aria-expanded={Boolean(linkOpen)} aria-controls={LINK_SLOT_ID} onClick={onToggleLink}
        onKeyDown={(e) => {
          // Escape on the button closes the open form here and goes no further (the page's own listeners).
          if (e.key !== 'Escape' || !linkOpen) return;
          e.stopPropagation();
          onToggleLink();
        }}
      >
        <LinkIcon />
      </button>
    </>
  );
}

// The status line under the header. Outside a session it is the dot and words, as before. While a session runs
// its words are for screen readers only: the normal checking state is the dot in the top row, and "Finishing…"
// is already the clock's text (shown once).
function StatusLine({ session, live }) {
  const st = statusLine(session);
  if (!live) return <p className={`fc-status fc-status--${st.tone}`}><span className="fc-dot" aria-hidden="true" />{st.text}</p>;
  return <p className="fc-sr">{st.tone === 'on' ? st.text.split(' · ')[0] : st.text}</p>;
}

// The paste-a-link form (built by the page, which owns what it does) sits at the very top of the panel in every
// state, above the head and outside the scrolling body, so it stays where it is while the claims scroll.
function LinkSlot({ children }) {
  return children ? <div className="fc-linkslot">{children}</div> : null;
}

// F366: the always-open panel with no session: the intro and the old entry (the start button, or the quiet
// note saying why it is not offered). Pressing it opens the start screen exactly as before.
function IdlePanel({ view, channelName, playable, pasted = false, videoTitle = '', loadingChannels = false, onChoose, linkForm = null }) {
  return (
    <section className="fc-panel fc-panel--idle" aria-label="Fact-check" data-status="idle">
      <LinkSlot>{linkForm}</LinkSlot>
      <header className="fc-head"><HeadTitle session={view.session} /></header>
      <IdleIntro view={view} channelName={channelName} pasted={pasted} videoTitle={videoTitle} loadingChannels={loadingChannels} />
      <div className="fc-idle-entry"><FactCheckEntry view={view} playable={playable} nothingPlaying={!loadingChannels && !pasted && !channelName} onChoose={onChoose} /></div>
      <p className="fc-disclaimer">{DISCLAIMER}</p>
    </section>
  );
}

/**
 * The right-hand panel. By default renders nothing while idle or when the flag is off. With `persistent`
 * (F366: the page's always-open column) it shows the idle view instead, still nothing when the flag is off.
 */
export function FactCheckPanel(props) {
  const { persistent = false, channelName = '', playable = true, pasted = false, videoTitle = '', loadingChannels = false, onChoose } = props;
  const idle = props.view?.session?.status === 'idle';
  if (!props.view?.flag?.available) return null;
  const hasNotices = Boolean(props.view.recheckNotices?.length);
  // Idle shows only if a re-check message has to outlive the session (a late charge, switched off).
  if (idle && !hasNotices) {
    if (!persistent) return null;
    return (
      <IdlePanel view={props.view} channelName={channelName} playable={playable} pasted={pasted} videoTitle={videoTitle} loadingChannels={loadingChannels}
        onChoose={onChoose} linkForm={props.linkForm} />
    );
  }
  return <PanelBody {...props} />;
}

// Mounted while a session is on screen: focus moves to the heading when it opens, and back to the
// entry button when it is dismissed (unless the user has already moved focus elsewhere).
export function PanelBody({ view, isMuted, onUnmute, onConfirm, onCancel, onStop, onRetry, onDismiss, onEndOrphan, onRecheckAsk, onRecheckConfirm, onRecheckCancel, persistent = false, channelName = '', playable = true, pasted = false, loadingChannels = false, onChoose, focusRequest = null, videoTitle = '', remainingSeconds = null, linkForm = null, linkOpen = false, onToggleLink = () => {}, canSeek = false, onSeekTo = null, timeZone = undefined, external = false }) {
  const heading = useRef(null);
  const panel = useRef(null);
  const linkButton = useRef(null);
  // One shared status node for every copy, export and download confirmation of this panel (announce.jsx).
  const announcer = useRef(null);
  if (!announcer.current) announcer.current = createAnnouncer();
  const say = announcer.current.say;
  const [openParts, setOpenParts] = useState({});
  const [tab, setTab] = useState('claims');
  const [filters, setFilters] = useState([]);
  const [pendingFocus, setPendingFocus] = useState(null);
  // F427: the line "See in transcript" asked for ({ seq, range, token }) and the PDF's "Include full transcript" box.
  const [target, setTarget] = useState(null);
  const [includeTranscript, setIncludeTranscript] = useState(true);
  const toggleFilter = (key) => setFilters((f) => (f.includes(key) ? f.filter((k) => k !== key) : [...f, key]));
  const opensForNotice = useRef(view.session.status === 'idle'); // a late message must not take focus
  useEffect(() => {
    // Focus without scrolling: when the panel is stacked below the player, the scroll is done on purpose below.
    if (!opensForNotice.current) heading.current?.focus({ preventScroll: true });
    if (!opensForNotice.current) revealPanel(panel.current);
    return () => {
      setTimeout(() => {
        const active = document.activeElement;
        if (!active || active === document.body) document.getElementById('fc-entry')?.focus();
      }, 0);
    };
    // Mount only: how the panel opened is decided once, then the heading is left alone.
  }, []);
  const s = view.session;
  // The day of this session for file dates; null (today) when it cannot be told.
  const sessionDay = sessionStartOf(s);
  // What the ended session's exports (text and PDF) are made from; built only when a button is pressed.
  const endedInput = () => {
    const priced = typeof view.flag.recheckCredits === 'number';
    return {
      title: videoTitle || channelName, date: sessionDay ?? new Date(), minutes: s.final?.minutes_used,
      items: s.claims.map((c) => ({ claim: c, shown: shownResult(c, view.rechecks?.[c.id], priced) })),
      lines: s.transcript, kind: s.videoKind ?? null, timeZone,
    };
  };
  // A failure is news: when the panel is stacked below the player it may be off screen.
  const failedNow = s.status === 'error';
  useEffect(() => { if (failedNow) revealPanel(panel.current); }, [failedNow]);
  // F366 "See why" (the latest-claim strip, outside the panel): show the Claims tab, clear a filter that hides
  // the claim, then, once that is on screen, scroll to the card and focus it. Once for each request.
  const requestToken = focusRequest?.token;
  // Show the Claims tab, clear a filter that hides the claim, then focus its card once it is on screen.
  const openClaim = (claimId) => {
    setTab('claims');
    const target = s.claims.find((c) => c.id === claimId);
    const ctx = { rechecks: view.rechecks || {}, price: view.flag.recheckCredits ?? null };
    if (target && filterClaims([target], filters, ctx).length === 0) setFilters([]);
    setPendingFocus(claimId);
  };
  // F427 "See in transcript": the Transcript tab opens at the claim's line, the quote highlighted (Transcript does the rest).
  const seeInTranscript = (claim) => {
    const at = claimLineIndex(claim, s.transcript);
    if (at < 0) return;
    const line = s.transcript[at];
    setTarget((t) => ({ seq: line.seq, range: quoteRange(line.text, claim.quote), token: (t?.token ?? 0) + 1 }));
    setTab('transcript');
  };
  const priced = typeof view.flag.recheckCredits === 'number';
  const markers = useMemo(() => {
    const map = new Map();
    for (const c of s.claims) {
      const at = claimLineIndex(c, s.transcript);
      if (at < 0) continue;
      const seq = s.transcript[at].seq;
      map.set(seq, [...(map.get(seq) ?? []), { id: c.id, text: String(c.claim_en ?? '').slice(0, 80), badge: badgeOf(c, { rechecks: view.rechecks || {}, price: priced ? view.flag.recheckCredits : null }) }]);
    }
    return map;
  }, [s.claims, s.transcript, view.rechecks, priced, view.flag.recheckCredits]);
  const seekable = canSeek === true && s.videoKind === 'recorded' && typeof onSeekTo === 'function';
  useEffect(() => {
    if (!focusRequest) return;
    openClaim(focusRequest.claimId);
    // Runs for a new request only; the claims and filters it reads are those of that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestToken]);
  useEffect(() => {
    if (pendingFocus === null) return;
    showCard(document.getElementById(`fc-claim-${pendingFocus}`));
    setPendingFocus(null);
  }, [pendingFocus, tab, filters]);
  // Shared results show only with sharing on and a recorded video (the controller sets view.shared).
  const sharedOn = Boolean(view.flag.sharing && view.shared);
  const shareActions = view.shareActions || {};
  const partsShown = sharedOn && (s.status === 'choosing' || s.status === 'ended' || s.status === 'error');
  const coveringStretch = sharedOn && view.shared.covering
    ? view.shared.stretches.find((x) => x.stretch_id === view.shared.covering) : null;
  const covered = coveringStretch ? partModel(coveringStretch) : null;
  const reanalysis = sharedOn ? view.shared.reanalysis ?? null : null;
  // A new press mounts a new start screen. When the re-analysis goes away under it (sharing switched off),
  // the same screen stays, so the length the user chose is not lost.
  const screenKey = useRef('plain');
  if (reanalysis) screenKey.current = reanalysis.token;
  const showPart = (id) => {
    setOpenParts((o) => ({ ...o, [id]: true }));
    const st = view.shared.stretches.find((x) => x.stretch_id === id);
    if (st && !partModel(st).readable) shareActions.unlockAsk?.(id);
  };
  const live = s.status === 'running' || s.status === 'ending';
  const hasContent = s.transcript.length > 0 || s.claims.length > 0;
  const slotShown = live ? Boolean(linkOpen && linkForm) : Boolean(linkForm);
  const showWork = live || s.status === 'ended' || (s.status === 'error' && hasContent);
  // F427: a session that has ended keeps the running head (compact row, 3px line, title and status for screen readers
  // only), so the panel does not change height at the moment it ends; "Ended" takes the place of the running controls.
  const compact = live || s.status === 'ended';
  const rate = rateLine(s);
  const gaps = s.skippedPieces > 0 || s.droppedTurns > 0;
  // A new session needs a known price (the flag can be off after a failed load or an `off` ending).
  const canRestart = s.status === 'ended' && view.flag.available === true && typeof view.flag.creditsPerMinute === 'number';
  const problem = s.status === 'error' ? errorMessage(s.error, { captureFailures: view.captureFailures || 0, external }) : null;
  // "Re-analyze this block" starts a new session, so it is offered only where a new session is: the choose
  // step, an ended session with a known price, and an error that offers Try again.
  // F424: the dot on the Transcript tab while live; it pulses briefly for each new transcript line (not at all
  // under prefers-reduced-motion: factCheck.css).
  const lineCount = s.transcript.length;
  // Is the session hearing the video? Running, not muted and not silent beyond the notice threshold.
  const hearing = s.status === 'running' && !isMuted && !(s.silentFor > SILENT_NOTICE_MS);
  const hearingState = s.status === 'ending' ? 'ending' : hearing ? 'hearing' : isMuted ? 'muted' : 'silent';
  const lastCount = useRef(lineCount);
  const [pulse, setPulse] = useState({ on: false, tick: 0 });
  useEffect(() => {
    const grew = live && lineCount > lastCount.current;
    lastCount.current = lineCount;
    // Not live: no pulse may survive into the next session.
    if (!live) { setPulse((p) => (p.on || p.tick ? { on: false, tick: 0 } : p)); return undefined; }
    if (!grew) return undefined;
    setPulse((p) => ({ on: true, tick: p.tick + 1 }));
    const t = setTimeout(() => setPulse((p) => ({ ...p, on: false })), PULSE_MS);
    return () => clearTimeout(t);
  }, [lineCount, live]);
  // F424: screen-reader milestones, each once, spoken only on a change (false to true), never for a condition
  // already true when the panel mounted: started, first words, last minute, ended (with its reason). Milestones
  // reached in one update are joined into one message (the announcer's say() replaces a pending one).
  const prevStatus = useRef(s.status);
  const heardWords = useRef(lineCount > 0);
  const wasLastMinute = useRef(live && blockLine(s)?.low === true);
  const lastMinute = live && blockLine(s)?.low === true;
  const lastMinuteText = blockLine(s)?.text;
  useEffect(() => {
    const prev = prevStatus.current;
    prevStatus.current = s.status;
    const wasLive = prev === 'running' || prev === 'ending';
    const msgs = [];
    if (s.status === 'running' && !wasLive) msgs.push('Fact-check started');
    if (!live && s.status !== 'ended' && s.status !== 'error') heardWords.current = false;
    if (live && lineCount > 0 && !heardWords.current) { heardWords.current = true; msgs.push('Listening: words are coming in'); }
    if (lastMinute && !wasLastMinute.current) msgs.push(lastMinuteText);
    wasLastMinute.current = lastMinute;
    if (s.status === 'ended' && wasLive) msgs.push(`Fact-check ended. ${endReasonText(s.endReason, s.endDetail)}`);
    if (msgs.length) say(msgs.reduce((a, m) => (a ? `${a}${a.endsWith('.') ? ' ' : '. '}${m}` : m), ''));
    // The end reason is read at the moment of the change only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.status, live, lineCount, lastMinute]);
  const openTranscript = () => {
    setTab('transcript');
    document.getElementById('fc-tab-transcript')?.focus({ preventScroll: true });
  };
  const tabsEl = (
    <RovingTabs
      idBase="fc" label="Fact-check results" active={tab} onChange={setTab}
      tabs={[{ id: 'claims', label: `Claims · ${s.claims.length}` }, { id: 'transcript', label: 'Transcript', dot: live ? { pulse: pulse.on, tick: pulse.tick } : null }, { id: 'summary', label: 'Summary' }]}
    />
  );
  const partActions = s.status === 'choosing' || canRestart || problem?.retry ? shareActions : { ...shareActions, reanalyze: undefined };
  // The shared parts (other users' transcript stretches with their verdicts, Unlock and Re-analyze this block):
  // text of what was said, so they sit in the Transcript tab when the tabs show, else where they always were.
  const parts = partsShown ? (
    <Parts
      shared={view.shared} balance={view.balance} openIds={openParts} actions={partActions} title={videoTitle || channelName}
      onToggle={(id) => setOpenParts((o) => ({ ...o, [id]: !o[id] }))}
      renderCard={(c, part) => (
        <Card
          key={c.id} claim={c} source={videoTitle || channelName}
          price={null} balance={view.balance} /* no re-check inside a part: the server shows the original claim id */
          recheck={view.rechecks?.[c.id]}
          onAsk={onRecheckAsk ?? view.recheckActions?.ask} onConfirm={onRecheckConfirm ?? view.recheckActions?.confirm}
          onCancel={onRecheckCancel ?? view.recheckActions?.cancel}
          share={{
            report: part.reportable ? {
              report: view.shared.reports[c.id], onAsk: shareActions.reportAsk, onCancel: shareActions.reportCancel, onSend: shareActions.reportSend,
            } : null,
          }}
        />
      )}
    />
  ) : null;
  return (
    <AnnounceProvider value={say}>
    <section className="fc-panel" aria-label="Fact-check" data-status={s.status} ref={panel}>
      <div className="fc-sr" aria-live="polite" aria-atomic="true">{view.announcement}</div>
      {/* The tree is the same in every state (a session ending must not remount the tabs, the heading or the
          paste field and drop focus): one header, one top row with the tabs, one slot. Only classes and the
          running controls change; the row shows wherever the tabs do. */}
      <header className={`fc-head ${compact ? 'fc-head--live' : 'fc-head--stack'}`}>
        <h3 id="fc-title" className={`fc-title${compact ? ' fc-sr' : ''}`} tabIndex={heading ? -1 : undefined} ref={heading}>Fact-check</h3>
        {showWork ? (
          <div className="fc-toprow">
            {tabsEl}
            {live ? <RunningControls session={s} onStop={onStop} linkOpen={linkOpen} onToggleLink={onToggleLink} linkButton={linkButton} rate={rate} /> : null}
            {s.status === 'ended' ? <span className="fc-ended-tag" aria-hidden="true">Ended</span> : null}
          </div>
        ) : null}
        <BlockLine session={s} line={compact} />
        <StatusLine session={s} live={compact} />
      </header>
      {/* F417: outside a session the form is at the top as before (CSS order); while one runs it folds away and
          opens under the top row. */}
      {slotShown ? (
        <div
          className={`fc-linkslot${live ? ' fc-linkslot--live' : ''}`} id={live ? LINK_SLOT_ID : undefined}
          onKeyDown={live ? (e) => {
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            onToggleLink();
            linkButton.current?.focus();
          } : undefined}
        >
          {linkForm}
        </div>
      ) : null}

      {/* One scroll area (factCheck.css): the head above and the foot below stay put; this body scrolls. */}
      <div className="fc-body">
      {view.recheckNotices?.length ? (
        <div className="fc-notices">
          {view.recheckNotices.map((n, i) => <p className="fc-notice" role="note" key={i}>{n}</p>)}
          <button type="button" className="ltv-action-btn fc-btn" data-fc="notices-dismiss" onClick={view.recheckActions?.dismissNotices}>Close</button>
        </div>
      ) : null}

      {persistent && s.status === 'idle' ? (
        <>
          <IdleIntro view={view} channelName={channelName} pasted={pasted} videoTitle={videoTitle} loadingChannels={loadingChannels} />
          <div className="fc-idle-entry"><FactCheckEntry view={view} playable={playable} nothingPlaying={!loadingChannels && !pasted && !channelName} onChoose={onChoose} /></div>
        </>
      ) : null}
      {persistent && s.status === 'choosing' ? <IdleIntro view={view} channelName={channelName} pasted={pasted} videoTitle={videoTitle} loadingChannels={loadingChannels} /> : null}
      {s.status === 'choosing' ? (
        <Choose
          key={screenKey.current} view={view} isMuted={isMuted} onUnmute={onUnmute} onConfirm={onConfirm} onCancel={onCancel}
          covered={covered} onShowPart={showPart} sharing={sharedOn} external={external} reanalysis={reanalysis} remainingSeconds={remainingSeconds}
        />
      ) : null}
      {s.status === 'sharing' || s.status === 'starting' ? <Waiting status={s.status} onStop={onStop} /> : null}

      {s.status === 'running' && isMuted ? <MutedWarning onUnmute={onUnmute} /> : null}
      {s.status === 'running' && s.silentFor > SILENT_NOTICE_MS ? (
        <p className="fc-notice" role="note">{silenceNoticeText(SILENT_NOTICE_MS, LIMITS.silentMs)}</p>
      ) : null}
      {(live || s.status === 'ended') && s.budgetReached ? (
        <p className="fc-notice" role="note">
          The checking limit for this session was reached. The transcript continues; later claims are not checked.
        </p>
      ) : null}
      {showWork && gaps ? (
        <p className="fc-notice" role="note">Some audio could not be processed; the transcript has gaps.</p>
      ) : null}

      {s.status === 'ended' ? <p className="fc-ended">{endReasonText(s.endReason, s.endDetail)}</p> : null}
      {problem ? (
        <div className="fc-error" role="alert">
          <p>{problem.text}</p>
          {s.error?.reason === 'already_active' && s.error.sessionId ? (
            <>
              {view.orphanFailed ? <p>Could not end that session. Try again.</p> : null}
              <button type="button" className="ltv-action-btn primary fc-btn" data-fc="orphan" onClick={onEndOrphan}>End that session</button>
            </>
          ) : null}
        </div>
      ) : null}
      {s.status === 'ended' || s.status === 'error' ? <Final final={s.final} sessionId={s.sessionId} /> : null}

      {showWork ? (
        <>
          {/* Both panels stay in the page; the one not chosen is hidden, so the transcript keeps its place. */}
          <div className="fc-work" id="fc-panel-claims" role="tabpanel" aria-labelledby="fc-tab-claims" hidden={tab !== 'claims'}>
            <Claims
              claims={s.claims} live={live} lines={s.transcript} onOpenTranscript={openTranscript} hearing={hearingState}
              emptyText={live ? 'No claims yet.' : 'No claims were found.'}
              timing={{ kind: s.videoKind ?? null, timeZone, seek: seekable ? onSeekTo : null }} onSeeInTranscript={seeInTranscript}
              filters={filters} onToggle={toggleFilter} onClear={() => setFilters([])} source={videoTitle || channelName}
              recheck={{
                price: view.flag.recheckCredits ?? null, balance: view.balance, states: view.rechecks || {},
                onAsk: onRecheckAsk ?? view.recheckActions?.ask,
                onConfirm: onRecheckConfirm ?? view.recheckActions?.confirm,
                onCancel: onRecheckCancel ?? view.recheckActions?.cancel,
              }}
            />
          </div>
          <div className="fc-work" id="fc-panel-transcript" role="tabpanel" aria-labelledby="fc-tab-transcript" hidden={tab !== 'transcript'}>
            <Transcript
              lines={s.transcript}
              visible={tab === 'transcript'}
              emptyText={live ? `Listening… Text appears about ${DELAY_SECONDS} seconds behind the speaker.` : 'No speech was transcribed.'}
              listening={hearing}
              title={videoTitle || channelName} date={sessionDay}
              kind={s.videoKind ?? null} startedAt={s.startedAt ?? null} timeZone={timeZone} live={live}
              canSeek={seekable} onSeekTo={seekable ? onSeekTo : null}
              markers={markers} onOpenClaim={openClaim} target={target}
            />
          </div>
          <div className="fc-work" id="fc-panel-summary" role="tabpanel" aria-labelledby="fc-tab-summary" hidden={tab !== 'summary'}>
            {rate ? <p className="fc-rate">{rate}</p> : null}
            <SummaryTab
              claims={s.claims} onSee={openClaim}
              ctx={{ rechecks: view.rechecks || {}, price: view.flag.recheckCredits ?? null }}
            />
          </div>
        </>
      ) : null}

      {/* Shared parts of a recorded video (Unlock, Re-analyze this block, Report) are not tucked behind a tab. */}
      {partsShown ? parts : null}
      </div>

      <div className="fc-foot">
      {s.status === 'ended' || s.status === 'error' ? (
        <div className="fc-actions">
          {canRestart ? (
            <p className="fc-newnote">A new session is charged separately and clears the claims above. You choose the length first.</p>
          ) : null}
          {canRestart ? (
            <button type="button" className="ltv-action-btn primary fc-btn" data-fc="again" onClick={onRetry}>
              {`Start a new session · from ${creditsText(blockOptions(view.flag.creditsPerMinute, null)[0].price)}`}
            </button>
          ) : null}
          {problem?.retry ? (
            <button type="button" className="ltv-action-btn primary fc-btn" data-fc="retry" onClick={onRetry}>Try again</button>
          ) : null}
          {s.status === 'ended' && s.claims.length > 0 ? (
            <>
              <ExportButton
                say={say}
                build={() => {
                  const { title, date, minutes, items, lines, kind } = endedInput();
                  return { name: exportFileName({ title, date, timeZone }), text: sessionExportText({ title, date, minutes, items, lines, kind, timeZone }) };
                }}
              />
              <PdfButton say={say} build={() => ({ ...endedInput(), startedAt: s.startedAt ?? null, includeTranscript, link: videoWatchLink(s.videoId ?? s.video_id) })} />
            </>
          ) : null}
          <button type="button" className="ltv-action-btn fc-btn" data-fc="dismiss" onClick={onDismiss}>Close</button>
          {/* F427: on its own line under the buttons, so it reads as an option of the PDF and not of Close. */}
          {s.status === 'ended' && s.claims.length > 0 && s.transcript.length > 0 ? (
            <label className="fc-check fc-check--row">
              <input type="checkbox" checked={includeTranscript} onChange={(e) => setIncludeTranscript(e.target.checked)} />
              Include full transcript in the PDF
            </label>
          ) : null}
        </div>
      ) : null}

      <p className="fc-disclaimer">{DISCLAIMER}</p>
      </div>
      <AnnouncerRegion announcer={announcer.current} />
    </section>
    </AnnounceProvider>
  );
}
