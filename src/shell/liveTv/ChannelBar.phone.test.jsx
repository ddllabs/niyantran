// F500 T2, revised 2026-12-03: the phone selector row is one row: the list chip (opens Channels), the strip, Paste a
// link at its end, and the paste field under them when open. The buttons are phone-only (CSS hides them from 769px), so they are in
// the markup at every width; the order here is the keyboard order, which must equal the visual order.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from '../hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const { ChannelBar } = await import('./ChannelBar.jsx');

const LISTS = [
  { id: 'top-hi', name: 'Top · Hindi news', short: 'Hindi', kind: 'top' },
  { id: 'top-en', name: 'Top · English news', short: 'English', kind: 'top' },
  { id: 'politics', name: 'Politics', short: 'Politics', kind: 'seg' },
];
const CH = [{ id: 'aaj-tak', name: 'Aaj Tak', short: 'AT', lang: 'Hindi', lists: ['top-hi'], status: 'live' }];
const base = { channels: CH, lists: LISTS, activeChannelId: 'aaj-tak', playbackMode: 'live', loading: false, following: [], onSelectChannel() {} };
const mount = (props = {}) => harness.render(ChannelBar, { ...base, ...props });
const all = (out) => [...elements(out)];
const find = (out, pred) => all(out).find((e) => pred(e));
const text = (n) => (n == null || typeof n === 'boolean' ? '' : Array.isArray(n) ? n.map(text).join('') : typeof n === 'object' ? text(n.props?.children) : String(n));
const hasClass = (e, c) => (e.props?.className || '').split(/\s+/).includes(c);
const channelsButton = (out) => find(out, (e) => e.type === 'button' && hasClass(e, 'ltv-sheet-open'));
const pasteButton = (out) => find(out, (e) => e.type === 'button' && hasClass(e, 'ltv-paste-open'));

beforeEach(() => { harness.reset(); harness.refFactory = null; });
afterEach(() => { harness.unmount(); });

describe('Paste a link beside the segments', () => {
  it('is not drawn unless the page gives the bar a handler for it', () => {
    expect(pasteButton(mount())).toBeUndefined();
  });
  it('is an icon button with a name, a tooltip and an expanded state that follows the field', () => {
    const onTogglePaste = vi.fn();
    let b = pasteButton(mount({ onTogglePaste, pasteOpen: false }));
    expect(b.props['aria-label']).toBe('Paste a link');
    expect(b.props.title).toBe('Paste a link');
    expect(b.props['aria-expanded']).toBe(false);
    expect(b.props['aria-controls']).toBe('ltv-paste-body');
    expect(b.props.type).toBe('button');
    expect(find(b, (e) => e.type === 'svg').props['aria-hidden']).toBe('true');
    b.props.onClick();
    expect(onTogglePaste).toHaveBeenCalledTimes(1);
    b = pasteButton(mount({ onTogglePaste, pasteOpen: true }));
    expect(b.props['aria-expanded']).toBe(true);
  });
});

// 2026-12-03 (phone feedback, item 2): one switching row. The Channels button is now the list chip ("Hindi ▾"): it
// names the list the strip shows and opens the same full-screen Channels sheet (lists, segments, All, search).
describe('Channels as the list chip', () => {
  it('shows the strip\'s list by name with a caret, is named "<list> channels", and keeps its tooltip "Channels"', () => {
    const b = channelsButton(mount());
    expect(text(b).replace(/\s+/g, ' ').trim()).toBe('Hindi channels');
    expect(find(b, (e) => hasClass(e, 'ltv-list-chip-label') && text(e) === 'Hindi')).toBeTruthy();
    expect(find(b, (e) => hasClass(e, 'ltv-sr-only') && text(e).trim() === 'channels')).toBeTruthy();
    expect(find(b, (e) => hasClass(e, 'ltv-seg-caret')).props['aria-hidden']).toBe('true');
    expect(b.props.title).toBe('Channels');
    expect(b.props['aria-haspopup']).toBe('dialog');
  });
  it('names My list when the strip shows it', () => {
    const b = channelsButton(mount({ following: ['aaj-tak'] }));
    expect(text(b).replace(/\s+/g, ' ').trim()).toBe('My list channels');
  });
  it('still opens the full-screen channel list, whose first view switches the list', () => {
    let out = mount();
    channelsButton(out).props.onClick({ currentTarget: { focus() {} } });
    out = mount();
    const sheet = find(out, (e) => e.props?.role === 'dialog' && e.props['aria-label'] === 'Channels');
    expect(sheet).toBeTruthy();
    const tabs = all(sheet).filter((e) => hasClass(e, 'ltv-toptab'));
    expect(tabs.map((t) => text(t).replace(/\s+/g, ' ').trim())).toEqual(['My list 0', 'Hindi 1', 'English 0']);
    tabs[2].props.onClick();
    out = mount();
    expect(text(channelsButton(out)).replace(/\s+/g, ' ').trim()).toBe('English channels');
  });
});

describe('keyboard order equals visual order', () => {
  it('goes (desktop tabs, hidden on phones), the list chip, the strip, Paste a link, then the paste field on its own line', () => {
    const slot = { type: 'form', key: 'slot', props: { className: 'ltv-paste is-open', children: null } };
    const out = mount({ onTogglePaste() {}, pasteSlot: slot });
    const order = all(out);
    const at = (pred) => order.findIndex(pred);
    const tabs = at((e) => hasClass(e, 'ltv-toptabs'));
    const chans = at((e) => e === channelsButton(out));
    const paste = at((e) => e === pasteButton(out));
    const field = at((e) => e === slot);
    const strip = at((e) => e.type === 'nav');
    expect([tabs, chans, paste, field, strip].every((n) => n > -1)).toBe(true);
    expect(tabs).toBeLessThan(chans);
    expect(chans).toBeLessThan(strip);
    expect(strip).toBeLessThan(paste);
    expect(paste).toBeLessThan(field);
  });
  it('draws no slot when the page gives none', () => {
    expect(find(mount({ onTogglePaste() {} }), (e) => e.type === 'form')).toBeUndefined();
  });
});
