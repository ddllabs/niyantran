// The controls laid over an official HLS stream's <video> (Sansad TV): Play/Pause, Mute with a volume slider, a LIVE
// button that jumps to the live edge, and Fullscreen. A YouTube channel keeps YouTube's own bar; this is only for the
// <video>. The bar is a child of the video container (the page's fullscreen element), so it is there in fullscreen too.
//
// Pause is the video's own pause(): the <video> stays mounted and the stream stays attached (the page used to unmount
// it). The bar hides after HIDE_MS without the pointer, a touch or focus; it stays while the video is paused, while
// focus is inside it (CSS :focus-within) and while the pointer is over it.
import { useEffect, useRef, useState } from 'react';
import './hlsControls.css';

export const HIDE_MS = 3000; // the bar fades out after this long without the pointer, a touch or a key
export const LIVE_WITHIN_S = 20; // playing this close to the live edge counts as live
// F503: while a fact-check runs on a phone route (the stream or the microphone), a reload ends the session or leaves it
// listening to a muted, paused video, so Reload feed takes two taps there: the first arms it and says why, a second
// within RELOAD_ARM_MS reloads. The page keeps that state (LiveTvPage.jsx); every Reload feed button shows it.
export const RELOAD_ARM_MS = 5000;
export const RELOAD_ARMED_TEXT = 'Reload ends the fact-check. Tap again to reload.';

const swallow = () => {};
const bareDoc = () => (typeof document !== 'undefined' ? document : null);
const fsElement = (doc) => doc?.fullscreenElement || doc?.webkitFullscreenElement || null;

/** How this browser can show the player full screen: 'container' (the page's player box), 'video' (iPhone: only the
 *  <video> itself can), or null (nothing; the button is not shown). */
export function fullscreenKind(container, video) {
  if (container && (container.requestFullscreen || container.webkitRequestFullscreen)) return 'container';
  if (video && typeof video.webkitEnterFullscreen === 'function') return 'video';
  return null;
}

/** Enters or leaves fullscreen by whichever API exists. Never throws: a refusal is ignored. */
export function toggleFullscreen({ container, video, doc = bareDoc() }) {
  try {
    if (fsElement(doc)) {
      const exit = doc.exitFullscreen || doc.webkitExitFullscreen;
      Promise.resolve(exit?.call(doc)).catch(swallow);
      return;
    }
    if (video?.webkitDisplayingFullscreen) { video.webkitExitFullscreen?.(); return; }
    const kind = fullscreenKind(container, video);
    if (kind === 'container') {
      const request = container.requestFullscreen ? container.requestFullscreen() : container.webkitRequestFullscreen();
      Promise.resolve(request).catch(swallow);
    } else if (kind === 'video') {
      video.webkitEnterFullscreen();
    }
  } catch { /* the browser refused: nothing to do */ }
}

const isFullscreen = (doc, container, video) => Boolean(
  (container && fsElement(doc) === container) || video?.webkitDisplayingFullscreen,
);

const TYPING = new Set(['TEXTAREA', 'SELECT']);
// A key aimed at something the user is typing into, or at a control that handles the key itself, is left alone.
function ignoresKey(target, key) {
  if (!target) return false;
  if (TYPING.has(target.tagName) || target.isContentEditable) return true;
  if (target.tagName === 'INPUT' && target.type !== 'range') return true;
  // Space on a focused button or link presses it: acting here as well would press twice.
  return (key === ' ' && (target.tagName === 'BUTTON' || target.tagName === 'A'));
}

const Icon = ({ children }) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">{children}</svg>
);
const PlayIcon = () => <Icon><path d="M8 5v14l11-7z" /></Icon>;
const PauseIcon = () => <Icon><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></Icon>;
const VolumeIcon = ({ muted }) => (muted
  ? <Icon><path d="M16.5 12A4.5 4.5 0 0 0 14 8v2.2l2.5 2.5V12zM19 12a7 7 0 0 1-.8 3.2l1.5 1.5A9 9 0 0 0 21 12a9 9 0 0 0-6-8.5v2.1A7 7 0 0 1 19 12zM4.3 3 3 4.3 7.7 9H3v6h4l5 5v-6.7l4.3 4.3a8 8 0 0 1-2.3 1.2v2.1a10 10 0 0 0 3.7-1.9l2 2 1.3-1.3L4.3 3zM12 4 9.9 6.1 12 8.2z" /></Icon>
  : <Icon><path d="M3 9v6h4l5 5V4L7 9zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z" /></Icon>);
const ReloadIcon = () => <Icon><path d="M17.65 6.35A8 8 0 1 0 19.73 14h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4z" /></Icon>;
const FullscreenIcon = ({ on }) => (on
  ? <Icon><path d="M5 16h3v3h2v-5H5zm3-8H5v2h5V5H8zm6 11h2v-3h3v-2h-5zm2-11V5h-2v5h5V8z" /></Icon>
  : <Icon><path d="M7 14H5v5h5v-2H7zm-2-4h2V7h3V5H5zm12 7h-3v2h5v-5h-2zM14 5v2h3v3h2V5z" /></Icon>);

/**
 * player        what useHlsPlayer returns (mediaRef, goLive, behindLiveS)
 * containerRef  the video container (the box that goes fullscreen)
 * muted         the page's mute state
 * onToggleMute  the page's mute handler (keeps the page's state and the video in step)
 * label         the channel's name, for the control group's name
 * onReload      the page's Reload feed handler; when given, a Reload feed button joins the bar (phones only: CSS hides it
 *               from 769px, where the page's own Reload Feed button under the video stays)
 * reloadArmed   F503: the page armed Reload feed (a session runs): the button says what a second tap does, and the bar
 *               stays shown until it is pressed again or disarms
 */
// `live` false leaves out the LIVE button (a file has no live edge); `pinned` keeps the bar on screen (the marketing hero
// video pins it while muted, so Unmute can be found). Live TV passes neither.
export function HlsControls({ player, containerRef, muted, onToggleMute, label = 'Live TV', onReload, reloadArmed = false, live = true, pinned = false, doc = bareDoc() }) {
  const [paused, setPaused] = useState(true); // true until the video says it plays: it starts on autoplay
  const [shown, setShown] = useState(true); // the bar is visible (it starts visible and fades after HIDE_MS)
  const [volume, setVolume] = useState(1);
  const [atLive, setAtLive] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [fsKind, setFsKind] = useState('container'); // set from what the browser really has, once mounted
  const s = useRef({ timer: 0, bar: null, props: null, shown: true }); // an object: a non-null initial value (see hookHarness useRef)
  s.current.props = { player, containerRef, onToggleMute, doc };

  const hide = () => { clearTimeout(s.current.timer); s.current.shown = false; setShown(false); };
  const wake = () => {
    s.current.shown = true;
    setShown(true);
    clearTimeout(s.current.timer);
    s.current.timer = setTimeout(() => {
      // Resting the pointer on the bar does not hide it from under the user.
      let hovered = false;
      try { hovered = Boolean(s.current.bar?.matches?.(':hover')); } catch { hovered = false; }
      if (hovered) wake(); else hide();
    }, HIDE_MS);
  };

  const togglePlay = () => {
    const video = s.current.props.player?.mediaRef?.current;
    if (!video) return;
    if (video.paused) Promise.resolve(video.play?.()).catch(swallow); else video.pause?.();
  };
  const goFullscreen = () => {
    const { player: p, containerRef: c, doc: d } = s.current.props;
    toggleFullscreen({ container: c?.current, video: p?.mediaRef?.current, doc: d });
  };
  const setLevel = (raw) => {
    const video = player?.mediaRef?.current;
    const v = Math.min(1, Math.max(0, Number(raw)));
    if (!video || !Number.isFinite(v)) return;
    video.volume = v;
    // The slider drives the sound: raising it ends a mute, taking it to nothing is one.
    if (v > 0 && muted) s.current.props.onToggleMute?.();
    else if (v === 0 && !muted) s.current.props.onToggleMute?.();
  };

  useEffect(() => {
    const video = player?.mediaRef?.current;
    const box = containerRef?.current;
    if (!video) return undefined;
    const st = s.current;
    const d = st.props.doc;
    setFsKind(fullscreenKind(box, video));
    const sync = () => {
      setPaused(Boolean(video.paused));
      if (typeof video.volume === 'number') setVolume(video.volume);
      const behind = s.current.props.player?.behindLiveS?.();
      setAtLive(behind === null || behind === undefined || behind <= LIVE_WITHIN_S);
      setFullscreen(isFullscreen(d, box, video));
    };
    sync();
    const videoEvents = ['play', 'playing', 'pause', 'ended', 'volumechange', 'timeupdate', 'seeked', 'webkitbeginfullscreen', 'webkitendfullscreen'];
    for (const n of videoEvents) video.addEventListener(n, sync);
    const docEvents = ['fullscreenchange', 'webkitfullscreenchange'];
    for (const n of docEvents) d?.addEventListener?.(n, sync);

    const onPointer = () => wake();
    // A tap on the picture shows or hides the bar on a touch screen (a mouse only needs to move). A tap on a
    // control or a link (the fact-check strip) is for that control.
    const onTap = (e) => {
      if (e.pointerType !== 'touch') return;
      if (e.target?.closest?.('button, a, input, .ltv-hlsbar')) return;
      if (s.current.shown) hide(); else wake();
    };
    const onKey = (e) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const key = String(e.key || '').toLowerCase();
      if (!['k', ' ', 'm', 'f'].includes(key) || ignoresKey(e.target, key)) return;
      e.preventDefault?.();
      wake();
      if (key === 'm') s.current.props.onToggleMute?.();
      else if (key === 'f') goFullscreen();
      else togglePlay();
    };
    const boxEvents = [['pointermove', onPointer], ['pointerdown', onPointer], ['pointerup', onTap], ['keydown', onKey], ['focusin', onPointer]];
    for (const [n, f] of boxEvents) box?.addEventListener?.(n, f);
    wake();
    return () => {
      clearTimeout(st.timer);
      for (const n of videoEvents) video.removeEventListener(n, sync);
      for (const n of docEvents) d?.removeEventListener?.(n, sync);
      for (const [n, f] of boxEvents) box?.removeEventListener?.(n, f);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const visible = shown || paused || reloadArmed || pinned;
  return (
    <div
      className="ltv-hlsbar"
      role="group"
      aria-label={`${label} video controls`}
      data-visible={visible ? 'true' : 'false'}
      ref={(el) => { s.current.bar = el; }}
    >
      <button type="button" className="ltv-hlsbar-btn" aria-label={paused ? 'Play' : 'Pause'} onClick={togglePlay}>
        {paused ? <PlayIcon /> : <PauseIcon />}
      </button>
      <div className="ltv-hlsbar-vol">
        <button type="button" className="ltv-hlsbar-btn" aria-label={muted ? 'Unmute' : 'Mute'} onClick={() => s.current.props.onToggleMute?.()}>
          <VolumeIcon muted={muted} />
        </button>
        <input
          type="range"
          className="ltv-hlsbar-range"
          min="0"
          max="1"
          step="0.05"
          aria-label="Volume"
          value={muted ? 0 : volume}
          onChange={(e) => setLevel(e.target.value)}
        />
      </div>
      {live ? (
        <button
          type="button"
          className={atLive ? 'ltv-hlsbar-live is-live' : 'ltv-hlsbar-live'}
          aria-label={atLive ? 'Live, at the live edge' : 'Jump to live'}
          onClick={() => { player?.goLive?.(); }}
        >
          <span className="ltv-hlsbar-livedot" aria-hidden="true" />LIVE
        </button>
      ) : null}
      <span className="ltv-hlsbar-spacer" />
      {onReload ? (
        <button
          type="button" className={`ltv-hlsbar-btn ltv-hlsbar-reload${reloadArmed ? ' is-armed' : ''}`} data-armed={reloadArmed ? 'true' : undefined}
          aria-label={reloadArmed ? RELOAD_ARMED_TEXT : 'Reload feed'} title={reloadArmed ? RELOAD_ARMED_TEXT : 'Reload feed'} onClick={() => onReload()}
        >
          <ReloadIcon />{reloadArmed ? <span className="ltv-reload-armed">{RELOAD_ARMED_TEXT}</span> : null}
        </button>
      ) : null}
      {fsKind ? (
        <button type="button" className="ltv-hlsbar-btn" aria-label="Fullscreen" aria-pressed={fullscreen} onClick={goFullscreen}>
          <FullscreenIcon on={fullscreen} />
        </button>
      ) : null}
    </div>
  );
}
