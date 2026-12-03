import { useEffect, useMemo, useRef, useState } from 'react';
import { HlsControls } from '../shell/liveTv/HlsControls.jsx';
import heroVideo from './media/hero-video.mp4';
import heroPoster from './media/hero-video-poster.webp';
import './heroVideo.css';

/**
 * The marketing hero video (2026-12-03, replacing the globe on the sign-up and sign-in pages; home and pricing keep it): the client's
 * vertical Live TV fact-check promo, 720 by 1280, 51 s, 3.6 MB. It autoplays muted and loops, inline on iPhone, with
 * the Live TV control bar (play, unmute, fullscreen; no LIVE), pinned while muted so Unmute can be found.
 *
 * The file is attached only when the video scrolls into view, so a page that never shows it (the sign-up page keeps
 * one copy for wide screens and one for phones; CSS shows one) downloads nothing; it pauses when it leaves the view.
 * A visitor who asks for reduced motion, or whose browser saves data, gets the still frame and Play instead.
 */
export default function HeroVideo({ className = '', label = 'NTER Live TV fact-check overview' }) {
  const box = useRef(null);
  const media = useRef(null);
  const [muted, setMuted] = useState(true);
  const [inView, setInView] = useState(false);
  const player = useMemo(() => ({ mediaRef: media }), []);

  // React does not reliably reflect `muted` onto the element, and a browser only autoplays a muted video, so the
  // element's own property is set directly, before any play().
  useEffect(() => {
    const video = media.current;
    if (!video) return;
    video.muted = muted;
    video.defaultMuted = true;
    if (!muted && video.paused) Promise.resolve(video.play?.()).catch(() => {});
  }, [muted]);

  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setInView(true); return undefined; }
    const io = new IntersectionObserver((entries) => {
      const visible = entries.some((e) => e.isIntersecting && e.intersectionRatio > 0);
      setInView((was) => was || visible);
      const video = media.current;
      if (!video) return;
      if (visible) {
        if (!autoplayAllowed()) return;
        Promise.resolve(video.play?.()).catch(() => {});
      } else if (!video.paused) video.pause?.();
    }, { threshold: [0, 0.25] });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={box} className={`mkt-hero-video ${className}`.trim()}>
      <video
        ref={media}
        className="mkt-hero-video-el"
        src={inView ? heroVideo : undefined}
        poster={heroPoster}
        muted
        loop
        playsInline
        preload="none"
        aria-label={label}
      />
      <HlsControls player={player} containerRef={box} muted={muted} onToggleMute={() => setMuted((m) => !m)} label={label} live={false} pinned={muted} />
    </div>
  );
}

/** Autoplay unless the visitor asked for reduced motion or the browser saves data. */
function autoplayAllowed() {
  try {
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return false;
    if (typeof navigator !== 'undefined' && navigator.connection?.saveData) return false;
  } catch {
    return true;
  }
  return true;
}
