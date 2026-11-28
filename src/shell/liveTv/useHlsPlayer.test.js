// F425: the HLS player hook, with a fake <video> and a mocked hls.js module. The hook harness runs the real effects.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness } from '../hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const hlsMock = vi.hoisted(() => ({ instances: [], supported: true }));
vi.mock('hls.js', () => {
  class Hls {
    static isSupported() { return hlsMock.supported; }
    static Events = { ERROR: 'hlsError' };
    constructor(config) { this.config = config; this.handlers = {}; this.destroyed = false; hlsMock.instances.push(this); }
    on(name, fn) { this.handlers[name] = fn; }
    loadSource(src) { this.src = src; }
    attachMedia(video) { this.media = video; }
    destroy() { this.destroyed = true; }
  }
  return { default: Hls };
});
const { useHlsPlayer, HLS_FATAL, HLS_UNSUPPORTED } = await import('./useHlsPlayer.js');

const SRC = 'https://playhls.media.nic.in/hls/live/lstv/lstv.m3u8';
function fakeVideo({ native = false } = {}) {
  const listeners = {};
  return {
    muted: true, currentTime: 12.9, paused: false, src: '', listeners,
    canPlayType: vi.fn(() => (native ? 'maybe' : '')),
    addEventListener: vi.fn((n, f) => { (listeners[n] ||= new Set()).add(f); }),
    removeEventListener: vi.fn((n, f) => { listeners[n]?.delete(f); }),
    emit(n) { for (const f of [...(listeners[n] || [])]) f(); },
    play: vi.fn(() => Promise.resolve()),
    load: vi.fn(),
    removeAttribute: vi.fn(function (a) { if (a === 'src') this.src = ''; }),
  };
}
// a dynamic import settles after a few macrotasks, not microtasks
const flush = () => new Promise((r) => setTimeout(r, 30));
let handlers;
const hook = (active, extra = {}) => harness.render((p) => useHlsPlayer(p.active, { src: SRC, mountKey: 0, ...handlers, ...extra }), { active });

beforeEach(() => {
  harness.reset();
  hlsMock.instances = []; hlsMock.supported = true;
  handlers = { onMutedChange: vi.fn(), onError: vi.fn() };
});
afterEach(() => { harness.refFactory = null; vi.restoreAllMocks(); });

describe('the hls.js path (a browser without native HLS)', () => {
  it('loads hls.js, attaches the stream with lowLatencyMode off, and plays', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    await flush();
    expect(hlsMock.instances).toHaveLength(1);
    const hls = hlsMock.instances[0];
    expect(hls.config).toEqual({ lowLatencyMode: false });
    expect(hls.src).toBe(SRC);
    expect(hls.media).toBe(video);
    expect(video.play).toHaveBeenCalled();
    expect(video.src).toBe(''); // nothing assigned natively
  });

  it('reports a fatal error and ignores a non-fatal one', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    await flush();
    const hls = hlsMock.instances[0];
    hls.handlers.hlsError('hlsError', { fatal: false });
    expect(handlers.onError).not.toHaveBeenCalled();
    hls.handlers.hlsError('hlsError', { fatal: true, type: 'networkError' });
    expect(handlers.onError).toHaveBeenCalledWith(HLS_FATAL);
  });

  it('reports a browser that cannot play HLS at all', async () => {
    hlsMock.supported = false;
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    await flush();
    expect(hlsMock.instances).toHaveLength(0);
    expect(handlers.onError).toHaveBeenCalledWith(HLS_UNSUPPORTED);
  });

  it('destroys the Hls instance on unmount and when the source changes, and reports nothing after', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    await flush();
    const first = hlsMock.instances[0];
    harness.render((p) => useHlsPlayer(p.active, { src: SRC, mountKey: 1, ...handlers }), { active: true }); // Reload feed
    await flush();
    expect(first.destroyed).toBe(true);
    expect(hlsMock.instances).toHaveLength(2);
    const second = hlsMock.instances[1];
    harness.unmount();
    expect(second.destroyed).toBe(true);
    second.handlers.hlsError('hlsError', { fatal: true });
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it('attaches nothing while inactive or without a source', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(false);
    await flush();
    harness.reset();
    harness.render((p) => useHlsPlayer(p.active, { src: '', ...handlers }), { active: true });
    await flush();
    expect(hlsMock.instances).toHaveLength(0);
    expect(video.addEventListener).not.toHaveBeenCalled();
  });

  it('does not attach if it is torn down before hls.js has loaded', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    harness.unmount(); // before the dynamic import resolved
    await flush();
    expect(hlsMock.instances).toHaveLength(0);
  });
});

describe('hls.js first, the browser\'s own HLS only as the fallback', () => {
  it('uses hls.js even when the browser says it can play HLS itself (Chrome 156 says "maybe" and failed Sansad TV 2)', async () => {
    const video = fakeVideo({ native: true }); harness.refFactory = () => video;
    hook(true);
    await flush();
    expect(hlsMock.instances).toHaveLength(1);
    expect(video.src).toBe(''); // nothing assigned natively
  });
  it('plays natively where hls.js cannot run (iPhone Safari): sets the source, never builds an Hls instance', async () => {
    hlsMock.supported = false;
    const video = fakeVideo({ native: true }); harness.refFactory = () => video;
    hook(true);
    await flush();
    expect(video.canPlayType).toHaveBeenCalledWith('application/vnd.apple.mpegurl');
    expect(video.src).toBe(SRC);
    expect(hlsMock.instances).toHaveLength(0);
    expect(video.play).toHaveBeenCalled();
    expect(handlers.onError).not.toHaveBeenCalled();
  });
  it('on the native fallback, reports a media error as fatal and detaches the source on unmount', async () => {
    hlsMock.supported = false;
    const video = fakeVideo({ native: true }); harness.refFactory = () => video;
    hook(true);
    await flush();
    video.emit('error');
    expect(handlers.onError).toHaveBeenCalledWith(HLS_FATAL);
    harness.unmount();
    expect(video.removeAttribute).toHaveBeenCalledWith('src');
    expect(video.load).toHaveBeenCalled();
    expect(video.listeners.error.size).toBe(0);
  });
});

describe('the returned controls', () => {
  it('requestMute sets the video and reports the mute', () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    const player = hook(false);
    player.requestMute(false);
    expect(video.muted).toBe(false);
    expect(handlers.onMutedChange).toHaveBeenCalledWith(false);
  });

  it("the native controls' volumechange is reported, and not after unmount", async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    video.muted = false; video.emit('volumechange');
    expect(handlers.onMutedChange).toHaveBeenCalledWith(false);
    handlers.onMutedChange.mockClear();
    harness.unmount();
    video.emit('volumechange');
    expect(handlers.onMutedChange).not.toHaveBeenCalled();
  });

  it('seekS is false; positions come from the video, null when unknown', () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    const player = hook(false);
    expect(player.seekS(30)).toBe(false);
    expect(player.getPositionS()).toBe(12);
    expect(player.getPosition()).toEqual({ positionS: 12.9, playerState: 1 });
    video.paused = true;
    expect(player.getPosition().playerState).toBe(2);
    video.currentTime = NaN;
    expect(player.getPositionS()).toBeNull();
    expect(player.getPosition()).toBeNull();
  });

  it('are safe with no video mounted', () => {
    const player = hook(true);
    expect(player.getPositionS()).toBeNull();
    expect(player.getPosition()).toBeNull();
    expect(() => player.requestMute(true)).not.toThrow();
    expect(handlers.onMutedChange).toHaveBeenCalledWith(true);
  });
});
