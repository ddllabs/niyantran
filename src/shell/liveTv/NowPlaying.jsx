// Now playing: the tile, the title, the line, and the action buttons (markup moved out of LiveTvPage.jsx
// unchanged). A plain function called from the page, not a component, so the page's element tree is exactly what it was.
import { TABS } from '../../desks/tabs.js';
import { nowPlayingLine } from './channelView.js';
import { pastedVideoKind, isBlockingPlayerError } from './youtubeLink.js';
import { RELOAD_ARMED_TEXT } from './HlsControls.jsx';
import { channelMark } from './ChannelMark.jsx';

const TAB_IDS = new Set(TABS.map((t) => t.id));
// 2026-12-03: Open Desk names the desk by its tab label ("National"), not its id.
const TAB_LABEL = new Map(TABS.map((t) => [t.id, t.label]));

// F500 T2: `playerKind` is what the stage shows: 'iframe' (a YouTube player), 'hls' (the stream with its own bar) or
// 'card' (no video). On phones the page's Pause, Mute, Fullscreen and Reload Feed buttons are replaced by the YouTube
// row under the video or by the stream bar; they stay in the markup (CSS hides them up to 768px, class
// ltv-act--replaced) so the desktop row is exactly what it was.
const STAR = (
  <svg className="ltv-follow-star" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" />
  </svg>
);

// 2026-12-03 round 2 (6), phones: the badge row and the old line become one meta line, "Curated feed · Hindi · News":
// the state in words (with its dot), then the language and the kind, in words (no capitals or ids).
const word = (s) => (typeof s === 'string' && s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : '');
function phoneMeta({ playbackMode, streamError, hlsNoSrc, hlsHintOffline, hlsPlayedKey, frameKey, channelCard, ytOnly, liveSwitchedId, keepCurated, labelFresh, activeChannel, activeVideo, selectedArchiveItem, linkId, infoNow }) {
  if (linkId) return { tone: 'video', parts: ['YouTube link', infoNow?.isLive === true ? 'Live' : pastedVideoKind(infoNow) === 'recorded' ? 'Video' : ''] };
  if (playbackMode === 'video') return { tone: 'video', parts: ['Video', activeVideo?.duration, activeVideo?.publishedAt?.split('T')[0]] };
  if (playbackMode === 'archive') return { tone: 'archive', parts: ['Archive', selectedArchiveItem?.segment, selectedArchiveItem?.duration] };
  const state = streamError || hlsNoSrc || (hlsHintOffline && hlsPlayedKey !== frameKey) ? ['offline', 'Offline']
    : channelCard ? ['recent', { connecting: 'Connecting', unknown: "Can't check", refused: "Can't play here" }[channelCard] || 'No live stream']
      : ytOnly ? ['recent', 'On YouTube']
        : (liveSwitchedId || keepCurated) && labelFresh ? ['live', 'Live'] : ['recent', 'Curated feed'];
  return { tone: state[0], parts: [state[1], activeChannel?.lang, word(activeChannel?.category)] };
}

export function renderNowPlaying({
  preChannel, linkId, activeChannel, titleRef, programTitle, playbackMode, streamError, hlsNoSrc, hlsHintOffline, hlsPlayedKey, frameKey, channelCard, ytOnly, liveSwitchedId, keepCurated, labelFresh, activeVideo, selectedArchiveItem, infoNow, hlsMode, refusedLiveId, liveEmbedUrl, followNote, stoppedPlaying, playerError, handleReturnToLive, handleBackToChannels, externalWatchUrl, followed, toggleFollow, handleOpenDesk, nothingPlaying, setIsPlaying, isPlaying, applyMute, isMuted, toggleFullscreen, reloadFeed, reloadArmed = false, playerKind, phone = false, cardRetry = false, fcStatus = null,
}) {
  // Fix round A: on phones the Follow star is drawn at the top right, before the chips that wrap under the title, so it
  // is first in the keyboard order as well. From 769px (601px before F527 (1)) it keeps its old place, after Return to Live Feed.
  const follow = !linkId && activeChannel && toggleFollow ? (
    <button type="button" className="ltv-action-btn ltv-follow-btn" aria-label={`${followed ? 'Following' : 'Follow'} ${activeChannel.name}`} aria-pressed={followed} onClick={toggleFollow} title={followed ? 'Remove from My list' : 'Add to My list'}>
      {STAR}<span className="ltv-follow-label">{followed ? 'Following' : 'Follow'}</span>
    </button>
  ) : null;
  return (
    <div className="ltv-nowplaying" data-pending={preChannel ? 'true' : undefined}>
      {preChannel ? <span className="ltv-np-tile" aria-hidden="true" /> : linkId
        ? <span className="ltv-np-tile" style={{ background: '#c4302b' }} aria-hidden="true">YT</span>
        : channelMark(activeChannel, 'ltv-np-tile', 'ltv-np-logo', { ariaHidden: true })}
      <div className="ltv-program-info">
        <h3 tabIndex={-1} ref={titleRef}>{preChannel ? '\u00a0' : programTitle}</h3>
        {phone && !preChannel ? (() => {
          const meta = phoneMeta({ playbackMode, streamError, hlsNoSrc, hlsHintOffline, hlsPlayedKey, frameKey, channelCard, ytOnly, liveSwitchedId, keepCurated, labelFresh, activeChannel, activeVideo, selectedArchiveItem, linkId, infoNow });
          return <p className="ltv-np-meta"><span className={`ltv-np-dot ltv-np-dot--${meta.tone}`} aria-hidden="true" />{meta.parts.filter(Boolean).join(' · ')}</p>;
        })() : null}
        {preChannel ? <>
          <div className="ltv-np-badges" aria-hidden="true"><span className="ltv-recent-badge"><span className="ltv-recent-dot" /> CURATED FEED</span></div>
          <p className="ltv-np-line" aria-hidden="true">{'\u00a0'}</p>
        </> : <>
        <div className="ltv-np-badges">
        {playbackMode === 'live' ? (
          streamError || hlsNoSrc || (hlsHintOffline && hlsPlayedKey !== frameKey) ? (
            <span className="ltv-offline-badge">
              <span className="ltv-offline-dot" /> OFFLINE
            </span>
          ) : channelCard ? (
            <span className="ltv-recent-badge">
              <span className="ltv-recent-dot" /> {channelCard === 'connecting' ? 'CONNECTING' : channelCard === 'unknown' ? "CAN'T CHECK" : channelCard === 'refused' ? "CAN'T PLAY HERE" : 'NO LIVE STREAM FOUND'}
            </span>
          ) : ytOnly ? (
            <span className="ltv-recent-badge">
              <span className="ltv-recent-dot" /> ON YOUTUBE
            </span>
          ) : (liveSwitchedId || keepCurated) && labelFresh ? (
            <span className="ltv-live-badge">
              <span className="ltv-live-dot" /> LIVE FEED
            </span>
          ) : (
            <span className="ltv-recent-badge">
              <span className="ltv-recent-dot" /> CURATED FEED
            </span>
          )
        ) : playbackMode === 'link' ? (
          <span className="ltv-video-playback-badge">
            <span className="ltv-video-dot" /> YOUTUBE LINK
          </span>
        ) : playbackMode === 'video' ? (
          <span className="ltv-video-playback-badge">
            <span className="ltv-video-dot" /> VIDEO PLAYBACK
          </span>
        ) : (
          <span className="ltv-archive-badge">
            <span className="ltv-archive-dot" /> ARCHIVE PLAYBACK
          </span>
        )}
        {playbackMode === 'archive' && selectedArchiveItem && (
          <span className="ltv-archive-pill">
            {selectedArchiveItem.duration} &bull; {selectedArchiveItem.date?.split('T')[0]}
          </span>
        )}
        {playbackMode === 'video' && activeVideo && (
          <span className="ltv-archive-pill">
            {[activeVideo.duration, activeVideo.publishedAt?.split('T')[0]].filter(Boolean).join(' • ')}
          </span>
        )}
        {playbackMode === 'live' && (
          <span className="ltv-viewer-metric">
            {activeChannel?.viewers != null
              ? `● ${activeChannel.viewers.toLocaleString()} viewers`
              : ''}
          </span>
        )}
        </div>
        <p className="ltv-np-line">
          {linkId ? (
            ['YouTube link', infoNow?.isLive === true ? 'Live' : pastedVideoKind(infoNow) === 'recorded' ? 'Video' : ''].filter(Boolean).join(' · ')
          ) : playbackMode === 'archive' ? (
            <>
              Segment: {selectedArchiveItem?.segment || 'General'} &bull; Duration:{' '}
              {selectedArchiveItem?.duration || 'Full'} &bull; Date:{' '}
              {selectedArchiveItem?.date?.split('T')[0] || ''}
            </>
          ) : (
            nowPlayingLine({ mode: playbackMode, channel: activeChannel })
          )}
        </p>
        {hlsMode && activeChannel.sourceCredit ? (
          <p className="ltv-np-credit">
            Source: {/^https?:\/\//i.test(activeChannel.sourceUrl || '')
              ? <a href={activeChannel.sourceUrl} target="_blank" rel="noopener noreferrer">{activeChannel.sourceCredit}</a>
              : activeChannel.sourceCredit}
          </p>
        ) : null}
        {playbackMode === 'live' && refusedLiveId && liveEmbedUrl ? (
          <p className="ltv-refused-note" role="status">
            {activeChannel?.name}'s live stream can't be played here.{' '}
            <a href={`https://www.youtube.com/watch?v=${refusedLiveId}`} target="_blank" rel="noopener noreferrer">Open on YouTube</a>
          </p>
        ) : null}
        {followNote ? <p className="ltv-follow-note" role="status">{followNote}</p> : null}
        {stoppedPlaying ? <p className="ltv-stopped-note" role="status">This video stopped playing here. End the fact-check to get unused minutes back.</p> : null}
        {(linkId || playbackMode === 'live') && playerError !== null && !isBlockingPlayerError(playerError) ? (
          <p className="ltv-np-note" role="status">The player reported a problem with this video.</p>
        ) : null}
        {playbackMode === 'archive' && selectedArchiveItem?.topics && (
          <div className="ltv-topics-wrap">
            {selectedArchiveItem.topics.map((t, idx) => (
              <span key={idx} className="ltv-topic-tag">
                {t}
              </span>
            ))}
          </div>
        )}
        </>}
      </div>
      {preChannel ? (
        // The buttons a channel that plays in the page shows, as blank buttons of their own size (not focusable).
        <div className="ltv-player-controls" aria-hidden="true">
          {['Follow', 'Pause', 'Unmute', 'Fullscreen', 'Reload Feed'].map((label) => <button type="button" key={label} className="ltv-action-btn" disabled tabIndex={-1}>{label}</button>)}
        </div>
      ) : <div className="ltv-player-controls">
        {/* 2026-12-03: a running fact-check's status for a YouTube player, which may have nothing of ours over it
            (LiveTvPage.jsx, claimsUnder). Shown from 769px only; on phones the YouTube row's chip says it (liveTv.css). */}
        {fcStatus ? <span className={fcStatus.quiet ? 'ltv-np-fcstatus ltv-np-fcstatus--quiet' : 'ltv-np-fcstatus'}><span className="ltv-fcpill-dot" aria-hidden="true" />{fcStatus.text}</span> : null}
        {phone ? follow : null}
        {playbackMode === 'archive' && (
          <button
            type="button"
            className="ltv-action-btn ltv-return-live-btn"
            onClick={handleReturnToLive}
            title="Return to Live Broadcast stream"
          >
            Return to Live Feed
          </button>
        )}
        {linkId && (
          <>
            <button type="button" className="ltv-action-btn ltv-return-live-btn" onClick={handleBackToChannels} title="Back to the channels">
              Back to channels
            </button>
            <a href={externalWatchUrl} target="_blank" rel="noopener noreferrer" className="ltv-action-btn" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}>
              Watch on YouTube ↗
            </a>
          </>
        )}
        {phone ? null : follow}
        {/* 2026-12-03 round 2 (6): on phones a compact text button, "Open National desk"; desktop as it was. */}
        {!linkId && handleOpenDesk && activeChannel?.deskId && TAB_IDS.has(activeChannel.deskId) && (phone ? (
          <button
            type="button"
            className="ltv-action-btn ltv-np-desk"
            onClick={() => handleOpenDesk(activeChannel.deskId)}
            title={`Open the ${TAB_LABEL.get(activeChannel.deskId)} desk`}
          >
            {`Open ${TAB_LABEL.get(activeChannel.deskId)} desk`}
          </button>
        ) : (
          <button
            type="button"
            className="ltv-action-btn primary"
            onClick={() => handleOpenDesk(activeChannel.deskId)}
            title={`Open the ${TAB_LABEL.get(activeChannel.deskId)} desk`}
          >
            Open Desk: {TAB_LABEL.get(activeChannel.deskId)}
          </button>
        ))}
        {nothingPlaying || hlsMode ? null : (
        <>
        <button
          type="button"
          className="ltv-action-btn ltv-act--replaced"
          onClick={() => setIsPlaying((p) => !p)}
          title={isPlaying ? 'Pause Playback' : 'Play Stream'}
        >
          {isPlaying ? 'Pause' : 'Play'}
        </button>
        <button
          type="button"
          className="ltv-action-btn ltv-act--replaced"
          onClick={() => applyMute(!isMuted)}
          title={isMuted ? 'Unmute Player' : 'Mute Player'}
        >
          {isMuted ? 'Unmute' : 'Mute'}
        </button>
        <button
          type="button"
          className="ltv-action-btn ltv-act--replaced"
          onClick={toggleFullscreen}
          title="Fullscreen"
        >
          Fullscreen
        </button>
        </>
        )}
        {/* F503: `reloadFeed` is the page's two-tap press while a phone session runs; armed, the button says so.
            2026-12-03 round 2 (5): on phones a stream error card carries its own Try again (`cardRetry`), so this
            second button is not drawn there. */}
        {!reloadFeed || (phone && cardRetry) ? null : <button
          type="button"
          className={`ltv-action-btn${playerKind === 'card' ? '' : ' ltv-act--replaced'}`}
          onClick={reloadFeed}
          title={reloadArmed ? RELOAD_ARMED_TEXT : 'Reload Live Feed'}
          data-armed={reloadArmed ? 'true' : undefined}
        >
          {reloadArmed ? RELOAD_ARMED_TEXT : 'Reload Feed'}
        </button>}
      </div>}
    </div>
  );
}
