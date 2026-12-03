// F550: the pure parts of the Files PDF viewer (filePdfModel.js).
import { describe, expect, it } from 'vitest';
import {
  MAX_CANVAS_PIXELS, MAX_CANVAS_SIDE, OWN_PDF_QUERY, PDF_ZOOMS,
  canvasSize, mostVisible, ownPdfViewer, pageCounter, pagesToDraw, zoomLabel,
} from './filePdfModel.js';

describe('ownPdfViewer: who gets our own viewer', () => {
  it('a phone or tablet does, even where the browser says it can show a PDF (Safari on iPhone shows one page)', () => {
    expect(ownPdfViewer({ pdfViewerEnabled: true, smallOrTouch: true })).toBe(true);
  });
  it('a browser that says it cannot show a PDF does (Chrome on Android says false), whatever its size', () => {
    expect(ownPdfViewer({ pdfViewerEnabled: false, smallOrTouch: false })).toBe(true);
  });
  it('a browser that does not say (an older one) does: a blank frame is worse than our viewer', () => {
    expect(ownPdfViewer({ pdfViewerEnabled: undefined, smallOrTouch: false })).toBe(true);
  });
  it('a desktop browser with its own viewer keeps it (search, print)', () => {
    expect(ownPdfViewer({ pdfViewerEnabled: true, smallOrTouch: false })).toBe(false);
  });
  it('with no browser (node tests, a server render) the frame stays', () => {
    expect(ownPdfViewer({ browser: false, pdfViewerEnabled: false, smallOrTouch: true })).toBe(false);
  });
  it('the query covers tablets by width and any touch screen', () => {
    expect(OWN_PDF_QUERY).toContain('(max-width: 1080px)');
    expect(OWN_PDF_QUERY).toContain('(pointer: coarse)');
  });
});

describe('zoom steps', () => {
  it('start at the width that fits and only grow', () => {
    expect(PDF_ZOOMS[0]).toBe(1);
    expect([...PDF_ZOOMS].sort((a, b) => a - b)).toEqual([...PDF_ZOOMS]);
  });
  it('read as percentages', () => {
    expect(PDF_ZOOMS.map((_, i) => zoomLabel(i))).toEqual(['100%', '125%', '150%', '200%', '300%']);
    expect(zoomLabel(99)).toBe('100%');
  });
});

describe('pagesToDraw', () => {
  it('the current page and two either side', () => {
    expect(pagesToDraw(5, 20)).toEqual([3, 4, 5, 6, 7]);
  });
  it('stays within the file', () => {
    expect(pagesToDraw(1, 20)).toEqual([1, 2, 3]);
    expect(pagesToDraw(20, 20)).toEqual([18, 19, 20]);
    expect(pagesToDraw(1, 1)).toEqual([1]);
    expect(pagesToDraw(40, 3)).toEqual([1, 2, 3]);
    expect(pagesToDraw(0, 3)).toEqual([1, 2, 3]);
  });
  it('an empty or unknown file draws nothing', () => {
    expect(pagesToDraw(1, 0)).toEqual([]);
    expect(pagesToDraw(1, undefined)).toEqual([]);
  });
});

describe('mostVisible', () => {
  it('the page filling most of the view', () => {
    expect(mostVisible(new Map([[1, 40], [2, 300], [3, 12]]))).toBe(2);
  });
  it('a short landscape page wholly in view is not current while a tall page fills more', () => {
    expect(mostVisible(new Map([[5, 202], [6, 230]]))).toBe(6);
  });
  it('a tie goes to the earlier page, whatever order the observer reported them in', () => {
    expect(mostVisible(new Map([[4, 150], [3, 150]]))).toBe(3);
  });
  it('nothing in view keeps the page it had', () => {
    expect(mostVisible(new Map([[1, 0], [2, 0]]), 7)).toBe(7);
    expect(mostVisible(new Map(), 4)).toBe(4);
  });
});

describe('canvasSize', () => {
  it('is the CSS width times the screen density', () => {
    expect(canvasSize(360, 1.414, 3)).toEqual({ width: 1080, height: Math.floor(1080 * 1.414) });
    expect(canvasSize(360, 1.414, 1)).toEqual({ width: 360, height: Math.floor(360 * 1.414) });
  });
  it('a density above 3, below 1 or missing is held to 1..3', () => {
    expect(canvasSize(100, 1, 4).width).toBe(300);
    expect(canvasSize(100, 1, 0.5).width).toBe(100);
    expect(canvasSize(100, 1, undefined).width).toBe(100);
  });
  it('a zoomed page on a dense phone stays under the canvas limits a phone enforces', () => {
    const big = canvasSize(1080, 1.414, 3); // 300% of a 360 px page at density 3
    expect(big.width).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
    expect(big.height).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
    expect(big.width * big.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(big.height / big.width).toBeCloseTo(1.414, 2);
    const wide = canvasSize(3000, 0.2, 3);
    expect(wide.width).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
  });
});

it('pageCounter', () => {
  expect(pageCounter(3, 12)).toBe('Page 3 of 12');
  expect(pageCounter(1, 0)).toBe('');
});
