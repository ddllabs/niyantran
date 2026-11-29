import { assertEquals } from 'jsr:@std/assert@1';
import { PDFDocument } from 'npm:pdf-lib@1.17.1';
import { countPdfPages, countPdfPagesAt } from './pdfPages.ts';

// F452: the page count comes from the PDF itself, including one saved with object streams (as most modern PDFs are).
Deno.test('countPdfPages reads the page count of a PDF, with or without object streams', async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 7; i++) doc.addPage();
  assertEquals(await countPdfPages(await doc.save({ useObjectStreams: true })), 7);
  assertEquals(await countPdfPages(await doc.save({ useObjectStreams: false })), 7);
});

Deno.test('countPdfPages answers null for bytes that are not a PDF', async () => {
  assertEquals(await countPdfPages(new TextEncoder().encode('not a pdf')), null);
});

Deno.test('countPdfPagesAt answers null when the file cannot be fetched', async () => {
  const fail = (() => Promise.resolve(new Response('no', { status: 404 }))) as typeof fetch;
  assertEquals(await countPdfPagesAt(fail, 'https://x.test/a.pdf'), null);
});
