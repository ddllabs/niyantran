import './guestLiveTv.css';

export default function GuestLiveTvPage() {
  return (
    <main className="mkt-wrap mkt-live-tv">
      <h1>Live TV preview</h1>
      <section className="mkt-live-tv-channel" aria-labelledby="guest-channel">
        <h2 id="guest-channel">Sansad TV 1</h2>
        <p>Lok Sabha</p>
      </section>
      <p id="guest-preview-status">The preview will include five minutes of Live TV with fact-checking. Playback is currently unavailable.</p>
      <button type="button" className="mkt-cta" aria-describedby="guest-preview-status" disabled>
        Start 5-minute preview
      </button>
    </main>
  );
}
