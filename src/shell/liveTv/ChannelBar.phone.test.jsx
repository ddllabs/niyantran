// F500 T2: the phone selector row. Segments on the left, two icon buttons on the right (Channels, Paste a link), the
// paste field under them and the strip below. The buttons are phone-only (CSS hides them from 601px), so they are in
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

describe('Channels as an icon button', () => {
  it('keeps its name "Channels" (as hidden text) and gets a tooltip and an icon', () => {
    const b = channelsButton(mount());
    expect(text(b).trim()).toBe('Channels');
    expect(b.props.title).toBe('Channels');
    expect(find(b, (e) => e.type === 'svg')).toBeTruthy();
    expect(find(b, (e) => hasClass(e, 'ltv-sr-only') || hasClass(e, 'ltv-icon-label'))).toBeTruthy();
    expect(b.props['aria-haspopup']).toBe('dialog');
  });
  it('still opens the full-screen channel list', () => {
    let out = mount();
    channelsButton(out).props.onClick({ currentTarget: { focus() {} } });
    out = mount();
    expect(find(out, (e) => e.props?.role === 'dialog' && e.props['aria-label'] === 'Channels')).toBeTruthy();
  });
});

describe('keyboard order equals visual order', () => {
  it('goes segments, Channels, Paste a link, the paste field, then the strip', () => {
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
    expect(chans).toBeLessThan(paste);
    expect(paste).toBeLessThan(field);
    expect(field).toBeLessThan(strip);
  });
  it('draws no slot when the page gives none', () => {
    expect(find(mount({ onTogglePaste() {} }), (e) => e.type === 'form')).toBeUndefined();
  });
});
