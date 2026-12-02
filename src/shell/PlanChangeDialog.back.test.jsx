// LNK-5 (F533): on a phone, Android Back with the Change plan picker open closed nothing and took the page under it back
// a step (the picker is a native modal dialog with no history entry). It now holds one through the Back stack
// (backStack.js, docs/design.md "The Back stack"): Back closes the picker and the routers never hear it. The dialog runs
// with REAL effects and state (hookHarness.js) against fakeHistory.js; on a desktop nothing is pushed.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { harness } from './hookHarness.js';
import { addRouter, fakeHistoryWindow } from './fakeHistory.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const { pageBackStack, resetPageBackStackForTests } = await import('./backStack.js');
const { default: PlanChangeDialog } = await import('./PlanChangeDialog.jsx');

const ent = { plan: 'pro', status: 'active', periodEnd: '2099-11-20T00:00:00Z' };
let win;
function open({ phone }) {
  harness.reset();
  win = fakeHistoryWindow('https://x.test/app#/national');
  win.phone = phone;
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', { querySelector: () => null });
  pageBackStack();
  addRouter(win);
  const dialog = { showModal: vi.fn(), close: vi.fn() };
  harness.refFactory = () => dialog;
  const onClose = vi.fn();
  harness.render(PlanChangeDialog, { ent, onClose, onReview: vi.fn() });
  return { dialog, onClose };
}
const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };

afterEach(() => { harness.unmount(); harness.refFactory = null; resetPageBackStackForTests(); vi.unstubAllGlobals(); });

describe('LNK-5: Back with the Change plan picker open', () => {
  it('on a phone the picker holds one entry at the same address; Back closes it and the page stays', async () => {
    const { dialog, onClose } = open({ phone: true });
    expect(dialog.showModal).toHaveBeenCalledOnce();
    expect(win.entries).toHaveLength(2);
    expect(win.entries[1].url).toBe('https://x.test/app#/national');
    win.history.back();
    win.settle();
    await flush();
    expect(onClose).toHaveBeenCalledOnce();
    expect(win.routerPops).toBe(0);
    expect(win.location.href).toBe('https://x.test/app#/national');
  });

  it('on a desktop nothing is pushed', () => {
    open({ phone: false });
    expect(win.entries).toHaveLength(1);
  });
});
