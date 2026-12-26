// F344 T6: the Live TV fact-check panel. A function of the view the controller publishes, so every
// state can be rendered without a network or a browser capture. ADR 0006 holds: the panel shows
// only text a provider returned and verdicts a check returned; where there is nothing it says so.
// Styles: factCheck.css is pulled in by liveTv.css (@import), because a lazy chunk may not carry a
// stylesheet of its own (scripts/check-bundle.mjs) and terminalStyles.js is generated.
import { useEffect, useMemo, useRef, useState } from 'react';
import { PHONE_QUERY, useBackClose } from '../backStack.js';
import { creditsText, formatCredits } from '../../lib/creditsStore.js';
import {
  BUDGET_ENDED_TEXT, BUDGET_PAUSED_TEXT, COVERS_REST_TEXT, DELAY_SECONDS, OPEN_ENDED_LABEL, OPEN_ENDED_LINES, THREE_HOUR_NOTICE, blockOptions, confirmStart, coverLength, MIC_ENDED_TEXT, MIC_FIXED_TEXT, MIC_LABEL_TEXT, MIC_NOT_SHAREABLE_TEXT, MIC_SILENT_TEXT, MIC_STEPS_TEXT, MIC_WAITING_TEXT, NEEDS_COMPUTER_EXTERNAL_TEXT, NOT_AVAILABLE_HERE_TEXT, NOT_OFFERED_HERE_TEXT, NO_SPEECH_TEXT, NO_SOUND_TEXT, NO_SOUND_YET_TEXT, MIC_GUIDANCE_TEXT, IOS_UNMUTE_TEXT, notHeardText, AUDIO_ENDED_TEXT, STREAM_ENDED_TEXT, STREAM_WAITING_TEXT, micSettingsText, microphoneErrorMessage, defaultBlock, endReasonText, errorMessage, formatClock, lowCreditsNoticeText, minutesText, openEndedOption, silenceNoticeText, reanalyzeIntroText, seekLateText, seekPendingText,
} from './factCheckText.js';
import { CoveredBanner, Parts } from './FactCheckParts.jsx';
import { formatPosition, partModel } from './factCheckShare.js';
import { badgeOf, filterClaims, shownResult } from './claimFilter.js';
import { RovingTabs } from './FactCheckTabs.jsx';
import { SILENT_NOTICE_MS, blockLine, meterLine, rateLine, statusLine } from './panelStatus.js';
import { claimLineIndex, lineTime, quoteRange } from './timeline.js';
import { buildTranscriptText } from './transcriptTools.js';
import { LIMITS } from '../../lib/factcheck/session.js';
import { SummaryTab } from './SummaryTab.jsx';
import { DownloadMenu, videoWatchLink } from './ClaimExport.jsx';
import { CloseIcon } from './cardIcons.jsx';
import { AnnounceProvider, AnnouncerRegion, createAnnouncer } from './announce.jsx';
import { exportFileName, sessionExportText, sessionStartOf } from './claimExport.js';
import { Card, ClaimCard, Claims } from './ClaimCards.jsx';
import { LineText, TimeLabel, Transcript } from './Transcript.jsx';
import { MicCheck } from './MicCheck.jsx';
import { trapTab } from '../liveTv/focusTrap.js';

const LINK_SLOT_ID = 'fc-linkslot';
// F500 T3: up to this width (a phone, liveTv.css and factCheck.css use the same number) the start screen is a bottom
// sheet under the pinned video, and a dialog only there. Wider, and wherever the query cannot be read (no window, as in
// server rendering and the pinned-markup tests), nothing about it changes.
const SHEET_QUERY = PHONE_QUERY;
function sheetQuery() {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
    return window.matchMedia(SHEET_QUERY);
  } catch { return null; }
}
const sheetMatches = () => sheetQuery()?.matches === true;

// Follows the phone query, so a phone turned wider (or a window resized) drops the dialog behaviour.
function useSheet() {
  const [sheet, setSheet] = useState(sheetMatches);
  useEffect(() => {
    const mq = sheetQuery();
    if (!mq) return undefined;
    const onChange = () => setSheet(mq.matches === true);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    // Safari before 14 has only the older listener methods.
    if (typeof mq.addListener !== 'function') return undefined;
    mq.addListener(onChange);
    return () => mq.removeListener?.(onChange);
  }, []);
  return sheet;
}

// The sheet starts at the pinned stage's bottom (--ltv-top + --ltv-stage-h), which holds only once the channel selector
// has scrolled away. So when it opens, the page's one scroller (.ltv-main) is scrolled down until the stage's top sits at
// the scroller's top edge. Only ever down; nothing moves when the stage is already there. A jump under reduced motion.
function pinStage(el) {
  try {
    const scroller = el?.closest?.('.ltv-main');
    const stage = scroller?.querySelector?.('.ltv-player-stage');
    if (!stage || typeof scroller.scrollBy !== 'function') return;
    const down = stage.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (!(down >= 1)) return;
    const calm = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollBy({ top: down, behavior: calm ? 'auto' : 'smooth' });
  } catch { /* a missing scroll never blocks the start screen */ }
}

// Runs `fn` after the next frame is laid out (a timer where there are no frames); the result cancels it.
function nextFrame(fn) {
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    const id = window.requestAnimationFrame(fn);
    return { cancel: () => window.cancelAnimationFrame?.(id) };
  }
  const id = setTimeout(fn, 16);
  return { cancel: () => clearTimeout(id) };
}

// Makes everything outside `el` inert: each sibling of `el` and of each of its ancestors up to the body. Returns the
// undo, which clears only what this call set (an element that was inert already stays so).
export function inertOutside(el) {
  const changed = [];
  const stop = el?.ownerDocument?.body ?? null;
  for (let node = el; node && node !== stop && node.parentElement; node = node.parentElement) {
    for (const sib of node.parentElement.children) {
      if (sib === node || sib.inert) continue;
      sib.inert = true;
      changed.push(sib);
    }
  }
  return () => { for (const sib of changed) sib.inert = false; };
}
// How long the Transcript tab's dot pulses after a new line (the CSS animation is of the same length).
const PULSE_MS = 1200;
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
    // F493: the own-window channel on a device without tab sharing needs a computer; a device that could listen but
    // whose route is switched off remotely is told it is not available here; the old line stays for a device that can
    // neither share a tab nor use a microphone.
    const c = view.capture;
    const why = c?.external ? NEEDS_COMPUTER_EXTERNAL_TEXT : c?.capable ? NOT_OFFERED_HERE_TEXT : 'Fact-check is available on Chrome on a computer';
    return <span className="fc-note" role="note">{why}</span>;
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

// F491: the diagnostic line, read out by a tester on a phone. F493: the view carries mediaDiag only with the
// ?fcmedia=1 switch on and while a phone-route capture runs.
export function MediaDiagLine({ diag }) {
  const peak = typeof diag.peak === 'number' ? diag.peak.toFixed(2) : '–';
  const facts = `Audio test: ${diag.path || '…'} · ${diag.sampleRate ?? '…'} Hz · ${diag.pieces} pieces captured · last peak ${peak}${diag.settings ? ` · ${micSettingsText(diag.settings)}` : ''}`;
  return (
    <p className="fc-note fc-media-diag" data-fc="media-diag" role="status">
      {diag.silent ? <strong>{diag.path === 'microphone' ? `${MIC_SILENT_TEXT} ` : 'No audio is reaching the checker (silent). '}</strong> : null}{facts}
    </p>
  );
}

// F491: the stream route reads the page's own <video>, so tab-sharing advice would be wrong there.
export const STREAM_RELOADED_TEXT = 'The stream was reloaded, so fact-check stopped. Start again to continue.';
// F536: on a computer, Chrome keeps a "Sharing this tab" bar on screen while fact-check listens; its Stop sharing button
// ends the session. Said once on the tab-sharing route's start screen, nowhere else (a phone never shares a tab).
export const SHARING_BAR_TEXT = 'While it listens, Chrome shows a “Sharing this tab” bar. Its Stop sharing button ends the session.';
export const STREAM_STEPS_TEXT = 'Audio is read from the stream on this page. Keep the screen on until the session ends.';
// F492: a microphone track that ended is the browser's 'browser' end; its wording must not speak of sharing.
// F493: on the stream route the browser ending the capture is the stream's audio stopping, not sharing ending; on a
// device without tab sharing (`phone`) it is never worded as sharing.
const endText = (s, lastCapture = null, phone = false) => (s.endReason === 'stream_reloaded' ? STREAM_RELOADED_TEXT
  : s.endReason === 'no_speech' ? NO_SPEECH_TEXT
  : s.endReason === 'no_sound' ? NO_SOUND_TEXT
  : s.endReason === 'not_heard' ? notHeardText(s.final, { microphone: lastCapture === 'microphone' }) // F496
  : s.endReason === 'browser' && lastCapture === 'microphone' ? MIC_ENDED_TEXT
  : s.endReason === 'browser' && lastCapture === 'element' ? STREAM_ENDED_TEXT
  : s.endReason === 'browser' && phone ? AUDIO_ENDED_TEXT
    : endReasonText(s.endReason, s.endDetail));
// F493: the label of a session heard through the microphone (running and ended views), one plain line.
const MicLabel = () => <p className="fc-note fc-mic-label" data-fc="mic-label" role="note">{MIC_LABEL_TEXT}</p>;
function streamErrorMessage(e, captureFailures) {
  const free = 'Nothing was charged.';
  if (e.reason === 'handler') return { text: 'Processing the stream’s audio failed, so the session ended. You were charged only for the time used.', retry: true };
  if (e.reason === 'cross_origin') return { text: `This page cannot read the stream’s audio as it is playing now. ${free} Reload the stream and try again.`, retry: true };
  if (captureFailures >= 2) return { text: `Reading the stream’s audio failed twice in a row, so trying again is unlikely to help. ${free}`, retry: false };
  return { text: `Fact-check could not read the stream’s audio on this page. ${free}`, retry: true };
}

// F493: `phone` (a device without tab sharing) words it without the tab.
function MutedWarning({ onUnmute, phone = false }) {
  return (
    <div className="fc-warning" role="alert">
      <p><strong>The video is muted.</strong> {phone ? 'Fact-check listens to the video’s sound, so unmute the video first.' : 'Fact-check listens to the tab’s sound, so unmute the video first.'}</p>
      <button type="button" className="ltv-action-btn fc-btn" data-fc="unmute" onClick={onUnmute}>Unmute video</button>
    </div>
  );
}

// `reanalysis` is set when "Re-analyze this block" opened this screen (F363): the length is preselected,
// the already-covered banner is skipped, and focus moves here. The panel mounts it again for each press.
// The notices of a running session: silence, and (F480) an open-ended session's low credits and three-hour end.
// One slot, so the panel's other children keep their positions (React derives element ids from them).
// F496: `mic`: the session is heard through the microphone, so the silence notice says what to check. `notYet`: on the
// microphone or stream route nothing audible has been captured, so the 30-second stop applies and the notice says so
// (from NO_SOUND_YET_NOTICE_MS of silence, two pieces), in the same slot.
const NO_SOUND_YET_NOTICE_MS = 10000;
function RunningNotices({ s, live, mic = false, notYet = false }) {
  return (
    <>
      {s.status === 'running' && notYet && s.silentFor >= NO_SOUND_YET_NOTICE_MS ? (
        <p className="fc-notice" role="note">{mic ? `${NO_SOUND_YET_TEXT} ${MIC_GUIDANCE_TEXT}` : NO_SOUND_YET_TEXT}</p>
      ) : s.status === 'running' && s.silentFor > SILENT_NOTICE_MS ? (
        <p className="fc-notice" role="note">{silenceNoticeText(SILENT_NOTICE_MS, LIMITS.silentMs, { microphone: mic })}</p>
      ) : null}
      {live && s.openEnded && s.lowCredits === true ? <p className="fc-notice" role="note">{lowCreditsNoticeText(s.secondsLeft)}</p> : null}
      {live && s.openEnded && s.ceilingNotice ? <p className="fc-notice" role="note">{THREE_HOUR_NOTICE}</p> : null}
    </>
  );
}

// F480: what the picker remembers as the user's choice: a number of minutes, or 'open' for "Until I stop".
const choiceKey = (o) => (o.openEnded ? 'open' : o.minutes);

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
  // F500 T3: on a phone the screen is a modal sheet. While it is open the rest of the page is inert and focus is in it
  // (on the sheet itself, unless a re-analysis already put it on its intro); when it closes the page is restored and,
  // if focus was lost with the sheet, it returns to the start button. The element tree is the same either way: only the
  // root's class and dialog attributes differ (the panel's useId order depends on the tree).
  const sheet = useSheet();
  // F512: on a phone, Android Back closes the sheet as Cancel does.
  useBackClose(sheet, onCancel);
  const box = useRef(null);
  // What had focus when the screen opened (read on the first render, before any effect moves focus): the start button,
  // or "Re-analyze this block". Focus goes back to it on close while it is still in the page, else to the start button.
  const [opener] = useState(() => (typeof document === 'undefined' ? null : document.activeElement ?? null));
  useEffect(() => {
    const el = box.current;
    if (!sheet || !el) return undefined;
    // The page gets room below its content while the sheet is open (factCheck.css, data-sheet-open), so even a short
    // page can scroll the video to its pinned place; the scroll waits a frame for that room to be laid out.
    const page = el.closest?.('.ltv-page') ?? null;
    page?.setAttribute('data-sheet-open', '');
    const frame = nextFrame(() => pinStage(el));
    const undo = inertOutside(el);
    if (!el.contains(el.ownerDocument?.activeElement)) el.focus({ preventScroll: true });
    return () => {
      frame.cancel();
      page?.removeAttribute('data-sheet-open');
      undo();
      setTimeout(() => {
        const active = document.activeElement;
        if (active && active !== document.body) return;
        if (opener && opener !== document.body && opener.isConnected) opener.focus();
        else document.getElementById('fc-entry')?.focus();
      }, 0);
    };
    // The opener is fixed for the life of this screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet]);
  const sheetProps = sheet ? {
    role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Choose a length', tabIndex: -1,
    onKeyDown: (e) => {
      if (e.key === 'Escape') {
        // The page's own Escape listeners (fullscreen, the channel list) must not act on it as well.
        e.stopPropagation();
        e.preventDefault?.();
        onCancel();
        return;
      }
      trapTab(e, box.current);
    },
  } : {};
  const balance = typeof view.balance === 'number' ? view.balance : null;
  // F480: "Until I stop" comes after the fixed lengths.
  // F492: the microphone route is offered for fixed lengths only (room noise never counts as silence).
  const phone = Boolean(view.capture); // F493: a device without tab sharing (the key is absent on desktop Chromium)
  const micRoute = view.capture?.route === 'microphone';
  const elementRoute = view.capture?.route === 'element';
  const options = [...blockOptions(view.flag.creditsPerMinute, balance), ...(micRoute ? [] : [openEndedOption(view.flag.creditsPerMinute, balance)])];
  // A re-analysis keeps its preselected length even when it is not affordable (D11): it shows the
  // "Needs ..." line and Start is disabled until the user picks a length they can pay for.
  const keepsPreselect = (o) => o.affordable || (reanalysis != null && !o.openEnded && o.minutes === reanalysis.minutes);
  const wanted = preferred ?? cover;
  const chosen = options.find((o) => choiceKey(o) === wanted && keepsPreselect(o)) || defaultBlock(options);
  return (
    <div className={sheet ? 'fc-choose fc-choose--sheet' : 'fc-choose'} ref={box} {...sheetProps}>
      {reanalysis ? (
        <>
          <p className="fc-reanalyze-intro" tabIndex={-1} ref={intro}>{reanalyzeIntroText(formatPosition(reanalysis.fromS), { phone })}</p>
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
      {/* F495: the microphone check shares the muted warning's slot (a new sibling slot would shift React's useId values
          of everything after it), so without view.micCheck the markup stays byte for byte what it was. */}
      {view.micCheck
        ? <>{isMuted ? <MutedWarning onUnmute={onUnmute} phone={phone} /> : null}<MicCheck check={view.micCheck} /></>
        : isMuted ? <MutedWarning onUnmute={onUnmute} phone={phone} /> : null}
      {covered && !anyway && !reanalysis ? (
        <CoveredBanner model={covered} onShow={(id) => { setAnyway(true); onShowPart(id); }} onAnyway={() => setAnyway(true)} onCancel={onCancel} />
      ) : (
      <>
      <div className="fc-options" role="group" aria-label="Block length">
        {options.map((o) => (
          <button
            type="button"
            key={choiceKey(o)}
            className="fc-option"
            {...(o.openEnded ? { 'data-open-ended': 'true' } : { 'data-minutes': o.minutes })}
            aria-pressed={chosen != null && choiceKey(chosen) === choiceKey(o)}
            disabled={!o.affordable}
            onClick={() => setPreferred(choiceKey(o))}
          >
            <span className="fc-option-minutes">{o.openEnded ? OPEN_ENDED_LABEL : minutesText(o.minutes)}</span>
            {o.openEnded ? null : <span className="fc-option-price">{creditsText(o.price)}</span>}
            {!o.openEnded && o.minutes === cover ? <span className="fc-option-hint">{COVERS_REST_TEXT}</span> : null}
            {o.affordable ? null : (
              <span className="fc-option-why">{`Needs ${creditsText(o.openEnded ? o.blockPrice : o.price)}; you have ${formatCredits(balance)}`}</span>
            )}
          </button>
        ))}
      </div>
      <ul className="fc-facts">
        {elementRoute ? <li>{STREAM_STEPS_TEXT}</li> : micRoute ? <><li>{MIC_STEPS_TEXT}</li>{view.capture.platform === 'ios' ? <li>{IOS_UNMUTE_TEXT}</li> : null}<li>{MIC_FIXED_TEXT}</li></> : phone ? null : <><li>{external ? 'Your browser will ask what to share. Choose the YouTube window’s tab and switch “Also share tab audio” on.' : 'Your browser will ask to share this tab’s audio.'}</li><li>{SHARING_BAR_TEXT}</li></>}
        <li>{chosen?.openEnded ? 'Each block is held from your credits as the check goes on.' : 'The whole block is held from your credits when you start.'}</li>
        <li>Each minute that starts is charged in full, with a one-minute minimum. Silence counts as use.</li>
        <li>Unused whole minutes are released when the session ends.</li>
        <li>Closing Live TV ends the session.</li>
        <li>The video must be unmuted.</li>
        {phone ? null : <li>Fact-check needs Chrome on a computer.</li>}
        {/* F493: a session heard through the microphone is never shared publicly; the line takes the sharing line's slot. */}
        {sharing ? <li>{micRoute ? MIC_NOT_SHAREABLE_TEXT : 'Other users of this video will be able to pay to see the transcript and verdicts of this block.'}</li> : null}
      </ul>
      <div className="fc-actions">
        {/* F484: in the pinned row, so the lines are in view without scrolling and cannot overlap the buttons. */}
        {chosen?.openEnded ? (
          <div className="fc-open-lines">
            {OPEN_ENDED_LINES(chosen.price).map((line) => <p key={line}>{line}</p>)}
          </div>
        ) : null}
        <button
          type="button"
          className="ltv-action-btn primary fc-btn"
          data-fc="confirm"
          disabled={!chosen || !chosen.affordable || reanalysis?.seek === 'pending' || view.micCheck?.phase === 'running'}
          onClick={() => chosen && chosen.affordable && confirmStart({ isMuted, onUnmute, onConfirm }, chosen.openEnded ? null : chosen.minutes, view.flag.creditsPerMinute)}
        >
          {chosen ? `${isMuted ? 'Unmute and start' : 'Start'} ${chosen.openEnded ? 'until I stop' : minutesText(chosen.minutes)} · ${creditsText(chosen.openEnded ? chosen.blockPrice : chosen.price)}${chosen.openEnded ? ' held' : ''}` : 'Start'}
        </button>
        <button type="button" className="ltv-action-btn fc-btn" data-fc="cancel" onClick={onCancel}>Cancel</button>
      </div>
      </>
      )}
    </div>
  );
}

// F493: `capture` is the route being taken on a device without tab sharing (null on desktop Chromium).
function Waiting({ status, onStop, capture = null }) {
  return (
    <div className="fc-waiting">
      {status === 'sharing' && capture === 'microphone' ? <p>{MIC_WAITING_TEXT}</p> : status === 'sharing' && capture === 'element' ? <p>{STREAM_WAITING_TEXT}</p> : status === 'sharing' && capture ? <p>Starting fact-check…</p> : status === 'sharing' ? (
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

// Re-exported so the tests and PastSessions keep importing these from here (F439 split).
export { ClaimCard, Claims, LineText, TimeLabel, Transcript };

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
export function RunningControls({ session, onStop, linkOpen, onToggleLink, linkButton, rate = null, preview = false }) {
  const st = statusLine(session);
  const low = session.status === 'running' && blockLine(session)?.low === true;
  return (
    <>
      {st.tone === 'on' ? <span className={`fc-livedot fc-status--${st.tone}`} aria-hidden="true"><span className="fc-dot" /></span> : null}
      <span role={preview ? 'timer' : undefined} className={`fc-clock${low ? ' fc-clock--low' : ''}`}>{session.status === 'ending' ? 'Finishing…' : meterLine(session) ?? `${formatClock(session.secondsLeft)} left`}</span>
      <button
        type="button" className="ltv-action-btn fc-btn" data-fc="stop" disabled={session.status === 'ending'} onClick={onStop}
        title={rate || undefined} aria-description={rate || undefined}
      >
        {preview ? 'Stop preview' : 'Stop'}
      </button>
      {preview ? null : <button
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
      </button>}
    </>
  );
}

// The status line under the header. Outside a session it is the dot and words, as before. While a session runs
// its words are for screen readers only: the normal checking state is the dot in the top row, and "Finishing…"
// is already the clock's text (shown once).
function StatusLine({ session, live, phone = false }) {
  const st = statusLine(session, { phone });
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
  if (props.preview) return <PanelBody {...props} />;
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
export function PanelBody({ view, isMuted, onUnmute, onConfirm, onCancel, onStop, onRetry, onDismiss, onEndOrphan, onRecheckAsk, onRecheckConfirm, onRecheckCancel, persistent = false, channelName = '', playable = true, pasted = false, loadingChannels = false, onChoose, focusRequest = null, videoTitle = '', remainingSeconds = null, linkForm = null, linkOpen = false, onToggleLink = () => {}, canSeek = false, onSeekTo = null, timeZone = undefined, external = false, preview = null }) {
  const heading = useRef(null);
  const panel = useRef(null);
  const phoneLayout = useSheet(); // F500: up to 768px wide (the same query as the start screen's sheet)
  const linkButton = useRef(null);
  // One shared status node for every copy, export and download confirmation of this panel (announce.jsx).
  const announcer = useRef(null);
  if (!announcer.current) announcer.current = createAnnouncer();
  const say = announcer.current.say;
  const [openParts, setOpenParts] = useState({});
  const [tab, setTab] = useState('claims');
  const [filters, setFilters] = useState([]);
  const [pendingFocus, setPendingFocus] = useState(null);
  // F427: the line "See in transcript" asked for ({ seq, range, token }).
  const [target, setTarget] = useState(null);
  const toggleFilter = (key) => setFilters((f) => (f.includes(key) ? f.filter((k) => k !== key) : [...f, key]));
  const opensForNotice = useRef(view.session.status === 'idle'); // a late message must not take focus
  // F500 T3: on a phone the start screen opens as a sheet over the panel and takes focus itself (Choose).
  const opensAsSheet = useRef(view.session.status === 'choosing' && sheetMatches());
  useEffect(() => {
    // Focus without scrolling: when the panel is stacked below the player, the scroll is done on purpose below.
    if (!opensForNotice.current && !opensAsSheet.current) heading.current?.focus({ preventScroll: true });
    if (!opensForNotice.current && !opensAsSheet.current) revealPanel(panel.current);
    return () => {
      setTimeout(() => {
        const active = document.activeElement;
        if (!active || active === document.body) document.getElementById('fc-entry')?.focus();
      }, 0);
    };
    // Mount only: how the panel opened is decided once, then the heading is left alone.
  }, []);
  const s = view.session;
  const recheckPrice = view.flag?.recheckCredits ?? null;
  const priced = typeof recheckPrice === 'number';
  // The day of this session for file dates; null (today) when it cannot be told.
  const sessionDay = sessionStartOf(s);
  // What the ended session's exports (text and PDF) are made from; built only when a button is pressed.
  const endedInput = () => {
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
    const ctx = { rechecks: view.rechecks || {}, price: recheckPrice };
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
  const markers = useMemo(() => {
    const map = new Map();
    for (const c of s.claims) {
      const at = claimLineIndex(c, s.transcript);
      if (at < 0) continue;
      const seq = s.transcript[at].seq;
      map.set(seq, [...(map.get(seq) ?? []), { id: c.id, text: String(c.claim_en ?? '').slice(0, 80), badge: badgeOf(c, { rechecks: view.rechecks || {}, price: recheckPrice }) }]);
    }
    return map;
  }, [s.claims, s.transcript, view.rechecks, recheckPrice]);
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
  const sharedOn = Boolean(view.flag?.sharing && view.shared);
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
  const canRestart = s.status === 'ended' && view.flag?.available === true && typeof view.flag?.creditsPerMinute === 'number';
  const lastCapture = view.capture?.lastCapture ?? null;
  const phone = Boolean(view.capture); // F493: a device without tab sharing
  // F493: the route of the session on screen; only a microphone session is labelled.
  const heardByMic = lastCapture === 'microphone';
  const problem = s.status === 'error'
    ? (s.error?.source === 'capture' && lastCapture === 'element'
      ? streamErrorMessage(s.error, view.captureFailures || 0)
      : s.error?.source === 'capture' && lastCapture === 'microphone'
        ? microphoneErrorMessage(s.error, view.captureFailures || 0)
        : s.error?.source === 'capture' && phone
          ? { text: NOT_AVAILABLE_HERE_TEXT, retry: false }
          : errorMessage(s.error, { captureFailures: view.captureFailures || 0, external }))
    : null;
  // "Re-analyze this block" starts a new session, so it is offered only where a new session is: the choose
  // step, an ended session with a known price, and an error that offers Try again.
  // F424: the dot on the Transcript tab while live; it pulses briefly for each new transcript line (not at all
  // under prefers-reduced-motion: factCheck.css).
  const lineCount = s.transcript.length;
  // Is the session hearing the video? Running, not muted and not silent beyond the notice threshold.
  const hearing = s.status === 'running' && !isMuted && (preview ? preview.playing : !(s.silentFor > SILENT_NOTICE_MS));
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
    if (!preview && s.status === 'ended' && wasLive) msgs.push(`Fact-check ended. ${endText(s, lastCapture, phone)}`);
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
      key="tabs" idBase="fc" label="Fact-check results" active={tab} onChange={setTab}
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
  // F500 T3 (for T4): on a phone the running controls (dot, clock, Stop, link button) and the ended tag come BEFORE the
  // tabs in the DOM, so the keyboard order follows the phone's visual order, and the microphone label sits in the head
  // after this row instead of in the body. Three slots in the row either way, and the same order in every state of one
  // width, so the tabs are not remounted when a session ends. F503: turning a phone crosses the width while a session
  // runs, so each slot carries a key: React moves the three slots instead of replacing them, the tabs and Stop stay the
  // same nodes. A browser drops focus from a node it moves; React gives it back after the commit (it restores the
  // focused element that is still in the document), which FactCheckPanel.rotate.test.jsx checks.
  const runningEl = live ? <RunningControls key="running" session={s} onStop={onStop} linkOpen={linkOpen} onToggleLink={onToggleLink} linkButton={linkButton} rate={rate} preview={Boolean(preview)} /> : null;
  const endedTag = s.status === 'ended' ? <span key="ended" className="fc-ended-tag" aria-hidden="true">Ended</span> : null;
  const toprow = (
    <div className="fc-toprow">
      {phoneLayout ? runningEl : tabsEl}
      {phoneLayout ? endedTag : runningEl}
      {phoneLayout ? tabsEl : endedTag}
    </div>
  );
  const micInHead = phoneLayout && heardByMic && (s.status === 'running' || s.status === 'ended');
  return (
    <AnnounceProvider value={say}>
    <section className="fc-panel" aria-label="Fact-check" data-status={s.status} ref={panel}>
      <div className="fc-sr" aria-live="polite" aria-atomic="true">{view.announcement}</div>
      {/* The tree is the same in every state (a session ending must not remount the tabs, the heading or the
          paste field and drop focus): one header, one top row with the tabs, one slot. Only classes and the
          running controls change; the row shows wherever the tabs do. */}
      <header className={`fc-head ${compact ? 'fc-head--live' : 'fc-head--stack'}`}>
        <h3 id="fc-title" className={`fc-title${compact ? ' fc-sr' : ''}`} tabIndex={heading ? -1 : undefined} ref={heading}>Fact-check</h3>
        {/* F503: one shape at every width (a Fragment of the row and the microphone label's slot), so crossing 768px
            never remounts the row. */}
        {showWork ? <>{toprow}{micInHead ? <MicLabel /> : null}</> : null}
        <BlockLine session={s} line={compact} />
        {preview ? null : <StatusLine session={s} live={compact} phone={phone} />}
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

      {preview ? preview.controls : persistent && s.status === 'idle' ? (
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
      {s.status === 'sharing' || s.status === 'starting' ? <Waiting status={s.status} onStop={onStop} capture={phone ? (lastCapture ?? view.capture.route ?? 'none') : null} /> : null}

      {/* F491: the diagnostic shares the muted warning's slot. A new sibling slot would shift React's useId values of
          everything after it, so without mediaDiag the markup stays byte for byte what it was. F493: the microphone
          label shares the same slot while running, for the same reason. */}
      {s.status === 'running' && (view.mediaDiag || heardByMic)
        ? <>{heardByMic && !phoneLayout ? <MicLabel /> : null}{isMuted ? <MutedWarning onUnmute={onUnmute} phone={phone} /> : null}{view.mediaDiag ? <MediaDiagLine diag={view.mediaDiag} /> : null}</>
        : s.status === 'running' && isMuted ? <MutedWarning onUnmute={onUnmute} phone={phone} /> : null}
      <RunningNotices s={s} live={live} mic={heardByMic} notYet={(lastCapture === 'microphone' || lastCapture === 'element') && view.capture?.audible === false} />
      {(live || s.status === 'ended') && s.budgetReached ? (
        <p className="fc-notice" role="note">{s.status === 'ended' ? BUDGET_ENDED_TEXT : BUDGET_PAUSED_TEXT}</p>
      ) : null}
      {showWork && gaps ? (
        <p className="fc-notice" role="note">Some audio could not be processed; the transcript has gaps.</p>
      ) : null}

      {/* F493: the microphone label shares the end line's slot (no new sibling). */}
      {!preview && s.status === 'ended' ? (heardByMic
        ? <><p className="fc-ended">{endText(s, lastCapture, phone)}</p>{phoneLayout ? null : <MicLabel />}</>
        : <p className="fc-ended">{endText(s, lastCapture, phone)}</p>) : null}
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
              topic={live ? s.topic ?? null : null}
              emptyText={live ? 'No claims yet.' : 'No claims were found.'}
              timing={{ kind: s.videoKind ?? null, timeZone, seek: seekable ? onSeekTo : null }} onSeeInTranscript={seeInTranscript}
              filters={filters} onToggle={toggleFilter} onClear={() => setFilters([])} source={videoTitle || channelName}
              recheck={{
                price: recheckPrice, balance: view.balance, states: view.rechecks || {},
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
              emptyText={live ? (preview ? 'Transcript lines appear as audio is processed.' : `Listening… Text appears about ${DELAY_SECONDS} seconds behind the speaker.`) : 'No speech was transcribed.'}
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
              ctx={{ rechecks: view.rechecks || {}, price: recheckPrice }}
            />
          </div>
        </>
      ) : null}

      {/* Shared parts of a recorded video (Unlock, Re-analyze this block, Report) are not tucked behind a tab. */}
      {partsShown ? parts : null}
      </div>

      <div className="fc-foot">
      {s.status === 'ended' || s.status === 'error' ? (
        // F549 (2026-12-03): one short bar, [Download ▾] [New session] [✕], held above the bottom nav on a portrait
        // phone (factCheck.css) so it shows however far the claims were scrolled. The price of a new session is on
        // the length picker it opens; PDF (with or without the transcript) and the text file are in Download.
        <div className="fc-actions fc-endbar">
          {s.status === 'ended' && (s.claims.length > 0 || (preview && s.transcript.length > 0)) ? (
            <DownloadMenu
              say={say}
              withTranscript={s.transcript.length > 0}
              withClaims={s.claims.length > 0}
              buildText={() => {
                const { title, date, minutes, items, lines, kind } = endedInput();
                const text = items.length ? sessionExportText({ title, date, minutes, items, lines, kind, timeZone })
                  : buildTranscriptText({ title, date, timeZone, lines: lines.map(line => ({ text: line.text, time: lineTime(line, { kind, timeZone }).label })) });
                return { name: exportFileName({ title, date, timeZone }), text };
              }}
              buildPdf={(includeTranscript) => ({ ...endedInput(), startedAt: s.startedAt ?? null, includeTranscript, link: videoWatchLink(s.videoId ?? s.video_id) })}
            />
          ) : null}
          {preview?.endedActions}
          {canRestart ? (
            <button type="button" className="ltv-action-btn primary fc-btn" data-fc="again" onClick={onRetry}>New session</button>
          ) : null}
          {problem?.retry ? (
            <button type="button" className="ltv-action-btn primary fc-btn" data-fc="retry" onClick={onRetry}>Try again</button>
          ) : null}
          {preview ? null : (
            <button type="button" className="ltv-action-btn fc-btn fc-close" data-fc="dismiss" aria-label="Close" title="Close" onClick={onDismiss}><CloseIcon /></button>
          )}
        </div>
      ) : null}

      <p className="fc-disclaimer">{DISCLAIMER}</p>
      </div>
      <AnnouncerRegion announcer={announcer.current} />
    </section>
    </AnnounceProvider>
  );
}
