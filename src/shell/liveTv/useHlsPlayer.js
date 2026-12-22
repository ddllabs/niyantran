// F425: React glue for an official HLS stream played in a <video> element (Sansad TV from the NIC webcast).
// Same returned shape as useYoutubePlayer, with `mediaRef` where that has `iframeRef`. hls.js is loaded with a
// dynamic import, so it is a separate chunk fetched only when an HLS channel is chosen. It is used wherever it
// runs; the browser's own HLS is the fallback where it does not (iPhone Safari) or when the chunk fails to load.
import { useEffect, useRef, useState } from 'react';
import { positionSample } from './position.js';
import { capturePlatform } from '../../lib/factcheck/capture.js';
import { createFragmentTap } from '../../lib/factcheck/segmentAudio.js';

// What onError is told. Any of them means "this stream is not playing": the page shows the offline card.
export const HLS_FATAL = 'hls-fatal'; // the stream or the player failed while playing
export const HLS_UNSUPPORTED = 'hls-unsupported'; // this browser can play neither native HLS nor hls.js
export const HLS_LOAD_FAILED = 'hls-load-failed'; // the hls.js chunk did not load

const NATIVE_HLS = 'application/vnd.apple.mpegurl';
const swallow = () => {};
const NETWORK_RETRY_MS = [2000, 5000]; // waits before startLoad() on the first and the second network failure
const MEDIA_SWAP_WITHIN_MS = 5000; // a second media failure this soon after the first also swaps the audio codec
const RECOVERY_FORGOTTEN_MS = 30000; // failures this far apart are not counted together
const MAX_RECOVERIES = 2; // a third fatal error, or any other fatal type, is reported
const START_WATCHDOG_MS = 20000; // no 'playing' this long after attaching: the stream is down
// A playlist answer that retrying will not change. 0 is what a browser reports when the answer is a 404 without a CORS
// header (NIC's dead Rajya Sabha variants, measured 2026-11-29): hls.js sees no response at all.
const GONE_STATUS = new Set([0, 404, 403, 410]);
const PLAYLIST_ERRORS = new Set(['levelLoadError', 'manifestLoadError']);
export const AUTO_RETRY_MS = 30000; // the stream-down card tries the stream again this often while the page is open

/**
 * active          attach the stream while true (the <video> must be mounted then); the page includes whether Live TV is
 *                 open, because the shell keeps the page mounted while it is closed and the <video> goes away
 * src             the master playlist address
 * autoPlay        defaults to true. False buffers a preview until its caller starts playback.
 * mountKey        change it to attach again (the page passes the key its <video> carries, so a remount and Reload feed
 *                 both attach again). The hook also attaches again whenever the element in mediaRef is a different one.
 * onMutedChange   the video's mute changed (a page button or the native controls)
 * onPlaying       the video started playing (once per attach)
 * onError         the stream failed: called with one of the HLS_* codes
 * Returns { mediaRef, requestMute(muted), goLive(), behindLiveS(), seekS(), getPositionS(), getPosition(), getAudioTap() }.
 * goLive() moves to the live edge (hls.liveSyncPosition, else the end of the seekable range) and plays; it returns
 * whether it knew where that is. behindLiveS() is how far playback is behind that point, or null when unknown.
 * seekS is always false: these streams are live only. getPosition() is { positionS, playerState } (1 playing,
 * 2 paused, as the YouTube player says) or null.
 * F554: getAudioTap() is the fragment tap of the hls.js instance now playing (iPhone and iPad only: fact-check reads
 * the stream's audio from it there), or null: no hls.js, another platform, or the stream was let go.
 */
export function useHlsPlayer(active, { src, mountKey, onMutedChange, onError, onPlaying, autoPlay = true } = {}) {
  const mediaRef = useRef(null);
  const handlers = useRef({ onMutedChange, onError, onPlaying });
  handlers.current = { onMutedChange, onError, onPlaying };
  const attachedEl = useRef(null); // the element the stream is attached to
  const live = useRef({ hls: null, tap: null }); // the current Hls instance (a non-null initial value: see hookHarness useRef)
  const [elementTick, setElementTick] = useState(0);

  useEffect(() => {
    const video = mediaRef.current;
    if (!active || !src || !video) return undefined;
    attachedEl.current = video;
    const liveRef = live.current;
    let dead = false;
    let hls = null;
    let tap = null; // F554
    let retryTimer = null;
    let watchdog = null;
    const fail = (code) => { if (!dead) handlers.current.onError?.(code); };
    const onVolume = () => { if (!dead) handlers.current.onMutedChange?.(Boolean(video.muted)); };
    video.addEventListener('volumechange', onVolume);
    // Start-up watchdog: a stream that never plays is reported instead of leaving a black frame. 'loadeddata' also
    // clears it: media arrived, so the stream is alive and only the browser's autoplay rule is holding the start.
    const stopWatchdog = () => { clearTimeout(watchdog); watchdog = null; };
    const onPlayingEvent = () => { stopWatchdog(); if (!dead) handlers.current.onPlaying?.(); };
    video.addEventListener('playing', onPlayingEvent);
    const readyEvent = autoPlay ? 'loadeddata' : 'canplay';
    video.addEventListener(readyEvent, stopWatchdog);
    watchdog = setTimeout(() => fail(HLS_FATAL), START_WATCHDOG_MS);

    // hls.js first wherever it runs (Media Source Extensions); the browser's own HLS only where it does not (iPhone
    // Safari). Chrome 156 answers canPlayType 'maybe' for HLS, and its own player failed on Sansad TV 2 where
    // hls.js plays the same stream (measured 2026-11-28), so a 'maybe' must not win.
    let nativeOk = false;
    try { nativeOk = Boolean(video.canPlayType?.(NATIVE_HLS)); } catch { nativeOk = false; }
    let native = false;
    const onNativeError = () => fail(HLS_FATAL);
    const playNative = () => {
      native = true;
      video.addEventListener('error', onNativeError);
      video.src = src;
      startPlay();
    };
    // A start the browser refuses because sound is not allowed (autoplay policy, e.g. iPhone after a remount) is
    // tried again muted, and the page is told so its Mute button shows it.
    const startPlay = () => {
      if (!autoPlay) return;
      Promise.resolve(video.play?.()).catch((err) => {
        if (dead || err?.name !== 'NotAllowedError' || video.muted) return;
        video.muted = true;
        handlers.current.onMutedChange?.(true);
        Promise.resolve(video.play?.()).catch(swallow);
      });
    };
    import('hls.js').then((mod) => {
      if (dead) return;
      const Hls = mod.default ?? mod.Hls;
      if (!Hls || !Hls.isSupported()) { if (nativeOk) playNative(); else fail(HLS_UNSUPPORTED); return; }
      hls = new Hls({ lowLatencyMode: false });
      const MEDIA = Hls.ErrorTypes?.MEDIA_ERROR ?? 'mediaError';
      const NETWORK = Hls.ErrorTypes?.NETWORK_ERROR ?? 'networkError';
      let attempts = 0;
      let lastFatalAt = 0;
      let lastMediaAt = 0;
      live.current.hls = hls;
      // F554: iPhone and iPad only. The tap is attached before the stream loads, so it sees the first init segment,
      // and it keeps the newest audio fragments (about ten minutes, encoded): what hls.js buffered ahead of the
      // video before a fact-check starts.
      if (capturePlatform() === 'ios') {
        tap = createFragmentTap();
        live.current.tap = tap;
        const own = tap;
        hls.on(Hls.Events?.BUFFER_APPENDING ?? 'hlsBufferAppending', (_event, data) => own.onAppending(data));
      }
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (dead || !hls) return;
        // A playlist that is gone or refused (fatal or not; a code of 0 is a 404 the browser hid) will not come back in
        // 2 s or 5 s: report it now. Other codes (5xx) and timeouts keep the retries below. Level order is not relied on.
        if (PLAYLIST_ERRORS.has(data?.details) && GONE_STATUS.has(data?.response?.code)) { fail(HLS_FATAL); return; }
        if (!data?.fatal) return;
        const now = Date.now();
        if (now - lastFatalAt > RECOVERY_FORGOTTEN_MS) attempts = 0;
        lastFatalAt = now;
        const isMedia = data.type === MEDIA;
        if ((!isMedia && data.type !== NETWORK) || attempts >= MAX_RECOVERIES) { fail(HLS_FATAL); return; }
        attempts += 1;
        const current = hls;
        if (isMedia) {
          if (lastMediaAt && now - lastMediaAt < MEDIA_SWAP_WITHIN_MS) current.swapAudioCodec?.();
          lastMediaAt = now;
          current.recoverMediaError?.();
        } else {
          clearTimeout(retryTimer);
          retryTimer = setTimeout(() => { if (!dead) current.startLoad?.(); }, NETWORK_RETRY_MS[attempts - 1]);
        }
      });
      hls.loadSource(src);
      hls.attachMedia(video);
      startPlay();
    }).catch(() => { if (dead) return; if (nativeOk) playNative(); else fail(HLS_LOAD_FAILED); });

    return () => {
      dead = true;
      clearTimeout(retryTimer);
      stopWatchdog();
      liveRef.hls = null;
      // F554: a running capture is told the stream is gone and drops what it queued.
      if (tap) { if (liveRef.tap === tap) liveRef.tap = null; tap.close(); tap = null; }
      video.removeEventListener('volumechange', onVolume);
      video.removeEventListener('playing', onPlayingEvent);
      video.removeEventListener(readyEvent, stopWatchdog);
      video.removeEventListener('error', onNativeError);
      if (hls) { try { hls.destroy(); } catch { /* ignore */ } hls = null; }
      if (native) { try { video.removeAttribute?.('src'); video.load?.(); } catch { /* ignore */ } }
    };
  }, [active, src, mountKey, elementTick, autoPlay]);

  // The <video> can be a new element with none of the other inputs changed: attach to it too. It runs after every
  // render on purpose (a ref change does not render); the guard stops it, as the attach effect records the element.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = mediaRef.current;
    if (active && src && el && attachedEl.current !== el) setElementTick((t) => t + 1);
  });

  const requestMute = (muted) => {
    const video = mediaRef.current;
    if (video) video.muted = Boolean(muted);
    handlers.current.onMutedChange?.(Boolean(muted));
  };
  // The live edge: what hls.js plays from when it starts (liveSyncPosition), else the end of what can be seeked to.
  const liveEdge = () => {
    const pos = live.current.hls?.liveSyncPosition;
    if (typeof pos === 'number' && Number.isFinite(pos)) return pos;
    const s = mediaRef.current?.seekable;
    try {
      if (s && s.length > 0) { const end = s.end(s.length - 1); if (Number.isFinite(end)) return end; }
    } catch { /* no range */ }
    return null;
  };
  const goLive = () => {
    const video = mediaRef.current;
    const edge = liveEdge();
    if (!video || edge === null) return false;
    video.currentTime = edge;
    if (video.paused) Promise.resolve(video.play?.()).catch(swallow);
    return true;
  };
  const behindLiveS = () => {
    const edge = liveEdge();
    const t = mediaRef.current?.currentTime;
    return edge === null || typeof t !== 'number' || !Number.isFinite(t) ? null : Math.max(0, edge - t);
  };
  const seekS = () => false;
  const timeOf = () => {
    const t = mediaRef.current?.currentTime;
    return typeof t === 'number' && Number.isFinite(t) && t >= 0 ? t : null;
  };
  const getPositionS = () => {
    const t = timeOf();
    return t === null ? null : Math.floor(t);
  };
  const getPosition = () => {
    const t = timeOf();
    return t === null ? null : positionSample({ positionS: t, playerState: mediaRef.current.paused ? 2 : 1 });
  };
  const getAudioTap = () => live.current.tap ?? null;
  return { mediaRef, requestMute, goLive, behindLiveS, seekS, getPositionS, getPosition, getAudioTap };
}

/**
 * While `down` is true (the stream-down card is showing and the page is open), calls `retry` every `everyMs`.
 * It stops when `down` turns false (the stream came back, the channel changed) and on unmount.
 */
export function useHlsAutoRetry(down, retry, everyMs = AUTO_RETRY_MS) {
  const latest = useRef({ retry });
  latest.current = { retry };
  useEffect(() => {
    if (!down) return undefined;
    const id = setInterval(() => latest.current.retry?.(), everyMs);
    return () => clearInterval(id);
  }, [down, everyMs]);
}
