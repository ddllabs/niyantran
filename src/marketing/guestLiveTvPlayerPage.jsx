import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useHlsPlayer } from '../shell/liveTv/useHlsPlayer.js';
import { isElementCaptureSupported, isSupported, startCapture } from '../lib/factcheck/capture.js';
import { linkClaims, rebuildTranscript } from '../lib/factcheck/transcriptLines.js';
import { FactCheckPanel } from '../shell/factcheck/FactCheckPanel.jsx';
import { LatestClaimStrip } from '../shell/factcheck/LatestClaimStrip.jsx';
import { latestVerdictClaim } from '../shell/factcheck/claimFilter.js';
import { HlsControls } from '../shell/liveTv/HlsControls.jsx';
import { renderLiveTvLayout, useLiveTvPhone } from '../shell/liveTv/LiveTvLayout.jsx';
import { renderNowPlaying } from '../shell/liveTv/NowPlaying.jsx';
import { createGuestLiveTvPlayer, GUEST_PREVIEW_MINUTES } from './guestLiveTvPlayer.js';
import Challenge from './guestLiveTvPlayerChallenge.jsx';

const messages = {
  ready: 'Watch up to five minutes of Live TV with fact-checking.',
  expired: 'Your five-minute preview has ended.',
  ended: 'Your Live TV preview has ended.',
  disabled: 'The Live TV preview is currently unavailable.',
  budget_exhausted: 'Today’s Live TV preview limit has been reached.',
  rate_limited: 'Too many preview requests. Try again later.',
  refresh_required: 'Reload this page to reconnect to the preview.',
  unavailable: 'The Live TV preview is currently unavailable.',
};

const CHANNEL = {
  id: 'sansad-tv',
  name: 'Sansad TV 1 · Lok Sabha',
  short: 'STV1',
  color: '#1B365D',
  lang: 'Hindi · English',
  category: 'NEWS',
  sourceCredit: 'Sansad TV via NIC webcast',
  sourceUrl: 'https://webcast.gov.in/',
};
const EMPTY = [];

export default function GuestLiveTvPlayerPage({ onSignIn, onSignUp }) {
  const [view, setView] = useState({ claims: EMPTY, lines: EMPTY });
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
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
  const showChallenge = ready && preparing && siteKey;
  const player = useHlsPlayer(preparing, {
    src: view.source, autoPlay: false, onError: () => controller.current?.streamError(), onMutedChange: setMuted,
  });
  const { mediaRef, getAudioTap } = player;
  const shareTab = view.buffered && !isElementCaptureSupported(mediaRef.current) && isSupported();
  playerRef.current = { mediaRef, getAudioTap };

  useEffect(() => {
    const instance = createGuestLiveTvPlayer({
      changed: setView, capture: startCapture,
      getMedia: () => playerRef.current.mediaRef.current,
      getTap: () => playerRef.current.getAudioTap(),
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

  const ended = view.status === 'ended' || view.status === 'expired';
  const lines = useMemo(() => rebuildTranscript(
    view.lines.map(line => ({ ...line, start_ms: line.seq })),
    { startedAt: view.startedAt, videoKind: 'live' },
  ), [view.lines, view.startedAt]);
  const claims = useMemo(() => linkClaims(view.claims, lines).map(claim => (
    !active && claim.status === 'pending' ? { ...claim, status: 'unchecked' } : claim
  )), [view.claims, lines, active]);
  const session = {
    status: active ? 'running' : ended || claims.length > 0 || lines.length > 0 ? 'ended' : 'idle',
    minutesBought: GUEST_PREVIEW_MINUTES,
    secondsLeft: view.seconds,
    startedAt: view.startedAt,
    videoKind: 'live',
    claims,
    transcript: lines,
  };
  let statusText = messages[view.status] || 'Checking whether the Live TV preview is available…';
  if (ready && !siteKey) statusText = 'Verification is currently unavailable.';
  else if (view.problem === 'capture') {
    statusText = view.status === 'ended' ? 'The audio source disconnected. Playback and checking have stopped.'
      : shareTab ? 'Audio could not connect. Select this tab and enable tab audio in the sharing prompt.'
      : 'The video’s audio could not connect. Try again to start checking.';
  } else if (view.problem === 'stream') statusText = 'The live feed could not play.';
  else if (view.problem === 'checking') statusText = 'Some audio or claims could not be checked.';
  else if (view.playBlocked) statusText = 'Select Play video to start playback.';
  else if (view.playing && paused) statusText = 'Video is paused. Preview time is still running.';
  else if (view.playing && muted) statusText = 'Unmute the video to hear the feed.';
  else if (view.playing) statusText = 'Live fact-checking is on.';
  else if (view.starting) statusText = 'Connecting audio and starting fact-checking…';
  else if (showChallenge && (challengeFailed || view.problem === 'challenge') && !token) statusText = 'Complete verification to continue.';
  else if (preparing && !view.buffered) statusText = 'Preparing the live feed…';
  else if (preparing && shareTab) statusText = 'In the sharing prompt, select this tab and enable tab audio.';
  else if (active) statusText = 'Your preview is already running. Resume with the remaining time.';

  const controls = (
    <div className="fc-idle ltv-guest-preview-controls">
      <p id="guest-preview-status" role="status">{statusText}</p>
      {showChallenge && (
        <Challenge
          key={(view.challengeVersion || 0) + ':' + challengeReset}
          siteKey={siteKey} onToken={updateToken} onFailure={challengeError}
        />
      )}
      <div className="fc-actions">
        {(view.status === undefined || ((ready || active) && !preparing)) && (
          <button type="button" className="ltv-action-btn primary fc-btn" aria-describedby="guest-preview-status"
            onClick={() => controller.current?.prepare()} disabled={!active && (!ready || !siteKey)}>
            {active ? 'Resume preview' : 'Start 5-minute preview'}
          </button>
        )}
        {preparing && !view.playing && !view.playBlocked && (
          <button type="button" className="ltv-action-btn primary fc-btn" aria-describedby="guest-preview-status"
            onClick={() => controller.current?.begin(() => tokenRef.current, shareTab)}
            disabled={!view.buffered || view.starting || (!active && !token)}>
            {shareTab ? 'Share tab audio' : active ? 'Resume playback' : 'Start preview'}
          </button>
        )}
        {view.playBlocked && (
          <button type="button" className="ltv-action-btn primary fc-btn" onClick={() => controller.current?.play()}>Play video</button>
        )}
        {showChallenge && challengeFailed && (
          <button type="button" className="ltv-action-btn fc-btn" onClick={retryChallenge}>Retry verification</button>
        )}
        {['refresh_required', 'unavailable', 'rate_limited'].includes(view.status) && (
          <button type="button" className="ltv-action-btn fc-btn" onClick={() => location.reload()}>Reload page</button>
        )}
      </div>
    </div>
  );
  const endedActions = ended ? (
    <>
      <button type="button" className="ltv-action-btn fc-btn" onClick={onSignIn}>Sign in</button>
      <button type="button" className="ltv-action-btn primary fc-btn" onClick={onSignUp}>Sign up</button>
    </>
  ) : null;

  return (
    <main className="ltv-page ltv-page--guest" aria-labelledby="guest-live-tv-title" data-landpage="page">
      {renderLiveTvLayout({
        channelBar: <h1 className="ltv-guest-title" id="guest-live-tv-title">Live TV preview</h1>,
        player: <>
          <section className="ltv-player-stage">
            <div className="ltv-video-container" ref={containerRef}>
              {preparing && (
                <video
                  ref={mediaRef}
                  className={view.playing ? 'ltv-video-el' : 'ltv-video-el ltv-guest-prebuffer'}
                  aria-hidden={!view.playing}
                  tabIndex={view.playing ? 0 : undefined}
                  aria-label="Sansad TV 1 live feed"
                  crossOrigin="anonymous" playsInline preload="auto"
                  disablePictureInPicture disableRemotePlayback
                  onCanPlay={() => controller.current?.buffered()}
                  onPlay={() => setPaused(false)}
                  onPause={() => setPaused(true)}
                  onError={() => controller.current?.streamError()}
                  onEnded={() => controller.current?.streamError()}
                />
              )}
              {!view.playing && <div className="ltv-video-skeleton ltv-guest-placeholder" aria-hidden="true" />}
              {view.playing ? (
                <>
                  <HlsControls player={player} containerRef={containerRef} muted={muted}
                    onToggleMute={() => player.requestMute(!muted)} label={CHANNEL.name} />
                  <LatestClaimStrip latest={latestVerdictClaim(claims)}
                    onSee={claimId => setFocusRequest(previous => ({ claimId, token: (previous?.token ?? 0) + 1 }))} />
                </>
              ) : null}
            </div>
          </section>
          {renderNowPlaying({
            programTitle: CHANNEL.name, activeChannel: CHANNEL, playbackMode: 'live', hlsMode: true, phone,
            playerError: null, streamError: view.problem === 'stream', labelFresh: Boolean(view.playing),
            keepCurated: Boolean(view.playing),
          })}
        </>,
        panel: <FactCheckPanel
          view={{ session }}
          channelName={CHANNEL.name}
          preview={{ controls, endedActions, playing: view.playing && !paused && !muted }}
          isMuted={muted}
          focusRequest={focusRequest}
          onStop={() => controller.current?.stop()}
        />,
      })}
    </main>
  );
}
