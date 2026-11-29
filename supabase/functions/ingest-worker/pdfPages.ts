// F452: a PDF's page count, read from the file itself, so the worker can hold credits for every page before OCR.
import { PDFDocument } from 'npm:pdf-lib@1.17.1';

/** The number of pages in PDF bytes, or null when they cannot be parsed. */
export async function countPdfPages(bytes: Uint8Array): Promise<number | null> {
  try {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    const n = doc.getPageCount();
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** Downloads the PDF at a signed URL and counts its pages; null when it cannot be fetched or parsed. */
export async function countPdfPagesAt(fetchFn: typeof fetch, signedUrl: string): Promise<number | null> {
  const resp = await fetchFn(signedUrl);
  if (!resp.ok) return null;
  return await countPdfPages(new Uint8Array(await resp.arrayBuffer()));
}
