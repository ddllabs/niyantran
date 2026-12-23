// F512: each phone sheet or overlay holds a history entry while it is open, so Android Back closes it, and nothing is
// pushed at desktop widths. The surfaces run in the hook harness against the history model in fakeHistory.js, whose
// matchMedia answers `win.phone` for every query (the page's own stack is made for that window).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from './hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
const { fakeHistoryWindow, addRouter } = await import('./fakeHistory.js');
const { pageBackStack, resetPageBackStackForTests } = await import('./backStack.js');
const { ChannelBar } = await import('./liveTv/ChannelBar.jsx');
const { Choose } = await import('./factcheck/FactCheckPanel.jsx');
const { default: DeskRail } = await import('./DeskRail.jsx');
const { default: MobileAccountSheet } = await import('./MobileAccountSheet.jsx');
const { default: DeskCatalogueSearch } = await import('./DeskCatalogueSearch.jsx');

const all = (out) => [...elements(out)];
const text = (n) => (n == null || typeof n === 'boolean' ? '' : Array.isArray(n) ? n.map(text).join('') : typeof n === 'object' ? text(n.props?.children) : String(n));
const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
const fakeDocument = () => ({ activeElement: null, body: {}, addEventListener() {}, removeEventListener() {}, querySelector: () => null, getElementById: () => null });

let win;
const back = async () => { win.history.back(); win.settle(); await flush(); };
beforeEach(() => {
  harness.reset(); harness.refFactory = null;
  win = fakeHistoryWindow('https://x.test/app#/desk/home');
  globalThis.window = win;
  pageBackStack(); // App.jsx creates it first, so it listens before the routers
  addRouter(win);
  globalThis.document = fakeDocument();
});
afterEach(() => { harness.unmount(); resetPageBackStackForTests(); delete globalThis.window; delete globalThis.document; });

describe('the Live TV channel sheet', () => {
  const LISTS = [{ id: 'top-hi', name: 'Top · Hindi news', short: 'Hindi', kind: 'top' }, { id: 'politics', name: 'Politics', short: 'Politics', kind: 'seg' }];
  const CH = [{ id: 'aaj-tak', name: 'Aaj Tak', short: 'AT', lang: 'Hindi', lists: ['top-hi'], status: 'live' }];
  const props = { channels: CH, lists: LISTS, activeChannelId: 'aaj-tak', playbackMode: 'live', loading: false, following: [], onSelectChannel() {} };
  const mount = () => harness.render(ChannelBar, props);
  const sheet = (out) => all(out).find((e) => e.props?.className === 'ltv-sheet');
  const openSheet = () => { all(mount()).find((e) => e.type === 'button' && /ltv-sheet-open/.test(e.props.className)).props.onClick({ currentTarget: null }); return mount(); };

  it('Back closes the sheet and stays on the page', async () => {
    openSheet();
    expect(win.entries).toHaveLength(2);
    await back();
    expect(sheet(mount())).toBeUndefined();
    expect(win.index).toBe(0);
    expect(win.routerPops).toBe(0);
  });

  it('from a list inside it, Back returns to the sheet first, then closes it', async () => {
    const out = openSheet();
    all(out).find((e) => e.type === 'button' && text(e).startsWith('All')).props.onClick();
    mount();
    expect(win.entries).toHaveLength(3);
    await back();
    let now = mount();
    expect(sheet(now)).toBeTruthy();
    expect(all(now).find((e) => e.type === 'button' && text(e) === 'Back')).toBeUndefined(); // the first view
    await back();
    now = mount();
    expect(sheet(now)).toBeUndefined();
    expect(win.index).toBe(0);
  });

  it('closed by its X, it gives the entry back', async () => {
    const out = openSheet();
    all(out).find((e) => e.props?.['aria-label'] === 'Close channels').props.onClick();
    mount();
    await flush(); win.settle(); await flush();
    expect(win.index).toBe(0);
  });

  it('pushes nothing wider than a phone', () => {
    win.phone = false;
    openSheet();
    expect(win.entries).toHaveLength(1);
  });
});

describe('the fact-check start sheet', () => {
  const view = {
    flag: { available: true, creditsPerMinute: 500, userId: 'u', sharing: null }, supported: true, ready: true, announcement: '', balance: 5000, captureFailures: 0,
    session: { status: 'choosing', transcript: [], claims: [], silentFor: 0, final: null, endReason: null, error: null },
  };
  it('Back cancels it, as its Cancel does', async () => {
    const onCancel = vi.fn();
    harness.render(Choose, { view, isMuted: false, onUnmute() {}, onConfirm() {}, onCancel });
    expect(win.entries).toHaveLength(2);
    await back();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
  it('pushes nothing where it is not a sheet', () => {
    win.phone = false;
    harness.render(Choose, { view, isMuted: false, onUnmute() {}, onConfirm() {}, onCancel() {} });
    expect(win.entries).toHaveLength(1);
  });
});

describe('the menu drawer', () => {
  const props = (over) => ({ tab: 'home', lang: 'en', tabs: [{ id: 'home', label: 'Home', labelHi: 'होम' }], lockedIds: [], onDesk() {}, open: true, ...over });
  it('Back closes it', async () => {
    const onOpenChange = vi.fn();
    harness.render(DeskRail, props({ onOpenChange }));
    expect(win.entries).toHaveLength(2);
    await back();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
  it('a pick that navigates leaves no entry to take a later Back', async () => {
    harness.render(DeskRail, props({ onOpenChange() {} }));
    harness.render(DeskRail, props({ open: false, onOpenChange() {} }));
    win.navigate('https://x.test/app#/desk/economy'); // onDesk wrote the new address before the close was flushed
    await flush(); win.settle();
    await back();
    expect(win.location.href).toBe('https://x.test/app#/desk/home');
    expect(win.index).toBe(0);
  });
  it('pushes nothing on a desktop, where the rail is not a phone drawer', () => {
    win.phone = false;
    harness.render(DeskRail, props({ onOpenChange() {} }));
    expect(win.entries).toHaveLength(1);
  });
});

describe('the account sheet', () => {
  it('Back closes it', async () => {
    const onClose = vi.fn();
    harness.render(MobileAccountSheet, { user: { name: 'A', email: 'a@example.test' }, lang: 'en', onClose });
    expect(win.entries).toHaveLength(2);
    await back();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('the catalogue search', () => {
  const element = () => ({ dispose() {}, showModal() {}, close() {}, focus() {}, querySelector: () => null, classList: { contains: () => false, add() {}, remove() {} } });
  // Only the trigger, dialog and search input are DOM refs. The drag and bill-return refs start empty.
  const catalogueRefs = () => {
    const refs = [element(), element(), element()];
    return () => refs.shift() ?? null;
  };
  const mount = () => harness.render(DeskCatalogueSearch, { tabs: [], identity: 'u', lang: 'en', onOpen() {} });
  const isOpen = (out) => Boolean(all(out).find((e) => e.type === 'dialog'));
  it('Back closes it on a phone; nothing is pushed on a desktop', async () => {
    harness.refFactory = catalogueRefs();
    all(mount()).find((e) => e.type === 'button' && e.props.className === 'catalogue-open').props.onClick();
    expect(isOpen(mount())).toBe(true);
    expect(win.entries).toHaveLength(2);
    await back();
    expect(isOpen(mount())).toBe(false);
    harness.unmount(); harness.reset(); harness.refFactory = catalogueRefs();
    win.phone = false;
    all(mount()).find((e) => e.type === 'button' && e.props.className === 'catalogue-open').props.onClick();
    expect(isOpen(mount())).toBe(true);
    expect(win.entries).toHaveLength(2); // only the entry the phone run left as Forward history
    expect(win.index).toBe(0);
  });
});

describe('the chat and the persona chooser (TerminalShell), by its source', () => {
  // TerminalShell is too large for the harness here. NAV-5: Back closes the chat through the panel's own dismiss, and the
  // same-address Back never reaches onPop, so the desk under the chat does not change.
  const src = readFileSync(new URL('./TerminalShell.jsx', import.meta.url), 'utf8');
  it('the chat and the persona chooser hold an entry on phones only', () => {
    expect(src).toMatch(/useBackClose\(phoneLayout && chatShown, \(\) => panel\.act\(\{ type: 'dismiss-ai' \}\)\)/);
    expect(src).toMatch(/useBackClose\(phoneLayout && personaOpen, \(\) => setPersonaOpen\(false\)\)/);
  });
});

describe('the chat (AiPanel), by its source', () => {
  // AiPanel is too large for the harness here; its three phone layers are wired to the shared hook, phone-gated.
  const src = readFileSync(new URL('../ai/AiPanel.jsx', import.meta.url), 'utf8');
  it('the citation, the history and the model sheet each hold an entry on phones only', () => {
    expect(src).toMatch(/useBackClose\(phone && citationOpen, \(\) => closeViewerRef\.current\(\)\)/);
    expect(src).toMatch(/useBackClose\(phone && historyOpen, \(\) => setHistoryOpen\(false\)\)/);
    expect(src).toMatch(/useBackClose\(phone && modelOpen, \(\) => setModelOpen\(false\)\)/);
  });
});
