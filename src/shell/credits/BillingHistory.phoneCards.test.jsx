// F543 (b): the billing history table was a ~610px sideways scroller on phones (min-width 610px under 560px). At 768px
// and below each purchase or invoice is a row card: description first, then Date, Amount, Status and Invoice lines
// (each cell's data-label), the invoice action a 44px button, and no sideways scroll. From 769px the table is as before.
// Node has no layout engine: the markup and the stylesheet are read; widths are measured in a browser.
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
vi.mock('../../lib/billing.js', () => ({ formatInr: n => `INR ${n.toFixed(2)}`, openInvoice: vi.fn(), fetchPurchases: vi.fn() }));
import { BillingHistoryTable } from './BillingHistory.jsx';

const raw = readFileSync(new URL('./billingWorkspace.css', import.meta.url), 'utf8');
const at = raw.indexOf('/* ===== F543 (b)');
const end = raw.indexOf('/* ===== end F543 (b) ===== */');
const block = at < 0 ? '' : raw.slice(at, end).replace(/\/\*[\s\S]*?\*\//g, '');
const order = { id: 'ord-1', provider_order_id: 'order_x', state: 'fulfilled', created_at: '2026-10-20T15:00:00Z', snapshot: { planId: 'pro', action: 'upgrade', amountPaise: 59974 } };

it('each cell carries its label for the card lines', () => {
  const html = renderToStaticMarkup(<BillingHistoryTable orders={[order]} invoices={[{ id: 'inv_1', orderId: 'order_x', invoiceNo: 'NIY/2627/00009', total: 599.74 }]} />);
  for (const l of ['Date', 'Amount', 'Status', 'Invoice']) expect(html).toContain(`data-label="${l}"`);
  expect(html).toContain('View invoice');
});
it('phone block: cards, no min-width, no sideways scroll, 44px actions', () => {
  expect(at).toBeGreaterThan(-1);
  expect(block.trim().startsWith('@media (max-width: 768px)')).toBe(true);
  expect(block.match(/@media/g)).toHaveLength(1);
  expect(block).toMatch(/\.billing-table\.billing-table\s*\{[^}]*display:\s*block[^}]*min-width:\s*0/);
  expect(block).toMatch(/\.billing-table-scroll\s*\{[^}]*overflow-x:\s*visible/);
  expect(block).toMatch(/\.billing-table\.billing-table tbody tr\s*\{[^}]*display:\s*flex/);
  expect(block).toMatch(/td\[data-label\]::before\s*\{[^}]*content:\s*attr\(data-label\)/);
  expect(block).toMatch(/\.billing-table\.billing-table \.billing-text-button\s*\{[^}]*min-height:\s*var\(--btn-height\)/);
  expect(block).toMatch(/thead\s*\{[^}]*clip-path/); // the header stays for screen readers
});
