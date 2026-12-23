import { ArrowLeft } from 'lucide-react';

/** The compact header hands its controls to the chat while the bottom navigation is hidden. */
export default function MobileHeader({
  aiOpen = false,
  aiSlotRef,
  aiBackLabel,
  onAiBack,
  onOpenNav,
  navOpen = false, // F511: the desk drawer is open; the menu button closes it again
  onLiveTv,
  onWarmLiveTv,
  liveTvOpen = false,
  lang = 'en',
}) {
  const hi = lang === 'hi';
  const hasSourceBack = Boolean(aiBackLabel && onAiBack);
  const navLabel = navOpen
    ? (hi ? 'नेविगेशन मेनू बंद करें' : 'Close navigation menu')
    : (hi ? 'नेविगेशन मेनू खोलें' : 'Open navigation menu');

  return (
    <header className={`nter-mobile-header${aiOpen ? ' is-ai' : ''}`} role="banner" aria-label={hi ? 'मोबाइल हेडर' : 'Mobile Header'}>
      {aiOpen ? (
        <button
          type="button"
          className="nter-mob-hamburger"
          onClick={hasSourceBack ? onAiBack : onOpenNav}
          aria-label={hasSourceBack ? aiBackLabel : navLabel}
          aria-expanded={hasSourceBack ? undefined : navOpen}
          aria-controls={!hasSourceBack && navOpen ? 'desk-rail' : undefined}
          title={hasSourceBack ? aiBackLabel : navLabel}
          data-testid={hasSourceBack ? 'mob-ai-back-btn' : 'mob-hamburger-btn'}
        >
          {hasSourceBack ? <ArrowLeft size={22} aria-hidden="true" /> : (
            <>
              <span className="nter-mob-hamburger-bar" />
              <span className="nter-mob-hamburger-bar" />
              <span className="nter-mob-hamburger-bar" />
            </>
          )}
        </button>
      ) : (
        <div className="nter-mob-brand-mark" title="Niyantran Terminal" data-testid="mob-brand-logo">
          <img src="/brand/logo-128.webp" alt="NTER" width="28" height="28" />
        </div>
      )}

      {/* The AI chat's controls, while it is open (filled by AiPanel through a portal). */}
      <div className="nter-mob-ai-slot" ref={aiSlotRef} hidden={!aiOpen} data-testid="mob-ai-slot" />

      {!aiOpen && onLiveTv && (
        <div className="nter-mob-header-right">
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
        </div>
      )}
    </header>
  );
}
