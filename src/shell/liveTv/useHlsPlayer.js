// F425: React glue for an official HLS stream played in a <video> element (Sansad TV from the NIC webcast).
// Same returned shape as useYoutubePlayer, with `mediaRef` where that has `iframeRef`. hls.js is loaded with a
// dynamic import, so it is a separate chunk fetched only when an HLS channel is chosen. It is used wherever it
// runs; the browser's own HLS is the fallback where it does not (iPhone Safari) or when the chunk fails to load.
import { useEffect, useRef } from 'react';
import { positionSample } from './position.js';

// What onError is told. Any of them means "this stream is not playing": the page shows the offline card.
export const HLS_FATAL = 'hls-fatal'; // the stream or the player failed while playing
export const HLS_UNSUPPORTED = 'hls-unsupported'; // this browser can play neither native HLS nor hls.js
export const HLS_LOAD_FAILED = 'hls-load-failed'; // the hls.js chunk did not load

const NATIVE_HLS = 'application/vnd.apple.mpegurl';
const swallow = () => {};

/**
 * active          attach the stream while true (the <video> must be mounted then)
 * src             the master playlist address
 * mountKey        change it to attach again (Reload feed)
 * onMutedChange   the video's mute changed (a page button or the native controls)
 * onError         the stream failed: called with one of the HLS_* codes
 * Returns { mediaRef, requestMute(muted), seekS(), getPositionS(), getPosition() }.
 * seekS is always false: these streams are live only. getPosition() is { positionS, playerState } (1 playing,
 * 2 paused, as the YouTube player says) or null.
 */
export function useHlsPlayer(active, { src, mountKey, onMutedChange, onError } = {}) {
  const mediaRef = useRef(null);
  const handlers = useRef({ onMutedChange, onError });
  handlers.current = { onMutedChange, onError };

  useEffect(() => {
    const video = mediaRef.current;
    if (!active || !src || !video) return undefined;
    let dead = false;
    let hls = null;
    const fail = (code) => { if (!dead) handlers.current.onError?.(code); };
    const onVolume = () => { if (!dead) handlers.current.onMutedChange?.(Boolean(video.muted)); };
    video.addEventListener('volumechange', onVolume);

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
      Promise.resolve(video.play?.()).catch(swallow);
    };
    import('hls.js').then((mod) => {
      if (dead) return;
      const Hls = mod.default ?? mod.Hls;
      if (!Hls || !Hls.isSupported()) { if (nativeOk) playNative(); else fail(HLS_UNSUPPORTED); return; }
      hls = new Hls({ lowLatencyMode: false });
      hls.on(Hls.Events.ERROR, (_event, data) => { if (data?.fatal) fail(HLS_FATAL); });
      hls.loadSource(src);
      hls.attachMedia(video);
      Promise.resolve(video.play?.()).catch(swallow);
    }).catch(() => { if (dead) return; if (nativeOk) playNative(); else fail(HLS_LOAD_FAILED); });

    return () => {
      dead = true;
      video.removeEventListener('volumechange', onVolume);
      video.removeEventListener('error', onNativeError);
      if (hls) { try { hls.destroy(); } catch { /* ignore */ } hls = null; }
      if (native) { try { video.removeAttribute?.('src'); video.load?.(); } catch { /* ignore */ } }
    };
  }, [active, src, mountKey]);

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
