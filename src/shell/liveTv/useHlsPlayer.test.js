// F425: the HLS player hook, with a fake <video> and a mocked hls.js module. The hook harness runs the real effects.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness } from '../hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const hlsMock = vi.hoisted(() => ({ instances: [], supported: true }));
vi.mock('hls.js', () => {
  class Hls {
    static isSupported() { return hlsMock.supported; }
    static Events = { ERROR: 'hlsError', BUFFER_APPENDING: 'hlsBufferAppending' };
    static ErrorTypes = { MEDIA_ERROR: 'mediaError', NETWORK_ERROR: 'networkError' };
    constructor(config) { this.config = config; this.handlers = {}; this.destroyed = false; this.calls = []; hlsMock.instances.push(this); }
    on(name, fn) { this.handlers[name] = fn; }
    loadSource(src) { this.src = src; }
    attachMedia(video) { this.media = video; }
    destroy() { this.destroyed = true; }
    recoverMediaError() { this.calls.push('recoverMediaError'); }
    swapAudioCodec() { this.calls.push('swapAudioCodec'); }
    startLoad() { this.calls.push('startLoad'); }
  }
  return { default: Hls };
});
await import('hls.js'); // loaded once now: a first load that starts under fake timers can stall on them
const { useHlsPlayer, useHlsAutoRetry, HLS_FATAL, HLS_UNSUPPORTED } = await import('./useHlsPlayer.js');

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
// The hook loads hls.js with a dynamic import, which settles after an unpredictable time (F435: a fixed 30 ms wait
// failed on a busy CI runner). Wait for the thing the test needs instead; `settle` is only for asserting that
// something did NOT happen, where there is no positive condition to wait for.
const settle = () => new Promise((r) => setTimeout(r, 30));
// the n-th Hls instance exists and has registered its error handler (the hook does both in one synchronous step)
const instanceReady = (n = 1) => vi.waitFor(() => {
  expect(hlsMock.instances).toHaveLength(n);
  expect(hlsMock.instances[n - 1].handlers.hlsError).toBeTypeOf('function');
});
let handlers;
const hook = (active, extra = {}) => harness.render((p) => useHlsPlayer(p.active, { src: SRC, mountKey: 0, ...handlers, ...extra }), { active });

beforeEach(async () => {
  await import('hls.js'); // let an import a previous test left pending finish before this test starts its own
  harness.reset();
  hlsMock.instances = []; hlsMock.supported = true;
  handlers = { onMutedChange: vi.fn(), onError: vi.fn() };
});
afterEach(() => { harness.unmount(); harness.refFactory = null; vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the hls.js path (a browser without native HLS)', () => {
  it('loads hls.js, attaches the stream with lowLatencyMode off, and plays', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    await instanceReady();
    await vi.waitFor(() => expect(video.play).toHaveBeenCalled());
    const hls = hlsMock.instances[0];
    expect(hls.config).toEqual({ lowLatencyMode: false });
    expect(hls.src).toBe(SRC);
    expect(hls.media).toBe(video);
    expect(video.play).toHaveBeenCalled();
    expect(video.src).toBe(''); // nothing assigned natively
  });

  it.each([true, false])('prebuffers without playing for a preview (hls.js available: %s)', async (supported) => {
    hlsMock.supported = supported;
    const video = fakeVideo({ native: true }); harness.refFactory = () => video;
    hook(true, { autoPlay: false });
    if (supported) {
      await instanceReady();
      expect(hlsMock.instances[0].media).toBe(video);
    } else {
      await vi.waitFor(() => expect(video.src).toBe(SRC));
    }
    expect(video.play).not.toHaveBeenCalled();
  });

  it('reports a fatal error and ignores a non-fatal one', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    await instanceReady();
    const hls = hlsMock.instances[0];
    hls.handlers.hlsError('hlsError', { fatal: false });
    expect(handlers.onError).not.toHaveBeenCalled();
    hls.handlers.hlsError('hlsError', { fatal: true, type: 'otherError' });
    expect(handlers.onError).toHaveBeenCalledWith(HLS_FATAL);
  });

  it('reports a browser that cannot play HLS at all', async () => {
    hlsMock.supported = false;
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    await vi.waitFor(() => expect(handlers.onError).toHaveBeenCalledWith(HLS_UNSUPPORTED));
    expect(hlsMock.instances).toHaveLength(0);
  });

  it('destroys the Hls instance on unmount and when the source changes, and reports nothing after', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    await instanceReady();
    const first = hlsMock.instances[0];
    harness.render((p) => useHlsPlayer(p.active, { src: SRC, mountKey: 1, ...handlers }), { active: true }); // Reload feed
    await instanceReady(2);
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
    await settle(); // nothing to wait for: asserting that nothing happens
    harness.reset();
    harness.render((p) => useHlsPlayer(p.active, { src: '', ...handlers }), { active: true });
    await settle();
    expect(hlsMock.instances).toHaveLength(0);
    expect(video.addEventListener).not.toHaveBeenCalled();
  });

  it('does not attach if it is torn down before hls.js has loaded', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    harness.unmount(); // before the dynamic import resolved
    await settle(); // nothing to wait for: asserting that nothing happens
    expect(hlsMock.instances).toHaveLength(0);
  });
});

describe('hls.js first, the browser\'s own HLS only as the fallback', () => {
  it('uses hls.js even when the browser says it can play HLS itself (Chrome 156 says "maybe" and failed Sansad TV 2)', async () => {
    const video = fakeVideo({ native: true }); harness.refFactory = () => video;
    hook(true);
    await instanceReady();
    expect(video.src).toBe(''); // nothing assigned natively
  });
  it('plays natively where hls.js cannot run (iPhone Safari): sets the source, never builds an Hls instance', async () => {
    hlsMock.supported = false;
    const video = fakeVideo({ native: true }); harness.refFactory = () => video;
    hook(true);
    await vi.waitFor(() => expect(video.src).toBe(SRC));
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
    await vi.waitFor(() => expect(video.listeners.error?.size).toBe(1));
    video.emit('error');
    expect(handlers.onError).toHaveBeenCalledWith(HLS_FATAL);
    harness.unmount();
    expect(video.removeAttribute).toHaveBeenCalledWith('src');
    expect(video.load).toHaveBeenCalled();
    expect(video.listeners.error.size).toBe(0);
  });
});

const fatal = (hls, type) => hls.handlers.hlsError('hlsError', { fatal: true, type });

describe('fatal error recovery', () => {
  it('a fatal media error calls recoverMediaError; a second soon after swaps the audio codec first; a third is reported', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    await instanceReady();
    const hls = hlsMock.instances[0];
    fatal(hls, 'mediaError');
    expect(hls.calls).toEqual(['recoverMediaError']);
    fatal(hls, 'mediaError');
    expect(hls.calls).toEqual(['recoverMediaError', 'swapAudioCodec', 'recoverMediaError']);
    expect(handlers.onError).not.toHaveBeenCalled();
    fatal(hls, 'mediaError');
    expect(handlers.onError).toHaveBeenCalledWith(HLS_FATAL);
    expect(hls.calls).toHaveLength(3);
  });

  it('a fatal network error calls startLoad after 2 s, then 5 s, and is reported on the third', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    await instanceReady();
    const hls = hlsMock.instances[0];
    vi.useFakeTimers();
    fatal(hls, 'networkError');
    vi.advanceTimersByTime(1999);
    expect(hls.calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(hls.calls).toEqual(['startLoad']);
    fatal(hls, 'networkError');
    vi.advanceTimersByTime(4999);
    expect(hls.calls).toEqual(['startLoad']);
    vi.advanceTimersByTime(1);
    expect(hls.calls).toEqual(['startLoad', 'startLoad']);
    expect(handlers.onError).not.toHaveBeenCalled();
    fatal(hls, 'networkError');
    expect(handlers.onError).toHaveBeenCalledWith(HLS_FATAL);
  });

  it('failures far apart in time are not counted together', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    await instanceReady();
    const hls = hlsMock.instances[0];
    vi.useFakeTimers();
    for (let i = 0; i < 4; i += 1) { fatal(hls, 'mediaError'); vi.advanceTimersByTime(60000); }
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it('a pending network retry is cancelled when the player is torn down', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    await instanceReady();
    const hls = hlsMock.instances[0];
    vi.useFakeTimers();
    fatal(hls, 'networkError');
    harness.unmount();
    vi.advanceTimersByTime(10000);
    expect(hls.calls).toEqual([]);
  });
});

describe('a blocked start with sound', () => {
  it('mutes the video, plays again, and reports the mute', async () => {
    const video = fakeVideo(); video.muted = false; harness.refFactory = () => video;
    video.play = vi.fn()
      .mockImplementationOnce(() => Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' })))
      .mockImplementation(() => Promise.resolve());
    hook(true);
    await vi.waitFor(() => expect(video.play).toHaveBeenCalledTimes(2));
    expect(video.muted).toBe(true);
    expect(handlers.onMutedChange).toHaveBeenCalledWith(true);
    expect(handlers.onError).not.toHaveBeenCalled();
  });
  it('does nothing extra for another play() failure', async () => {
    const video = fakeVideo(); video.muted = false; harness.refFactory = () => video;
    video.play = vi.fn(() => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    hook(true);
    await vi.waitFor(() => expect(video.play).toHaveBeenCalledTimes(1));
    await settle(); // the rejection handler runs after play() is called; assert it did nothing extra
    expect(video.muted).toBe(false);
    expect(video.play).toHaveBeenCalledTimes(1);
  });
});

describe('closing and reopening the page', () => {
  it('inactive destroys the instance; active again with a new <video> attaches a new one to it', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    const player = hook(true);
    await instanceReady();
    const first = hlsMock.instances[0];
    harness.render((p) => useHlsPlayer(p.active, { src: SRC, mountKey: 0, ...handlers }), { active: false }); // closed
    expect(first.destroyed).toBe(true);
    const video2 = fakeVideo();
    player.mediaRef.current = video2; // the reopened page mounts a new <video>
    harness.render((p) => useHlsPlayer(p.active, { src: SRC, mountKey: 0, ...handlers }), { active: true });
    await instanceReady(2);
    expect(hlsMock.instances[1].media).toBe(video2);
  });

  it('attaches again when the element changes while everything else stays the same', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    const player = hook(true);
    await instanceReady();
    const first = hlsMock.instances[0];
    const video2 = fakeVideo();
    player.mediaRef.current = video2;
    harness.render((p) => useHlsPlayer(p.active, { src: SRC, mountKey: 0, ...handlers }), { active: true });
    await instanceReady(2);
    expect(first.destroyed).toBe(true);
    expect(hlsMock.instances[1].media).toBe(video2);
  });

  it('reports playing once the video plays, and not after teardown', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    const onPlaying = vi.fn();
    hook(true, { onPlaying });
    await vi.waitFor(() => expect(video.listeners.playing?.size).toBe(1));
    video.emit('playing');
    expect(onPlaying).toHaveBeenCalledTimes(1);
    harness.unmount();
    video.emit('playing');
    expect(onPlaying).toHaveBeenCalledTimes(1);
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

// Only the timers the hook uses are faked: faking performance/queueMicrotask too stalled the dynamic import of hls.js
// (the module loader waits on them) for every later test until real timers came back.
const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
describe('a dead stream fails fast (a 404, 403, 410 or a CORS-hidden 404 (code 0) from the playlist is not worth retrying)', () => {
  const loadError = (hls, details, code, fatal = false) => hls.handlers.hlsError('hlsError', { fatal, type: 'networkError', details, response: { code } });
  for (const [details, code, fatalFlag] of [['levelLoadError', 404, false], ['levelLoadError', 404, true], ['manifestLoadError', 403, false], ['manifestLoadError', 410, true], ['levelLoadError', 0, false], ['levelLoadError', 0, true], ['manifestLoadError', 0, false]]) {
    it(`${details} ${code} (fatal: ${fatalFlag}) reports the stream down at once, with no retry timers`, async () => {
      const video = fakeVideo(); harness.refFactory = () => video;
      hook(true);
      await instanceReady();
      const hls = hlsMock.instances[0];
      fakeTimers();
      loadError(hls, details, code, fatalFlag);
      expect(handlers.onError).toHaveBeenCalledWith(HLS_FATAL);
      vi.advanceTimersByTime(10000);
      expect(hls.calls).toEqual([]);
    });
  }
  it('a playlist error with another status (500) or a non-playlist 404 is still retried the old way', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    await instanceReady();
    const hls = hlsMock.instances[0];
    fakeTimers();
    loadError(hls, 'levelLoadError', 500, false); // not fatal, not a gone status: ignored
    loadError(hls, 'fragLoadError', 404, false); // a segment, not the playlist
    expect(handlers.onError).not.toHaveBeenCalled();
    loadError(hls, 'levelLoadError', 500, true); // fatal network error: the 2 s retry
    vi.advanceTimersByTime(2000);
    expect(hls.calls).toEqual(['startLoad']);
    expect(handlers.onError).not.toHaveBeenCalled();
  });
});

describe('the start-up watchdog', () => {
  it('reports the stream down when nothing plays within 20 s of attaching', () => {
    fakeTimers();
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    vi.advanceTimersByTime(19999);
    expect(handlers.onError).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(handlers.onError).toHaveBeenCalledWith(HLS_FATAL);
    expect(handlers.onError).toHaveBeenCalledTimes(1);
  });
  it('is cleared by playing', () => {
    fakeTimers();
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    vi.advanceTimersByTime(5000);
    video.emit('playing');
    vi.advanceTimersByTime(60000);
    expect(handlers.onError).not.toHaveBeenCalled();
  });
  it('is cleared when data has arrived even though the browser has not started the video (autoplay blocked)', () => {
    fakeTimers();
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    video.emit('loadeddata');
    vi.advanceTimersByTime(60000);
    expect(handlers.onError).not.toHaveBeenCalled();
  });
  it('is cleared on teardown, and starts again for the next attach', () => {
    fakeTimers();
    const video = fakeVideo(); harness.refFactory = () => video;
    hook(true);
    harness.unmount();
    vi.advanceTimersByTime(60000);
    expect(handlers.onError).not.toHaveBeenCalled();
    harness.reset();
    hook(true);
    vi.advanceTimersByTime(20000);
    expect(handlers.onError).toHaveBeenCalledTimes(1);
  });
});

describe('useHlsAutoRetry (the stream-down card tries again every 30 s)', () => {
  const retryHook = (down, onRetry) => harness.render((p) => useHlsAutoRetry(p.down, onRetry, 30000), { down });
  it('calls retry every 30 s while down, and stops when the stream is back', () => {
    fakeTimers();
    const retry = vi.fn();
    retryHook(true, retry);
    vi.advanceTimersByTime(29999);
    expect(retry).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(retry).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30000);
    expect(retry).toHaveBeenCalledTimes(2);
    retryHook(false, retry);
    vi.advanceTimersByTime(120000);
    expect(retry).toHaveBeenCalledTimes(2);
  });
  it('does nothing while not down, and stops on unmount', () => {
    fakeTimers();
    const retry = vi.fn();
    retryHook(false, retry);
    vi.advanceTimersByTime(120000);
    expect(retry).not.toHaveBeenCalled();
    harness.reset();
    retryHook(true, retry);
    harness.unmount();
    vi.advanceTimersByTime(120000);
    expect(retry).not.toHaveBeenCalled();
  });
  it('calls the latest retry function', () => {
    fakeTimers();
    const first = vi.fn(); const second = vi.fn();
    retryHook(true, first);
    retryHook(true, second);
    vi.advanceTimersByTime(30000);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('goLive and behindLiveS', () => {
  const seekable = (end) => ({ length: 1, start: () => 0, end: () => end });
  it('goLive jumps to hls.liveSyncPosition when there is one, else to the end of the seekable range, and resumes a paused video', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    const player = hook(true);
    await instanceReady();
    hlsMock.instances[0].liveSyncPosition = 500;
    video.currentTime = 100; video.paused = true;
    expect(player.goLive()).toBe(true);
    expect(video.currentTime).toBe(500);
    expect(video.play).toHaveBeenCalled();
    hlsMock.instances[0].liveSyncPosition = undefined;
    video.seekable = seekable(777);
    expect(player.goLive()).toBe(true);
    expect(video.currentTime).toBe(777);
  });
  it('goLive is false when nothing is known; behindLiveS measures from the same point', async () => {
    const video = fakeVideo(); harness.refFactory = () => video;
    const player = hook(true);
    await instanceReady();
    expect(player.goLive()).toBe(false);
    expect(player.behindLiveS()).toBeNull();
    video.seekable = seekable(100); video.currentTime = 90;
    expect(player.behindLiveS()).toBe(10);
  });
});

// F554: on iPhone and iPad the hook taps the audio fragments hls.js appends, for the fact-check's stream-data capture.
describe('F554 the audio fragment tap', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
  const box = (type, fill) => { const b = new Uint8Array(16).fill(fill); b.set([0, 0, 0, 16], 0); b.set([...type].map((c) => c.charCodeAt(0)), 4); return b; };
  const append = (hls, type, data, sn = 1) => hls.handlers.hlsBufferAppending('hlsBufferAppending', { type, data, frag: { sn, start: sn * 10, duration: 10, level: 0 }, part: null });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('iPhone: hands out a tap fed by BUFFER_APPENDING, and closes it when the stream is let go', async () => {
    vi.stubGlobal('navigator', { userAgent: IPHONE, maxTouchPoints: 5 });
    const video = fakeVideo(); harness.refFactory = () => video;
    const player = hook(true);
    expect(player.getAudioTap()).toBeNull(); // hls.js has not loaded yet
    await instanceReady();
    const hls = hlsMock.instances[0];
    const tap = player.getAudioTap();
    expect(tap).not.toBeNull();
    expect(tap.hasAudio()).toBe(false);
    append(hls, 'video', box('ftyp', 1));
    append(hls, 'audio', box('ftyp', 1));
    append(hls, 'audio', box('moof', 2), 7);
    expect(tap.hasAudio()).toBe(true);
    const got = []; const closed = vi.fn();
    tap.subscribe((f) => got.push(f), closed);
    expect(got.map((f) => f.startS)).toEqual([70]);
    harness.unmount();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(tap.hasAudio()).toBe(false);
    expect(player.getAudioTap()).toBeNull();
  });

  it('a reload gives a new tap and closes the old one', async () => {
    vi.stubGlobal('navigator', { userAgent: IPHONE, maxTouchPoints: 5 });
    const video = fakeVideo(); harness.refFactory = () => video;
    const first = harness.render((p) => useHlsPlayer(true, { src: SRC, mountKey: p.key, ...handlers }), { key: 0 });
    await instanceReady();
    const old = first.getAudioTap();
    const closed = vi.fn();
    old.subscribe(() => {}, closed);
    const second = harness.render((p) => useHlsPlayer(true, { src: SRC, mountKey: p.key, ...handlers }), { key: 1 });
    expect(closed).toHaveBeenCalledTimes(1);
    await instanceReady(2);
    expect(second.getAudioTap()).not.toBe(old);
    expect(second.getAudioTap()).not.toBeNull();
  });

  it('iPhone playing the stream itself (no hls.js): no tap', async () => {
    vi.stubGlobal('navigator', { userAgent: IPHONE, maxTouchPoints: 5 });
    hlsMock.supported = false;
    const video = fakeVideo({ native: true }); harness.refFactory = () => video;
    const player = hook(true);
    await vi.waitFor(() => expect(video.src).toBe(SRC));
    expect(player.getAudioTap()).toBeNull();
  });

  it('Android and desktop: hls.js is not tapped at all', async () => {
    for (const userAgent of ['Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0.0.0 Mobile Safari/537.36', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36']) {
      harness.reset(); hlsMock.instances = [];
      vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 0 });
      const video = fakeVideo(); harness.refFactory = () => video;
      const player = hook(true);
      await instanceReady();
      expect(hlsMock.instances[0].handlers.hlsBufferAppending).toBeUndefined();
      expect(player.getAudioTap()).toBeNull();
      harness.unmount();
    }
  });
});
