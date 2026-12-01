/**
 * MobileHeader: the app's one top bar on phones (under 768 px; mobileNav.css).
 *
 * - Left: the menu button (desks and navigation).
 * - While the AI chat is open, the rest of the bar is the chat's own controls: model, new chat and more
 *   (F433). AiPanel portals them into `aiSlotRef`, so there is one bar, not a header above a header.
 * - Otherwise: the site logo on the right.
 *
 * F433 retired the Chat | Work switch: an answer's sources open from the answer itself.
 */
export default function MobileHeader({
  aiOpen = false,
  aiSlotRef,
  onOpenNav,
  navOpen = false, // F511: the desk drawer is open; the menu button closes it again
  onLiveTv,
  onWarmLiveTv,
  liveTvOpen = false,
  lang = 'en',
}) {
  const hi = lang === 'hi';

  return (
    <header className={`nter-mobile-header${aiOpen ? ' is-ai' : ''}`} role="banner" aria-label={hi ? 'मोबाइल हेडर' : 'Mobile Header'}>
      <button
        type="button"
        className="nter-mob-hamburger"
        onClick={onOpenNav}
        aria-label={navOpen ? (hi ? 'नेविगेशन मेनू बंद करें' : 'Close navigation menu') : (hi ? 'नेविगेशन मेनू खोलें' : 'Open navigation menu')}
        aria-expanded={navOpen}
        aria-controls={navOpen ? 'desk-rail' : undefined}
        title={hi ? 'नेविगेशन मेनू' : 'Navigation menu'}
        data-testid="mob-hamburger-btn"
      >
        <span className="nter-mob-hamburger-bar" />
        <span className="nter-mob-hamburger-bar" />
        <span className="nter-mob-hamburger-bar" />
      </button>

      {/* The AI chat's controls, while it is open (filled by AiPanel through a portal). */}
      <div className="nter-mob-ai-slot" ref={aiSlotRef} hidden={!aiOpen} data-testid="mob-ai-slot" />

      {aiOpen ? null : (
        <div className="nter-mob-header-right">
          {/* F479: the top bar's LIVE TV button is hidden on phones, so it lives here. */}
          {onLiveTv ? (
            <button
              type="button"
              className="nter-mob-livetv"
              onClick={onLiveTv}
              onPointerDown={onWarmLiveTv}
              onFocus={onWarmLiveTv}
              aria-label={hi ? 'लाइव टीवी' : 'Live TV'}
              aria-current={liveTvOpen ? 'page' : undefined}
              data-testid="mob-livetv-btn"
            >
              <span className="live-dot" aria-hidden="true" />
              {hi ? 'लाइव' : 'LIVE TV'}
            </button>
          ) : null}
          <div className="nter-mob-brand-mark" title="Niyantran Terminal" data-testid="mob-brand-logo">
            <img src="/brand/logo-128.webp" alt="NTER" width="28" height="28" />
          </div>
        </div>
      )}
    </header>
  );
}
