// The lower tabs (Channel Videos / schedule / archive / My sessions) and their content (markup moved out of
// LiveTvPage.jsx unchanged). A plain function called from the page, not a component, so the page's element tree is
// exactly what it was.
import { PastSessions } from '../factcheck/PastSessions.jsx';

export function renderLowerTabs({
  tabs, shownTab, setActiveTab, scheduleLoading, scheduleError, schedule, channelsLoading, activeChannel, videosLoading, videosError, videos, activeVideo, playbackMode, handlePlayVideo, handleOpenDesk, archiveLoading, archiveError, archive, selectedBroadcastId, handlePlayArchive, factCheckOffered, factCheck, pastChannels,
}) {
  return (
    <div className="ltv-lower">
    {/* F61 (F171 B15): real tabs: one tab stop, arrows, Home and End move between them. */}
    <div className="ltv-deck-tabs" role="tablist" aria-label="Live TV Modules">
      {tabs.map(([id, label], index, all) => (
        <button
          type="button"
          key={id}
          id={`ltv-tab-${id}`}
          role="tab"
          aria-selected={shownTab === id}
          aria-controls="ltv-tab-panel"
          tabIndex={shownTab === id ? 0 : -1}
          className={`ltv-tab-btn${shownTab === id ? ' active' : ''}`}
          onClick={() => setActiveTab(id)}
          onKeyDown={(e) => {
            const keys = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: all.length - 1 };
            if (!(e.key in keys)) return;
            e.preventDefault();
            const next = all[(keys[e.key] + all.length) % all.length][0];
            setActiveTab(next);
            e.currentTarget.parentElement?.querySelector(`#ltv-tab-${next}`)?.focus();
          }}
        >
          {label}
        </button>
      ))}
    </div>

    {/* Tab Content */}
    <div className="ltv-tab-content" id="ltv-tab-panel" role="tabpanel" aria-labelledby={`ltv-tab-${shownTab}`}>
      {shownTab === 'schedule' && (
        <div className="ltv-schedule-list">
          {scheduleLoading ? (
            <div className="ltv-loading-spinner">
              <span className="ltv-spinner-circle" /> Loading broadcast schedule...
            </div>
          ) : scheduleError ? (
            <div className="ltv-empty-msg">Schedule error: {scheduleError}</div>
          ) : schedule.length === 0 ? (
            <div className="ltv-empty-msg">Schedule not published.</div>
          ) : (
            schedule.map((item) => (
              <div
                key={item.id}
                className={`ltv-schedule-item${item.isLive ? ' is-live' : ''}`}
              >
                <div className="ltv-schedule-time">
                  {item.startTime} &ndash; {item.endTime}
                </div>
                <div className="ltv-schedule-details">
                  <h4>
                    {item.title}
                    {item.isLive && <span className="ltv-badge-onair">ON AIR</span>}
                  </h4>
                  <p>{item.description}</p>
                </div>
                {item.deskId && (
                  <button
                    type="button"
                    className="ltv-action-btn"
                    onClick={() => handleOpenDesk(item.deskId)}
                  >
                    View Desk &rarr;
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {shownTab === 'videos' && (
        <div className="ltv-videos-grid">
          {channelsLoading && !activeChannel ? (
            // No channel yet, so nothing can be said about its videos (not even that there are none).
            <div className="ltv-videos-skel" aria-hidden="true" />
          ) : videosLoading ? (
            <div className="ltv-loading-spinner">
              <span className="ltv-spinner-circle" /> Loading channel videos...
            </div>
          ) : videosError ? (
            <div className="ltv-empty-msg">Videos error: {videosError}</div>
          ) : videos.length === 0 ? (
            <div className="ltv-empty-msg">No recent videos available for this channel.</div>
          ) : (
            videos.map((vid) => {
              const vidId = vid.id || vid.videoId;
              const isSelected =
                activeVideo &&
                (activeVideo.id === vidId || activeVideo.videoId === vidId) &&
                playbackMode === 'video';
              return (
                <div
                  key={vidId || vid.title}
                  className={`ltv-video-card${isSelected ? ' is-selected' : ''}`}
                >
                  <div className="ltv-video-card-thumb-wrap">
                    {vid.thumbnail ? (
                      <img
                        src={vid.thumbnail}
                        alt={vid.title}
                        className="ltv-video-card-thumb"
                        loading="lazy"
                      />
                    ) : (
                      <div className="ltv-video-card-thumb-fallback">
                        <span>{vid.duration || 'VIDEO'}</span>
                      </div>
                    )}
                    {vid.duration ? <span className="ltv-video-card-badge">{vid.duration}</span> : null}
                  </div>
                  <div className="ltv-video-card-content">
                    <h4>{vid.title}</h4>
                    <div className="ltv-video-card-meta">
                      {vid.publishedAt ? (
                        <>
                          <span>{vid.publishedAt.split('T')[0]}</span>
                          <span>&bull;</span>
                        </>
                      ) : null}
                      <span>{vid.channelTitle || activeChannel?.name}</span>
                    </div>
                    {vid.description && (
                      <p className="ltv-video-card-desc">{vid.description}</p>
                    )}
                    <div className="ltv-player-controls" style={{ marginTop: '8px' }}>
                      <button
                        type="button"
                        className="ltv-action-btn primary"
                        onClick={() => handlePlayVideo(vid)}
                      >
                        Play Video
                      </button>
                    </div>
                </div>
              </div>
          );
          })
        )}
      </div>
      )}

      {shownTab === 'archive' && (
        <div className="ltv-archive-grid">
          {archiveLoading ? (
            <div className="ltv-loading-spinner">
              <span className="ltv-spinner-circle" /> Loading archived broadcasts...
            </div>
          ) : archiveError ? (
            <div className="ltv-empty-msg">Archive error: {archiveError}</div>
          ) : archive.length === 0 ? (
            <div className="ltv-empty-msg">No archived broadcasts.</div>
          ) : (
            archive.map((item) => {
              const isSelected =
                selectedBroadcastId === item.id && playbackMode === 'archive';
              return (
                <div
                  key={item.id}
                  className={`ltv-archive-card${isSelected ? ' is-selected' : ''}`}
                >
                  <div>
                    <h4>{item.title}</h4>
                    <div className="ltv-archive-meta">
                      <span>{item.date.split('T')[0]}</span>
                      <span>&bull;</span>
                      <span>{item.duration}</span>
                      <span>&bull;</span>
                      <span>{item.segment}</span>
                    </div>
                    <p>{item.summary}</p>
                    {item.topics && (
                      <div className="ltv-topics-wrap">
                        {item.topics.map((t, idx) => (
                          <span key={idx} className="ltv-topic-tag">
                            {t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="ltv-player-controls" style={{ marginTop: '8px' }}>
                    <button
                      type="button"
                      className="ltv-action-btn primary"
                      onClick={() => handlePlayArchive(item)}
                    >
                      Play Segment
                    </button>
                    {item.deskId && (
                      <button
                        type="button"
                        className="ltv-action-btn"
                        onClick={() => handleOpenDesk(item.deskId)}
                      >
                        Desk
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* F360/F366: the user's finished fact-check sessions are the "My sessions" tab. The section stays
          mounted (hidden) while another tab shows, as it was always mounted below the page, so it loads and
          reloads as before and an open delete question is not lost on a tab change. */}
      <div hidden={!factCheckOffered || shownTab !== 'sessions'}>
        <PastSessions userId={factCheck.view?.flag?.userId} enabled={factCheckOffered} sessionStatus={factCheck.view?.session?.status} channels={pastChannels} />
      </div>
    </div>
    </div>
  );
}
