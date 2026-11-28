// F425: React glue for an official HLS stream played in a <video> element (Sansad TV from the NIC webcast).
// Same returned shape as useYoutubePlayer, with `mediaRef` where that has `iframeRef`. hls.js is loaded with a
// dynamic import, so it is a separate chunk fetched only when an HLS channel is chosen. It is used wherever it
// runs; the browser's own HLS is the fallback where it does not (iPhone Safari) or when the chunk fails to load.
import { useEffect, useRef, useState } from 'react';
import { positionSample } from './position.js';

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

/**
 * active          attach the stream while true (the <video> must be mounted then); the page includes whether Live TV is
 *                 open, because the shell keeps the page mounted while it is closed and the <video> goes away
 * src             the master playlist address
 * mountKey        change it to attach again (the page passes the key its <video> carries, so a remount and Reload feed
 *                 both attach again). The hook also attaches again whenever the element in mediaRef is a different one.
 * onMutedChange   the video's mute changed (a page button or the native controls)
 * onPlaying       the video started playing (once per attach)
 * onError         the stream failed: called with one of the HLS_* codes
 * Returns { mediaRef, requestMute(muted), seekS(), getPositionS(), getPosition() }.
 * seekS is always false: these streams are live only. getPosition() is { positionS, playerState } (1 playing,
 * 2 paused, as the YouTube player says) or null.
 */
export function useHlsPlayer(active, { src, mountKey, onMutedChange, onError, onPlaying } = {}) {
  const mediaRef = useRef(null);
  const handlers = useRef({ onMutedChange, onError, onPlaying });
  handlers.current = { onMutedChange, onError, onPlaying };
  const attachedEl = useRef(null); // the element the stream is attached to
  const [elementTick, setElementTick] = useState(0);

  useEffect(() => {
    const video = mediaRef.current;
    if (!active || !src || !video) return undefined;
    attachedEl.current = video;
    let dead = false;
    let hls = null;
    let retryTimer = null;
    const fail = (code) => { if (!dead) handlers.current.onError?.(code); };
    const onVolume = () => { if (!dead) handlers.current.onMutedChange?.(Boolean(video.muted)); };
    video.addEventListener('volumechange', onVolume);
    const onPlayingEvent = () => { if (!dead) handlers.current.onPlaying?.(); };
    video.addEventListener('playing', onPlayingEvent);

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
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data?.fatal || dead || !hls) return;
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
      video.removeEventListener('volumechange', onVolume);
      video.removeEventListener('playing', onPlayingEvent);
      video.removeEventListener('error', onNativeError);
      if (hls) { try { hls.destroy(); } catch { /* ignore */ } hls = null; }
      if (native) { try { video.removeAttribute?.('src'); video.load?.(); } catch { /* ignore */ } }
    };
  }, [active, src, mountKey, elementTick]);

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
  return { mediaRef, requestMute, seekS, getPositionS, getPosition };
}
