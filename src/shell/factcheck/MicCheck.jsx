// F495: the hidden microphone check on the start screen (only with ?fcmedia=1, only on the microphone route). A
// function of view.micCheck; the controller runs the check. Nothing here starts a session or sends anything.
import { useState } from 'react';
import { appliedText, sessionText } from '../../lib/factcheck/micCheck.js';
import {
  MIC_CHECK_BUTTON_TEXT, MIC_CHECK_COPIED_TEXT, MIC_CHECK_COPY_FAILED_TEXT, MIC_CHECK_INTRO_TEXT, MIC_CHECK_OTHER_BUTTON_TEXT,
  MIC_CHECK_OTHER_INTRO_TEXT, micCheckProgressText,
} from './factCheckText.js';

const fixed = (v, digits = 3) => (typeof v === 'number' ? v.toFixed(digits) : '–');

/** F495: copies the results and puts them on the console; resolves with the line to show. */
export async function copyMicCheck(text, env = globalThis) {
  try { console.info(text); } catch { /* no console */ }
  try {
    await env.navigator.clipboard.writeText(text);
    return MIC_CHECK_COPIED_TEXT;
  } catch {
    return MIC_CHECK_COPY_FAILED_TEXT;
  }
}

function TrialTable({ result }) {
  return (
    <table className="fc-mic-check-table">
      <thead><tr><th scope="col">Trial</th><th scope="col">Peak</th><th scope="col">RMS</th><th scope="col">Echo / noise / gain</th><th scope="col">Audio session</th><th scope="col">Note</th></tr></thead>
      <tbody>
        {result.trials.map((t) => (
          <tr key={t.id} data-best={t.id === result.verdict.best ? 'true' : undefined}>
            <th scope="row">{t.id === result.verdict.best ? `${t.id} (best)` : t.id}</th>
            <td>{fixed(t.peak)}</td>
            <td>{fixed(t.rms, 4)}</td>
            <td>{appliedText(t.settings)}</td>
            <td>{sessionText(t.session)}</td>
            <td>{t.skipped ? `Skipped: ${t.skipped}` : t.notMeasured ? `Not measured (${t.notMeasured})${t.note ? `; ${t.note}` : ''}` : t.error ? `Error ${t.error}${t.note ? `; ${t.note}` : ''}` : `${t.label}${t.note ? `; ${t.note}` : ''}`}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function MicCheck({ check, copy = copyMicCheck }) {
  const [copied, setCopied] = useState('');
  const a = check.actions;
  if (check.phase === 'running') {
    return (
      <div className="fc-mic-check" data-fc="mic-check">
        <p role="status">{check.label ? micCheckProgressText(check.step, check.total, check.label) : 'Starting the microphone test…'}</p>
        {check.mode === 'other' ? <p className="fc-note">{MIC_CHECK_OTHER_INTRO_TEXT}</p> : null}
        {check.message ? <p className="fc-notice">{check.message}</p> : null}
        <button type="button" className="ltv-action-btn fc-btn" data-fc="mic-check-cancel" onClick={() => a.cancel()}>Cancel test</button>
      </div>
    );
  }
  const { speaker, other } = check;
  const otherTrial = other?.trials.find((t) => t.id === 'A');
  return (
    <div className="fc-mic-check" data-fc="mic-check">
      {check.message ? <p className="fc-notice" role="status">{check.message}</p> : null}
      {speaker ? (
        <>
          <p className="fc-mic-check-verdict" data-fc="mic-check-verdict"><strong>{speaker.verdict.text}</strong></p>
          <TrialTable result={speaker} />
        </>
      ) : <p className="fc-note">{MIC_CHECK_INTRO_TEXT}</p>}
      {other ? (
        <p className="fc-mic-check-verdict" data-fc="mic-check-other">
          <strong>{other.verdict.text}</strong>{otherTrial ? ` Peak ${fixed(otherTrial.peak)}, RMS ${fixed(otherTrial.rms, 4)}.` : ''}
        </p>
      ) : null}
      <div className="fc-actions">
        <button type="button" className="ltv-action-btn fc-btn" data-fc="mic-check-start" onClick={() => { setCopied(''); a.start('speaker'); }}>{MIC_CHECK_BUTTON_TEXT}</button>
        {speaker || other ? (
          <>
            <button type="button" className="ltv-action-btn fc-btn" data-fc="mic-check-copy" onClick={() => { void copy(check.text).then(setCopied); }}>Copy results</button>
            <button type="button" className="ltv-action-btn fc-btn" data-fc="mic-check-other" onClick={() => { setCopied(''); a.start('other'); }}>{MIC_CHECK_OTHER_BUTTON_TEXT}</button>
          </>
        ) : null}
      </div>
      {copied ? <p className="fc-note" role="status">{copied}</p> : null}
      {check.text ? (
        <details className="fc-mic-check-text"><summary>Results as text</summary><pre>{check.text}</pre></details>
      ) : null}
    </div>
  );
}
