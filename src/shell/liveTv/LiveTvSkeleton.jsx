// What the shell shows while Live TV's code downloads: the page's own frame (same classes, so the same grid area,
// the bar row at its fixed height and the 16:9 video box), so nothing moves when the page takes its place.
export function LiveTvSkeleton() {
  return (
    <section className="ltv-page ltv-page--loading" aria-label="Live TV">
      <div className="ltv-main">
        <div className="ltv-grid">
          <div className="ltv-barwrap has-bar"><div className="ltv-barskel" aria-hidden="true" /></div>
          <div className="ltv-linkbar ltv-linkbar--pending" aria-hidden="true" />
          <div className="ltv-body">
            <div className="ltv-split">
              <div className="ltv-videocol">
                <section className="ltv-player-stage">
                  <div className="ltv-video-container">
                    <div className="ltv-video-skeleton" role="status"><span className="ltv-sr-only">Loading Live TV</span></div>
                  </div>
                </section>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
