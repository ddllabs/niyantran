import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

// F433: on phones the chat's top bar (model, new chat, More) goes into the app header, the Focus and
// Work mode row and the drop zone go, and Focus joins the composer. Desktop is unchanged.
const fake = vi.hoisted(() => ({ research: null, phone: false }));
vi.mock('../lib/aiThreads.js', () => ({ activeAiChat: () => null, addChatAttachments() {}, appendAiMessage() {}, createAiChat() {},
  deleteAiChat() {}, ensureAiChat: () => ({ chats: [], activeId: '' }), setActiveAiChat() {}, setChatAttachments() {}, setChatRole() {},
  subscribeAiChats: () => () => {}, hydrateConversations() {}, reconcileTurn() {} }));
vi.mock('./useResearchThread.js', () => ({ default: () => fake.research }));
vi.mock('./usePhoneLayout.js', () => ({ default: () => fake.phone }));
// Server rendering has no portals: a portal renders its content in place, so the markup shows it.
vi.mock('react-dom', async (orig) => ({ ...(await orig()), createPortal: (node) => node }));
import AiPanel from './AiPanel.jsx';

const slot = {};
const render = () => renderToStaticMarkup(<AiPanel lang="en" embedded actionsSlot={slot} phoneBarSlot={slot} onClose={() => {}} />);

beforeEach(() => {
  fake.phone = false;
  fake.research = { store: { chats: [], activeId: '', loaded: true }, ready: true, loading: false, locked: false,
    registry: { models: [], roles: [] }, choice: { modelId: '', effort: 'off' }, draft: '', error: '', viewer: null,
    messages: [], sources: [], actions: {}, identityVersion: 0 };
});

it('phone: the top bar holds the model, new chat and More; the Focus row and drop zone are gone', () => {
  fake.phone = true;
  const html = render();
  expect(html).toContain('phone-bar');
  expect(html).toMatch(/class="ai-phone-model"><div><div class="ai-v2-model/);
  expect(html).toContain('aria-label="New chat"');
  expect(html).toMatch(/aria-expanded="false" aria-haspopup="menu" aria-label="More"/);
  // The desktop header actions are not rendered at all, so history exists once.
  expect(html).not.toContain('ai-v2-head-actions');
  expect(html.match(/ai-v2-history-wrap/g)).toHaveLength(1);
  // Focus sits in the composer, after the attach button; the model is not repeated there.
  const tools = html.indexOf('ai-v2-comp-tools');
  expect(html.indexOf('class="ai-v2-focus"')).toBeGreaterThan(tools);
  expect(html.slice(tools)).not.toContain('ai-v2-model-btn');
  expect(html.match(/class="ai-v2-focus"/g)).toHaveLength(1);
});

it('desktop: the header actions, the Focus row and the composer model are as before', () => {
  const html = render();
  expect(html).not.toContain('phone-bar');
  expect(html).not.toContain('ai-phone-model');
  expect(html).not.toContain('aria-label="New chat"');
  expect(html).toContain('ai-v2-head-actions');
  const toolbar = html.indexOf('ai-v2-toolbar');
  const tools = html.indexOf('ai-v2-comp-tools');
  expect(html.indexOf('class="ai-v2-focus"')).toBeGreaterThan(toolbar);
  expect(html.indexOf('class="ai-v2-focus"')).toBeLessThan(tools);
  expect(html.slice(tools)).toContain('ai-v2-model-btn');
});

// F431: a seed's private files, one (Ask AI) or several (New chat with selected, or a drop on Ask AI).
import { seedPrivateFiles } from './AiPanel.jsx';
it('seedPrivateFiles maps one file or several to private-file attachments', () => {
  const a = { id: 'a', name: 'a.pdf', mime_type: 'application/pdf', size_bytes: 1 };
  const b = { id: 'b', name: 'b.docx', mime_type: 'x', size_bytes: 2 };
  expect(seedPrivateFiles({ file: a })).toEqual([{ kind: 'private_file', file_id: 'a', title: 'a.pdf', mime_type: 'application/pdf', size_bytes: 1 }]);
  expect(seedPrivateFiles({ files: [a, b, null, {}] }).map((x) => x.file_id)).toEqual(['a', 'b']);
  expect(seedPrivateFiles({ row: {} })).toEqual([]);
});
