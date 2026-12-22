import { lazy, Suspense } from 'react';
import './guestLiveTv.css';

const GuestLiveTvPlayerPage = lazy(() => import('./guestLiveTvPlayerPage.jsx'));

export default function GuestLiveTvPage(props) {
  return (
    <Suspense fallback={
      <main className="mkt-wrap mkt-live-tv">
        <h1>Live TV preview</h1>
        <section className="mkt-live-tv-channel" aria-labelledby="guest-channel">
          <h2 id="guest-channel">Sansad TV 1</h2>
          <p>Lok Sabha</p>
        </section>
        <p id="guest-preview-status">Checking whether the Live TV preview is available…</p>
        <button type="button" className="mkt-cta" aria-describedby="guest-preview-status" disabled>Start 5-minute preview</button>
      </main>
    }>
      <GuestLiveTvPlayerPage {...props} />
    </Suspense>
  );
}
