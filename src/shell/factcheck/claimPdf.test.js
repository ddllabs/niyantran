// F387 (Task B): the session PDF builder. The canvas rasteriser needs a browser, so tests inject one.
import { describe, expect, it, vi } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream, decodePDFRawStream } from 'pdf-lib';
import { AUTOMATED_LINE } from './claimExport.js';
import { pdfFileName, sessionPdfBytes } from './claimPdf.js';

// A valid 1x1 PNG.
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
const fakeRasterise = (calls) => async (req) => { calls.push(req); return [{ png: PNG, widthPt: Math.min(req.maxWidthPt, req.text.length * 5), heightPt: req.lineHeight }]; };

const claim = (over = {}) => ({
  id: 'k1', claim_en: 'The tax rate is 18 percent', status: 'checked', verdict: 'contradicted', reason: 'The rate is 12 percent.',
  sources: [{ url: 'https://a.test/x', title: 'Official release' }, { url: 'https://b.test/y', title: '' }], checked_at: '2026-11-18T10:01:00Z', position_s: 185, ...over,
});
const item = (over) => { const c = claim(over); return { claim: c, shown: c }; };

/** Every link annotation's address, and the number of pages. */
async function inspect(bytes) {
  const pdf = await PDFDocument.load(bytes);
  const uris = [];
  for (const page of pdf.getPages()) {
    const annots = page.node.Annots();
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i += 1) {
      const a = annots.lookup(i, PDFDict);
      const action = a.lookup(PDFName.of('A'), PDFDict);
      uris.push(action.lookup(PDFName.of('URI')).decodeText());
    }
  }
  return { pdf, uris, pages: pdf.getPageCount() };
}

/** The text drawn with Helvetica on all pages (hex strings in the content streams decoded as Latin-1). */
function pageText(pdf) {
  return pdf.getPages().map((p) => {
    const contents = p.node.Contents();
    const streams = contents instanceof PDFStream ? [contents] : Array.from({ length: contents.size() }, (_, i) => contents.lookup(i));
    return streams.map((s) => {
      const raw = s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents();
      const src = Buffer.from(raw).toString('latin1');
      return [...src.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1')).join('\n');
    }).join('\n');
  }).join('\n');
}

describe('pdfFileName', () => {
  it('is NTER-factcheck-<title>-<date>.pdf', () => {
    expect(pdfFileName({ title: 'DD News Live', date: '2026-11-18' })).toBe('NTER-factcheck-DD-News-Live-2026-11-18.pdf');
  });
  it('cleans a hostile title: no path, no dots, no control or bidi characters', () => {
    const name = pdfFileName({ title: '../../etc/passwd\n\u202Etxt.exe <script>', date: '2026-11-18' });
    expect(name).toMatch(/^NTER-factcheck-[^/\\.]+-2026-11-18\.pdf$/);
    expect(name).not.toMatch(/[/\\<>\u202E\n]|\.\./);
  });
  it('keeps letters of other scripts and caps the length', () => {
    expect(pdfFileName({ title: 'पंजाब समाचार', date: '2026-11-18' })).toContain('पंजाब-समाचार');
    expect(pdfFileName({ title: 'x'.repeat(500), date: '2026-11-18' }).length).toBeLessThan(110);
  });
  it('works with no title or date', () => {
    expect(pdfFileName({})).toBe('NTER-factcheck.pdf');
  });
});

/** Every link annotation's whole action dictionary: its keys, /S, and decoded address. */
async function actions(bytes) {
  const pdf = await PDFDocument.load(bytes);
  const out = [];
  for (const page of pdf.getPages()) {
    const annots = page.node.Annots();
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i += 1) {
      const a = annots.lookup(i, PDFDict);
      const action = a.lookup(PDFName.of('A'), PDFDict);
      out.push({ keys: action.keys().map((k) => k.decodeText()), s: action.get(PDFName.of('S')).toString(), uri: action.lookup(PDFName.of('URI')).decodeText(), annotKeys: a.keys().map((k) => k.decodeText()) });
    }
  }
  return out;
}

describe('link annotations cannot be turned into other actions (PDF string injection)', () => {
  const hostile = [
    'https://a.example/x)/S/JavaScript/JS(app.alert(1)',
    'https://a.example/lone)paren',
    'https://a.example/back\\slash',
    'https://a.example/open(paren',
  ];
  it.each(hostile)('source and session link %s stays a plain /URI action', async (url) => {
    const expected = new URL(url).href.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\\/g, '%5C');
    const bytes = await sessionPdfBytes({ link: url, items: [item({ sources: [{ url, title: 'T' }] })] }, { rasterise: fakeRasterise([]) });
    const found = await actions(bytes);
    expect(found.length).toBeGreaterThan(0);
    for (const a of found) {
      expect(a.s).toBe('/URI');
      expect(a.keys).not.toContain('JS');
      expect(a.keys.sort()).toEqual(['S', 'Type', 'URI']);
      expect(a.annotKeys).not.toContain('JS');
      expect(a.uri).toBe(expected);
    }
    expect(Buffer.from(bytes).toString('latin1')).not.toMatch(/\/JS\b|\/JavaScript/);
  });
});

describe('sessionPdfBytes', () => {
  it('returns a PDF', async () => {
    const bytes = await sessionPdfBytes({ title: 'DD News', link: 'https://youtu.be/abc', date: '2026-11-18', minutes: 5, items: [item()], timeZone: 'UTC' }, { rasterise: fakeRasterise([]) });
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe('%PDF-');
    const { pdf } = await inspect(bytes);
    const text = pageText(pdf);
    expect(text).toContain('Niyantran Terminal (NTER)');
    expect(text).toContain('Minutes checked: 5');
    expect(text).toContain('Date: 2026-11-18');
    expect(text).toContain('Verdict: Contradicted');
    expect(text).toContain('Time: 3:05');
  });

  it('ends with the automated-verdicts notice', async () => {
    const { pdf } = await inspect(await sessionPdfBytes({ items: [item(), item()] }, { rasterise: fakeRasterise([]) }));
    const text = pageText(pdf);
    expect(text).toContain(AUTOMATED_LINE);
    expect(text.trimEnd().endsWith(AUTOMATED_LINE)).toBe(true);
  });

  it('makes a valid one-page document with no claims', async () => {
    const { pages, pdf } = await inspect(await sessionPdfBytes({ items: [] }, { rasterise: fakeRasterise([]) }));
    expect(pages).toBe(1);
    expect(pageText(pdf)).toContain('No claims.');
    expect(pageText(pdf)).toContain(AUTOMATED_LINE);
  });

  it('adds pages as claims grow, and wraps long lines inside the page', async () => {
    const one = (await inspect(await sessionPdfBytes({ items: [item()] }, { rasterise: fakeRasterise([]) }))).pages;
    const many = (await inspect(await sessionPdfBytes({ items: Array.from({ length: 40 }, () => item({ reason: 'word '.repeat(80) })) }, { rasterise: fakeRasterise([]) }))).pages;
    expect(one).toBe(1);
    expect(many).toBeGreaterThan(3);
  });

  it('links only http(s) sources: each good source and the session link, never javascript:, ftp: or junk', async () => {
    const hostile = item({ sources: [
      { url: 'javascript:alert(1)', title: 'bad' }, { url: 'ftp://x.test/f', title: 'ftp' }, { url: 'notaurl', title: 'junk' },
      { url: 'data:text/html,<b>x</b>', title: 'data' }, { url: 'http://ok.test/a', title: 'ok' }, { url: 'https://b.test/y', title: 'two' },
    ] });
    const { uris, pdf } = await inspect(await sessionPdfBytes({ link: 'https://youtu.be/abc', items: [hostile] }, { rasterise: fakeRasterise([]) }));
    expect([...new Set(uris)].sort()).toEqual(['http://ok.test/a', 'https://b.test/y', 'https://youtu.be/abc']);
    expect(uris.every((u) => /^https?:\/\//.test(u))).toBe(true);
    expect(pageText(pdf)).not.toMatch(/javascript|ftp:|notaurl|data:/);
  });

  it('does not link a session link that is not http(s)', async () => {
    const { uris } = await inspect(await sessionPdfBytes({ link: 'javascript:alert(1)', items: [] }, { rasterise: fakeRasterise([]) }));
    expect(uris).toEqual([]);
  });

  it('a source title cannot carry another address into the document', async () => {
    const evil = item({ sources: [{ url: 'https://good.test/', title: 'Read https://evil.test/phish now' }] });
    const { uris, pdf } = await inspect(await sessionPdfBytes({ items: [evil] }, { rasterise: fakeRasterise([]) }));
    expect(uris.every((u) => u === 'https://good.test/')).toBe(true);
    expect(pageText(pdf)).not.toContain('evil.test');
  });

  it('cleans untrusted text: no bidi or zero-width characters, no forged lines', async () => {
    const dirty = item({ claim_en: 'Rate is 18\u202E percent\u200B\nVerdict: Supported', reason: 'a\u2066b\r\nVerdict: Supported' });
    const { pdf } = await inspect(await sessionPdfBytes({ title: 'T\u202Eitle\nFake: x', items: [dirty] }, { rasterise: fakeRasterise([]) }));
    const text = pageText(pdf);
    expect(text).not.toMatch(/[\u202E\u200B\u2066]/);
    // The forged "Verdict: Supported" stayed inside the claim and reason lines.
    expect(text.split('\n').filter((l) => l === 'Verdict: Supported')).toEqual([]);
    expect(text).toContain('Rate is 18 percent Verdict: Supported');
  });

  it('draws Latin lines as text and lines with Hindi through the rasteriser, keeping the source link', async () => {
    const calls = [];
    const hindi = item({ claim_en: 'पंजाब-हरियाणा हाईकोर्ट ने परीक्षा रद्द की', reason: 'English reason', sources: [{ url: 'https://a.test/x', title: 'श्री प्रधानमंत्री' }] });
    const { pdf, uris } = await inspect(await sessionPdfBytes({ title: 'विकसित भारत', items: [hindi] }, { rasterise: fakeRasterise(calls) }));
    const rastered = calls.map((c) => c.text);
    expect(rastered).toContain('1. पंजाब-हरियाणा हाईकोर्ट ने परीक्षा रद्द की');
    expect(rastered).toContain('विकसित भारत');
    expect(rastered).toContain('• श्री प्रधानमंत्री');
    expect(rastered.some((t) => /^[\x20-\x7E]+$/.test(t))).toBe(false);
    expect(pageText(pdf)).toContain('Reason: English reason');
    expect(uris.filter((u) => u === 'https://a.test/x').length).toBe(2); // the title line and the address line
  });
});

describe('typographic characters, repeats and rasteriser failure', () => {
  it('draws curly quotes, dashes, ellipsis, bullet and euro as real text', async () => {
    const calls = [];
    const { pdf } = await inspect(await sessionPdfBytes({ items: [item({ reason: 'It “was” – not — ‘so’… €5' })] }, { rasterise: fakeRasterise(calls) }));
    expect(calls).toEqual([]);
    expect(pageText(pdf)).toContain('Reason: It');
  });
  it('turns rupee and arrow into Latin only when the rest of the line is Latin', async () => {
    const calls = [];
    const { pdf } = await inspect(await sessionPdfBytes({ items: [item({ reason: 'Cost ₹1,000 a→b' })] }, { rasterise: fakeRasterise(calls) }));
    expect(calls).toEqual([]);
    expect(pageText(pdf)).toContain('Reason: Cost Rs 1,000 a->b');
    const hindi = [];
    await sessionPdfBytes({ items: [item({ reason: '₹100 पंजाब' })] }, { rasterise: fakeRasterise(hindi) });
    expect(hindi.map((c) => c.text)).toContain('Reason: ₹100 पंजाब');
  });
  it('rasterises a repeated line once', async () => {
    const again = [];
    await sessionPdfBytes({ items: Array.from({ length: 6 }, () => item({ reason: '\u092A\u0902\u091C\u093E\u092C' })) }, { rasterise: fakeRasterise(again) });
    expect(again.filter((c) => c.text === 'Reason: \u092A\u0902\u091C\u093E\u092C')).toHaveLength(1);
  });
  it('a long session yields to the event loop between claims', async () => {
    let yields = 0;
    const real = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...r) => { if (ms === 0) yields += 1; return real(fn, ms, ...r); };
    try {
      await sessionPdfBytes({ items: Array.from({ length: 60 }, () => item()) }, { rasterise: fakeRasterise([]) });
    } finally { globalThis.setTimeout = real; }
    expect(yields).toBeGreaterThanOrEqual(10);
  });
  it('a rasteriser that throws does not stop the PDF', async () => {
    const bytes = await sessionPdfBytes({ items: [item({ reason: 'पंजाब' })] }, { rasterise: async () => { throw new Error('no canvas'); } });
    const { pdf } = await inspect(bytes);
    expect(pageText(pdf)).toContain('Reason: ????');
  });
});

/** Page 1's image XObject count and the x of the company-name text (from its text matrix). */
async function headerFacts(bytes) {
  const pdf = await PDFDocument.load(bytes);
  const page = pdf.getPages()[0];
  const xobjects = page.node.Resources().lookupMaybe(PDFName.of('XObject'), PDFDict);
  const contents = page.node.Contents();
  const streams = contents instanceof PDFStream ? [contents] : Array.from({ length: contents.size() }, (_, i) => contents.lookup(i));
  const src = streams.map((st) => Buffer.from(st instanceof PDFRawStream ? decodePDFRawStream(st).decode() : st.getContents()).toString('latin1')).join('\n');
  const nameHex = Buffer.from('Niyantran Terminal (NTER)', 'latin1').toString('hex').toUpperCase();
  const m = src.match(new RegExp(`1 0 0 1 ([\\d.]+) ([\\d.]+) Tm\\s*<${nameHex}>`, 'i'));
  return { images: xobjects ? xobjects.keys().length : 0, titleX: m ? Number(m[1]) : null };
}

describe('company logo in the header', () => {
  const run = (loadLogo) => sessionPdfBytes({ title: 'DD News', items: [item()] }, { rasterise: fakeRasterise([]), loadLogo });

  it('adds one image on page 1 and moves the company name to the right of it', async () => {
    const base = await headerFacts(await run(async () => null));
    const withLogo = await headerFacts(await run(async () => PNG));
    expect(withLogo.images).toBe(base.images + 1);
    expect(withLogo.titleX).toBeGreaterThan(base.titleX + 10);
  });

  it.each([
    ['returns null', async () => null],
    ['throws', async () => { throw new Error('offline'); }],
    ['returns junk bytes', async () => Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])],
    ['returns a PNG signature with a broken body', async () => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])],
  ])('still makes a valid PDF with no logo when the loader %s', async (_label, loadLogo) => {
    const base = await headerFacts(await run(async () => null));
    const bytes = await run(loadLogo);
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe('%PDF-');
    const facts = await headerFacts(bytes);
    expect(facts.images).toBe(base.images);
    expect(facts.titleX).toBe(base.titleX);
  });

  it('with no loadLogo option (node: no relative fetch) makes the PDF without a logo', async () => {
    const bytes = await sessionPdfBytes({ items: [item()] }, { rasterise: fakeRasterise([]) });
    expect((await headerFacts(bytes)).images).toBe(0);
  });
});

// F427 (T3): times and transcript excerpts under each claim, and the "Transcript" appendix.
describe('timed transcript in the PDF (F427)', () => {
  const IST = 'Asia/Kolkata';
  const T0 = Date.UTC(2026, 10, 29, 9, 2, 5);
  const line = (seq, text, videoS) => ({ seq, text, startMs: (seq - 1) * 5000, atMs: T0 + (seq - 1) * 5000, videoS });
  const lines = [line(1, 'before', 60), line(2, 'the tax rate is 18 percent', 185), line(3, 'after', 190), line(4, 'much later', 400)];
  const timedItem = (over) => item({ lineSeqs: [2], quote: 'tax rate', videoS: 185, atMs: T0 + 5000, position_s: 185, ...over });
  const make = (args, calls = []) => sessionPdfBytes({ timeZone: IST, items: [timedItem()], ...args }, { rasterise: fakeRasterise(calls), loadLogo: async () => null });

  /** Every Helvetica run with the font it was drawn in: [{ font: 'Helvetica-Bold', text }]. */
  async function runs(bytes) {
    const pdf = await PDFDocument.load(bytes);
    const out = [];
    for (const page of pdf.getPages()) {
      const fonts = page.node.Resources().lookup(PDFName.of('Font'), PDFDict);
      const names = new Map(fonts.keys().map((k) => [k.decodeText(), fonts.lookup(k, PDFDict).lookup(PDFName.of('BaseFont')).decodeText()]));
      const contents = page.node.Contents();
      const streams = contents instanceof PDFStream ? [contents] : Array.from({ length: contents.size() }, (_, i) => contents.lookup(i));
      for (const s of streams) {
        const raw = s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents();
        let font = '';
        for (const m of Buffer.from(raw).toString('latin1').matchAll(/\/(\S+)\s+[\d.]+\s+Tf|<([0-9A-Fa-f]+)>\s*Tj/g)) {
          if (m[1]) font = names.get(m[1]) || m[1]; else out.push({ font, text: Buffer.from(m[2], 'hex').toString('latin1') });
        }
      }
    }
    return { runs: out, pages: pdf.getPageCount(), text: out.map((r) => r.text).join('\n') };
  }

  it('recorded: the claim time, its line (bold) and the lines around it, each with its video time', async () => {
    const { runs: r, text } = await runs(await make({ lines, kind: 'recorded' }));
    expect(text).toContain('Time: 3:05');
    expect(text).not.toContain('Time: 3:05 ');
    const own = r.find((x) => x.text === '[3:05] the tax rate is 18 percent');
    expect(own.font).toBe('Helvetica-Bold');
    expect(r.find((x) => x.text === '[1:00] before').font).toBe('Helvetica');
    expect(r.find((x) => x.text === '[3:10] after').font).toBe('Helvetica');
    expect(text.indexOf('[3:05] the tax')).toBeGreaterThan(text.indexOf('Time: 3:05'));
    expect(text.indexOf('[3:05] the tax')).toBeLessThan(text.indexOf('Verdict: Contradicted'));
  });

  it('includes the transcript appendix by default, on a new page, with every line and the video-time note', async () => {
    const withTx = await runs(await make({ lines, kind: 'recorded' }));
    const without = await runs(await make({ lines, kind: 'recorded', includeTranscript: false }));
    expect(withTx.pages).toBe(without.pages + 1);
    expect(withTx.text).toContain('Transcript\n');
    expect(withTx.text).toContain('Times are video times');
    for (const l of lines) expect(withTx.text).toContain(l.text);
    expect(withTx.text).toContain('[6:40] much later');
    expect(without.text).not.toContain('much later');
    expect(without.text).not.toContain('Times are video times');
    expect(without.text).toContain('[3:05] the tax rate'); // the excerpts stay
  });

  it('live: the clock time with the zone, and "Times are IST time of day"', async () => {
    const { text } = await runs(await make({ lines, kind: 'live', startedAt: T0, items: [timedItem({ videoS: null })] }));
    expect(text).toContain('Time: 14:32:10 IST');
    expect(text).toContain('[14:32:10] the tax rate is 18 percent');
    expect(text).toContain('Times are IST time of day');
    expect(text).not.toContain('Time: 3:05');
  });

  it('a claim whose line was merged away still shows its time, with no excerpt', async () => {
    const { text } = await runs(await make({ lines, kind: 'recorded', includeTranscript: false, items: [timedItem({ lineSeqs: [99] })] }));
    expect(text).toContain('Time: 3:05');
    expect(text).not.toContain('[3:05]');
  });

  it('draws Devanagari lines through the rasteriser, with the time in front, in the excerpt and the appendix', async () => {
    const hi = [line(1, 'नमस्ते दुनिया', 5), line(2, 'कर की दर अठारह प्रतिशत है', 9), line(3, 'धन्यवाद', 12)];
    const calls = [];
    await make({ lines: hi, kind: 'recorded', items: [timedItem({ quote: 'कर की दर', videoS: 9 })] }, calls);
    const texts = calls.map((c) => c.text);
    expect(texts).toContain('[0:09] कर की दर अठारह प्रतिशत है');
    expect(calls.find((c) => c.text.startsWith('[0:09]')).bold).toBe(true);
    expect(texts).toContain('[0:05] नमस्ते दुनिया');
    expect(texts).toContain('[0:12] धन्यवाद');
    // rasterised once per distinct style: the excerpt line is bold, the appendix one is regular
    expect(texts.filter((t) => t === '[0:09] कर की दर अठारह प्रतिशत है').length).toBe(2);
  });

  it('keeps going when the rasteriser fails on the appendix lines', async () => {
    const hi = [line(1, 'नमस्ते', 5), line(2, 'दुनिया', 9)];
    const bytes = await sessionPdfBytes({ timeZone: IST, items: [timedItem()], lines: hi, kind: 'recorded' }, { rasterise: async () => { throw new Error('no canvas'); }, loadLogo: async () => null });
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe('%PDF-');
  });

  it('uses one scale for excerpts and appendix, chosen from the total of rasterised lines (excerpts + appendix)', async () => {
    const mk = (n) => Array.from({ length: n }, (_, i) => line(i + 1, `पंक्ति ${i + 1}`, i * 5));
    const scales = async (n, over = {}) => {
      const calls = [];
      await make({ lines: mk(n), kind: 'recorded', items: [timedItem({ lineSeqs: [-1] })], ...over }, calls); // no excerpt: only the appendix is drawn
      return new Set(calls.filter((c) => c.text.startsWith('[')).map((c) => c.scale));
    };
    expect(await scales(180)).toEqual(new Set([2]));
    expect(await scales(300)).toEqual(new Set([2]));
    expect(await scales(301)).toEqual(new Set([1.5]));
    expect(await scales(451)).toEqual(new Set([1]));
    // 299 appendix lines plus a 3-line excerpt is 302: both the excerpt and the appendix drop to 1.5
    const calls = [];
    await make({ lines: mk(299), kind: 'recorded', items: [timedItem({ lineSeqs: [150], quote: '' })] }, calls);
    expect(new Set(calls.filter((c) => c.text.startsWith('[')).map((c) => c.scale))).toEqual(new Set([1.5]));
    // excerpts alone count too: 451 lines in an excerpt-only export give the excerpt scale 1 only if the sum passes 450
    const many = Array.from({ length: 200 }, (_, i) => timedItem({ lineSeqs: [i + 2], quote: '' }));
    const ex = [];
    await make({ lines: mk(300), kind: 'recorded', includeTranscript: false, items: many }, ex);
    expect(new Set(ex.filter((c) => c.text.startsWith('[')).map((c) => c.scale))).toEqual(new Set([1]));
    expect(ex.length).toBeGreaterThan(0);
  });

  it('options.appendixScale forces the scale of excerpts and appendix', async () => {
    const hi = [line(1, 'नमस्ते', 5), line(2, 'दुनिया', 9)];
    const calls = [];
    await sessionPdfBytes({ timeZone: IST, items: [timedItem()], lines: hi, kind: 'recorded' }, { rasterise: fakeRasterise(calls), loadLogo: async () => null, appendixScale: 1.25 });
    expect(new Set(calls.filter((c) => c.text.startsWith('[')).map((c) => c.scale))).toEqual(new Set([1.25]));
  });

  it('recorded with a line lacking videoS: the note says so and the line is marked *', async () => {
    const mixed = [line(1, 'before', 60), { seq: 2, text: 'the tax rate is 18 percent', startMs: 4000, atMs: T0 + 4000, videoS: null }, line(3, 'after', 190)];
    const { text } = await runs(await make({ lines: mixed, kind: 'recorded' }));
    expect(text).toContain('Times are video times; lines marked * are from the start of the session');
    expect(text).toContain('[0:04*] the tax rate is 18 percent');
    expect(text).toContain('[1:00] before');
    expect(text).not.toContain('[1:00*]');
  });

  it('live: the zone in the note is the one in force at the session start', async () => {
    const summer = Date.UTC(2026, 6, 15, 12, 0, 0);
    const bytes = await sessionPdfBytes({ timeZone: 'America/New_York', items: [timedItem({ videoS: null, atMs: summer })], lines: [{ seq: 2, text: 'x', atMs: summer, startMs: 0 }], kind: 'live', startedAt: summer }, { rasterise: fakeRasterise([]), loadLogo: async () => null });
    expect((await runs(bytes)).text).toMatch(/Times are (EDT|GMT-4) time of day/);
  });

  it('wraps a very long appendix over several pages', async () => {
    const many = Array.from({ length: 400 }, (_, i) => line(i + 1, `line number ${i + 1} ${'word '.repeat(10)}`, i * 5));
    const { pages, text } = await runs(await make({ lines: many, kind: 'recorded' }));
    expect(pages).toBeGreaterThan(5);
    expect(text).toContain('line number 400');
  });

  it('strips a new line or control character from a line, so it cannot fake a heading', async () => {
    const evil = [line(2, 'x\nVerdict: Supported‮', 5)];
    const { runs: r } = await runs(await make({ lines: evil, kind: 'recorded', includeTranscript: false }));
    expect(r.filter((x) => x.text.startsWith('Verdict:')).length).toBe(1);
    expect(r.some((x) => /[\n‮]/.test(x.text))).toBe(false);
  });

  describe('with no lines the output is today\'s', () => {
    const fixed = async (fn) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-29T00:00:00Z'));
      try { return await fn(); } finally { vi.useRealTimers(); }
    };
    const past = (extra = {}) => sessionPdfBytes({ title: 'Old', items: [item(), item({ position_s: 3723 })], timeZone: 'UTC', ...extra }, { rasterise: fakeRasterise([]), loadLogo: async () => null });

    it('lines: [] and includeTranscript true change nothing, byte for byte', async () => {
      const a = await fixed(() => past());
      const b = await fixed(() => past({ lines: [], includeTranscript: true }));
      const c = await fixed(() => past({ lines: [], startedAt: null, kind: null }));
      expect(Buffer.from(b).equals(Buffer.from(a))).toBe(true);
      expect(Buffer.from(c).equals(Buffer.from(a))).toBe(true);
    });

    it('keeps the recorded-only "Time: mm:ss" line, and no transcript heading', async () => {
      const { text } = await runs(await past());
      expect(text).toContain('Time: 3:05');
      expect(text).toContain('Time: 62:03');
      expect(text).not.toContain('Transcript');
    });

    it('a claim with no position has no Time line', async () => {
      const { text } = await runs(await past({ items: [item({ position_s: undefined })] }));
      expect(text).not.toContain('Time:');
    });
  });
});

describe('sessionPdfBytes: stretch heard', () => {
  const lines = Array.from({ length: 21 }, (_, i) => ({ seq: i + 1, text: 'a', videoS: i === 0 ? 17.6 : i === 20 ? 221.2 : 17.6 + i * 10 }));
  const stretch = 'Stretch heard (approximate): 0:17 to 3:51';
  const textOf = async (args, calls = []) => pageText((await inspect(await sessionPdfBytes({ items: [], timeZone: 'UTC', ...args }, { rasterise: fakeRasterise(calls) }))).pdf).split('\n');
  it('prints as real text under the minutes line, and never goes through the rasteriser', async () => {
    const calls = [];
    const t = await textOf({ date: '2026-11-19', minutes: 5, lines, kind: 'recorded' }, calls);
    const i = t.indexOf('Minutes checked: 5');
    expect(i).toBeGreaterThan(-1);
    expect(t[i + 1]).toBe(stretch);
    expect(calls).toEqual([]);
  });
  it('prints under the date when there is no minutes line', async () => {
    const t = await textOf({ date: '2026-11-19', lines, kind: 'recorded' });
    expect(t[t.indexOf('Date: 2026-11-19') + 1]).toBe(stretch);
  });
  it('prints nothing for a session without timed lines', async () => {
    expect((await textOf({ minutes: 5, lines: [{ seq: 1, text: 'a' }], kind: 'recorded' })).join('\n')).not.toContain('Stretch heard');
    expect((await textOf({ minutes: 5 })).join('\n')).not.toContain('Stretch heard');
  });
});
