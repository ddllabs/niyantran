import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// F510: the AI chat on phones (CHAT-1, CHAT-2, CHAT-4 to CHAT-8, BP-1). Node has no DOM, so the behaviour is
// proved through the pure predicates, the wiring function the panel uses, and rendered markup with a stubbed
// `document` (the sheet and the history list are portalled and only render when a document exists).
const fake = vi.hoisted(() => ({ coarse: false, phone: false, portals: [], research: null }));
vi.mock('../lib/aiThreads.js', () => ({ activeAiChat: () => null, addChatAttachments() {}, appendAiMessage() {}, createAiChat() {},
  deleteAiChat() {}, ensureAiChat: () => ({ chats: [], activeId: '' }), setActiveAiChat() {}, setChatAttachments() {}, setChatRole() {},
  subscribeAiChats: () => () => {}, hydrateConversations() {}, reconcileTurn() {} }));
vi.mock('./useResearchThread.js', () => ({ default: () => fake.research }));
vi.mock('./usePhoneLayout.js', async (orig) => ({ ...(await orig()), default: () => fake.phone }));
vi.mock('./useCoarsePointer.js', () => ({ default: () => fake.coarse }));
// A portal renders its content in place and records where it was meant to go.
vi.mock('react-dom', async (orig) => ({ ...(await orig()), createPortal: (node, target) => { fake.portals.push(target); return node; } }));

import AiPanel, { PortalLayer } from './AiPanel.jsx';
import ModelPicker from './ModelPicker.jsx';
import { composerEnterSends } from './composerKeys.js';
import { isInsidePortal, isOutsidePress } from './outsidePress.js';
import { PHONE_QUERY } from './usePhoneLayout.js';
import { phoneNow } from '../shell/backStack.js';
import { wireOutsidePress, wirePopoverEscape } from './usePanelPopovers.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const BODY = { tag: 'body' };
beforeEach(() => {
  fake.coarse = false; fake.phone = false; fake.portals = [];
  fake.research = { store: { chats: [], activeId: '', loaded: true }, ready: true, loading: false, locked: false,
    registry: { models: [], roles: [] }, choice: { modelId: '', effort: 'off' }, draft: '', error: '', viewer: null,
    messages: [], sources: [], actions: {}, identityVersion: 0 };
  vi.stubGlobal('document', { body: BODY });
});
afterEach(() => vi.unstubAllGlobals());

const model = (id, label, efforts = ['low', 'high'], extra = {}) => ({ model_id: id, label, vendor: id.split('/')[0], tier: 1, efforts, ...extra });
const MODELS = [model('google/lite', 'Gemini Lite', ['minimal', 'low', 'high'], { is_default: true }), model('deepseek/flash', 'DeepSeek Flash', ['high', 'xhigh'])];
const VALUE = { modelId: 'google/lite', effort: 'low' };
const picker = (props) => renderToStaticMarkup(<ModelPicker models={MODELS} value={VALUE} open {...props} />);
function elements(node) {
  if (!node || typeof node !== 'object') return [];
  return [node, ...[].concat(node.props?.children || []).flat(Infinity).flatMap(elements)];
}
// A tiny stand-in for the DOM: an element with a parent chain that answers contains and closest.
function node(parent = null, attrs = {}) {
  const self = {
    nodeType: 1, parent, attrs,
    contains: (other) => { for (let n = other; n; n = n.parent) if (n === self) return true; return false; },
    closest: (selector) => { const name = selector.replace(/^\[|\]$/g, ''); for (let n = self; n; n = n.parent) if (name in n.attrs) return n; return null; },
  };
  return self;
}

describe('CHAT-1: a press inside the portalled phone sheet is never outside', () => {
  it('isOutsidePress: a row in a portalled sheet is inside, a press elsewhere is outside', () => {
    const modelRoot = node();
    const sheet = node(null, { 'data-panel-portal': '' }); // portalled to body: not a descendant of modelRoot
    const row = node(sheet);
    const elsewhere = node();
    expect(isInsidePortal(row)).toBe(true);
    expect(isOutsidePress(row, [modelRoot])).toBe(false);
    expect(isOutsidePress(modelRoot, [modelRoot])).toBe(false);
    expect(isOutsidePress(elsewhere, [modelRoot])).toBe(true);
    // A text node inside the sheet: its parent decides.
    expect(isOutsidePress({ nodeType: 3, parentElement: row }, [modelRoot])).toBe(false);
  });

  it('wireOutsidePress (the wiring the panel uses): a press on a sheet row does not close the model layer', () => {
    let press; const doc = { addEventListener: (_, fn) => { press = fn; }, removeEventListener: vi.fn() };
    const modelRoot = node(); const historyRoot = node();
    const sheetRow = node(node(null, { 'data-panel-portal': '' }));
    const closeModel = vi.fn(); const closeHistory = vi.fn();
    const dispose = wireOutsidePress({ doc, layers: [
      { open: true, roots: () => [modelRoot], close: closeModel },
      { open: true, roots: () => [historyRoot], close: closeHistory },
    ] });
    press({ target: sheetRow });
    expect(closeModel).not.toHaveBeenCalled();
    expect(closeHistory).not.toHaveBeenCalled();
    press({ target: node() }); // somewhere else on the page
    expect(closeModel).toHaveBeenCalledOnce();
    expect(closeHistory).toHaveBeenCalledOnce();
    dispose();
    expect(doc.removeEventListener).toHaveBeenCalled();
  });

  it('wireOutsidePress: a closed layer, and a layer with no element yet, are left alone', () => {
    let press; const doc = { addEventListener: (_, fn) => { press = fn; }, removeEventListener() {} };
    const close = vi.fn();
    wireOutsidePress({ doc, layers: [{ open: false, roots: () => [node()], close }, { open: true, roots: () => [null], close }] });
    press({ target: node() });
    expect(close).not.toHaveBeenCalled();
  });

  it('the phone sheet is marked as a portalled layer, and selecting a row chooses the model and closes the sheet', () => {
    expect(picker({ phone: true })).toMatch(/class="nter-mob-model-sheet-backdrop" data-panel-portal=""/);
    const changes = []; let toggled = 0;
    const tree = ModelPicker({ models: MODELS, value: VALUE, open: true, phone: true, onChange: (v) => changes.push(v), onToggle: () => { toggled += 1; } });
    const row = elements(tree).find((n) => String(n.props?.className || '').startsWith('nter-mob-model-item') && elements(n).some((c) => c.type === 'strong' && c.props.children === 'DeepSeek Flash'));
    row.props.onClick();
    expect(changes).toEqual([{ modelId: 'deepseek/flash', effort: 'high' }]);
    expect(toggled).toBe(1);
  });

  it('Escape in a portalled history list: the layer takes the key only when focus is outside both parts', () => {
    const listeners = []; const root = node(); const portal = node(); const inPortal = node(portal);
    const doc = { activeElement: inPortal, addEventListener: (_, fn) => listeners.push(fn), removeEventListener() {} };
    const close = vi.fn();
    wirePopoverEscape({ doc, layers: [{ root, inside: portal, close }] });
    const event = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() };
    listeners[0](event);
    expect(close).not.toHaveBeenCalled(); // focus is in the list: its own listener handles the key
    doc.activeElement = node();
    listeners[0](event);
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('BP-1 and CHAT-7: exactly one model control at every width', () => {
  it('uses the same compact layout for chat and the Back stack in short landscape', () => {
    const query = '(max-width: 768px), (max-width: 960px) and (max-height: 500px)';
    vi.stubGlobal('window', { matchMedia: media => ({ matches: media === query }) });
    expect(PHONE_QUERY).toBe(query);
    expect(phoneNow()).toBe(true);
  });

  // At ordinary heights, only the first width clause applies.
  const matches = (width) => width <= Number(/max-width:\s*([\d.]+)px/.exec(PHONE_QUERY)[1]);
  it.each([767, 767.5, 768, 768.5, 769])('at %s px the picker renders the sheet or the dropdown, never both and never neither', (width) => {
    const html = picker({ phone: matches(width) });
    const sheet = html.includes('nter-mob-model-sheet-backdrop');
    const menu = html.includes('ai-v2-model-menu');
    expect(sheet !== menu, `sheet=${sheet} menu=${menu}`).toBe(true);
    expect(sheet).toBe(width <= 768);
  });

  it('the panel hands the picker the same phone flag the rest of the layout uses', () => {
    fake.phone = true;
    const seen = renderToStaticMarkup(<AiPanel lang="en" embedded actionsSlot={{}} phoneBarSlot={{}} onClose={() => {}} />);
    expect(seen).toContain('phone-bar');
    expect(read('./AiPanel.jsx')).toMatch(/<ModelPicker\s+phone=\{phone\}/);
  });

  it('no CSS rule hides the dropdown or the sheet by width any more', () => {
    const offenders = [];
    postcss.parse(read('./mobileChatJourney.css')).walkRules((rule) => {
      if (!/\.ai-v2-model-menu|nter-mob-model-sheet-backdrop/.test(rule.selector)) return;
      rule.walkDecls('display', (d) => { if (d.value.includes('none') && rule.parent?.type === 'atrule') offenders.push(`${rule.selector} in @media ${rule.parent.params}`); });
    });
    expect(offenders).toEqual([]);
  });
});

describe('CHAT-4: reasoning effort can be changed from the phone sheet', () => {
  it('lists the chosen model\'s rungs and sends the same value the desktop menu does', () => {
    const changes = [];
    const tree = ModelPicker({ models: MODELS, value: VALUE, open: true, phone: true, onChange: (v) => changes.push(v) });
    const group = elements(tree).find((n) => n.props?.role === 'group' && n.props['aria-label'] === 'Reasoning for Gemini Lite');
    expect(group).toBeTruthy();
    const chips = elements(group).filter((n) => String(n.props?.className || '').startsWith('nter-mob-effort'));
    expect(chips.map((c) => c.props.children)).toEqual(['Minimal', 'Low', 'High']);
    expect(chips.find((c) => c.props.children === 'Low').props['aria-pressed']).toBe(true);
    chips.find((c) => c.props.children === 'High').props.onClick();
    expect(changes).toEqual([{ modelId: 'google/lite', effort: 'high' }]);
  });

  it('is not rendered for the dropdown, and not for a model with a single rung', () => {
    expect(picker({ phone: false })).not.toContain('nter-mob-effort');
    expect(picker({ phone: true, models: [model('a/one', 'Solo', ['low'])], value: { modelId: 'a/one', effort: 'low' } })).not.toContain('nter-mob-effort');
  });
});

describe('CHAT-5: Enter on a touch screen is a new line', () => {
  const key = (props) => ({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false }, ...props });
  it('desktop: Enter sends; Shift+Enter and IME composition do not', () => {
    expect(composerEnterSends(key())).toBe(true);
    expect(composerEnterSends(key(), { coarse: false })).toBe(true);
    expect(composerEnterSends(key({ shiftKey: true }))).toBe(false);
    expect(composerEnterSends(key({ nativeEvent: { isComposing: true } }))).toBe(false);
    expect(composerEnterSends(key({ key: 'a' }))).toBe(false);
  });
  it('touch: Enter never sends', () => {
    expect(composerEnterSends(key(), { coarse: true })).toBe(false);
    expect(composerEnterSends(key({ shiftKey: true }), { coarse: true })).toBe(false);
  });
  it('touch with a hardware keyboard: Ctrl+Enter and Cmd+Enter send, plain Enter and IME composition do not', () => {
    expect(composerEnterSends(key({ ctrlKey: true }), { coarse: true })).toBe(true);
    expect(composerEnterSends(key({ metaKey: true }), { coarse: true })).toBe(true);
    expect(composerEnterSends(key(), { coarse: true })).toBe(false);
    expect(composerEnterSends(key({ ctrlKey: true, nativeEvent: { isComposing: true } }), { coarse: true })).toBe(false);
    expect(composerEnterSends(key({ ctrlKey: true, key: 'a' }), { coarse: true })).toBe(false);
  });
  it('desktop is unchanged: Ctrl+Enter and Cmd+Enter send as plain Enter does', () => {
    expect(composerEnterSends(key({ ctrlKey: true }))).toBe(true);
    expect(composerEnterSends(key({ metaKey: true }))).toBe(true);
  });
  it('the composer sets enterkeyhint on a touch screen only, and its handler asks composerEnterSends', () => {
    const render = () => renderToStaticMarkup(<AiPanel lang="en" />);
    expect(render().toLowerCase()).not.toContain('enterkeyhint');
    fake.coarse = true;
    expect(render().toLowerCase()).toContain('enterkeyhint="enter"'); // HTML attribute names are case-insensitive
    expect(read('./AiPanel.jsx')).toMatch(/composerEnterSends\(e, \{ coarse \}\)/);
  });
});

describe('CHAT-6: the phone history scrim and list are portalled to body', () => {
  it('portals its content to document.body inside a marked, box-less wrapper that keeps the panel tokens', () => {
    const html = renderToStaticMarkup(<PortalLayer><button type="button" className="ai-v2-history-scrim" /></PortalLayer>);
    expect(fake.portals).toEqual([BODY]);
    expect(html).toMatch(/^<div class="ai-shell ai-shell-v2 ai-shell-research ai-v2-history-portal" data-panel-portal="" style="display:contents">/);
  });
  it('renders nothing when the list is closed, and stays in place without a document', () => {
    expect(renderToStaticMarkup(<PortalLayer>{null}</PortalLayer>)).toBe('');
    expect(fake.portals).toEqual([]);
    vi.unstubAllGlobals();
    expect(renderToStaticMarkup(<PortalLayer><i /></PortalLayer>)).toBe('<i></i>');
  });
  it('the phone bar uses it, and the CSS no longer depends on the app header for a containing block', () => {
    expect(read('./AiPanel.jsx')).toMatch(/<PortalLayer innerRef=\{historyPortalRef\}>\{historyPop\}<\/PortalLayer>/);
    const css = read('./mobileChatJourney.css');
    expect(css).toMatch(/\.ai-v2-history-portal \.ai-v2-history-pop\s*\{[^}]*position:\s*fixed/);
    expect(css).not.toMatch(/\.nter-mob-ai-slot \.ai-phone-more \.ai-v2-history-(scrim|pop)/);
  });
});

describe('CHAT-2 and CHAT-8: the model button shrinks, and the touch targets are 44 px', () => {
  const rules = [];
  postcss.parse(read('./mobileChatJourney.css')).walkRules((r) => rules.push({ selector: r.selector, media: r.parent?.type === 'atrule' ? r.parent.params : '', decls: Object.fromEntries(r.nodes.filter((n) => n.type === 'decl').map((d) => [d.prop, d.value])) }));
  const find = (selector, media = '') => rules.filter((r) => r.selector.replace(/\s+/g, ' ') === selector && r.media === media);
  it('lets every wrapper and the name shrink, and drops the cost glyphs and effort chip under 400 px', () => {
    expect(find('.nter-mob-ai-slot .ai-phone-model > div,\n.nter-mob-ai-slot .ai-phone-model .ai-v2-model'.replace(/\s+/g, ' '))[0]?.decls['min-width']).toBe('0');
    expect(find('.nter-mob-ai-slot .ai-phone-model .ai-v2-model-name')[0].decls['min-width']).toBe('0');
    const hide = rules.find((r) => r.media === '(max-width: 399px)' && /ai-v2-model-cost/.test(r.selector) && /ai-v2-model-eff/.test(r.selector));
    expect(hide.decls.display).toBe('none');
  });
  it('keeps tablet Back and short landscape Send reachable even with a long draft', () => {
    expect(find('.side-panel-actions .is-bill-back', '(max-width: 1100px)')[0]?.decls).toMatchObject({ width: '44px', height: '44px' });
    const landscape = '(max-width: 960px) and (max-height: 500px)';
    const input = find('.ai-shell.ai-shell-research.ai-shell-v2 .ai-v2-composer textarea', landscape)[0]?.decls;
    expect(input).toMatchObject({ 'overflow-y': 'auto', 'max-height': expect.stringContaining('100dvh') });
  });
  it('gives the controls a 44 px box on phones, at the phone layout\'s own width', () => {
    const phoneMedia = PHONE_QUERY;
    const inPhone = rules.filter((r) => r.media === phoneMedia);
    const get = (re) => inPhone.find((r) => re.test(r.selector))?.decls;
    expect(get(/\.ai-v2-comp-clip$/)).toMatchObject({ width: '44px', height: '44px' });
    expect(get(/\.dictation-button$/)).toMatchObject({ width: '44px', height: '44px' });
    const send = find('.ai-shell.ai-shell-research.ai-shell-v2 .ai-v2-send', '(max-width: 1100px)');
    expect(send[0]?.decls).toMatchObject({ width: '44px', height: '44px' });
    expect(get(/ai-v2-model-btn\)$/)).toMatchObject({ 'min-height': '44px' });
    expect(get(/^\.ai-work-bar > \.ai-work-close$/)).toMatchObject({ width: '44px', height: '44px' });
    expect(get(/^\.ai-work-bar > \.ai-work-back$/)).toMatchObject({ 'min-width': '44px', 'min-height': '44px' });
    expect(find('.nter-mob-ai-slot .ai-phone-model .ai-v2-model-btn').some((r) => r.decls.height === '44px')).toBe(true);
    expect(find('.nter-mob-sheet-close')[0].decls).toMatchObject({ width: '44px', height: '44px' });
  });
  it('keeps text on the phone model button at 11 px or more', () => {
    expect(find('.nter-mob-ai-slot .ai-phone-model .ai-v2-model-eff')[0].decls['font-size']).toBe('11px');
  });
});
