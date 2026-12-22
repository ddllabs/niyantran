import { useCallback, useEffect, useRef, useState } from 'react';
import { useHlsPlayer } from '../shell/liveTv/useHlsPlayer.js';
import { isElementCaptureSupported, isSupported, startCapture } from '../lib/factcheck/capture.js';
import { claimBadge, formatClock, kindTag, safeSourceUrl, sourceLabel } from '../shell/factcheck/factCheckText.js';
import { createGuestLiveTvPlayer } from './guestLiveTvPlayer.js';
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

function FactChecks({ claims, active }) {
  return (
    <section className="mkt-live-tv-checks" aria-labelledby="guest-fact-checks">
      <h2 id="guest-fact-checks">Fact checks</h2>
      {claims.length ? (
        <ol>
          {claims.map(claim => {
            const badge = claimBadge(!active && claim.status === 'pending' ? { ...claim, status: 'unchecked' } : claim);
            const tag = kindTag(claim, badge);
            return (
              <li key={claim.id}>
                <span className="mkt-live-tv-verdict">{badge.label}{tag && ' · ' + tag}</span>
                <p><strong>{claim.claim_en || claim.quote}</strong></p>
                {claim.reason && <p>{claim.reason}</p>}
                {Array.isArray(claim.sources) && (
                  <ul>
                    {claim.sources.map((source, index) => {
                      const url = safeSourceUrl(source?.url);
                      return url && <li key={index}><a href={url} target="_blank" rel="noreferrer">{sourceLabel({ ...source, url })}</a></li>;
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
      ) : <p>{active ? 'Claims will appear here as they are checked.' : 'No claims were saved for this preview.'}</p>}
    </section>
  );
}

export default function GuestLiveTvPlayerPage({ onSignIn, onSignUp }) {
  const [view, setView] = useState({ claims: [] });
  const [token, setToken] = useState('');
  const [challengeFailed, setChallengeFailed] = useState(false);
  const [challengeReset, setChallengeReset] = useState(0);
  const controller = useRef(null);
  const tokenRef = useRef('');
  const playerRef = useRef(null);
  const siteKey = import.meta.env.VITE_F556_TURNSTILE_SITE_KEY?.trim();
  const active = view.status === 'active';
  const ready = view.status === 'ready';
  const preparing = view.preparing && (ready || active);
  const showChallenge = ready && preparing && siteKey;
  const { mediaRef, getAudioTap } = useHlsPlayer(preparing, {
    src: view.source, autoPlay: false, onError: () => controller.current?.streamError(),
  });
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

  const countdown = active && view.seconds != null && (
    <p className="mkt-live-tv-countdown"><span>Time remaining</span> <span role="timer">{formatClock(view.seconds)}</span></p>
  );
  let statusText = messages[view.status] || 'Checking whether the Live TV preview is available…';
  if (ready && !siteKey) statusText = 'Verification is currently unavailable.';
  else if (view.problem === 'capture') {
    statusText = view.status === 'ended' ? 'The audio source disconnected. Playback and checking have stopped.'
      : shareTab ? 'Audio could not connect. Select this tab and enable tab audio in the sharing prompt.'
      : 'The video’s audio could not connect. Try again to start checking.';
  } else if (view.problem === 'stream') statusText = 'The live feed could not play.';
  else if (view.problem === 'checking') statusText = 'Some audio or claims could not be checked.';
  else if (view.playBlocked) statusText = 'Select Play video to start playback.';
  else if (view.playing) statusText = 'Live fact-checking is on.';
  else if (view.starting) statusText = 'Connecting audio and starting fact-checking…';
  else if (showChallenge && (challengeFailed || view.problem === 'challenge') && !token) statusText = 'Complete verification to continue.';
  else if (preparing && !view.buffered) statusText = 'Preparing the live feed…';
  else if (preparing && shareTab) statusText = 'In the sharing prompt, select this tab and enable tab audio.';
  else if (active) statusText = 'Your preview is already running. Resume with the remaining time.';

  return (
    <main className="mkt-wrap mkt-live-tv">
      <h1>Live TV preview</h1>
      <div className="mkt-live-tv-content">
        <div>
          <section className="mkt-live-tv-channel" aria-labelledby="guest-channel">
            <div hidden={view.playing}>
              <h2 id="guest-channel">Sansad TV 1</h2>
              <p>Lok Sabha</p>
            </div>
            {preparing && (
              <video
                ref={mediaRef}
                className={view.playing ? undefined : 'mkt-live-tv-video-preparing'}
                aria-hidden={!view.playing}
                aria-label="Sansad TV 1 live feed"
                crossOrigin="anonymous" playsInline preload="auto" controls={Boolean(view.playing)}
                disablePictureInPicture disableRemotePlayback
                onCanPlay={() => controller.current?.buffered()}
                onError={() => controller.current?.streamError()}
                onEnded={() => controller.current?.streamError()}
              />
            )}
          </section>
          {countdown}
          <p id="guest-preview-status" role="status">{statusText}</p>
          {showChallenge && (
            <Challenge
              key={(view.challengeVersion || 0) + ':' + challengeReset}
              siteKey={siteKey} onToken={updateToken} onFailure={challengeError}
            />
          )}
          <div className="mkt-live-tv-actions">
            {(view.status === undefined || ((ready || active) && !preparing)) && (
              <button type="button" className="mkt-cta" aria-describedby="guest-preview-status"
                onClick={() => controller.current?.prepare()} disabled={!active && (!ready || !siteKey)}>
                {active ? 'Resume preview' : 'Start 5-minute preview'}
              </button>
            )}
            {preparing && !view.playing && !view.playBlocked && (
              <button type="button" className="mkt-cta" aria-describedby="guest-preview-status"
                onClick={() => controller.current?.begin(() => tokenRef.current, shareTab)}
                disabled={!view.buffered || view.starting || (!active && !token)}>
                {shareTab ? 'Share tab audio' : active ? 'Resume playback' : 'Start preview'}
              </button>
            )}
            {view.playBlocked && (
              <button type="button" className="mkt-cta" onClick={() => controller.current?.play()}>Play video</button>
            )}
            {active && <button type="button" className="mkt-cta ghost" onClick={() => controller.current?.stop()}>Stop preview</button>}
            {showChallenge && challengeFailed && (
              <button type="button" className="mkt-cta ghost" onClick={retryChallenge}>Retry verification</button>
            )}
            {['expired', 'ended'].includes(view.status) && (
              <div className="mkt-live-tv-actions" role="group" aria-label="Continue on Sansad TV 1">
                <button type="button" className="mkt-cta" onClick={onSignIn}>Sign in</button>
                <button type="button" className="mkt-cta ghost" onClick={onSignUp}>Sign up</button>
              </div>
            )}
            {['refresh_required', 'unavailable', 'rate_limited'].includes(view.status) && (
              <button type="button" className="mkt-cta ghost" onClick={() => location.reload()}>Reload page</button>
            )}
          </div>
        </div>
        {(active || view.claims.length > 0 || ['ended', 'expired'].includes(view.status)) && <FactChecks claims={view.claims} active={active} />}
      </div>
    </main>
  );
}
