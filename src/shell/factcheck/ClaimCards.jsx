// F344 T6 / F417 / F424: the claim cards and the Claims tab of the fact-check panel (split out of FactCheckPanel.jsx, F439).
import { useEffect, useId, useRef, useState } from 'react';
import { creditsText } from '../../lib/creditsStore.js';
import { DELAY_SECONDS, NO_SOURCES_TEXT, PAST_TEXT, VERDICTS, claimBadge, kindTag, safeSourceUrl, sourceLabel } from './factCheckText.js';
import { ReportControls } from './FactCheckParts.jsx';
import { filterClaims, shownResult, verdictCounts } from './claimFilter.js';
import { VerdictTiles } from './FactCheckTabs.jsx';
import { claimLineIndex, claimTime } from './timeline.js';
import { CopyClaimButton } from './ClaimExport.jsx';
import { useAnnounce } from './announce.jsx';
import { claimCopyText } from './claimExport.js';
import { TimeLabel } from './Transcript.jsx';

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
export function Card({ claim, price, balance, recheck, onAsk, onConfirm, onCancel, share, anchor = false, source = '', copyKey = 'fc', timing = {}, onSeeTranscript = null }) {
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
