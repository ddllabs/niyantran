// F360 T3: "Past sessions" on the Live TV page. PastSessionsView is a function of the hook's state, so every
// state renders without a network. Read-only claim cards are the panel's own card (no price, no share).
// Styles: factCheck.css (pst- classes), pulled in by liveTv.css.
import { useEffect, useRef, useState } from 'react';
import { creditsText } from '../../lib/creditsStore.js';
import { ClaimCard, LineText, TimeLabel } from './FactCheckPanel.jsx';
import { TRANSCRIPT_TEXT, TranscriptBar, timesNote, useTranscriptTools } from './TranscriptTools.jsx';
import { claimLineIndex, lineTime, quoteRange } from './timeline.js';
import { ExportButton, PdfButton, videoWatchLink } from './ClaimExport.jsx';
import { exportFileName, sessionExportText } from './claimExport.js';
import { AnnounceProvider, AnnouncerRegion, createAnnouncer, useAnnounce } from './announce.jsx';
import { MIC_LABEL_TEXT, PAST_TEXT, minutesText } from './factCheckText.js';
import { CLAIM_CAP } from './pastSessions.js';
import { usePastSessions } from './usePastSessions.js';
import { PHONE_QUERY, useBackClose } from '../backStack.js';
import { trapTab } from '../liveTv/focusTrap.js';

function startedAt(iso) {
  const d = new Date(iso);
  if (typeof iso !== 'string' || Number.isNaN(d.getTime())) return null;
  return <time dateTime={iso}>{d.toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>;
}

function channelLabel(id, channels) {
  const found = Array.isArray(channels) ? channels.find((c) => c?.id === id) : null;
  return (typeof found?.name === 'string' && found.name) || id || PAST_TEXT.unknownChannel;
}

// The delete control of one live session: Delete, then the question with Delete and Keep. Focus goes to
// Keep when the question opens, and back to Delete when it is dismissed.
export function DeleteControl({ session, removal, onAsk, onCancel, onConfirm }) {
  const own = removal && removal.id === session.id ? removal : null;
  const asking = Boolean(own && (own.phase === 'confirm' || own.phase === 'busy'));
  const ask = useRef(null);
  const keep = useRef(null);
  const wasAsking = useRef(false);
  useEffect(() => {
    if (asking && !wasAsking.current) keep.current?.focus();
    else if (!asking && wasAsking.current) ask.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  if (asking) {
    const busy = own.phase === 'busy';
    return (
      <div className="pst-confirm" role="group" aria-label={PAST_TEXT.deleteAsk}>
        <p>{PAST_TEXT.deleteAsk}</p>
        <p className="pst-note">{PAST_TEXT.deleteNoRefund}</p>
        {busy ? <p className="pst-note">{PAST_TEXT.deleting}</p> : null}
        <div className="fc-actions">
          <button type="button" className="ltv-action-btn pst-danger" data-pst="confirm" disabled={busy} onClick={() => onConfirm(session.id)}>{PAST_TEXT.deleteConfirm}</button>
          <button type="button" className="ltv-action-btn" data-pst="keep" disabled={busy} ref={keep} onClick={onCancel}>{PAST_TEXT.deleteKeep}</button>
        </div>
      </div>
    );
  }
  return (
    <div className="pst-delete">
      {own?.phase === 'error' ? <p className="pst-error" role="alert">{PAST_TEXT.deleteError}</p> : null}
      <button type="button" className="ltv-action-btn" data-pst="delete" ref={ask} onClick={() => onAsk(session.id)}>{PAST_TEXT.delete}</button>
    </div>
  );
}

// F428: words of the saved transcript (the view's own; the shared strings are not changed here).
const TRANSCRIPT_NOTES = {
  heading: 'Transcript',
  notSaved: 'No transcript was saved for this session.',
  loadError: 'The transcript could not be loaded.',
  includeInPdf: 'Include full transcript in the PDF',
};
const HIGHLIGHT_MS = 6000;

/**
 * The saved transcript of a past session: the live panel's look (time, then text; search, Copy, Download and
 * subtitles) over lines that are all there already. There is no player, so a time is plain text. `target`
 * ({ seq, range, token }, from "See in transcript") marks that line and its quote, scrolls the box to it and
 * gives it focus until the next press, key, wheel, search or HIGHLIGHT_MS.
 */
export function PastTranscript({ lines, kind = null, startedAt = null, title = '', date = null, timeZone = undefined, target = null }) {
  const say = useAnnounce();
  const box = useRef(null);
  const [marked, setMarked] = useState(null);
  const rows = lines.map((l) => ({ key: l.seq, time: lineTime(l, { kind, timeZone }).label, text: l.text }));
  const tools = useTranscriptTools({ lines: rows, title, date, say, timeZone, srt: lines.length ? { lines, kind, startedAt } : null });
  const searching = tools.query.trim() !== '';
  const endMark = () => setMarked((m) => (m && m.on ? { ...m, on: false } : m));
  const token = target?.token;
  useEffect(() => {
    if (!target) return;
    tools.setQuery('');
    setMarked({ ...target, on: true });
    // Runs for a new request only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  const markToken = marked?.token;
  useEffect(() => {
    if (!marked) return undefined;
    const region = box.current;
    const el = region?.querySelector?.(`[data-seq="${marked.seq}"]`);
    if (el) {
      region.scrollIntoView?.({ block: 'nearest' });
      region.scrollTop += el.getBoundingClientRect().top - region.getBoundingClientRect().top - (region.clientHeight - el.getBoundingClientRect().height) / 2;
      el.focus?.({ preventScroll: true });
    }
    const timer = setTimeout(endMark, HIGHLIGHT_MS);
    return () => clearTimeout(timer);
    // Runs for a new mark only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markToken]);
  useEffect(() => { if (searching) endMark(); }, [searching]);
  return (
    <>
      <TranscriptBar tools={tools} total={lines.length} note={kind === 'live' ? timesNote(timeZone) : ''} />
      <div className="fc-transcript-wrap">
        <div className="fc-transcript" role="region" aria-label="Transcript" tabIndex={0} ref={box} onPointerDown={endMark} onKeyDown={endMark} onWheel={endMark}>
          {tools.noMatch ? <p className="fc-empty">{`${TRANSCRIPT_TEXT.noMatch}. Clear the search to see every line.`}</p> : null}
          {tools.shown.map((l) => {
            const on = marked?.on === true && marked.seq === l.key;
            return (
              <p className={`fc-line${on ? ' fc-line--target' : ''}`} dir="auto" key={l.key} data-seq={l.key} tabIndex={marked?.seq === l.key ? -1 : undefined}>
                <TimeLabel label={l.time} seconds={null} seek={null} className="fc-line-time" say={say} />
                <LineText text={l.text} query={tools.query} range={on ? marked.range : null} />
              </p>
            );
          })}
        </div>
      </div>
    </>
  );
}

/** The file the Export button of an opened past session saves: { name, text } (timeZone is for tests). */
export function pastExport({ session, source, state, timeZone = undefined }) {
  const lines = Array.isArray(state.lines) ? state.lines : [];
  return {
    name: exportFileName({ title: source, date: session.started_at, timeZone }),
    text: sessionExportText({
      title: source, date: session.started_at, minutes: session.minutes_used, timeZone,
      note: state.capped ? PAST_TEXT.capped(CLAIM_CAP) : '',
      items: state.claims.map((c) => ({ claim: c, shown: c })),
      lines, kind: session.video_kind ?? null,
    }),
  };
}

/** The input of the session PDF for an opened past session, with the video link when the row knows the video. */
export function pastPdfArgs({ session, source, state, timeZone = undefined, includeTranscript = true }) {
  const lines = Array.isArray(state.lines) ? state.lines : [];
  const started = Date.parse(session.started_at);
  return {
    title: source, date: session.started_at, minutes: session.minutes_used, timeZone,
    link: videoWatchLink(session.video_id),
    note: state.capped ? PAST_TEXT.capped(CLAIM_CAP) : '',
    items: state.claims.map((c) => ({ claim: c, shown: c })),
    lines, kind: session.video_kind ?? null, startedAt: Number.isFinite(started) ? started : null,
    includeTranscript: lines.length > 0 && includeTranscript,
  };
}

export function Detail({ session, state, past, source }) {
  const say = useAnnounce();
  const [includeTranscript, setIncludeTranscript] = useState(true);
  const [target, setTarget] = useState(null);
  const id = `pst-detail-${session.id}`;
  const lines = Array.isArray(state?.lines) ? state.lines : [];
  const seeIn = (claim) => {
    const at = claimLineIndex(claim, lines);
    if (at < 0) return;
    setTarget((t) => ({ seq: lines[at].seq, range: quoteRange(lines[at].text, claim.quote), token: (t?.token ?? 0) + 1 }));
  };
  let body;
  if (!state || state.phase === 'loading') {
    body = <p className="fc-empty">{PAST_TEXT.detailLoading}</p>;
  } else if (state.phase === 'error') {
    body = (
      <>
        <p className="pst-error" role="alert">{PAST_TEXT.detailError}</p>
        <button type="button" className="ltv-action-btn" data-pst="retry-detail" onClick={() => past.retryDetail(session.id)}>{PAST_TEXT.tryAgain}</button>
      </>
    );
  } else {
    const timing = { kind: session.video_kind ?? null };
    body = (
      <>
        {state.claims.length === 0 ? <p className="fc-empty">{PAST_TEXT.detailEmpty}</p> : (
          <>
            <ol className="fc-claims" aria-label="Claims">
              {state.claims.map((c) => (
                <ClaimCard
                  key={c.id} claim={c} source={source} copyKey="pst" timing={timing}
                  onSeeTranscript={claimLineIndex(c, lines) >= 0 ? () => seeIn(c) : null}
                />
              ))}
            </ol>
            <div className="fc-card-actions">
              <ExportButton dataKey="pst" say={say} build={() => pastExport({ session, source, state })} />
              <PdfButton dataKey="pst" say={say} build={() => pastPdfArgs({ session, source, state, includeTranscript })} />
              {lines.length > 0 ? (
                <label className="fc-check fc-check--row">
                  <input type="checkbox" checked={includeTranscript} onChange={(e) => setIncludeTranscript(e.target.checked)} />
                  {TRANSCRIPT_NOTES.includeInPdf}
                </label>
              ) : null}
            </div>
            {state.capped ? <p className="pst-note">{PAST_TEXT.capped(CLAIM_CAP)}</p> : null}
          </>
        )}
        {lines.length > 0 ? (
          <div className="pst-transcript">
            <h4 className="pst-subhead">{TRANSCRIPT_NOTES.heading}</h4>
            <PastTranscript lines={lines} kind={session.video_kind ?? null} startedAt={Date.parse(session.started_at)} title={source} date={session.started_at} target={target} />
          </div>
        ) : null}
        {state.linesPhase === 'error' ? (
          <p className="pst-note" data-pst="lines-error">
            {TRANSCRIPT_NOTES.loadError}
            {' '}
            <button type="button" className="ltv-action-btn" data-pst="retry-lines" onClick={() => past.retryDetail(session.id)}>{PAST_TEXT.tryAgain}</button>
          </p>
        ) : null}
        {state.linesPhase === 'ready' && lines.length === 0 ? <p className="pst-note" data-pst="lines-none">{TRANSCRIPT_NOTES.notSaved}</p> : null}
      </>
    );
  }
  // F493: a session heard through the microphone carries its label; others render as before.
  return <div className="pst-detail" id={id}>{session.capture_route === 'microphone' ? <><p className="pst-note pst-mic" data-pst="mic-label">{MIC_LABEL_TEXT}</p>{body}</> : body}</div>;
}

function Row({ session, channels, past }) {
  const open = past.openId === session.id;
  const live = session.video_kind === 'live';
  const used = typeof session.minutes_used === 'number' ? minutesText(session.minutes_used) : null;
  const charged = typeof session.credits_charged === 'number' ? creditsText(session.credits_charged) : null;
  return (
    <li className="pst-row">
      <button
        type="button"
        className="pst-toggle"
        data-pst="row"
        aria-expanded={open}
        aria-controls={`pst-detail-${session.id}`}
        onClick={() => past.toggle(session.id)}
      >
        <span className="pst-when">{startedAt(session.started_at)}</span>
        <span className="pst-channel">{channelLabel(session.channel_id, channels)}</span>
        <span className="pst-kind">{live ? PAST_TEXT.live : PAST_TEXT.recorded}</span>
        {used ? <span className="pst-used">{used}</span> : null}
        {charged ? <span className="pst-charged">{charged}</span> : null}
        {/* F493: last in the row, so nothing before it moves; absent for every other session. */}
        {session.capture_route === 'microphone' ? <span className="pst-mic" data-pst="mic-label">{MIC_LABEL_TEXT}</span> : null}
      </button>
      {open ? (
        <>
          <Detail session={session} state={past.details[session.id]} past={past} source={channelLabel(session.channel_id, channels)} />
          {live
            ? <DeleteControl session={session} removal={past.removal} onAsk={past.askDelete} onCancel={past.cancelDelete} onConfirm={past.confirmDelete} />
            : <p className="pst-note">{PAST_TEXT.recordedKept}</p>}
        </>
      ) : null}
    </li>
  );
}

// 2026-12-03 round 2 (4), phones: My sessions is a short list, the latest PHONE_SHORT_LIST rows (the date and the
// channel at the left, minutes and credits at the right, no ▸), with "See all" opening a full-height sheet of every
// row (Back closes it, useBackClose). A row opens the same detail as on desktop, under it; while the sheet is open the
// detail is drawn there only, so no id is on the page twice. Styles: factCheck.css (pst- classes).
export const PHONE_SHORT_LIST = 3;
const MY_SESSIONS = 'My sessions';

function shortWhen(iso) {
  const d = new Date(iso);
  if (typeof iso !== 'string' || Number.isNaN(d.getTime())) return null;
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return <time dateTime={iso}>{d.toLocaleString([], { day: 'numeric', month: 'short', ...(thisYear ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit' })}</time>;
}

function CompactRow({ session, channels, past, showDetail }) {
  const open = showDetail && past.openId === session.id;
  const live = session.video_kind === 'live';
  const used = typeof session.minutes_used === 'number' ? minutesText(session.minutes_used) : null;
  const charged = typeof session.credits_charged === 'number' ? creditsText(session.credits_charged) : null;
  const source = channelLabel(session.channel_id, channels);
  return (
    <li className="pst-row pst-row--compact">
      <button type="button" className="pst-toggle pst-toggle--compact" data-pst="row" aria-expanded={open} aria-controls={`pst-detail-${session.id}`} onClick={() => past.toggle(session.id)}>
        <span className="pst-c-main"><span className="pst-c-date">{shortWhen(session.started_at)}</span><span className="pst-c-channel">{source}</span></span>
        <span className="pst-c-side">{used ? <span className="pst-used">{used}</span> : null}{charged ? <span className="pst-charged">{charged}</span> : null}</span>
      </button>
      {open ? (
        <>
          <Detail session={session} state={past.details[session.id]} past={past} source={source} />
          {live
            ? <DeleteControl session={session} removal={past.removal} onAsk={past.askDelete} onCancel={past.cancelDelete} onConfirm={past.confirmDelete} />
            : <p className="pst-note">{PAST_TEXT.recordedKept}</p>}
        </>
      ) : null}
    </li>
  );
}

/** The phone section as a function of the hook's state; `initialSheet` opens See all (tests). */
export function PastSessionsPhoneView({ past, channels, initialSheet = false }) {
  const heading = useRef(null);
  const seeAll = useRef(null);
  const sheetBox = useRef(null);
  const sheetHeading = useRef(null);
  const announcer = useRef(null);
  if (!announcer.current) announcer.current = createAnnouncer();
  const [sheet, setSheet] = useState(initialSheet);
  const closeSheet = () => setSheet(false);
  useBackClose(sheet, closeSheet);
  // Focus goes to the sheet's heading when it opens, and back to See all when it closes.
  const wasOpen = useRef(sheet);
  useEffect(() => {
    if (sheet) sheetHeading.current?.focus();
    else if (wasOpen.current) seeAll.current?.focus();
    wasOpen.current = sheet;
  }, [sheet]);
  const announced = past.notice === 'deleted';
  useEffect(() => { if (announced) (wasOpen.current ? sheetHeading : heading).current?.focus(); }, [announced]);
  const status = <p className="pst-status" role="status" aria-live="polite">{announced ? PAST_TEXT.deleted : ''}</p>;
  let body;
  if (past.phase === 'loading') {
    body = <p className="fc-empty">{PAST_TEXT.loading}</p>;
  } else if (past.phase === 'error') {
    body = (
      <>
        <p className="pst-error" role="alert">{PAST_TEXT.loadError}</p>
        <button type="button" className="ltv-action-btn" data-pst="retry" onClick={past.retry}>{PAST_TEXT.tryAgain}</button>
      </>
    );
  } else if (past.rows.length === 0) {
    body = <p className="fc-empty">{PAST_TEXT.empty}</p>;
  } else {
    body = (
      <>
        <ul className="pst-list pst-list--compact">
          {past.rows.slice(0, PHONE_SHORT_LIST).map((s) => <CompactRow key={s.id} session={s} channels={channels} past={past} showDetail={!sheet} />)}
        </ul>
        {past.rows.length > PHONE_SHORT_LIST || past.hasMore ? (
          <button type="button" className="ltv-action-btn pst-seeall" data-pst="see-all" aria-haspopup="dialog" ref={seeAll} onClick={() => setSheet(true)}>See all</button>
        ) : null}
      </>
    );
  }
  return (
    <AnnounceProvider value={announcer.current.say}>
    {/* 2026-12-03: no heading here: the section sits under its own "My sessions" tab, so a heading would repeat the
        tab's label. The section keeps that name, and takes the focus the heading took after a deletion. */}
    <section className="pst pst--phone" aria-label={MY_SESSIONS} tabIndex={-1} ref={heading}>
      {sheet ? null : status}
      {body}
      <AnnouncerRegion announcer={announcer.current} />
    </section>
    {sheet ? (
      <div
        className="pst-sheet" role="dialog" aria-modal="true" aria-labelledby="pst-sheet-title" ref={sheetBox}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault?.(); closeSheet(); } else trapTab(e, sheetBox.current); }}
      >
        <div className="pst-sheet-head">
          <h2 className="pst-sheet-title" id="pst-sheet-title" tabIndex={-1} ref={sheetHeading}>{MY_SESSIONS}</h2>
          <button type="button" className="ltv-arrow pst-sheet-close" aria-label="Close my sessions" onClick={closeSheet}><span aria-hidden="true">×</span></button>
        </div>
        <div className="pst pst-sheet-body">
          <p className="pst-note">{PAST_TEXT.intro}</p>
          {status}
          <ul className="pst-list pst-list--compact">
            {past.rows.map((s) => <CompactRow key={s.id} session={s} channels={channels} past={past} showDetail />)}
          </ul>
          {past.moreFailed ? <p className="pst-error" role="alert">{PAST_TEXT.moreError}</p> : null}
          {past.hasMore ? (
            <button type="button" className="ltv-action-btn" data-pst="more" disabled={past.moreBusy} onClick={past.showMore}>
              {past.moreBusy ? PAST_TEXT.showingMore : PAST_TEXT.showMore}
            </button>
          ) : null}
        </div>
      </div>
    ) : null}
    </AnnounceProvider>
  );
}

function usePhoneWidth() {
  const read = () => {
    try { return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches === true; } catch { return false; }
  };
  const [phone, setPhone] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    let query = null;
    try { query = window.matchMedia(PHONE_QUERY); } catch { return undefined; }
    const sync = () => setPhone(query.matches === true);
    sync();
    query.addEventListener?.('change', sync);
    return () => query.removeEventListener?.('change', sync);
  }, []);
  return phone;
}

/** The section as a function of the hook's state. */
export function PastSessionsView({ past, channels }) {
  const heading = useRef(null);
  // One shared status node for every Copy and Export confirmation in this section (announce.jsx).
  const announcer = useRef(null);
  if (!announcer.current) announcer.current = createAnnouncer();
  const announced = past.notice === 'deleted';
  // After a deletion the row (and its focused button) is gone: focus moves to the heading.
  useEffect(() => { if (announced) heading.current?.focus(); }, [announced]);
  let body;
  if (past.phase === 'loading') {
    body = <p className="fc-empty">{PAST_TEXT.loading}</p>;
  } else if (past.phase === 'error') {
    body = (
      <>
        <p className="pst-error" role="alert">{PAST_TEXT.loadError}</p>
        <button type="button" className="ltv-action-btn" data-pst="retry" onClick={past.retry}>{PAST_TEXT.tryAgain}</button>
      </>
    );
  } else if (past.rows.length === 0) {
    body = <p className="fc-empty">{PAST_TEXT.empty}</p>;
  } else {
    body = (
      <>
        <ul className="pst-list">
          {past.rows.map((s) => <Row key={s.id} session={s} channels={channels} past={past} />)}
        </ul>
        {past.moreFailed ? <p className="pst-error" role="alert">{PAST_TEXT.moreError}</p> : null}
        {past.hasMore ? (
          <button type="button" className="ltv-action-btn" data-pst="more" disabled={past.moreBusy} onClick={past.showMore}>
            {past.moreBusy ? PAST_TEXT.showingMore : PAST_TEXT.showMore}
          </button>
        ) : null}
      </>
    );
  }
  return (
    <AnnounceProvider value={announcer.current.say}>
    <section className="pst" aria-labelledby="pst-heading">
      <h3 className="pst-heading" id="pst-heading" tabIndex={-1} ref={heading}>{PAST_TEXT.heading}</h3>
      <p className="pst-note">{PAST_TEXT.intro}</p>
      <p className="pst-status" role="status" aria-live="polite">{announced ? PAST_TEXT.deleted : ''}</p>
      {body}
      <AnnouncerRegion announcer={announcer.current} />
    </section>
    </AnnounceProvider>
  );
}

function PastSessionsBody({ sessionStatus, channels }) {
  const past = usePastSessions({ sessionStatus });
  const phone = usePhoneWidth(); // 2026-12-03 round 2 (4): up to 768px, the short list
  return phone ? <PastSessionsPhoneView past={past} channels={channels} /> : <PastSessionsView past={past} channels={channels} />;
}

/** Renders nothing, and reads nothing, unless the fact-check flag is on for this account (D3). */
export function PastSessions({ enabled, userId, sessionStatus, channels }) {
  if (!enabled) return null;
  // Keyed on the account, so another account's rows are never carried over.
  return <PastSessionsBody key={userId || 'none'} sessionStatus={sessionStatus} channels={channels} />;
}
