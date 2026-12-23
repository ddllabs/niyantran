import { useEffect, useState, useMemo, useRef } from 'react';
import {
  fetchLiveTvSchedule,
  fetchLiveTvVideos,
  fetchLiveTvArchive,
} from '../lib/liveTvClient.js';
import { FactCheckPanel } from './factcheck/FactCheckPanel.jsx';
import { LatestClaimStrip } from './factcheck/LatestClaimStrip.jsx';
import { SILENT_NOTICE_MS } from './factcheck/panelStatus.js';
import { latestVerdictClaim } from './factcheck/claimFilter.js';
import { leaveFullscreenThen } from './factcheck/leaveFullscreen.js';
import { ChannelCard } from './liveTv/ChannelCard.jsx';
import { ChannelBar } from './liveTv/ChannelBar.jsx';
import { ChannelBarSkeleton } from './liveTv/ChannelBarSkeleton.jsx';
import { useFollowing } from './liveTv/useFollowing.js';
import { useChannelCatalogue } from './liveTv/useChannelCatalogue.js';
import { renderLinkForm } from './liveTv/LinkForm.jsx';
import { renderLowerTabs } from './liveTv/LowerTabs.jsx';
import { renderNowPlaying } from './liveTv/NowPlaying.jsx';
import {
  renderYoutubeOnlyCard, renderHlsDownCard, renderConnectingCard, renderRefusedCard, renderUnknownCard,
  renderNotLiveCard, renderStreamOfflineCard, renderLinkBlockedCard, renderPausedCard,
} from './liveTv/PlayerCards.jsx';
import { SESSION_ACTIVE, SESSION_OPEN } from './liveTv/sessionStatus.js';
import { canSeekVideo, embedVideoId, playingTarget } from './factcheck/factCheckText.js';
import { useFactCheck } from './factcheck/useFactCheck.js';
import { useYoutubePlayer } from './liveTv/useYoutubePlayer.js';
import { useHlsPlayer, useHlsAutoRetry } from './liveTv/useHlsPlayer.js';
import { HlsControls, RELOAD_ARM_MS, RELOAD_ARMED_TEXT, fullscreenKind, toggleFullscreen as toggleElementFullscreen } from './liveTv/HlsControls.jsx';
import { buildEmbedSrc, embedFrameKey } from './liveTv/embed.js';
import { StopFactCheckDialog, useStopFactCheckGuard } from './liveTv/StopFactCheckGuard.jsx';
import { phoneNow, PHONE_QUERY } from './backStack.js';
import { remainingSecondsOf } from './liveTv/position.js';
import { channelFromHash, readLast, startList, writeLast } from './liveTv/lastChannel.js';
import { useLandscapePage } from './liveTv/landscapePage.js';
import { parseYoutubeLink, youtubeEmbedUrl, youtubeWatchUrl, pastedVideoKind, isBlockingPlayerError } from './liveTv/youtubeLink.js';
import './liveTv.css';

const REAL_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const STREAM_ID = /^[A-Za-z0-9_-]{1,32}$/; // the fact-check server's rule for a video id (an HLS channel's streamId)
const LINK_CHANNEL_ID = 'youtube-link'; // what the fact-check server stores for a pasted video (any short text is accepted)

// F426: where a YouTube-only channel's live video opens, so it can be chosen in the capture prompt.
const YOUTUBE_WINDOW_FEATURES = 'popup,width=960,height=600,left=0,top=0';
// How long a read of the channel list is believed about who is live (the server keeps its own answer that long).
const LIST_MAX_AGE_MS = 10 * 60 * 1000;
// How long a channel with a curated video that is not marked live waits for its lookup before playing that video.
const LIVE_WAIT_MS = 2500;
// The list's "live" is about the channel's own video; a liveVideoId is a different video, found later.
const listLiveOf = (c) => c.status === 'live' && !c.liveVideoId;
// This page can play a live video for the channel: its written video is a real one that is not live, a remembered
// one (confirmed live by the list, so replaceable), or it has none.
const switchableOf = (c, trusted) => !trusted && (!c.embedUrl || Boolean(c.hinted) || Boolean(embedVideoId(c.embedUrl)));
// A tile says LIVE for a channel other than the one watched only while the list is young, and only if this page
// would play a live video when the channel is opened.
const willPlayLive = (c, listFresh) => listFresh && (listLiveOf(c) || (REAL_VIDEO_ID.test(c.liveVideoId || '') && switchableOf(c, false)));

// F512: the session states in which Back asks before leaving (see useStopFactCheckGuard below).
const GUARDED_STATUS = new Set(['sharing', 'starting', 'running']);

// 2026-12-03 round 2 (8): the page's storage, or null where reading it throws (blocked site data).
function pageStorage() {
  try { return typeof window !== 'undefined' ? window.localStorage ?? null : null; } catch { return null; }
}
// The channel the page first opens on: one named in the address (#/livetv?channel=<id>) wins; on a phone, else the one
// watched last in this browser; else DD News. `list` is the list remembered with it ('' for none). A channel that is not
// in the catalogue when it arrives gives way to DD News, else the first (useChannelCatalogue).
function startChannel() {
  const fromUrl = channelFromHash(typeof window !== 'undefined' ? window.location?.hash : '');
  const last = phoneNow(PHONE_QUERY) ? readLast(pageStorage()) : null;
  if (fromUrl) return { channelId: fromUrl, list: last?.list || '', restored: true };
  if (last) return { channelId: last.channelId, list: last.list, restored: true };
  return { channelId: 'dd-news', list: '', restored: false };
}

// F500 T2: the width at which the page is a phone (liveTv.css uses the same query). Two choices are made in script
// from it: where the paste field lives, and which lower tab opens first. Everything else is CSS.
function usePhone() {
  const read = () => {
    try { return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches === true; } catch { return false; }
  };
  const [phone, setPhone] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    let query = null;
    try { query = window.matchMedia(PHONE_QUERY); } catch { return undefined; }
    const sync = () => setPhone(query.matches === true);
    sync();
    query.addEventListener?.('change', sync);
    return () => query.removeEventListener?.('change', sync);
  }, []);
  return phone;
}

// F359: a shell page at #/livetv. `open` says whether it is the page being shown; it stays mounted after the
// first visit and draws nothing while closed. `onClose` is kept for the shell; the page has no Back button of its own (the shell's navigation leaves it).
export default function LiveTvPage({ open, onClose, onNavigateDesk }) {
  const start = useRef(null);
  if (!start.current) start.current = startChannel();
  const [activeChannelId, setActiveChannelId] = useState(() => start.current.channelId);
  const [barList, setBarList] = useState(''); // the list the channel bar's strip shows (it says), remembered with the channel
  const [playbackMode, setPlaybackMode] = useState('live'); // 'live' | 'archive'
  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(true);
  const nextEmbedMuted = useRef(true); // the mute a NEW embed mounts with; a mute toggle never rebuilds a mounted one
  const [streamError, setStreamError] = useState(false);
  const [hlsPlayedKey, setHlsPlayedKey] = useState(null); // the <video> key that has started playing (the OFFLINE hint goes quiet)
  const [reloadKey, setReloadKey] = useState(0);
  // F377: the live video YouTube data reported for a channel whose written video is not live. `lookupLive` is
  // what the per-channel lookup said; `liveSwitch` is the video live mode plays instead of the written one. The
  // switch follows the newest candidate (the lookup, else the channel list) except under a running session on
  // the same video, and is reset when the page is opened again. Both name their channel.
  // `lookupInfo` is what the per-channel lookup said for its channel: { channelId, videoId ('' = no live video),
  // authoritative (the answer came from YouTube data, so "none" is true), reason }. null while it is out.
  const [lookupInfo, setLookupInfo] = useState(null);
  const [liveSwitch, setLiveSwitch] = useState(null); // { channelId, videoId }
  const [, setClock] = useState(0); // bumped when the list turns old, so the page draws without a stale LIVE
  const [videosOwner, setVideosOwner] = useState(''); // the channel `videos` belongs to
  const [barModal, setBarModal] = useState(false); // the phone sheet is open: the page behind it is inert
  const [refusedIds, setRefusedIds] = useState(() => new Map()); // live videos the player refused to show here: id -> { code, channelId }
  const [onYoutubeIds, setOnYoutubeIds] = useState(() => new Set()); // channels whose player refused here: marked "On YouTube" in the list for the life of the page
  const channelsRef = useRef([]); // the list as last read, for the load effect (which must not depend on it)
  const refusedFrozen = useRef(new Map()); // the refusals as they were when no session held the video
  const channelIdRef = useRef('');
  const playingIdRef = useRef(null); // the video id on screen, and the mode, for the player's error callback
  const modeRef = useRef('live');
  const contradictedRef = useRef(false); // whether YouTube data contradicted the list when no session held the video
  const sessionHeld = useRef(false); // a session is running on the video now playing: nothing may change it
  const sessionTargetRef = useRef(''); // the target the open session or start screen belongs to
  const sessionStatusRef = useRef('idle');
  const reopenChoose = useRef(false); // a switch closed the start screen the user opened: open it again
  const kindLatch = useRef(null); // { linkId, kind } of a pasted video, fixed when its session is confirmed
  // B4: a pasted YouTube link plays as its own mode ('link'). `pasted` is { videoId }; the field keeps what the
  // user typed (also after an error); `playerInfo` and `playerError` come from the player bridge.
  const [pasted, setPasted] = useState(null);
  // F426: { channelId, videoId } once the channel's YouTube window was opened from its card; { channelId, blocked } when the browser refused it.
  const [youtubeWindow, setYoutubeWindow] = useState(null);
  const popupRef = useRef(null); // the YouTube window opened from the card, to see when it is closed
  const [pasteText, setPasteText] = useState('');
  const [pasteError, setPasteError] = useState(false); // false | 'invalid' | 'channel'
  const [pasteOpen, setPasteOpen] = useState(false); // phones: the field opens from a button
  const phone = usePhone();
  const land = useLandscapePage(); // round 2 (3): a phone held sideways shows the video alone until the viewer asks for the page
  const focusPasteRef = useRef(false); // the bar's Paste a link button opened the field: focus goes into it
  const [stageEl, setStageEl] = useState(null); // the player stage (callback ref), for --ltv-stage-h
  // Fix round A: whether the player box can go fullscreen (HlsControls' own test, with no <video>: a YouTube iframe
  // has no element-level fallback). Where it cannot (iPhone Safari), the YouTube row draws no Fullscreen button;
  // YouTube's own fullscreen button still works there. Assumed until the box is mounted, as the stream bar does.
  const [ytFullscreen, setYtFullscreen] = useState(true);
  const [tabChosen, setTabChosen] = useState(false); // the user picked a lower tab: the phone default no longer applies
  const [playerInfo, setPlayerInfo] = useState(null);
  const [playerError, setPlayerError] = useState(null); // the player's error code, or null

  const [lookupNonce, setLookupNonce] = useState(0); // Reload on the not-live card asks the lookup again
  const [connectingLong, setConnectingLong] = useState(false);
  const [liveWaitOver, setLiveWaitOver] = useState(''); // the channel whose short wait for a live video is over
  const [selectedCategory, setSelectedCategory] = useState('ALL');

  // Tabs: 'schedule' | 'videos' | 'archive' | 'sessions'
  // F7: videos first; the schedule and archive are empty until a real source exists.
  const [activeTab, setActiveTab] = useState('videos');
  const [schedule, setSchedule] = useState([]);
  const [scheduleLoading, setScheduleLoading] = useState(true);
  const [scheduleError, setScheduleError] = useState(null);

  const [videos, setVideos] = useState([]);
  const [videosLoading, setVideosLoading] = useState(true);
  const [videosError, setVideosError] = useState(null);
  const [activeVideo, setActiveVideo] = useState(null);

  const [archive, setArchive] = useState([]);
  const [archiveLoading, setArchiveLoading] = useState(true);
  const [archiveError, setArchiveError] = useState(null);

  const [selectedBroadcastId, setSelectedBroadcastId] = useState(null);

  const playerContainerRef = useRef(null);
  const titleRef = useRef(null);

  // On opening, focus moves to the channel name beside the player (the fact-check panel does the same for its
  // title); a re-render does not take it again, only a new visit does.
  useEffect(() => {
    if (open) titleRef.current?.focus({ preventScroll: true });
  }, [open]);

  // F500 T2: the stage's height (video plus, for a YouTube player, its slim row) is written on the page as
  // --ltv-stage-h, for the rules that must start below it. A ResizeObserver keeps it current (written once where
  // there is none). Only the phone rules read it, so it is measured on phones only (fix round A): from 769px nothing
  // is observed and the value is removed.
  useEffect(() => {
    const pageEl = stageEl?.closest?.('.ltv-page');
    if (!phone || !stageEl || !pageEl?.style) return undefined;
    const write = () => pageEl.style.setProperty('--ltv-stage-h', `${Math.ceil(stageEl.getBoundingClientRect().height)}px`);
    write();
    let observer = null;
    if (typeof ResizeObserver === 'function') { observer = new ResizeObserver(write); observer.observe(stageEl); }
    return () => { observer?.disconnect(); pageEl.style.removeProperty('--ltv-stage-h'); };
  }, [stageEl, phone]);
  useEffect(() => {
    if (open) setYtFullscreen(fullscreenKind(playerContainerRef.current, null) === 'container');
  }, [open]);
  // The bar's Paste a link button opened the field: focus moves into it (it is shown by the same render).
  useEffect(() => {
    if (!pasteOpen || !focusPasteRef.current) return;
    focusPasteRef.current = false;
    if (typeof document !== 'undefined') document.getElementById('ltv-paste-input')?.focus?.();
  }, [pasteOpen]);

  // Load channels catalogue
  const { channels, channelsLoading, lists, listReadAt, categories, setChannelsNonce } = useChannelCatalogue(open, setActiveChannelId);
  channelsRef.current = channels;

  // What the list and a lookup say about who is live is believed for ten minutes; the page draws again when that
  // is over (the video keeps playing; only the word LIVE goes). Nothing is asked of the server by this.
  const lookupAt = lookupInfo && lookupInfo.authoritative && lookupInfo.videoId ? lookupInfo.at : 0;
  useEffect(() => {
    const now = Date.now();
    const waits = [listReadAt, lookupAt].filter(Boolean).map((t) => t + LIST_MAX_AGE_MS - now).filter((w) => w > 0);
    if (!waits.length) return undefined;
    const timer = setTimeout(() => setClock((n) => n + 1), Math.min(...waits) + 50);
    return () => clearTimeout(timer);
  }, [listReadAt, lookupAt]);

  // Load schedule and archive when active channel changes
  useEffect(() => {
    if (!open || !activeChannelId) return;
    let cancelled = false;
    // Opened again, or another channel: forget what was found before, unless a session runs on this video.
    if (!sessionHeld.current) { setLookupInfo(null); setLiveSwitch(null); }
    setStreamError(false);
    // F425: an official HLS channel has no YouTube video to look for: no lookup is made.
    if (channelsRef.current.find((c) => c.id === activeChannelId)?.source === 'hls') {
      setVideosLoading(false);
      setVideosError(null);
      setVideos([]);
      setVideosOwner(activeChannelId);
    } else {
      setVideosLoading(true);
      setVideosError(null);
      fetchLiveTvVideos(activeChannelId)
        .then((data) => {
          if (cancelled) return;
          setVideosLoading(false);
          // An answer from YouTube data is the truth about this channel, "no live video" included; any other
          // answer (a fallback, a failure) says only that the check could not be made.
          const fromYouTube = data.ok === true && data.dataOrigin === 'youtube-api';
          const liveId = data.liveVideo?.videoId;
          setLookupInfo({ channelId: activeChannelId, videoId: fromYouTube && typeof liveId === 'string' && REAL_VIDEO_ID.test(liveId) ? liveId : '', authoritative: fromYouTube, at: Date.now(), embeddable: data.liveVideo?.embeddable !== false });
          setVideosOwner(activeChannelId);
          if (data.ok && Array.isArray(data.recentVideos)) {
            setVideos(data.recentVideos);
          } else {
            setVideos([]);
            if (data.error) setVideosError(data.error);
          }
        })
        .catch((err) => {
          if (cancelled) return;
          setVideosLoading(false);
          setVideosError(err.message || 'Failed to load videos');
          setLookupInfo({ channelId: activeChannelId, videoId: '', authoritative: false, at: Date.now() });
          setVideosOwner(activeChannelId);
          setVideos([]);
        });

    }

    return () => {
      cancelled = true;
    };
  }, [open, activeChannelId, lookupNonce]);

  // F443: the list says whether a schedule / an archive is published for the channel; a channel without one is not
  // asked (both are empty in production). Its own effect, so the answer of the channel list, which may come after
  // the first channel is chosen, starts the request when it says there is something to read.
  const activeListed = channels.find((c) => c.id === activeChannelId);
  const wantSchedule = activeListed?.hasSchedule === true;
  const wantArchive = activeListed?.hasArchive === true;
  useEffect(() => {
    if (!open || !activeChannelId) return undefined;
    let cancelled = false;
    setScheduleLoading(wantSchedule);
    setScheduleError(null);
    setArchiveLoading(wantArchive);
    setArchiveError(null);
    if (!wantSchedule) setSchedule([]);
    if (!wantArchive) setArchive([]);

    (wantSchedule ? fetchLiveTvSchedule(activeChannelId) : Promise.resolve(null))
      .then((data) => {
        if (cancelled || !data) return;
        setScheduleLoading(false);
        if (data.ok && Array.isArray(data.items)) {
          setSchedule(data.items);
        } else {
          setSchedule([]);
          if (data.error) setScheduleError(data.error);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setScheduleLoading(false);
        setScheduleError(err.message || 'Failed to load schedule');
      });

    (wantArchive ? fetchLiveTvArchive(activeChannelId) : Promise.resolve(null))
      .then((data) => {
        if (cancelled || !data) return;
        setArchiveLoading(false);
        if (data.ok && Array.isArray(data.items)) {
          const items = data.items;
          setArchive(items);
          if (items.length) {
            setSelectedBroadcastId((cur) => (items.some((it) => it.id === cur) ? cur : items[0].id));
          }
        } else {
          setArchive([]);
          if (data.error) setArchiveError(data.error);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setArchiveLoading(false);
        setArchiveError(err.message || 'Failed to load archive');
      });

    return () => {
      cancelled = true;
    };
  }, [open, activeChannelId, wantSchedule, wantArchive]);

  function handlePlayVideo(video) {
    setActiveVideo(video);
    setSelectedBroadcastId(video.id || video.videoId);
    setPlaybackMode('video');
    setStreamError(false);
    setReloadKey((k) => k + 1);
  }

  const activeChannel = useMemo(() => {
    return channels.find((c) => c.id === activeChannelId) || channels[0] || null;
  }, [channels, activeChannelId]);

  // F425: an official HLS stream plays in a <video> (live mode only; a pasted link or a recording plays as before).
  // A channel the server says plays only on YouTube mounts no player: the area shows a card with the way out.
  const hlsMode = playbackMode === 'live' && activeChannel?.source === 'hls';
  const hlsSrc = hlsMode && typeof activeChannel.hlsUrl === 'string' ? activeChannel.hlsUrl : '';
  const hlsNoSrc = hlsMode && !hlsSrc; // nothing to attach
  // The server's playlist check said offline. Only a hint: the player still tries, and only a player failure shows the card.
  const hlsHintOffline = hlsMode && activeChannel.status === 'offline';
  const ytOnly = playbackMode === 'live' && !hlsMode && activeChannel?.playsOnYouTubeOnly === true;

  // What the list says about who is live is a hint: believed while it is young and while this channel's own lookup
  // is out. A lookup answered from YouTube data is the truth for its channel, "none" included, and drops a "live"
  // the list gave. Under a running session the belief is frozen: the video is never changed under it.
  const lookupHere = lookupInfo && activeChannel && lookupInfo.channelId === activeChannel.id ? lookupInfo : null;
  const lookupAuth = lookupHere && lookupHere.authoritative ? lookupHere : null;
  const listFresh = listReadAt > 0 && Date.now() - listReadAt < LIST_MAX_AGE_MS;
  const lookupFresh = Boolean(lookupAuth) && Date.now() - lookupAuth.at < LIST_MAX_AGE_MS;
  // YouTube data about this channel, once it has answered, wins at once: a "live" the list gave is dropped if the
  // lookup names no live video or another one. Under a running session the finding is frozen (the video under it
  // is never changed).
  const computedContradicted = Boolean(activeChannel) && Boolean(lookupAuth) && lookupAuth.videoId !== activeChannel.defaultVideoId;
  const contradicted = sessionHeld.current ? contradictedRef.current : computedContradicted;
  if (!sessionHeld.current) contradictedRef.current = computedContradicted;
  // A live video the player refused (error 100, 101 or 150 once it was tried), or that YouTube data says may not be
  // embedded, is not played here; a player refusal is remembered for the life of the page. Under a running session
  // the refusals are frozen as they were: nothing changes the video under a session (the page says it stopped).
  const entryLiveId = activeChannel ? activeChannel.liveVideoId || (activeChannel.status === 'live' ? activeChannel.defaultVideoId || '' : '') : '';
  const computedRefused = new Map(refusedIds);
  if (lookupAuth?.embeddable === false && lookupAuth.videoId && !computedRefused.has(lookupAuth.videoId)) computedRefused.set(lookupAuth.videoId, { code: 150 });
  if (activeChannel?.embeddable === false && entryLiveId && !computedRefused.has(entryLiveId)) computedRefused.set(entryLiveId, { code: 150 });
  const refusedMap = sessionHeld.current ? refusedFrozen.current : computedRefused;
  if (!sessionHeld.current) refusedFrozen.current = computedRefused;
  const isRefused = (id) => Boolean(id) && refusedMap.has(id);
  // The channel's own video is live as far as is known: the list said so and nothing has contradicted it.
  const keepCurated = Boolean(activeChannel) && listLiveOf(activeChannel) && !contradicted && !isRefused(activeChannel.defaultVideoId);
  // The word LIVE needs an answer that is still young: the lookup's if it has answered, else the list's.
  const labelFresh = lookupAuth ? lookupFresh : listFresh;
  const liveSwitchedId = liveSwitch && liveSwitch.channelId === activeChannelId ? liveSwitch.videoId : '';
  // The video wanted: the lookup's, once it has answered from YouTube data (none included); the list's only while
  // the lookup is out and the list is young.
  const liveCandidate = lookupAuth ? lookupAuth.videoId : listFresh ? activeChannel?.liveVideoId || '' : '';
  const liveWanted = activeChannel && switchableOf(activeChannel, keepCurated) && REAL_VIDEO_ID.test(liveCandidate) && !isRefused(liveCandidate) ? liveCandidate : '';
  const shownChannels = useMemo(
    () => channels.map((c) => {
      const live = c.id === activeChannelId && playbackMode === 'live' ? (Boolean(liveSwitchedId) || keepCurated) && labelFresh : willPlayLive(c, listFresh);
      const shown = live === (c.status === 'live') ? c : { ...c, status: live ? 'live' : c.status === 'live' ? 'recent' : c.status };
      return onYoutubeIds.has(c.id) ? { ...shown, onYoutube: true } : shown;
    }),
    [channels, liveSwitchedId, activeChannelId, playbackMode, listFresh, keepCurated, labelFresh, onYoutubeIds],
  );
  const filteredChannels = useMemo(() => {
    if (!selectedCategory || selectedCategory === 'ALL') return shownChannels;
    return shownChannels.filter((c) => c.category === selectedCategory);
  }, [shownChannels, selectedCategory]);

  // The video live mode plays: the switched-to live video when there is one, else the channel's written one. A
  // remembered live video the list confirmed (not a curated recording) is not played once YouTube data contradicts it
  // (age alone never stops it).
  const writtenEmbedUrl = activeChannel && !(activeChannel.hinted && contradicted) && !isRefused(embedVideoId(activeChannel.embedUrl)) ? activeChannel.embedUrl || '' : '';
  // Waiting for live: a channel not already marked live, whose lookup is still out, shows "Connecting" for a short
  // while instead of mounting its curated video and then replacing it, so the common case loads one iframe. When the
  // lookup answers live in time the live video is mounted once (a live video already wanted but not yet switched to
  // is waited for too: the effect below switches to it at once); when it does not, the curated one is mounted, and
  // a live video found later takes over, as before. Never under a running session, which keeps its video.
  const waitingForLive = playbackMode === 'live' && !hlsMode && !ytOnly && !liveSwitchedId && !sessionHeld.current
    && Boolean(writtenEmbedUrl) && Boolean(activeChannel) && switchableOf(activeChannel, keepCurated)
    && liveWaitOver !== activeChannelId && (Boolean(liveWanted) || !lookupHere);
  const liveEmbedUrl = hlsMode || ytOnly || waitingForLive ? '' : liveSwitchedId
    ? `https://www.youtube-nocookie.com/embed/${liveSwitchedId}?autoplay=1&mute=1&playsinline=1`
    : writtenEmbedUrl;

  const selectedArchiveItem = useMemo(() => {
    return archive.find((a) => a.id === selectedBroadcastId) || archive[0] || null;
  }, [archive, selectedBroadcastId]);

  // My sessions names a pasted video's sessions (their channel id is the fixed LINK_CHANNEL_ID).
  const pastChannels = useMemo(() => [...channels, { id: LINK_CHANNEL_ID, name: 'YouTube link' }], [channels]);

  function handleOpenDesk(deskId, feature) {
    if (typeof onNavigateDesk === 'function') {
      onNavigateDesk(deskId, feature);
    }
  }

  function handlePlayArchive(item) {
    setSelectedBroadcastId(item.id);
    setPlaybackMode('archive');
    setStreamError(false);
    setReloadKey((k) => k + 1);
  }

  // B4: Back to channels, and picking a channel tile, both leave the pasted video. The field keeps its text.
  function leaveLink() {
    setYoutubeWindow(null);
    setPasted(null);
    setPlayerInfo(null);
    setPlayerError(null);
  }

  function handleBackToChannels() {
    leaveLink();
    setPlaybackMode('live');
    setStreamError(false);
    setReloadKey((k) => k + 1);
  }

  function handleLoadLink(e) {
    e?.preventDefault?.();
    const parsed = parseYoutubeLink(pasteText);
    if (!parsed.ok) { setPasteError(parsed.reason === 'channel' ? 'channel' : 'invalid'); return; }
    setPasteError(false);
    setPasteOpen(false);
    // On phones the field closes now; focus goes to the channel name so it is not dropped to the page body.
    titleRef.current?.focus({ preventScroll: true });
    if (playbackMode === 'link' && pasted?.videoId === parsed.videoId) {
      // already playing: nothing changes unless it failed, then it is tried again
      if (playerError !== null) { setPlayerError(null); setStreamError(false); setReloadKey((k) => k + 1); }
      return;
    }
    setPasted({ videoId: parsed.videoId });
    setPlayerInfo(null);
    setPlayerError(null);
    setActiveVideo(null);
    setPlaybackMode('link');
    setIsPlaying(true);
    setStreamError(false);
    setReloadKey((k) => k + 1);
  }

  function handleReturnToLive() {
    setYoutubeWindow(null);
    setPlaybackMode('live');
    setActiveVideo(null);
    setStreamError(false);
    setReloadKey((k) => k + 1);
  }

  // The YouTube channels' Fullscreen button. An HLS channel's bar calls the same helper, which falls back to the
  // webkit-prefixed calls and never throws where there is no fullscreen API (iPhone Safari).
  function toggleFullscreen() {
    if (!playerContainerRef.current) return;
    toggleElementFullscreen({ container: playerContainerRef.current, video: null, doc: document });
  }

  // External watch URL for truthful fallback
  const externalWatchUrl = useMemo(() => {
    if (playbackMode === 'link' && pasted) return youtubeWatchUrl(pasted.videoId);
    if (playbackMode === 'video' && activeVideo) {
      const vid = activeVideo.videoId || activeVideo.id;
      return vid ? `https://www.youtube.com/watch?v=${vid}` : activeChannel?.channelUrl || 'https://www.youtube.com';
    }
    if (playbackMode === 'archive' && selectedArchiveItem) {
      return youtubeWatchUrl(embedVideoId(selectedArchiveItem.videoUrl) || '') || activeChannel?.channelUrl || 'https://www.youtube.com';
    }
    if (liveSwitchedId) return `https://www.youtube.com/watch?v=${liveSwitchedId}`;
    if (writtenEmbedUrl && activeChannel?.defaultVideoId) {
      return `https://www.youtube.com/watch?v=${activeChannel.defaultVideoId}`;
    }
    return activeChannel?.channelUrl || 'https://www.youtube.com';
  }, [playbackMode, pasted, activeVideo, selectedArchiveItem, activeChannel, liveSwitchedId, writtenEmbedUrl]);

  // Determine current player source
  const linkId = playbackMode === 'link' && pasted ? pasted.videoId : '';
  const currentEmbedUrl =
    linkId
      ? youtubeEmbedUrl(linkId)
      : playbackMode === 'video' && activeVideo
      ? activeVideo.embedUrl || ('https://www.youtube-nocookie.com/embed/' + (activeVideo.id || activeVideo.videoId) + '?autoplay=1&mute=1&playsinline=1')
      : playbackMode === 'archive' && selectedArchiveItem
      ? selectedArchiveItem.videoUrl
      : liveEmbedUrl;

  // Rebuilt only when a new iframe will mount (address, Reload Feed, Pause/Play, open), so it carries
  // the current mute then; a mute toggle alone leaves the mounted iframe's address alone.
  const embedSrc = useMemo(
    () => buildEmbedSrc({
      url: currentEmbedUrl,
      muted: nextEmbedMuted.current,
      // `?.`: a window without a location (a test stub another test file left behind) must not break the page.
      origin: typeof window !== 'undefined' ? window.location?.origin ?? '' : '',
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentEmbedUrl, reloadKey, isPlaying, open],
  );

  // The key of the player on screen. Player information is stored with the key it arrived under and used only
  // while that is still the key, so a duration from the previous video is never taken for this one.
  const frameKey = embedFrameKey({ channelId: activeChannelId, broadcastId: selectedBroadcastId, mode: playbackMode, reloadKey })
    + (playbackMode === 'live' && liveSwitchedId ? `-${liveSwitchedId}` : '') + (linkId ? `-link-${linkId}` : '');
  const frameKeyRef = useRef(frameKey);
  frameKeyRef.current = frameKey;
  const ytPlayer = useYoutubePlayer(open, {
    onMutedChange: (m) => { nextEmbedMuted.current = m; setIsMuted(m); },
    onFallback: () => setReloadKey((k) => k + 1),
    onInfo: (info) => setPlayerInfo({ ...info, frameKey: frameKeyRef.current }),
    onError: (code) => {
      setPlayerError(code);
      // A live-mode video the player will not show: remembered, so the page never goes back to it.
      const id = playingIdRef.current;
      if (isBlockingPlayerError(code) && modeRef.current === 'live' && id) {
        setRefusedIds((prev) => (prev.has(id) ? prev : new Map(prev).set(id, { code, channelId: channelIdRef.current })));
        // F425: and the channel is marked "On YouTube" in the list for the rest of the page's life
        const channelId = channelIdRef.current;
        if (channelId) setOnYoutubeIds((prev) => (prev.has(channelId) ? prev : new Set(prev).add(channelId)));
      }
    },
  });
  // F425: the HLS player is always called (same hooks every render); it attaches the stream only while an HLS
  // channel plays. A failure while playing (any code) shows the offline card.
  // `open` is part of it: the shell keeps this page mounted while Live TV is closed, the <video> is gone then, and
  // the stream must not keep loading into it; it attaches again when the page opens with a new <video>.
  const hlsPlayer = useHlsPlayer(open && hlsMode && !hlsNoSrc && !streamError, {
    src: hlsSrc,
    mountKey: frameKey,
    onPlaying: () => setHlsPlayedKey(frameKeyRef.current),
    onMutedChange: (m) => { nextEmbedMuted.current = m; setIsMuted(m); },
    onError: () => setStreamError(true),
  });
  const player = hlsMode ? hlsPlayer : ytPlayer;
  const applyMute = (next) => {
    nextEmbedMuted.current = next; // a fallback remount, or a later Play, mounts with this
    setIsMuted(next);
    player.requestMute(next);
  };

  // F344: fact-check. Added after the existing hooks; nothing above changed. What is playing is read
  // from the embed address, so it names the video that is really on screen.
  // An HLS channel's session id is its stream id (the server's fixed `streamId`); a channel that plays only on YouTube has none.
  const hlsStreamId = hlsMode && typeof activeChannel.streamId === 'string' && STREAM_ID.test(activeChannel.streamId) ? activeChannel.streamId : null;
  // F426: the YouTube window of this channel, while the card for it shows. Leaving the channel or pasting a link ends it.
  const externalWatch = ytOnly && youtubeWindow?.channelId === activeChannelId && youtubeWindow.videoId ? youtubeWindow : null;
  const windowBlocked = ytOnly && youtubeWindow?.channelId === activeChannelId && youtubeWindow.blocked === true;
  const factCheckVideoId = externalWatch ? externalWatch.videoId : hlsMode ? hlsStreamId : embedVideoId(currentEmbedUrl);
  playingIdRef.current = factCheckVideoId;
  channelIdRef.current = activeChannel?.id || '';
  modeRef.current = playbackMode;
  // A pasted video is live unless the player shows it is not (see pastedVideoKind); live sessions stay private.
  // Fixed when a session is confirmed and kept until it is over (idle, ended or error): player information that
  // arrives later cannot turn a private live session into a shared recorded one, or the other way round.
  if (kindLatch.current && !SESSION_OPEN.has(sessionStatusRef.current)) kindLatch.current = null;
  const latchedKind = kindLatch.current && kindLatch.current.linkId === linkId ? kindLatch.current.kind : null;
  const infoNow = playerInfo && playerInfo.frameKey === frameKey ? playerInfo : null;
  const linkLive = Boolean(linkId) && (latchedKind ?? pastedVideoKind(infoNow)) === 'live';
  const treatAsLive = playbackMode === 'live' || linkLive;
  const linkBlocked = Boolean(linkId) && isBlockingPlayerError(playerError); // no target: nothing to fact-check
  const factCheckChannelId = linkId ? LINK_CHANNEL_ID : activeChannel?.id || '';
  const factCheckTarget = linkBlocked ? null : playingTarget(factCheckChannelId, playbackMode, factCheckVideoId);
  const videoTitle = (linkId ? infoNow?.title : playbackMode === 'video' ? activeVideo?.title : playbackMode === 'archive' ? selectedArchiveItem?.title : '') || '';
  // Seconds left, only for a video the player has explicitly said is not live (pastedVideoKind's strict rule),
  // never in live mode, and only from the current player's own information.
  const remainingSeconds = playbackMode !== 'live' && !treatAsLive && pastedVideoKind(infoNow) === 'recorded'
    ? remainingSecondsOf({ durationS: infoNow.durationS, positionS: player.getPosition()?.positionS })
    : null;
  const factCheck = useFactCheck({
    open,
    target: factCheckTarget,
    // where the player is, for shared results on recorded videos
    getPosition: () => (treatAsLive ? null : player.getPosition()),
    // F363: "Re-analyze this block" moves a recorded video to the block's start
    seek: (s) => (treatAsLive ? false : player.seekS(s)),
    start: {
      // F426: the video plays in its own YouTube window; capture asks for another tab
      external: Boolean(externalWatch),
      videoId: factCheckVideoId,
      channelId: factCheckChannelId,
      videoKind: treatAsLive ? 'live' : 'recorded',
      startPositionS: null,
      // read when the user confirms: a recorded video starts from where it is playing now
      getStartPositionS: () => (treatAsLive ? null : player.getPositionS()),
      seed: {
        channel: linkId ? 'YouTube link' : activeChannel?.name || '',
        title: videoTitle,
      },
    },
    // F491: the stream's own <video>, while it is up (F493: read for fact-check where tab sharing is not supported)
    mediaRef: hlsMode && !hlsNoSrc && !streamError ? hlsPlayer.mediaRef : null,
    // F554: the stream player's audio fragment tap (iPhone and iPad: the stream route reads its audio from it)
    audioTap: hlsMode && !hlsNoSrc && !streamError ? hlsPlayer.getAudioTap ?? null : null,
    // F495: read and set by the hidden microphone check (?fcmedia=1) only
    player: { muted: isMuted, playing: isPlaying, setMuted: applyMute },
  });

  // F377: live mode plays the live video YouTube reported when the channel's own video is a real id that is not
  // live, and follows the newest report (the lookup, else the list read since the page opened): a different id
  // moves to it, none goes back to the written video. It never changes the video under a session that runs on
  // the video now playing. A session or start screen that belongs to another video (the channel was changed,
  // its session is ending) does not hold it back.
  const sessionStatus = factCheck.view?.session?.status;
  const sessionOpen = SESSION_OPEN.has(sessionStatus);
  const sessionTarget = sessionOpen ? sessionTargetRef.current || factCheckTarget || 'none' : '';
  const heldBySession = SESSION_ACTIVE.has(sessionStatus) && sessionTarget === (factCheckTarget || 'none');
  sessionHeld.current = heldBySession;
  // F440: the frozen findings above are read earlier in the render than the session is known (the session follows from
  // them), so the render in which the session ends still used the frozen ones. Draw once more when the hold ends.
  const heldBefore = useRef(false);
  useEffect(() => {
    if (heldBefore.current && !heldBySession) setClock((n) => n + 1);
    heldBefore.current = heldBySession;
  }, [heldBySession]);
  sessionStatusRef.current = sessionStatus || 'idle';
  useEffect(() => { sessionTargetRef.current = sessionTarget; });
  useEffect(() => {
    // nothing changes the video under a running session, a refused one included (the page says it stopped)
    if (!activeChannel || heldBySession) return;
    if (liveSwitchedId === liveWanted) return;
    // a start screen the user opened is closed by the target change: it is opened again below
    if (sessionStatus === 'choosing' && playbackMode === 'live') reopenChoose.current = true;
    setLiveSwitch(liveWanted ? { channelId: activeChannel.id, videoId: liveWanted } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeChannel, liveWanted, liveSwitchedId, heldBySession]);
  // A channel added without a curated video has nothing to play until its live video is found: "Connecting"
  // while the lookup is out, then the live video, or "No live stream found" with the latest upload if there is
  // one. Nothing is fact-checked while the card shows (no embed, so no target).
  // "Connecting" is whenever no answer in hand belongs to the selected channel (derived from the answer itself, not
  // from an effect that runs after the first paint), so a click never shows the previous channel's latest upload.
  const noVideoYet = playbackMode === 'live' && Boolean(activeChannel) && !liveEmbedUrl && !hlsMode && !ytOnly;
  const refusedLiveId = [liveCandidate, entryLiveId, lookupAuth?.videoId].find((id) => REAL_VIDEO_ID.test(id || '') && isRefused(id)) || '';
  const writtenRefused = Boolean(activeChannel) && isRefused(embedVideoId(activeChannel.embedUrl));
  const refusedCode = refusedMap.get(refusedLiveId || embedVideoId(activeChannel?.embedUrl))?.code || 150;
  // An official stream that failed, or has nothing to attach: its card shows instead of the player.
  const hlsDown = hlsMode && (streamError || hlsNoSrc);
  // The video on screen stopped while a session ran on it (a YouTube refusal, or the official stream failing).
  const stoppedPlaying = playbackMode === 'live' && heldBySession && (computedRefused.has(factCheckVideoId) || hlsDown);
  // The wait is a part of the channel being opened: it starts again when the page is opened or the channel changes,
  // and a retry on the same channel does not wait again.
  // (Under a running session nothing is reset: its video stays, and no wait may take it from the screen later.)
  useEffect(() => { if (open && !sessionHeld.current) setLiveWaitOver(''); }, [open, activeChannelId]);
  useEffect(() => {
    if (!waitingForLive || liveWanted) return undefined;
    const id = activeChannelId;
    const timer = setTimeout(() => setLiveWaitOver(id), LIVE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waitingForLive, liveWanted, activeChannelId]);
  const channelCard = noVideoYet ? (refusedLiveId || writtenRefused ? 'refused' : !lookupHere || Boolean(liveWanted) ? 'connecting' : lookupAuth ? 'notlive' : 'unknown') : null;
  const latestUpload = lookupAuth && videosOwner === activeChannel?.id ? videos.find((v) => !v.isLive && !v.isUpcoming) || null : null;
  const nothingPlaying = Boolean(channelCard) || linkBlocked || ytOnly || hlsDown;
  useEffect(() => {
    if (channelCard !== 'connecting') { setConnectingLong(false); return undefined; }
    const timer = setTimeout(() => setConnectingLong(true), 8000);
    return () => clearTimeout(timer);
  }, [channelCard]);
  // F425: where "Watch on YouTube" goes for a channel that plays only on YouTube: its live video when this page knows one.
  const knownLiveId = [lookupAuth?.videoId, liveSwitchedId, activeChannel?.liveVideoId].find((id) => REAL_VIDEO_ID.test(id || '')) || '';
  const youtubeOnlyWatchUrl = knownLiveId ? `https://www.youtube.com/watch?v=${knownLiveId}` : activeChannel?.channelUrl || 'https://www.youtube.com';
  // F426: opens the channel's live video in its own window, inside the click (so the browser allows it), and makes
  // the fact-check target that window. The window is cut off from this page afterwards.
  function openYoutubeWindow() {
    if (!knownLiveId || !activeChannel) return;
    let popup = null;
    try { popup = window.open(youtubeOnlyWatchUrl, 'niyantran-yt', YOUTUBE_WINDOW_FEATURES); } catch { popup = null; }
    if (!popup || popup.closed === true) { popupRef.current = null; setYoutubeWindow({ channelId: activeChannel.id, blocked: true }); return; }
    try { popup.opener = null; } catch { /* the browser already cut it off */ }
    popupRef.current = popup;
    setYoutubeWindow({ channelId: activeChannel.id, videoId: knownLiveId });
  }
  // A window opened on an earlier visit is not believed on a new one: opening Live TV clears it, unless a session
  // is still running on it (it ends on its own). While the card says the window is open, it is looked at every
  // second, and the card goes back to its button when the user has closed the window (never under a session).
  useEffect(() => {
    if (open && !SESSION_ACTIVE.has(sessionStatusRef.current)) { popupRef.current = null; setYoutubeWindow(null); }
  }, [open]);
  useEffect(() => {
    if (!externalWatch) return undefined;
    const timer = setInterval(() => {
      const popup = popupRef.current;
      if (popup && popup.closed === true && !SESSION_ACTIVE.has(sessionStatusRef.current)) {
        popupRef.current = null;
        setYoutubeWindow(null);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [externalWatch]);
  // Reload Feed or Try again on an HLS channel: the stream is attached again and the list is read again (it carries
  // the server's last check of the playlist, so an "offline" that has passed clears).
  function reloadHls() {
    setStreamError(false);
    setReloadKey((k) => k + 1);
    setChannelsNonce((n) => n + 1);
  }
  // While the "stream isn't answering" card shows and Live TV is open, the stream is tried again every 30 s; it stops
  // when the stream plays, the channel changes, or the page closes.
  useHlsAutoRetry(open && hlsDown, reloadHls);
  const { followIds, followNote, setFollowNote, followed, toggleFollow } = useFollowing(activeChannel);
  // A user's retry (Reload feed, Try again, Reload): the refusals remembered for this channel's videos are let go and
  // the channel is asked about again; an answer that says a video may not be embedded marks it again.
  function retryChannel() {
    const id = activeChannel?.id;
    setRefusedIds((prev) => {
      const next = new Map(prev);
      for (const [vid, v] of prev) if (v.channelId === id) next.delete(vid);
      return next.size === prev.size ? prev : next;
    });
    setLookupNonce((n) => n + 1);
  }
  // Reload feed, wherever it is drawn: the page's button, the YouTube row under the video, the stream bar.
  function reloadFeed() {
    setPlayerError(null);
    if (hlsMode) { reloadHls(); return; }
    setReloadKey((k) => k + 1);
    if (playbackMode === 'live' && (refusedLiveId || channelCard)) retryChannel();
  }
  // F503: on a device without tab sharing a session hears the page's own video (the stream route) or the room (the
  // microphone route), so a reload ends it (stream_reloaded) or leaves it listening to a muted, paused video until the
  // no-speech stop, charged. While one is open there, Reload feed takes two taps: the first arms every Reload feed
  // button (each then says what the second does), a second within RELOAD_ARM_MS reloads. Idle, or where tab sharing
  // works, one tap reloads as before.
  const reloadGuarded = factCheck.tabSharing === false && SESSION_ACTIVE.has(sessionStatus);
  const [reloadArming, setReloadArming] = useState(false);
  const reloadArmed = reloadGuarded && reloadArming;
  useEffect(() => {
    if (!reloadArming) return undefined;
    const t = setTimeout(() => setReloadArming(false), RELOAD_ARM_MS);
    return () => clearTimeout(t);
  }, [reloadArming]);
  function pressReload() {
    if (reloadGuarded && !reloadArmed) { setReloadArming(true); return; }
    setReloadArming(false);
    reloadFeed();
  }
  const selectChannel = (ch) => {
    leaveLink();
    if (ch.id !== activeChannelId) {
      // a new selection decides afresh: forget what was decided for the channel left
      setLiveSwitch(null);
      setLookupInfo(null);
    }
    // a pick after the list turned old reads it again (the list is believed for ten minutes)
    if (!listReadAt || Date.now() - listReadAt >= LIST_MAX_AGE_MS) setChannelsNonce((n) => n + 1);
    setFollowNote('');
    setActiveChannelId(ch.id);
    setPlaybackMode('live');
    setActiveVideo(null);
    setStreamError(false);
    setReloadKey((k) => k + 1);
  };
  // 2026-12-03 round 2 (8): the channel and list on screen are remembered once the catalogue says the channel exists.
  useEffect(() => {
    if (!open || channelsLoading || !channels.some((c) => c.id === activeChannelId)) return;
    writeLast(pageStorage(), { channelId: activeChannelId, list: barList });
  }, [open, channelsLoading, channels, activeChannelId, barList]);
  // A later visit to #/livetv?channel=<id> (the page stays mounted) plays that channel; the first visit already did.
  const openedOnce = useRef(false);
  useEffect(() => {
    if (!open) return;
    if (!openedOnce.current) { openedOnce.current = true; return; }
    const id = channelFromHash(typeof window !== 'undefined' ? window.location?.hash : '');
    if (id && id !== activeChannelId && !sessionHeld.current) selectChannel({ id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (!reopenChoose.current) return;
    reopenChoose.current = false;
    factCheck.actions.choose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [factCheckTarget]);

  // F366: the panel is open by default and shows an idle state; the start screen opens only when the user
  // presses its entry button (nothing here asks the controller to do anything on its own).
  const playable = (isPlaying || hlsMode) && !streamError && !hlsNoSrc && (!ytOnly || Boolean(externalWatch));
  // F426/F427: the panel may move the video only for a recorded YouTube video playing in this page.
  // The session on screen must be the one of the video on screen: an ended session of another video is still shown.
  const canSeek = canSeekVideo({ live: treatAsLive, hls: hlsMode, external: Boolean(externalWatch), videoId: factCheckVideoId })
    && Boolean(factCheckVideoId) && factCheck.view?.session?.videoId === factCheckVideoId;

  // F366: "See why" on the latest-claim strip asks the panel to show that claim's card (the token makes a
  // second press on the same claim count).
  const [seeWhy, setSeeWhy] = useState(null);

  // F512: on phones, Back during a running fact-check asks "Stop fact-check?" instead of ending it (StopFactCheckGuard).
  // Stop is the panel's own Stop handler; nothing else of fact-check changes.
  const stopGuard = useStopFactCheckGuard({
    // While a session is being started (sharing, starting) or runs: leaving the page would end it (the controller's
    // close stops it), and the Stop handler handles all three. 'ending' is already stopping, so Back just leaves.
    armed: open && factCheck.view?.flag?.available === true && GUARDED_STATUS.has(factCheck.view?.session?.status) && phoneNow(PHONE_QUERY),
    onStop: factCheck.actions.stop,
  });

  // After every hook: React needs the same hooks on every render.
  if (!open) return null;

  const factCheckOffered = factCheck.view?.flag?.available === true;
  // F500 T2: what the stage shows. A YouTube player is the iframe branch of the chain above (the same conditions, in
  // the same order); the stream has its own bar; anything else is a card with no video.
  const preChannelStage = channelsLoading && !activeChannel;
  const showIframe = !(channelsLoading && !activeChannel) && !ytOnly && !hlsDown && !hlsMode && !channelCard
    && !(streamError || !embedSrc) && !linkBlocked && isPlaying;
  const playerKind = showIframe ? 'iframe' : hlsMode && !hlsDown ? 'hls' : 'card';
  // 2026-12-03 round 2 (5): the stage shows a stream error card with its own Try again (the stream failed, or the embed did).
  const cardRetry = hlsDown || (!preChannelStage && !ytOnly && !hlsMode && !channelCard && (streamError || !embedSrc));
  // The layout must not regrid when the flag arrives. Until the flag read is over (the controller says so; a view
  // that does not say is taken as known) the layout follows the answer remembered for this account in this tab,
  // if there is one; with none, the paste-link row is a neutral placeholder and the single column is kept. The
  // remembered answer only picks the first layout: the panel itself needs the real answer, and the server decides access.
  const flagKnown = factCheck.view?.flagKnown !== false;
  const offerHint = typeof factCheck.offerHint === 'boolean' ? factCheck.offerHint : null;
  const panelLayout = flagKnown ? factCheckOffered : offerHint === true;
  const linkPending = !flagKnown && offerHint === null;
  // Only while a session runs: the "Fact-check on" pill and the newest claim with a verdict (where: claimsUnder below).
  const sessionRunning = factCheckOffered && factCheck.view?.session?.status === 'running';
  // F424: the pill says when nothing is heard: the video is muted, or no speech for longer than the silence notice.
  // Same words as the panel's Claims tab: muted, or silent for longer than the notice (muted wins).
  const pillText = !sessionRunning ? null
    : isMuted ? 'Muted · not hearing'
      : factCheck.view.session.silentFor > SILENT_NOTICE_MS ? 'Not hearing anything' : 'Fact-check on';
  const notHearing = pillText !== null && pillText !== 'Fact-check on';
  const latestClaim = sessionRunning
    ? latestVerdictClaim(factCheck.view.session.claims, { rechecks: factCheck.view.rechecks || {}, price: factCheck.view.flag.recheckCredits ?? null })
    : null;
  // 2026-12-03: YouTube's embedded-player policy forbids anything displayed in front of any part of its player, so for
  // a YouTube player the pill and the strip are not drawn in the video container (which is also the fullscreen element,
  // so in fullscreen they are not shown at all; the panel still lists every claim). The strip is drawn under the video,
  // in the stage after the player's own row; the status is the row's chip on phones and, from 769px, a chip beside the
  // page's own buttons under the video (NowPlaying.jsx). Our own stream keeps both over the video, as before.
  const claimsUnder = sessionRunning && showIframe;
  const seeWhyFor = (claimId) => leaveFullscreenThen(document, () => setSeeWhy((r) => ({ claimId, token: (r?.token || 0) + 1 })));
  // The channel bar's place is held while the channels load; the older card only shows when loading is over without lists.
  const barPending = channelsLoading && !lists.length;
  const preChannel = channelsLoading && !activeChannel; // no channel to describe yet: the rows under the video are quiet placeholders
  const tabs = [
    // Schedule and archive have no real source today (both lists come back empty), so their tabs are listed only
    // when there is something in them. The fetches and playback path stay for when a source is connected.
    ...(schedule.length > 0 ? [['schedule', `Broadcast Schedule (${schedule.length})`]] : []),
    ['videos', `Channel Videos (${videos.length})`],
    ...(archive.length > 0 ? [['archive', `Archived Segments (${archive.length})`]] : []),
    ...(factCheckOffered ? [['sessions', 'My sessions']] : []),
  ];
  // My sessions can stop being offered while it is the chosen tab: show Channel Videos then, so one tab stays
  // the tab stop and the panel is not empty.
  // F500 T2, phones: with no videos the first tab is My sessions, until the user chooses one.
  const sessionsFirst = phone && !tabChosen && factCheckOffered && !videosLoading && videosOwner === activeChannelId && videos.length === 0;
  const wantedTab = sessionsFirst ? 'sessions' : activeTab;
  const shownTab = tabs.some(([id]) => id === wantedTab) ? wantedTab : 'videos';
  const linkTitle = infoNow?.title || 'YouTube video';
  const programTitle = linkId
    ? linkTitle
    : playbackMode === 'archive'
    ? selectedArchiveItem?.title || 'Archived Recording'
    : (playbackMode === 'video' && activeVideo?.title) || activeChannel?.name || '';

  // B4: paste a YouTube video or live link. It lives at the top of the fact-check panel (the panel is told to show
  // it), or above the player where fact-check is not offered. On phones the field opens from a button.
  const linkForm = renderLinkForm({ pasteOpen, setPasteOpen, handleLoadLink, pasteText, setPasteText, pasteError, setPasteError });
  // F500 T2, phones: the field opens inside the channel bar, under the segments, from the bar's Paste a link button;
  // while a session runs it is the panel's again (its own paste button opens it there, beside Stop). One field, one place.
  const sessionLive = sessionStatus === 'running' || sessionStatus === 'ending';
  const fieldInBar = phone && !sessionLive && !barPending && lists.length > 0;
  // 2026-12-03 round 2 (8): the list the bar opens on (read by the bar once, when it is first drawn) for a channel
  // named in the address or remembered; none (the bar's own default) otherwise.
  const startTop = start.current.restored ? startList({ list: start.current.list, channelId: activeChannelId, lists, channels, following: followIds }) : '';

  return (
    <section className="ltv-page" aria-label="Live TV" data-landpage={land.page ? 'page' : undefined}>
      {/* Page body (liveTv.css): .ltv-main is the one scroll container. Below 1081px everything stacks: the channel
          bar, the video, the panel, then the lower tabs. From 1081px the channel bar is a full-width row and the video
          column (stage, now-playing row, lower tabs) and the panel column sit under it. */}
      <div className="ltv-main" inert={stopGuard.asking ? true : undefined}>
      {/* One wrapper, invisible (display: contents) except from 1081px with the panel, where it is the page grid:
          the bar across both columns, the video column left, the panel right (liveTv.css). */}
      <div className={`ltv-grid${panelLayout ? ' has-panel' : ''}`}>
      <div className={`ltv-barwrap${lists.length || barPending ? ' has-bar' : ''}`}>
      {barPending ? (
        // The real bar's structure (blanked), so it is the bar's size at every width and nothing moves when it arrives.
        <ChannelBarSkeleton />
      ) : lists.length ? (
        <ChannelBar
          channels={shownChannels}
          lists={lists}
          activeChannelId={activeChannelId}
          playbackMode={playbackMode}
          loading={channelsLoading}
          following={followIds}
          onSelectChannel={selectChannel}
          onModalChange={setBarModal}
          pasteOpen={pasteOpen}
          onTogglePaste={() => { focusPasteRef.current = !pasteOpen; setPasteOpen((v) => !v); }}
          pasteSlot={fieldInBar ? linkForm : null}
          initial={startTop ? { top: startTop } : undefined}
          onListChange={setBarList}
        />
      ) : (
        <ChannelCard
          channels={channels}
          visible={filteredChannels}
          categories={categories}
          selectedCategory={selectedCategory}
          onSelectCategory={setSelectedCategory}
          activeChannelId={activeChannelId}
          playbackMode={playbackMode}
          loading={channelsLoading}
          onSelectChannel={selectChannel}
        />
      )}
      </div>

      {panelLayout || fieldInBar ? null : linkPending
        ? <div className="ltv-linkbar ltv-linkbar--pending" aria-hidden="true" />
        : <div className="ltv-linkbar" inert={barModal ? true : undefined}>{linkForm}</div>}

      <div className={`ltv-body${panelLayout ? ' has-panel' : ''}`} inert={barModal ? true : undefined}>
        <div className={`ltv-split${panelLayout ? ' has-panel' : ''}`}>
        <div className="ltv-videocol">
          {/* Player Stage */}
          <section className="ltv-player-stage" ref={setStageEl}>
          <div className="ltv-video-container" ref={playerContainerRef}>
            {channelsLoading && !activeChannel ? (
              // The channels are still coming: a neutral box in the video's own 16:9 place (never the offline card).
              <div className="ltv-video-skeleton" role="status">
                <span className="ltv-sr-only">Loading channels</span>
              </div>
            ) : ytOnly ? (
              renderYoutubeOnlyCard({ activeChannel, externalWatch, sessionStatus, windowBlocked, knownLiveId, openYoutubeWindow, youtubeOnlyWatchUrl, tabSharing: factCheck.tabSharing !== false })
            ) : hlsDown ? (
              renderHlsDownCard({ activeChannel, streamError, hlsHintOffline, reloadHls, phone })
            ) : hlsMode ? (
              <video
                key={frameKey}
                ref={hlsPlayer.mediaRef}
                className="ltv-video-el"
                muted={nextEmbedMuted.current}
                // F493: where tab sharing is not supported (so fact-check may read this <video>), ask for CORS so Web
                // Audio may read a natively played NIC stream (it sends Access-Control-Allow-Origin: *); hls.js plays
                // from a same-origin blob: and is unaffected. On desktop Chromium the markup is unchanged.
                crossOrigin={factCheck.tabSharing === false ? 'anonymous' : undefined}
                autoPlay
                playsInline
                tabIndex={0}
                aria-label={`${activeChannel?.name || 'Live TV'} Player`}
              />
            ) : channelCard === 'connecting' ? (
              renderConnectingCard({ activeChannel, connectingLong, retryChannel })
            ) : channelCard === 'refused' ? (
              renderRefusedCard({ refusedCode, refusedLiveId, externalWatchUrl })
            ) : channelCard === 'unknown' ? (
              renderUnknownCard({ activeChannel, externalWatchUrl, retryChannel })
            ) : channelCard === 'notlive' ? (
              renderNotLiveCard({ activeChannel, latestUpload, handlePlayVideo, externalWatchUrl, retryChannel })
            ) : streamError || !embedSrc ? (
              renderStreamOfflineCard({ playbackMode, selectedArchiveItem, activeChannel, externalWatchUrl, setStreamError, setReloadKey, phone })
            ) : linkBlocked ? (
              renderLinkBlockedCard({ playerError, externalWatchUrl })
            ) : isPlaying ? (
              <iframe
                key={frameKey}
                ref={ytPlayer.iframeRef}
                className="ltv-video-frame"
                src={embedSrc}
                title={`${linkId ? linkTitle : playbackMode === 'archive' ? selectedArchiveItem?.title : activeChannel?.name || 'Live TV'} Player`}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                referrerPolicy="strict-origin-when-cross-origin"
                onError={() => setStreamError(true)}
              />
            ) : (
              renderPausedCard({ setIsPlaying })
            )}
            {hlsMode && !hlsDown ? (
              <HlsControls
                key={`${frameKey}-controls`}
                player={hlsPlayer}
                containerRef={playerContainerRef}
                muted={isMuted}
                onToggleMute={() => applyMute(!isMuted)}
                label={activeChannel?.name}
                onReload={pressReload}
                reloadArmed={reloadArmed}
              />
            ) : null}
            {sessionRunning && !showIframe ? (
              // Over our own stream (and over a card) only: never over a YouTube player (see claimsUnder).
              <>
                <span className={notHearing ? 'ltv-fcpill ltv-fcpill--quiet' : 'ltv-fcpill'}><span className="ltv-fcpill-dot" aria-hidden="true" />{pillText}</span>
                <LatestClaimStrip latest={latestClaim} onSee={seeWhyFor} />
              </>
            ) : null}
            {land.sideways && !land.page ? (
              // Round 2 (3): only on a phone held sideways, in the strip left of the picture (liveTv.css), never over it.
              <button type="button" className="ltv-landexit" aria-label="Show the whole page" title="Show the whole page" onClick={land.showPage}>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20z" /></svg>
              </button>
            ) : null}
          </div>
          {showIframe ? (
            // F500 T2, phones: a YouTube player draws its own bar along its bottom and its icons along its top, so
            // nothing of ours goes over it: Unmute, Reload feed, Fullscreen and the fact-check status sit in a slim row
            // under the video (hidden from 769px, where the page's own buttons under the video do the same).
            // 2026-12-03: compact and right-aligned (liveTv.css); the status chip comes first, at the left. Unmute keeps
            // its word while muted; unmuted, Mute is the icon with its word for screen readers only.
            <div className="ltv-ytbar" role="group" aria-label="Player controls">
              {pillText ? <span className={notHearing ? 'ltv-ytbar-chip ltv-ytbar-chip--quiet' : 'ltv-ytbar-chip'}><span className="ltv-fcpill-dot" aria-hidden="true" />{pillText}</span> : null}
              <button type="button" className={`ltv-ytbar-btn ltv-ytbar-mute${isMuted ? ' is-muted' : ''}`} title={isMuted ? 'Unmute Player' : 'Mute Player'} onClick={() => applyMute(!isMuted)}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
                  {isMuted
                    ? <path d="M16.5 12A4.5 4.5 0 0 0 14 8v2.2l2.5 2.5V12zM19 12a7 7 0 0 1-.8 3.2l1.5 1.5A9 9 0 0 0 21 12a9 9 0 0 0-6-8.5v2.1A7 7 0 0 1 19 12zM4.3 3 3 4.3 7.7 9H3v6h4l5 5v-6.7l4.3 4.3a8 8 0 0 1-2.3 1.2v2.1a10 10 0 0 0 3.7-1.9l2 2 1.3-1.3L4.3 3zM12 4 9.9 6.1 12 8.2z" />
                    : <path d="M3 9v6h4l5 5V4L7 9zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z" />}
                </svg>
                <span className={isMuted ? 'ltv-ytbar-label' : 'ltv-ytbar-label ltv-sr-only'}>{isMuted ? 'Unmute' : 'Mute'}</span>
              </button>
              <button
                type="button" className={`ltv-ytbar-btn${reloadArmed ? ' is-armed' : ''}`} data-armed={reloadArmed ? 'true' : undefined}
                aria-label={reloadArmed ? RELOAD_ARMED_TEXT : 'Reload feed'} title={reloadArmed ? RELOAD_ARMED_TEXT : 'Reload Live Feed'} onClick={pressReload}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M17.65 6.35A8 8 0 1 0 19.73 14h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4z" /></svg>
                {reloadArmed ? <span className="ltv-reload-armed">{RELOAD_ARMED_TEXT}</span> : null}
              </button>
              {ytFullscreen ? (
                <button type="button" className="ltv-ytbar-btn" aria-label="Fullscreen" title="Fullscreen" onClick={toggleFullscreen}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M7 14H5v5h5v-2H7zm-2-4h2V7h3V5H5zm12 7h-3v2h5v-5h-2zM14 5v2h3v3h2V5z" /></svg>
                </button>
              ) : null}
            </div>
          ) : null}
          {claimsUnder ? <LatestClaimStrip under latest={latestClaim} onSee={seeWhyFor} /> : null}

          </section>

          {/* Now playing: the tile, the title, the line, and the existing action buttons */}
          {renderNowPlaying({
            preChannel, linkId, activeChannel, titleRef, programTitle, playbackMode, streamError, hlsNoSrc, hlsHintOffline, hlsPlayedKey, frameKey, channelCard, ytOnly, liveSwitchedId, keepCurated, labelFresh, activeVideo, selectedArchiveItem, infoNow, hlsMode, refusedLiveId, liveEmbedUrl, followNote, stoppedPlaying, playerError, handleReturnToLive, handleBackToChannels, externalWatchUrl, followed, toggleFollow, handleOpenDesk, nothingPlaying, setIsPlaying, isPlaying, applyMute, isMuted, toggleFullscreen, reloadFeed: pressReload, reloadArmed, playerKind, phone, cardRetry,
            fcStatus: claimsUnder ? { text: pillText, quiet: notHearing } : null,
          })}
        </div>

        {panelLayout ? (
          <div className="ltv-panelcol">
            {factCheckOffered ? <FactCheckPanel
              persistent
              channelName={linkId ? (infoNow?.title ? `“${infoNow.title}”` : 'this video') : activeChannel?.name || ''}
              playable={playable}
              pasted={Boolean(linkId)}
              loadingChannels={channelsLoading}
              onChoose={factCheck.actions.choose}
              view={factCheck.view}
              isMuted={externalWatch ? false : isMuted}
              external={Boolean(externalWatch)}
              onUnmute={() => applyMute(false)}
              onConfirm={(minutes, price) => {
                if (linkId) kindLatch.current = { linkId, kind: treatAsLive ? 'live' : 'recorded' };
                factCheck.actions.confirm(minutes, price);
              }}
              onCancel={factCheck.actions.cancel}
              onStop={factCheck.actions.stop}
              onRetry={factCheck.actions.retry}
              onDismiss={factCheck.actions.dismiss}
              onEndOrphan={factCheck.actions.endOrphan}
              focusRequest={seeWhy}
              videoTitle={videoTitle}
              remainingSeconds={remainingSeconds}
              linkForm={fieldInBar ? null : linkForm}
              linkOpen={pasteOpen}
              onToggleLink={() => setPasteOpen((v) => !v)}
              canSeek={canSeek}
              onSeekTo={(s) => player.seekS(s)}
            /> : null}
          </div>
        ) : null}
        </div>

        {/* Lower Section Tabs: the lower area, at its natural height (the page scrolls, liveTv.css) */}
        {renderLowerTabs({
          tabs, shownTab, setActiveTab: (id) => { setTabChosen(true); setActiveTab(id); }, scheduleLoading, scheduleError, schedule, channelsLoading, activeChannel, videosLoading, videosError, videos, activeVideo, playbackMode, handlePlayVideo, handleOpenDesk, archiveLoading, archiveError, archive, selectedBroadcastId, handlePlayArchive, factCheckOffered, factCheck, pastChannels,
        })}
      </div>
      </div>
      </div>
      {stopGuard.asking ? <StopFactCheckDialog onStop={stopGuard.stop} onKeepGoing={stopGuard.keepGoing} /> : null}
    </section>
  );
}
