// F443: /schedule and /archive are asked for only when the channel list says the active channel has one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from './hookHarness.js';

const h = vi.hoisted(() => ({ channels: [], schedule: [], archive: [] }));

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/liveTvClient.js', () => ({
  fetchLiveTvChannels: async () => ({ ok: true, channels: h.channels, categories: ['NEWS'] }),
  fetchLiveTvVideos: () => new Promise(() => {}),
  fetchLiveTvSchedule: vi.fn(async () => ({ ok: true, items: h.schedule })),
  fetchLiveTvArchive: vi.fn(async () => ({ ok: true, items: h.archive })),
}));
vi.mock('./factcheck/useFactCheck.js', () => ({ useFactCheck: () => ({ view: null, actions: {} }) }));
vi.mock('./liveTv/useYoutubePlayer.js', () => ({ useYoutubePlayer: () => ({ iframeRef: { current: null }, requestMute() {}, getPositionS: () => 0 }) }));
const client = await import('../lib/liveTvClient.js');
const { default: LiveTvPage } = await import('./LiveTvPage.jsx');
const { ChannelCard } = await import('./liveTv/ChannelCard.jsx');

const ch = (id, over = {}) => ({ id, name: id, category: 'NEWS', status: 'recent', lang: 'Hindi', ...over });
const flush = async () => { for (let i = 0; i < 14; i += 1) await Promise.resolve(); };
const render = () => harness.render(LiveTvPage, { open: true, onClose() {} });
const card = () => [...elements(render())].find((e) => e.type === ChannelCard);
async function pick(id) { card().props.onSelectChannel({ id }); render(); await flush(); render(); await flush(); }
async function mount() { render(); await flush(); render(); await flush(); render(); }

beforeEach(() => {
  harness.reset(); h.schedule = []; h.archive = [];
  client.fetchLiveTvSchedule.mockClear(); client.fetchLiveTvArchive.mockClear();
  delete globalThis.window;
});
afterEach(() => harness.unmount());

describe('schedule and archive requests', () => {
  it('are not made for channels whose flags are false, on opening or on a switch', async () => {
    h.channels = [ch('dd-news', { hasSchedule: false, hasArchive: false }), ch('b', { hasSchedule: false, hasArchive: false })];
    await mount();
    await pick('b');
    expect(client.fetchLiveTvSchedule).not.toHaveBeenCalled();
    expect(client.fetchLiveTvArchive).not.toHaveBeenCalled();
  });

  it('are made, for that channel only, when its flags are true', async () => {
    h.channels = [ch('dd-news', { hasSchedule: false, hasArchive: false }), ch('b', { hasSchedule: true, hasArchive: true })];
    await mount();
    expect(client.fetchLiveTvSchedule).not.toHaveBeenCalled();
    await pick('b');
    expect(client.fetchLiveTvSchedule).toHaveBeenCalledWith('b');
    expect(client.fetchLiveTvArchive).toHaveBeenCalledWith('b');
    expect(client.fetchLiveTvSchedule).toHaveBeenCalledTimes(1);
  });
});
