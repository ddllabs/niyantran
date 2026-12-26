// B1: "Copy" on a claim card and "Export" for a whole session. Both work on text the view already holds and make
// no request. Confirmations go to the view's ONE shared status node (announce.jsx) through `say`; nothing here
// carries a live region of its own. Styles: factCheck.css (fc-card-actions).
import { useEffect, useId, useRef, useState } from 'react';
import { copyToClipboard, downloadTextFile } from './transcriptTools.js';
import { CopyIcon, DoneIcon } from './cardIcons.jsx';

export const CLAIM_EXPORT_TEXT = {
  copied: 'Claim copied.',
  copyFailed: 'Could not copy. Select the text and copy it yourself.',
  exported: 'Session exported.',
  exportFailed: 'Could not make the file. Copy the claims one at a time instead.',
  pdfDone: 'PDF downloaded.',
  pdfFailed: 'Could not make the PDF. Try again.',
};

/** The watch link of a recorded video id, or '' when the id is not a plausible one. */
export function videoWatchLink(id) {
  return typeof id === 'string' && /^[\w-]{6,20}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : '';
}

/**
 * `text` is a function so the block is built only when pressed. `dataKey` is the data attribute prefix (fc or pst).
 * F549: an icon button (the card's tools row); its name is `label`, the tooltip says "Copy", and for a moment after a
 * copy the icon is a tick (the shared status node says it too).
 */
export function CopyClaimButton({ text, label = 'Copy this claim', dataKey = 'fc', say = () => {} }) {
  const attr = { [`data-${dataKey}`]: 'copy-claim' };
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return undefined;
    const t = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(t);
  }, [done]);
  return (
    <button
      type="button" className="fc-toolbtn" aria-label={label} title={done ? 'Copied' : 'Copy'} {...attr}
      onClick={async () => {
        let ok = false;
        try { ok = await copyToClipboard(text()); } catch { ok = false; }
        if (ok) setDone(true);
        say(ok ? CLAIM_EXPORT_TEXT.copied : CLAIM_EXPORT_TEXT.copyFailed);
      }}
    >
      {done ? <DoneIcon /> : <CopyIcon />}
    </button>
  );
}

/** `build` returns { name, text } when pressed. */
export function ExportButton({ build, dataKey = 'fc', label = 'Export', say = () => {} }) {
  const attr = { [`data-${dataKey}`]: 'export' };
  return (
    <button
      type="button" className="ltv-action-btn fc-btn" {...attr}
      onClick={() => {
        let ok = false;
        try { const { name, text } = build(); ok = downloadTextFile(name, text); } catch { ok = false; }
        say(ok ? CLAIM_EXPORT_TEXT.exported : CLAIM_EXPORT_TEXT.exportFailed);
      }}
    >
      {label}
    </button>
  );
}

/**
 * Saves the PDF made in the browser. The builder (pdf-lib, a canvas) is loaded only when this is pressed, so it stays
 * out of the main bundle. `build()` returns the claimPdf.js input: { title, link, date, minutes, items, note, timeZone }
 * and, for a session with a transcript, { lines, kind, startedAt, includeTranscript } (passed through unchanged).
 */
export async function savePdf(args, env = {
  document: typeof document !== 'undefined' ? document : undefined,
  URL: typeof URL !== 'undefined' ? URL : undefined,
  Blob: typeof Blob !== 'undefined' ? Blob : undefined,
}) {
  const { sessionPdfBytes, pdfFileName } = await import('./claimPdf.js');
  const bytes = await sessionPdfBytes(args);
  const { document: doc, URL: url, Blob: BlobCtor } = env;
  if (!doc || !url || !BlobCtor) throw new Error('no browser to save with');
  const href = url.createObjectURL(new BlobCtor([bytes], { type: 'application/pdf' }));
  try {
    const a = doc.createElement('a');
    a.href = href;
    a.download = pdfFileName({ title: args.title, date: args.date, timeZone: args.timeZone });
    a.style.display = 'none';
    doc.body.appendChild(a);
    a.click();
    a.remove?.();
  } finally {
    setTimeout(() => { try { url.revokeObjectURL(href); } catch { /* nothing to free */ } }, 30000); // a slow save dialog still needs the address
  }
}

/** "Download PDF" beside Export. aria-disabled and aria-busy while the file is being made (not `disabled`, which would drop keyboard focus); failures are said, never thrown. */
export function PdfButton({ build, dataKey = 'fc', disabled = false, say = () => {}, label = 'Download PDF', save = savePdf }) {
  const [busy, setBusy] = useState(false);
  const attr = { [`data-${dataKey}`]: 'pdf' };
  return (
    <button
      type="button" className="ltv-action-btn fc-btn" {...attr}
      disabled={disabled} aria-disabled={busy ? 'true' : undefined} aria-busy={busy ? 'true' : undefined}
      onClick={async () => {
        if (busy) return;
        setBusy(true);
        let ok = false;
        try { await save(build()); ok = true; } catch { ok = false; }
        setBusy(false);
        say(ok ? CLAIM_EXPORT_TEXT.pdfDone : CLAIM_EXPORT_TEXT.pdfFailed);
      }}
    >
      {busy ? 'Making PDF…' : label}
    </button>
  );
}

/**
 * F549: the ended panel's one Download button. It opens a short list under (on a phone: above) itself: the PDF with
 * the full transcript (when there is one: the old box's default), the PDF of the claims only, and the text file.
 * A disclosure, not a menu: a button with aria-expanded and plain buttons in the list, so Tab walks it; Escape and a
 * press outside close it, and choosing closes it and puts the focus back on Download. While the PDF is being made the
 * button says so and is aria-busy. `buildPdf(includeTranscript)` and `buildText()` are called only when chosen.
 */
export function DownloadMenu({ buildPdf, buildText, withTranscript = false, withClaims = true, say = () => {}, save = savePdf, dataKey = 'fc' }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const toggle = useRef(null);
  const wrap = useRef(null);
  const data = (v) => ({ [`data-${dataKey}`]: v });
  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const away = (e) => { if (!wrap.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const close = () => { setOpen(false); toggle.current?.focus(); };
  const pdf = async (includeTranscript) => {
    if (busy) return;
    close();
    setBusy(true);
    let ok = false;
    try { await save(buildPdf(includeTranscript)); ok = true; } catch { ok = false; }
    setBusy(false);
    say(ok ? CLAIM_EXPORT_TEXT.pdfDone : CLAIM_EXPORT_TEXT.pdfFailed);
  };
  const textFile = () => {
    close();
    let ok = false;
    try { const { name, text } = buildText(); ok = downloadTextFile(name, text); } catch { ok = false; }
    say(ok ? CLAIM_EXPORT_TEXT.exported : CLAIM_EXPORT_TEXT.exportFailed);
  };
  return (
    <div
      className="fc-dl" ref={wrap}
      onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); close(); } }}
    >
      <button
        type="button" ref={toggle} className="ltv-action-btn fc-btn fc-dl-toggle" {...data('download')}
        aria-expanded={open} aria-controls={id} aria-busy={busy ? 'true' : undefined} aria-disabled={busy ? 'true' : undefined}
        onClick={() => { if (!busy) setOpen((o) => !o); }}
      >
        {busy ? 'Making PDF…' : 'Download'}
        <span className="fc-caret" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      <div className="fc-dl-list" id={id} role="group" aria-label="Download" hidden={!open}>
        {withTranscript ? (
          <button type="button" className="fc-dl-item" {...data('pdf-transcript')} onClick={() => pdf(true)}>PDF with full transcript</button>
        ) : null}
        {withClaims ? <button type="button" className="fc-dl-item" {...data('pdf')} onClick={() => pdf(false)}>{withTranscript ? 'PDF, claims only' : 'PDF'}</button> : null}
        <button type="button" className="fc-dl-item" {...data('export')} onClick={textFile}>Text file</button>
      </div>
    </div>
  );
}
