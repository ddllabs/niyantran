// F550 (2026-12-03): the pure parts of the Files PDF viewer (FilePdfViewer.jsx), so they run in node tests.
// Why the viewer exists: Chrome and Brave on Android draw no PDF inside a frame; they show their own "PDF / Open"
// placeholder, and in the preview's sandboxed frame its Open button does nothing. Safari on iPhone shows only the
// first page in a frame. So phones, tablets and any browser that says it cannot show a PDF get our own viewer;
// a desktop browser keeps its own (it has search and print).

/** Phones and tablets: the app's usual width-or-touch query. */
export const OWN_PDF_QUERY = '(max-width: 1080px), (pointer: coarse)';

/**
 * Whether the Files preview draws a PDF itself. `pdfViewerEnabled` is the browser's own answer
 * (navigator.pdfViewerEnabled: false on Chrome for Android); `smallOrTouch` is OWN_PDF_QUERY's.
 * Without a browser (server render, node tests) the frame stays, as before.
 */
export function ownPdfViewer({ browser = true, pdfViewerEnabled, smallOrTouch } = {}) {
  if (!browser) return false;
  return pdfViewerEnabled !== true || smallOrTouch === true;
}

/** Zoom steps, as multiples of the width that fits the viewer. */
export const PDF_ZOOMS = Object.freeze([1, 1.25, 1.5, 2, 3]);

export function zoomLabel(index) {
  return `${Math.round((PDF_ZOOMS[index] ?? 1) * 100)}%`;
}

/** The pages drawn: the current one and `around` either side, within 1..total. */
export function pagesToDraw(current, total, around = 2) {
  if (!(total > 0)) return [];
  const c = Math.min(Math.max(Math.round(current) || 1, 1), total);
  const out = [];
  for (let p = Math.max(1, c - around); p <= Math.min(total, c + around); p += 1) out.push(p);
  return out;
}

/**
 * The page most in view, from how much of the view each page fills (its visible height in CSS pixels).
 * Ties go to the earlier page; with nothing visible the fallback stays.
 */
export function mostVisible(ratios, fallback = 1) {
  let best = fallback;
  let bestRatio = 0;
  for (const [page, ratio] of ratios) {
    if (ratio > bestRatio || (ratio === bestRatio && ratio > 0 && page < best)) { best = page; bestRatio = ratio; }
  }
  return best;
}

/** A canvas's own pixels: the page's CSS width times the screen's density (at most 3), kept under a phone's
 *  canvas limits (4096 px a side, 16.7 million pixels; iOS refuses a larger canvas and draws nothing). */
export const MAX_CANVAS_SIDE = 4096;
export const MAX_CANVAS_PIXELS = 16_777_216;
export function canvasSize(cssWidth, aspect, dpr = 1) {
  const density = Math.min(Math.max(Number(dpr) || 1, 1), 3);
  let width = Math.max(1, cssWidth) * density;
  let height = width * aspect;
  const shrink = Math.min(1, MAX_CANVAS_SIDE / width, MAX_CANVAS_SIDE / height, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
  width = Math.floor(width * shrink);
  height = Math.floor(height * shrink);
  return { width: Math.max(1, width), height: Math.max(1, height) };
}

export function pageCounter(current, total) {
  return total > 0 ? `Page ${current} of ${total}` : '';
}
