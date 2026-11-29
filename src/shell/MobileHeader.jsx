import { useId } from 'react';

/**
 * MobileHeader (Phase 2 / Step 1)
 *
 * Implements the shared mobile application header and navigation architecture
 * required by the approved NTER Lawyer mobile journey, matching Reference Images A, B, C, and D:
 * - Left: Hamburger menu trigger (opens navigation drawer/desks).
 * - Center: Centered segmented pill control [ Chat | Work ].
 * - Right: the site logo, in Chat and Work mode alike.
 * - Responsive safe-area padding and zero horizontal overflow.
 */
export default function MobileHeader({
  activeMode = 'chat', // 'chat' | 'work'
  onModeChange,
  onOpenNav,
  lang = 'en',
}) {
  const isWork = activeMode === 'work';
  const hi = lang === 'hi';
  const tabListId = useId();

  const handleMode = (nextMode) => {
    if (nextMode !== activeMode) {
      onModeChange?.(nextMode);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('niy-ai-mode', { detail: { mode: nextMode } }));
      }
    }
  };

  return (
    <header className="nter-mobile-header" role="banner" aria-label={hi ? 'मोबाइल हेडर' : 'Mobile Header'}>
      {/* Left: Hamburger menu trigger */}
      <button
        type="button"
        className="nter-mob-hamburger"
        onClick={onOpenNav}
        aria-label={hi ? 'नेविगेशन मेनू खोलें' : 'Open navigation menu'}
        title={hi ? 'नेविगेशन मेनू' : 'Navigation menu'}
        data-testid="mob-hamburger-btn"
      >
        <span className="nter-mob-hamburger-bar" />
        <span className="nter-mob-hamburger-bar" />
        <span className="nter-mob-hamburger-bar" />
      </button>

      {/* Center: Segmented Chat / Work Control */}
      <div
        className="nter-mob-segmented"
        role="tablist"
        id={tabListId}
        aria-label={hi ? 'चैट और वर्क मोड' : 'Chat and Work mode switcher'}
      >
        <button
          type="button"
          role="tab"
          id="nter-mob-tab-chat"
          data-testid="mob-tab-chat"
          aria-selected={!isWork}
          aria-controls="nter-mob-panel-chat"
          className={`nter-mob-segmented-btn${!isWork ? ' active' : ''}`}
          onClick={() => handleMode('chat')}
        >
          {hi ? 'चैट' : 'Chat'}
        </button>
        <button
          type="button"
          role="tab"
          id="nter-mob-tab-work"
          data-testid="mob-tab-work"
          aria-selected={isWork}
          aria-controls="nter-mob-panel-work"
          className={`nter-mob-segmented-btn${isWork ? ' active' : ''}`}
          onClick={() => handleMode('work')}
        >
          {hi ? 'वर्क' : 'Work'}
        </button>
      </div>

      {/* Right: the site logo in both modes (F430: Work opens the evidence viewer, not a drafting editor). */}
      <div className="nter-mob-header-right">
        <div className="nter-mob-brand-mark" title="Niyantran Terminal" data-testid="mob-brand-logo">
          <img src="/brand/logo-128.webp" alt="NTER" width="28" height="28" />
        </div>
      </div>
    </header>
  );
}
