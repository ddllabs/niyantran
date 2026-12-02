import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// F521 (NAV-8): the chat history list on phones (More > Chat history) has a visible Close, and its rows, Delete and
// the delete confirmation's buttons are 44 px targets. Same harness as AiPanel.history.test.jsx (useState in
// persistent slots), with the phone layout on; portals render in place.
const h = vi.hoisted(() => ({ slots: [], i: 0, research: null, phone: true }));
vi.mock('react', async (original) => {
  const real = await original();
  const slot = (make) => { const i = h.i++; if (!(i in h.slots)) h.slots[i] = make(); return h.slots[i]; };
  return { ...real,
    useState: (init) => { const s = slot(() => ({ value: typeof init === 'function' ? init() : init })); return [s.value, (next) => { s.value = typeof next === 'function' ? next(s.value) : next; }]; },
    useRef: (init) => slot(() => ({ current: init })), useMemo: (fn) => fn(), useCallback: (fn) => fn, useEffect: () => {}, useLayoutEffect: () => {},
    useSyncExternalStore: (_subscribe, _read, readServer) => readServer() };
});
vi.mock('react-dom', async (orig) => ({ ...(await orig()), createPortal: (node) => node }));
vi.mock('./useResearchThread.js', () => ({ default: () => h.research }));
vi.mock('./usePanelPopovers.js', () => ({ default: () => {} }));
vi.mock('./usePhoneLayout.js', async (orig) => ({ ...(await orig()), default: () => h.phone }));
const { default: AiPanel } = await import('./AiPanel.jsx');

const nodes = (node) => (!node || typeof node !== 'object' ? [] : [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)]);
const label = (node) => (typeof node === 'string' ? node : !node || typeof node !== 'object' ? '' : [node.props?.children].flat(Infinity).map(label).join(''));
const render = () => { h.i = 0; return nodes(AiPanel({ lang: 'en', embedded: true, actionsSlot: {}, phoneBarSlot: {}, onClose() {} })); };
const history = (tree) => tree.find((n) => n.props?.role === 'dialog' && n.props['aria-label'] === 'Chat history');
const closeBtn = (tree) => nodes(history(tree)).find((n) => n.type === 'button' && /ai-v2-history-close/.test(n.props.className || ''));
const openHistory = () => {
  render().find((n) => n.type === 'button' && n.props['aria-label'] === 'More').props.onClick();
  render().find((n) => n.props?.role === 'menuitem' && label(n) === 'Chat history').props.onClick();
};
const saved = { id: 'c1', title: 'Saved research', messages: [{ id: 'm1' }], attachments: [] };
const other = { id: 'c2', title: 'Other', messages: [], attachments: [] };

beforeEach(() => {
  h.slots = []; h.i = 0; h.phone = true;
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  h.research = { store: { chats: [saved, other], activeId: 'c1', loaded: true }, ready: true, loading: false, locked: false,
    registry: { models: [], roles: [] }, choice: { modelId: '', effort: 'off' }, draft: '', error: '', viewer: null, messages: [], sources: [], identityVersion: 0,
    actions: { deleteChat: vi.fn(), selectChat: vi.fn(), newChat: vi.fn(), send: vi.fn(async () => {}), reportError: vi.fn() } };
});
afterEach(() => vi.unstubAllGlobals());

describe('NAV-8: the phone chat history', () => {
  it('has a visible Close in its head that closes it', () => {
    openHistory();
    const tree = render();
    const close = closeBtn(tree);
    expect(close).toBeDefined();
    expect(close.props['aria-label']).toBe('Close history');
    close.props.onClick();
    expect(history(render())).toBeUndefined();
  });

  it('Delete still asks first (F262), and deletes nothing until confirmed', () => {
    openHistory();
    const row = (tree) => tree.find((n) => n.type === 'li' && n.props['data-chat-id'] === 'c1');
    nodes(row(render())).find((n) => n.type === 'button' && n.props['aria-label'] === 'Delete').props.onClick({ stopPropagation() {} });
    expect(row(render()).props.className).toBe('ai-v2-history-confirm');
    expect(h.research.actions.deleteChat).not.toHaveBeenCalled();
  });

  // DSN-5: the list and its scrim are portalled to body; a page change that hides the chat (F526) left them on screen.
  it('closes, with the More menu, when the panel hides, and stays closed when it is shown again', () => {
    const renderHidden = () => { h.i = 0; return nodes(AiPanel({ lang: 'en', embedded: true, actionsSlot: {}, phoneBarSlot: {}, onClose() {}, open: false })); };
    openHistory();
    render().find((n) => n.type === 'button' && n.props['aria-label'] === 'More').props.onClick();
    expect(history(render())).toBeDefined();
    // The harness has no re-render on a state set during render, so the hidden panel is rendered twice, as React would.
    renderHidden();
    const hidden = renderHidden();
    expect(history(hidden)).toBeUndefined();
    expect(hidden.find((n) => n.props?.role === 'menu')).toBeUndefined();
    expect(history(render())).toBeUndefined();
  });

  it('on a desktop the list is unchanged: no Close button in its head', () => {
    h.phone = false;
    render().find((n) => n.type === 'button' && n.props['aria-label'] === 'Chat history').props.onClick();
    const tree = render();
    expect(history(tree)).toBeDefined();
    expect(closeBtn(tree)).toBeUndefined();
  });
});

describe('NAV-8: phone tap targets in the stylesheet', () => {
  const css = postcss.parse(readFileSync(new URL('./mobileChatJourney.css', import.meta.url), 'utf8'));
  const rule = (selector) => { let found = null; css.walkRules((r) => { if (r.selector === selector) found = r; }); return found; };
  const decl = (selector, prop) => rule(selector)?.nodes.find((d) => d.prop === prop)?.value;

  it('rows, Delete, the confirmation buttons and Close are 44 px targets in the portalled (phone-only) list', () => {
    expect(decl('.ai-v2-history-portal .ai-v2-history-item', 'min-height')).toBe('44px');
    expect(decl('.ai-v2-history-portal .ai-v2-history-del', 'width')).toBe('44px');
    expect(decl('.ai-v2-history-portal .ai-v2-history-del', 'min-height')).toBe('44px');
    expect(decl('.ai-v2-history-portal .ai-v2-history-confirm button', 'min-height')).toBe('44px');
    expect(decl('.ai-v2-history-portal .ai-v2-history-close', 'width')).toBe('44px');
    expect(decl('.ai-v2-history-portal .ai-v2-history-close', 'height')).toBe('44px');
  });
});
