// The cards the player stage shows instead of a video (markup moved out of LiveTvPage.jsx unchanged). Plain
// functions called from the page, not components, so the page's element tree is exactly what it was.
import { NEEDS_COMPUTER_CARD_TEXT, WINDOW_BLOCKED_TEXT, externalWindowText } from '../factcheck/factCheckText.js';
import { playerErrorMessage } from './youtubeLink.js';
import { SESSION_ACTIVE } from './sessionStatus.js';

// F493: `tabSharing` false (phones, Safari, Firefox): fact-check cannot hear this channel's own window there, so the
// card says it needs a computer and offers no "Watch on YouTube and fact-check"; the plain YouTube link stays.
export function renderYoutubeOnlyCard({
  activeChannel, externalWatch, sessionStatus, windowBlocked, knownLiveId, openYoutubeWindow, youtubeOnlyWatchUrl, tabSharing = true,
}) {
  if (!tabSharing) {
    return (
      <div className="ltv-offline-card" role="status">
        <h4>{activeChannel?.name} plays only on YouTube</h4>
        <p>Its owner does not allow it to play on other sites.</p>
        <p className="ltv-yt-note">{NEEDS_COMPUTER_CARD_TEXT}</p>
        <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', marginTop: '14px', flexWrap: 'wrap' }}>
          <a href={youtubeOnlyWatchUrl} target="_blank" rel="noopener noreferrer" className="ltv-action-btn primary" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            Watch on YouTube ↗
          </a>
        </div>
      </div>
    );
  }
  return (
    <div className="ltv-offline-card" role="status">
      <h4>{activeChannel?.name} plays only on YouTube</h4>
      {externalWatch && sessionStatus !== 'ended' && sessionStatus !== 'error' ? <p className="ltv-yt-note">{externalWindowText(activeChannel?.name)}</p> : <p>Its owner does not allow it to play on other sites.</p>}
      {windowBlocked ? <p className="ltv-yt-note" role="alert">{WINDOW_BLOCKED_TEXT}</p> : null}
      <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', marginTop: '14px', flexWrap: 'wrap' }}>
        {knownLiveId && !(externalWatch && SESSION_ACTIVE.has(sessionStatus)) ? (
          <button type="button" className="ltv-action-btn primary" onClick={openYoutubeWindow}>
            {externalWatch ? 'Open the YouTube window again' : 'Watch on YouTube and fact-check'}
          </button>
        ) : null}
        <a href={youtubeOnlyWatchUrl} target="_blank" rel="noopener noreferrer" className="ltv-action-btn primary" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          Watch on YouTube ↗
        </a>
      </div>
    </div>
  );
}

// 2026-12-03 round 2 (5), phones: a stream that fails shows one card in the app's colours (liveTv.css, .ltv-errcard):
// one plain sentence and one Try again, which does what the card's retry did before. Desktop keeps its card.
function phoneErrorCard(sentence, onTryAgain) {
  return (
    <div className="ltv-offline-card ltv-errcard" role="alert">
      <p className="ltv-errcard-text">{sentence}</p>
      <button type="button" className="ltv-action-btn primary ltv-errcard-btn" onClick={onTryAgain}>Try again</button>
    </div>
  );
}

export function renderHlsDownCard({
  activeChannel, streamError, hlsHintOffline, reloadHls, phone = false,
}) {
  if (phone) {
    const name = activeChannel?.name || 'This channel';
    return phoneErrorCard(streamError && !hlsHintOffline ? `${name}'s stream isn't answering.` : `${name} isn't streaming right now.`, reloadHls);
  }
  return (
    <div className="ltv-offline-card" role="alert">
      <h4>{streamError && !hlsHintOffline ? "The stream isn't answering" : `${activeChannel?.name} isn't streaming right now`}</h4>
      <p>{streamError && !hlsHintOffline ? `${activeChannel?.name}'s official stream did not respond.` : 'The official stream is not available at the moment.'}</p>
      <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', marginTop: '14px', flexWrap: 'wrap' }}>
        <a href={activeChannel?.channelUrl || 'https://www.youtube.com'} target="_blank" rel="noopener noreferrer" className="ltv-action-btn primary" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          Watch on YouTube ↗
        </a>
        <button type="button" className="ltv-action-btn" onClick={reloadHls}>Try again</button>
      </div>
    </div>
  );
}

export function renderConnectingCard({
  activeChannel, connectingLong, retryChannel,
}) {
  return (
    <div className="ltv-offline-card" role="status">
      <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" role="img" aria-label="Loading" className="ltv-connecting-icon"><path d="M12 3a9 9 0 1 0 9 9" strokeLinecap="round" /></svg>
      <p className="ltv-connecting-line">Connecting to {activeChannel?.name}…</p>
      {connectingLong ? (
        <button type="button" className="ltv-action-btn primary" onClick={retryChannel}>Reload feed</button>
      ) : null}
    </div>
  );
}

export function renderRefusedCard({
  refusedCode, refusedLiveId, externalWatchUrl,
}) {
  return (
    <div className="ltv-offline-card" role="alert">
      <h4>Can't play this video here</h4>
      <p>{playerErrorMessage(refusedCode)}</p>
      <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', marginTop: '14px', flexWrap: 'wrap' }}>
        <a href={refusedLiveId ? `https://www.youtube.com/watch?v=${refusedLiveId}` : externalWatchUrl} target="_blank" rel="noopener noreferrer" className="ltv-action-btn primary" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          Open on YouTube ↗
        </a>
      </div>
    </div>
  );
}

export function renderUnknownCard({
  activeChannel, externalWatchUrl, retryChannel,
}) {
  return (
    <div className="ltv-offline-card" role="status">
      <h4>Couldn't check {activeChannel?.name} right now</h4>
      <p>We could not find out whether it is on air. You can open it on YouTube or try again.</p>
      <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', marginTop: '14px', flexWrap: 'wrap' }}>
        <a href={externalWatchUrl} target="_blank" rel="noopener noreferrer" className="ltv-action-btn primary" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          Open on YouTube ↗
        </a>
        <button type="button" className="ltv-action-btn" onClick={retryChannel}>Try again</button>
      </div>
    </div>
  );
}

export function renderNotLiveCard({
  activeChannel, latestUpload, handlePlayVideo, externalWatchUrl, retryChannel,
}) {
  return (
    <div className="ltv-offline-card" role="status">
      <h4>No live stream found for {activeChannel?.name}</h4>
      {latestUpload ? (
        <p>Latest upload: “{latestUpload.title}”{latestUpload.duration ? ` · ${latestUpload.duration}` : ''}</p>
      ) : (
        <p>There is no video to play here right now.</p>
      )}
      <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', marginTop: '14px', flexWrap: 'wrap' }}>
        {latestUpload ? (
          <button type="button" className="ltv-action-btn primary" onClick={() => handlePlayVideo(latestUpload)}>Play latest video</button>
        ) : null}
        <a href={externalWatchUrl} target="_blank" rel="noopener noreferrer" className="ltv-action-btn" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          Open on YouTube ↗
        </a>
        {latestUpload ? null : (
          <button type="button" className="ltv-action-btn" onClick={retryChannel}>Reload</button>
        )}
      </div>
    </div>
  );
}

export function renderStreamOfflineCard({
  playbackMode, selectedArchiveItem, activeChannel, externalWatchUrl, setStreamError, setReloadKey, phone = false,
}) {
  if (phone) {
    const name = (playbackMode === 'archive' ? selectedArchiveItem?.title : activeChannel?.name) || 'This video';
    return phoneErrorCard(`${name} can't be played here right now.`, () => { setStreamError(false); setReloadKey((k) => k + 1); });
  }
  return (
    <div className="ltv-offline-card">
      <h4>Stream Offline or Protected</h4>
      <p>
        The external broadcast stream for{' '}
        {playbackMode === 'archive' ? selectedArchiveItem?.title : activeChannel?.name || 'this channel'}{' '}
        is currently unavailable or restricted for direct embedding.
      </p>
      <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', marginTop: '14px', flexWrap: 'wrap' }}>
        <a
          href={externalWatchUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="ltv-action-btn primary"
          style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
        >
          Watch on YouTube ↗
        </a>
        <button
          type="button"
          className="ltv-action-btn secondary"
          onClick={() => {
            setStreamError(false);
            setReloadKey((k) => k + 1);
          }}
        >
          Retry Broadcast Feed
        </button>
      </div>
    </div>
  );
}

export function renderLinkBlockedCard({
  playerError, externalWatchUrl,
}) {
  return (
    <div className="ltv-offline-card" role="alert">
      <h4>Can't play this video here</h4>
      <p>{playerErrorMessage(playerError)}</p>
      <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', marginTop: '14px', flexWrap: 'wrap' }}>
        <a href={externalWatchUrl} target="_blank" rel="noopener noreferrer" className="ltv-action-btn primary" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          Open on YouTube ↗
        </a>
      </div>
    </div>
  );
}

export function renderPausedCard({
  setIsPlaying,
}) {
  return (
    <div className="ltv-offline-card">
      <h4>Playback Paused</h4>
      <p>Click Play to resume stream.</p>
      <button
        type="button"
        className="ltv-action-btn primary"
        onClick={() => setIsPlaying(true)}
      >
        Play
      </button>
    </div>
  );
}
