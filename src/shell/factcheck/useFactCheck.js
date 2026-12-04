// F344 T6: React glue for the fact-check controller. Kept thin on purpose: the logic is in
// factCheckController.js. Uses only useState and useEffect, called unconditionally, so the hook
// order of LiveTvPage stays the same whether the page is open or closed.
import { useEffect, useState } from 'react';
import { isSupported, startCapture } from '../../lib/factcheck/capture.js';
import { INITIAL_VIEW, createFactCheckController } from './factCheckController.js';
import { readOfferMemory, writeOfferMemory } from './factCheckFlag.js';
import { sessionUser } from '../../lib/userStore.js';

// The signed-in account's id as the shell knows it, or null.
const knownUserId = () => { try { return sessionUser()?.id ?? null; } catch { return null; } };

/**
 * open    the page is open (the flag is read on open; a session ends on close)
 * target  what is playing, as one string, or null; a change ends a running session
 * getPosition  () => { positionS, playerState } | null, the player's position (recorded videos only are used)
 * seek    (seconds) => boolean, moves the player ("Re-analyze this block"); read through a holder, like getPosition
 * start   { videoId, channelId, videoKind, startPositionS, seed } for a session started now;
 *         external: true when the video plays in its own YouTube window (F426): capture asks for another tab
 *         getStartPositionS(), when given, is read at confirm time and replaces startPositionS
 * mediaRef  F491: a ref to the page's own <video> while a direct-stream channel plays it, else null; F493: used by the
 *         controller on devices without tab sharing
 * player  F495: { muted, playing, setMuted(next) } of the page's player, read by the hidden microphone check
 * audioTap  F554: () => the stream player's audio fragment tap (useHlsPlayer getAudioTap) while a direct-stream
 *         channel plays, else null; on iPhone and iPad the stream route reads its audio from it
 * Returns { view, actions, offerHint, tabSharing }. F493: tabSharing is whether this browser can share a tab's audio
 * (desktop Chromium), read once; where it is false the page's <video> may be read and asks for CORS.
 */
export function withPosition(start) {
  const { getStartPositionS, ...rest } = start;
  if (typeof getStartPositionS !== 'function') return start;
  const p = getStartPositionS();
  return { ...rest, startPositionS: Number.isInteger(p) && p >= 0 ? p : null };
}

export function useFactCheck({ open, target, start, getPosition, seek, mediaRef = null, player = null, audioTap = null }) {
  const [view, setView] = useState(INITIAL_VIEW);
  // What the flag said last time for this account in this tab (true, false, or null): lets the page draw the right
  // layout before the flag read is over. Never used for access.
  const [offerHint] = useState(() => readOfferMemory(knownUserId()));
  const [tabSharing] = useState(() => { try { return isSupported(); } catch { return false; } });
  // The controller outlives renders; it reads the newest getPosition through this holder.
  const [source] = useState(() => ({ read: null }));
  source.read = getPosition || null;
  const [mover] = useState(() => ({ seek: null }));
  mover.seek = seek || null;
  const [media] = useState(() => ({ ref: null }));
  media.ref = mediaRef || null;
  const [playerHolder] = useState(() => ({ value: null })); // F495: the newest player state, for the microphone check
  playerHolder.value = player || null;
  const [tapHolder] = useState(() => ({ read: null })); // F554: the newest getter of the stream player's fragment tap
  tapHolder.read = typeof audioTap === 'function' ? audioTap : null;
  const [controller] = useState(() => createFactCheckController({
    onChange: (next) => setView(next),
    startCapture,
    getPosition: () => (source.read ? source.read() : null),
    seek: (s) => (mover.seek ? mover.seek(s) : false),
    getMediaElement: () => media.ref?.current ?? null,
    getSegmentTap: () => (tapHolder.read ? tapHolder.read() : null),
    player: () => playerHolder.value,
  }));

  useEffect(() => {
    if (!open) return undefined;
    void controller.load();
    return () => { void controller.close(); };
  }, [open, controller]);

  useEffect(() => { controller.setTarget(target); }, [target, controller]);
  // F491: after every render, because "Reload stream" remounts the <video> under the same ref. The controller acts only
  // when the element really changed, and (F493) only where tab sharing is not supported.
  useEffect(() => { controller.mediaChanged?.(); });
  // Shared results are looked up for the video that is playing, when it is a recorded one.
  useEffect(() => { controller.setVideo({ videoId: start.videoId, videoKind: start.videoKind, external: start.external === true }); }, [start.videoId, start.videoKind, start.external, controller]);

  const actions = {
    choose: () => controller.choose(),
    cancel: () => controller.cancel(),
    // After "Re-analyze this block" the video is moved to the block start again first, and the start position is
    // read only after that (prepareStart is null for an ordinary start, which then goes at once).
    confirm: (minutes, price) => {
      const token = controller.startToken();
      const go = () => { void controller.start(withPosition(start), minutes, price, token); };
      const ready = controller.prepareStart ? controller.prepareStart() : null;
      if (ready) void ready.then(go); else go();
    },
    // F512: the promise is handed back so the page's Back guard knows when the stop is over (nothing else changes).
    stop: () => controller.stop(),
    retry: () => controller.retry(),
    endOrphan: () => { void controller.endOrphan(); },
    dismiss: () => controller.dismiss(),
  };
  // Once the flag read is over its answer is remembered for the next visit in this tab.
  const flagKnown = view.flagKnown === true;
  const offered = view.flag?.available === true;
  useEffect(() => { if (flagKnown) writeOfferMemory(knownUserId(), offered); }, [flagKnown, offered]);
  return { view, actions, offerHint, tabSharing };
}
