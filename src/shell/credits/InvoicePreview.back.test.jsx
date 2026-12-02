// LNK-6 (F536): on a phone, Android Back closes the invoice preview instead of leaving the page (docs/design.md, "The Back
// stack on phones"). It holds one history entry while it is open, at phone widths only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness } from '../hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../../lib/billing.js', () => ({ fetchInvoiceHtml: () => new Promise(() => {}) }));
const { fakeHistoryWindow, addRouter } = await import('../fakeHistory.js');
const { pageBackStack, resetPageBackStackForTests } = await import('../backStack.js');
const { default: InvoicePreview } = await import('./InvoicePreview.jsx');

const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
let win;
beforeEach(() => {
  harness.reset();
  harness.refFactory = () => ({ showModal() {}, close() {} }); // the dialog element
  win = fakeHistoryWindow('https://x.test/app#/account/billing');
  globalThis.window = win;
  pageBackStack();
  addRouter(win);
  globalThis.document = { activeElement: null, body: {}, addEventListener() {}, removeEventListener() {} };
});
afterEach(() => { harness.unmount(); harness.refFactory = null; resetPageBackStackForTests(); delete globalThis.window; delete globalThis.document; });

describe('the invoice preview', () => {
  it('holds a history entry while open, and Back closes it without leaving the page', async () => {
    const onClose = vi.fn();
    harness.render(InvoicePreview, { invoiceId: 'inv_1', onClose });
    expect(win.entries).toHaveLength(2);
    win.history.back(); win.settle(); await flush();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(win.index).toBe(0);
    expect(win.routerPops).toBe(0);
  });

  it('pushes nothing at desktop widths', () => {
    win.phone = false;
    harness.render(InvoicePreview, { invoiceId: 'inv_1', onClose: vi.fn() });
    expect(win.entries).toHaveLength(1);
  });
});
