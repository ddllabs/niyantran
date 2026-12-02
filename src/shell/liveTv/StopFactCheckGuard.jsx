// F512: on phones Back during a running fact-check asks first. While a session runs the page holds one history entry
// (backStack.js); Back takes it and opens "Stop fact-check?". Stop ends the session through the page's own Stop (the
// same handler as the Stop button) and then leaves, as Back would have; Keep going closes the question and holds the
// entry again. When the session ends by itself the entry is given back. Overlays opened later stack above it, so Back
// closes them first.
import { useEffect, useRef, useState } from 'react';
import { useBackClose } from '../backStack.js';
import { trapTab } from './focusTrap.js';

/**
 * `armed`: a session is running and this is a phone. `onStop`: the existing stop handler. `leave`: what Back would
 * have done (history.back by default). Returns whether the question is open and its two answers.
 */
export function useStopFactCheckGuard({ armed, onStop, leave = () => window.history.back(), stack = undefined }) {
  const [asking, setAsking] = useState(false);
  const [leaving, setLeaving] = useState(false);
  // A new session (or the end of this one) clears both.
  useEffect(() => { if (!armed) { setAsking(false); setLeaving(false); } }, [armed]);
  useBackClose(armed && !asking && !leaving, () => setAsking(true), stack);
  return {
    asking: armed && asking,
    stop() {
      setLeaving(true); // no new entry while the session winds down and the page is left
      setAsking(false);
      onStop?.();
      leave();
    },
    keepGoing() { setAsking(false); },
  };
}

/** The question. role=alertdialog, focus moves to Keep going (the safe answer) and returns on close; Escape keeps going. */
export function StopFactCheckDialog({ onStop, onKeepGoing }) {
  const box = useRef(null);
  const keep = useRef(null);
  useEffect(() => {
    const doc = box.current?.ownerDocument;
    const opener = doc?.activeElement ?? null;
    keep.current?.focus?.({ preventScroll: true });
    return () => {
      setTimeout(() => {
        const active = doc?.activeElement;
        if (active && active !== doc.body) return;
        if (opener && opener !== doc?.body && opener.isConnected) opener.focus?.({ preventScroll: true });
      }, 0);
    };
  }, []);
  return (
    <div className="ltv-stopask-scrim">
      <div
        ref={box}
        className="ltv-stopask"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="ltv-stopask-title"
        aria-describedby="ltv-stopask-text"
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault?.(); onKeepGoing(); return; }
          trapTab(e, box.current);
        }}
      >
        <h2 id="ltv-stopask-title" className="ltv-stopask-title">Stop fact-check?</h2>
        <p id="ltv-stopask-text" className="ltv-stopask-text">Going back ends the fact-check. The minutes used so far are charged.</p>
        <div className="ltv-stopask-actions">
          <button type="button" ref={keep} className="ltv-action-btn ltv-stopask-btn" data-stopask="keep" onClick={onKeepGoing}>Keep going</button>
          <button type="button" className="ltv-action-btn ltv-stopask-btn ltv-stopask-stop" data-stopask="stop" onClick={onStop}>Stop</button>
        </div>
      </div>
    </div>
  );
}
