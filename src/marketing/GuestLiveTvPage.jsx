import { lazy, Suspense } from 'react';
import './guestLiveTv.css';

const GuestLiveTvPlayerPage = lazy(() => import('./guestLiveTvPlayerPage.jsx'));

export default function GuestLiveTvPage(props) {
  return (
    <Suspense fallback={
      <main className="ltv-page ltv-page--guest" aria-labelledby="guest-live-tv-title">
        <div className="mkt-wrap">
          <h1 className="ltv-guest-title" id="guest-live-tv-title">Live TV preview</h1>
          <p role="status">Loading Live TV…</p>
        </div>
      </main>
    }>
      <GuestLiveTvPlayerPage {...props} />
    </Suspense>
  );
}
