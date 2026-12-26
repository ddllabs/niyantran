import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useHlsPlayer } from '../shell/liveTv/useHlsPlayer.js';
import { useYoutubePlayer } from '../shell/liveTv/useYoutubePlayer.js';
import { buildEmbedSrc } from '../shell/liveTv/embed.js';
import { youtubeWatchUrl } from '../shell/liveTv/youtubeLink.js';
import { isElementCaptureSupported, isMicrophoneSupported, isSupported, startCapture } from '../lib/factcheck/capture.js';
import { linkClaims, rebuildTranscript } from '../lib/factcheck/transcriptLines.js';
import { FactCheckPanel } from '../shell/factcheck/FactCheckPanel.jsx';
import { LatestClaimStrip } from '../shell/factcheck/LatestClaimStrip.jsx';
import { latestVerdictClaim } from '../shell/factcheck/claimFilter.js';
import { MIC_STEPS_TEXT } from '../shell/factcheck/factCheckText.js';
import { HlsControls, toggleFullscreen } from '../shell/liveTv/HlsControls.jsx';
import { ChannelBar } from '../shell/liveTv/ChannelBar.jsx';
import { channelMark } from '../shell/liveTv/ChannelMark.jsx';
import { renderLiveTvLayout, useLiveTvPhone } from '../shell/liveTv/LiveTvLayout.jsx';
import { renderNowPlaying } from '../shell/liveTv/NowPlaying.jsx';
import { createGuestLiveTvPlayer, GUEST_DEFAULT_MINUTES, GUEST_PREVIEW_OPTIONS } from './guestLiveTvPlayer.js';
import Challenge from './guestLiveTvPlayerChallenge.jsx';
import GuestLiveTvDialog from './GuestLiveTvDialog.jsx';

const messages = {
  ready: 'Choose a channel and preview length.',
  expired: 'Your Live TV preview has ended.',
  ended: 'Your Live TV preview has ended.',
  disabled: 'The Live TV preview is currently unavailable.',
  budget_exhausted: 'Today’s Live TV preview limit has been reached.',
  rate_limited: 'Too many preview requests. Try again later.',
  refresh_required: 'Reload this page to reconnect to the preview.',
  unavailable: 'The Live TV preview is currently unavailable.',
};

const EMPTY = [];
const hasEnded = status => status === 'ended' || status === 'expired';
const DISMISSED_TRIAL = 'nterGuestLiveTvDismissed';

function holdFrame(video, canvas) {
  if (!canvas || !video?.paused || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return false;
  try {
    const scale = Math.min(1, 1280 / video.videoWidth, 720 / video.videoHeight);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    return true;
  } catch { return false; }
}

export default function GuestLiveTvPlayerPage({ onAuthed, onForgotPassword }) {
  const [view, setView] = useState({ claims: EMPTY, lines: EMPTY });
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [loadedFrame, setLoadedFrame] = useState('');
  const [heldFrame, setHeldFrame] = useState(false);
  const frameRef = useRef(null);
  const [channelSheet, setChannelSheet] = useState(false);
  const [accountChannel, setAccountChannel] = useState(null);
  const [dismissedTrial, setDismissedTrial] = useState(() => {
    try { return sessionStorage.getItem(DISMISSED_TRIAL); } catch { return null; }
  });
  const [focusRequest, setFocusRequest] = useState(null);
  const phone = useLiveTvPhone();
  const [token, setToken] = useState('');
  const [challengeFailed, setChallengeFailed] = useState(false);
  const [challengeReset, setChallengeReset] = useState(0);
  const controller = useRef(null);
  const tokenRef = useRef('');
  const playerRef = useRef(null);
  const containerRef = useRef(null);
  const siteKey = import.meta.env.VITE_F556_TURNSTILE_SITE_KEY?.trim();
  const active = view.status === 'active';
  const ready = view.status === 'ready';
  const preparing = view.preparing && (ready || active);
  const choosing = ready && !preparing;
  const channel = view.channel;
  const hls = Boolean(channel?.hlsUrl);
  const external = channel && !hls && (channel.playsOnYouTubeOnly || view.problem === 'external' || view.problem === 'stream');
  const watchUrl = youtubeWatchUrl(channel?.defaultVideoId) || channel?.channelUrl;
  const minutes = view.minutes ?? GUEST_DEFAULT_MINUTES;
  const showChallenge = ready && preparing && siteKey && (hls || view.buffered);
  const player = useHlsPlayer(preparing && hls, {
    src: view.source, autoPlay: false, onError: () => controller.current?.streamError(), onMutedChange: setMuted,
  });
  const iframeSrc = !hls && view.playing ? buildEmbedSrc({ url: view.source, muted: false, origin: window.location.origin }) : '';
  const youtube = useYoutubePlayer(Boolean(iframeSrc && iframeSrc === loadedFrame), {
    onMutedChange: setMuted, onFallback: () => {}, onError: () => controller.current?.streamError(),
  });
  const { mediaRef, getAudioTap } = player;
  const shareTab = view.buffered && (!hls || !isElementCaptureSupported(mediaRef.current)) && isSupported();
  const microphone = view.buffered && !hls && !shareTab && isMicrophoneSupported();
  const captureRoute = hls && !shareTab ? 'element' : shareTab ? 'tab' : microphone ? 'microphone' : null;
  playerRef.current = { mediaRef, getAudioTap, iframePlaying: youtube.isAudible };

  useEffect(() => {
    let wasPlaying = false;
    const instance = createGuestLiveTvPlayer({
      changed(next) {
        // The controller has paused the feed. Copy only a played frame, before React detaches the player.
        if (wasPlaying && hasEnded(next.status)) {
          const video = playerRef.current.mediaRef.current;
          setHeldFrame(holdFrame(video, frameRef.current));
          const fullscreen = document.fullscreenElement || document.webkitFullscreenElement;
          if (video && (fullscreen === containerRef.current || video.webkitDisplayingFullscreen)) toggleFullscreen({ video });
        }
        wasPlaying = next.playing;
        setView(next);
      },
      capture: startCapture,
      getMedia: () => playerRef.current.mediaRef.current,
      getTap: () => playerRef.current.getAudioTap(),
      iframePlaying: () => playerRef.current.iframePlaying(),
    });
    controller.current = instance;
    void instance.load();
    document.addEventListener('visibilitychange', instance.tick);
    return () => {
      document.removeEventListener('visibilitychange', instance.tick);
      instance.dispose();
      controller.current = null;
    };
  }, []);

  const updateToken = useCallback(value => {
    tokenRef.current = value;
    setToken(value);
    setChallengeFailed(false);
  }, []);
  const challengeError = useCallback(() => {
    tokenRef.current = '';
    setToken('');
    setChallengeFailed(true);
  }, []);
  useEffect(() => {
    updateToken('');
  }, [showChallenge, view.challengeVersion, updateToken]);

  function retryChallenge() {
    updateToken('');
    setChallengeReset(reset => reset + 1);
  }

  const ended = hasEnded(view.status);
  const trial = String(view.startedAt ?? '');
  const showAccount = accountChannel || (ended && !channelSheet && trial !== dismissedTrial);

  function dismissAccount() {
    setAccountChannel(null);
    if (!ended) return;
    setDismissedTrial(trial);
    if (trial) {
      try { sessionStorage.setItem(DISMISSED_TRIAL, trial); } catch { /* Dismissal still lasts until reload. */ }
    }
  }

  function selectChannel(entry) {
    if (ready) controller.current?.chooseChannel(entry.id);
    else if (ended || (active && entry.id !== channel.id)) setAccountChannel(entry);
  }

  const lines = useMemo(() => rebuildTranscript(
    view.lines.map(line => ({ ...line, start_ms: line.seq })),
    { startedAt: view.startedAt, videoKind: 'live' },
  ), [view.lines, view.startedAt]);
  const claims = useMemo(() => linkClaims(view.claims, lines).map(claim => (
    !active && claim.status === 'pending' ? { ...claim, status: 'unchecked' } : claim
  )), [view.claims, lines, active]);
  const session = {
    status: active ? 'running' : ended || claims.length > 0 || lines.length > 0 ? 'ended' : 'idle',
    minutesBought: minutes,
    secondsLeft: view.seconds,
    startedAt: view.startedAt,
    videoKind: 'live',
    videoId: hls ? null : channel?.defaultVideoId,
    claims,
    transcript: lines,
  };
  let statusText = messages[view.status] || 'Checking whether the Live TV preview is available…';
  if (ready && !siteKey) statusText = 'Verification is currently unavailable.';
  else if (view.problem === 'capture') {
    statusText = view.status === 'ended' ? 'The audio source disconnected. Playback and checking have stopped.'
      : shareTab ? 'Audio could not connect. Select this tab and enable tab audio in the sharing prompt.'
      : microphone ? 'Microphone access is needed to check this video.'
      : 'The video’s audio could not connect. Try again to start checking.';
  } else if (view.problem === 'source_changed') statusText = 'The channel’s video changed. Start again to load the current video.';
  else if (external) statusText = 'Open this channel on YouTube, or choose another channel to start a preview here.';
  else if (view.problem === 'stream') statusText = 'The live feed could not play.';
  else if (view.problem === 'checking') statusText = 'Some audio or claims could not be checked.';
  else if (view.playBlocked) statusText = 'Select Play video to start playback.';
  else if (iframeSrc) statusText = 'Play the video with sound for fact-checking.';
  else if (view.playing && paused) statusText = 'Video is paused. Preview time is still running.';
  else if (view.playing && muted) statusText = 'Unmute the video to hear the feed.';
  else if (view.playing) statusText = 'Live fact-checking is on.';
  else if (view.starting) statusText = 'Connecting audio and starting fact-checking…';
  else if (showChallenge && (challengeFailed || view.problem === 'challenge') && !token) statusText = 'Complete verification to continue.';
  else if (preparing && !view.buffered) statusText = 'Preparing the live feed…';
  else if (showChallenge && !token) statusText = 'Complete verification to continue.';
  else if (preparing && shareTab) statusText = 'In the sharing prompt, select this tab and enable tab audio.';
  else if (preparing && microphone) statusText = MIC_STEPS_TEXT;
  else if (preparing && !captureRoute) statusText = 'This browser cannot capture audio from this player. Choose another channel or try a different browser.';
  else if (preparing && ready) statusText = `Your ${minutes}-minute preview is ready.`;
  else if (active) statusText = 'Your preview is already running. Resume with the remaining time.';

  const controls = (
    <div className={ended && !view.problem ? 'ltv-sr-only' : 'fc-idle ltv-guest-preview-controls'}>
      <p id="guest-preview-status" role="status">{statusText}</p>
      {choosing && (
        <div className="fc-options" role="group" aria-label="Preview length">
          {GUEST_PREVIEW_OPTIONS.map(option => (
            <button type="button" key={option} className="fc-option" aria-pressed={minutes === option}
              onClick={() => controller.current?.chooseMinutes(option)}>
              <span className="fc-option-minutes">{option} minutes</span>
            </button>
          ))}
        </div>
      )}
      {showChallenge && (
        <Challenge
          key={(view.challengeVersion || 0) + ':' + challengeReset}
          siteKey={siteKey} onToken={updateToken} onFailure={challengeError}
        />
      )}
      <div className="fc-actions">
        {(view.status === undefined || ((ready || active) && !preparing && !external)) && (
          <button type="button" className="ltv-action-btn primary fc-btn" aria-describedby="guest-preview-status"
            onClick={() => controller.current?.prepare()} disabled={!active && (!ready || !siteKey)}>
            {active ? 'Resume preview' : `Start ${minutes}-minute preview`}
          </button>
        )}
        {preparing && !view.playing && !view.playBlocked && (
          <button type="button" className="ltv-action-btn primary fc-btn" aria-describedby="guest-preview-status"
            onClick={() => controller.current?.begin(() => tokenRef.current, captureRoute)}
            disabled={!view.buffered || !captureRoute || view.starting || (!active && !token)}>
            {shareTab ? 'Share tab audio' : microphone ? 'Use microphone and start' : active ? 'Resume playback' : 'Start preview'}
          </button>
        )}
        {view.playBlocked && (
          <button type="button" className="ltv-action-btn primary fc-btn" onClick={() => controller.current?.play()}>Play video</button>
        )}
        {showChallenge && challengeFailed && (
          <button type="button" className="ltv-action-btn fc-btn" onClick={retryChallenge}>Retry verification</button>
        )}
        {ready && preparing && !view.starting && (
          <button type="button" className="ltv-action-btn fc-btn" onClick={() => controller.current?.cancelPreparation()}>Change preview choices</button>
        )}
        {['refresh_required', 'unavailable', 'rate_limited'].includes(view.status) && (
          <button type="button" className="ltv-action-btn fc-btn" onClick={() => location.reload()}>Reload page</button>
        )}
      </div>
    </div>
  );
  const endedActions = ended ? (
    <button type="button" className="ltv-action-btn fc-btn ltv-guest-continue" aria-haspopup="dialog"
      onClick={() => setDismissedTrial(null)}>Continue with an account</button>
  ) : null;

  return (
    <main className="ltv-page ltv-page--guest" aria-labelledby="guest-live-tv-title" data-landpage="page">
      {renderLiveTvLayout({
        channelBar: <>
          <h1 className="ltv-guest-title" id="guest-live-tv-title">Live TV</h1>
          {view.channels?.length > 0 && (
            <ChannelBar channels={view.channels} lists={view.lists} activeChannelId={channel?.id} playbackMode="live" guest
              onSelectChannel={selectChannel} onModalChange={setChannelSheet} />
          )}
        </>,
        bodyInert: channelSheet,
        player: <>
          <section className="ltv-player-stage">
            <div className="ltv-video-container" ref={containerRef}>
              {hls && (preparing || ended) && (
                <canvas ref={frameRef} className="ltv-guest-frame" hidden={!heldFrame} aria-hidden="true" />
              )}
              {preparing && hls && (
                <video
                  ref={mediaRef}
                  className={view.playing ? 'ltv-video-el' : 'ltv-video-el ltv-guest-prebuffer'}
                  aria-hidden={!view.playing}
                  tabIndex={view.playing ? 0 : undefined}
                  aria-label={`${channel.name} live feed`}
                  crossOrigin="anonymous" playsInline preload="auto"
                  disablePictureInPicture disableRemotePlayback
                  onCanPlay={() => controller.current?.buffered()}
                  onPlay={() => setPaused(false)}
                  onPause={() => setPaused(true)}
                  onError={() => controller.current?.streamError()}
                  onEnded={() => controller.current?.streamError()}
                />
              )}
              {iframeSrc && (
                <iframe ref={youtube.iframeRef} className="ltv-video-frame" src={iframeSrc} title={`${channel.name} Player`}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                  referrerPolicy="strict-origin-when-cross-origin" onLoad={() => setLoadedFrame(iframeSrc)}
                  onError={() => controller.current?.streamError()} />
              )}
              {ended ? (
                <div className={heldFrame ? 'ltv-guest-hold' : 'ltv-guest-slate'}>
                  {!heldFrame && channel && <>
                    {channelMark(channel, 'ltv-chip-tag', 'ltv-chip-logo', { ariaHidden: true })}
                    <strong>{channel.name}</strong>
                  </>}
                  <span>Preview ended</span>
                </div>
              ) : external && watchUrl ? (
                <div className="ltv-guest-external">
                  <a className="ltv-action-btn" href={watchUrl} target="_blank" rel="noopener noreferrer">Watch on YouTube</a>
                </div>
              ) : !view.playing ? <div className="ltv-video-skeleton ltv-guest-placeholder" aria-hidden="true" /> : null}
              {view.playing && hls ? (
                <>
                  <HlsControls player={player} containerRef={containerRef} muted={muted}
                    onToggleMute={() => player.requestMute(!muted)} label={channel.name} />
                  <LatestClaimStrip latest={latestVerdictClaim(claims)}
                    onSee={claimId => setFocusRequest(previous => ({ claimId, token: (previous?.token ?? 0) + 1 }))} />
                </>
              ) : null}
            </div>
          </section>
          {channel && renderNowPlaying({
            programTitle: channel.name, activeChannel: channel, playbackMode: 'live', hlsMode: hls, phone,
            playerError: null, streamError: view.problem === 'stream', labelFresh: Boolean(view.playing),
            keepCurated: Boolean(view.playing && (hls || channel.status === 'live')), ytOnly: external,
            nothingPlaying: !view.playing || !hls,
          })}
        </>,
        panel: <FactCheckPanel
          view={{ session }}
          channelName={channel?.name}
          preview={{ controls, endedActions, playing: view.playing && !paused && !muted }}
          isMuted={muted}
          focusRequest={focusRequest}
          onStop={() => controller.current?.stop()}
        />,
      })}
      {showAccount && (
        <GuestLiveTvDialog channel={accountChannel ?? channel} ended={ended} phone={phone}
          onAuthed={onAuthed} onForgotPassword={onForgotPassword} onDismiss={dismissAccount} />
      )}
    </main>
  );
}
