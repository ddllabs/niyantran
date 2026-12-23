import { Home, LayoutGrid, Search, Sparkles, User } from 'lucide-react';

export default function MobileBottomNav({
  activeTab = 'home',
  aiOpen = false,
  filesOpen = false,
  accountOpen = false,
  liveTvOpen = false, // F484: Live TV leaves the desk underneath on 'home'
  desksOpen = false, // F511: the desk drawer is open (Desks toggles it)
  accountRef, // F511: the Account button, where focus returns when the account sheet closes
  searchRef,
  onDesk,
  onOpenDesks,
  onOpenAi,
  onOpenSearch,
  onOpenAccount,
  lang = 'en',
}) {
  const hi = lang === 'hi';
  // F519 (NAV-9): one item marks where the user is. An overlay the user opened (chat, account sheet, drawer) wins over
  // the page under it; Live TV marks nothing (F484); otherwise Home on the home desk and Desks on any other desk.
  let current = null;
  if (aiOpen) current = 'ai';
  else if (accountOpen) current = 'account';
  else if (desksOpen) current = 'desks';
  else if (filesOpen) current = 'account';
  else if (liveTvOpen) current = null;
  else current = activeTab === 'home' ? 'home' : 'desks';
  const item = (id) => ({
    className: `mob-nav-item${current === id ? ' active' : ''}`,
    'aria-current': current === id ? 'page' : undefined,
  });

  return (
    <nav className="mobile-bottom-nav" aria-label={hi ? 'मोबाइल नेविगेशन' : 'Mobile Navigation'}>
      <button
        type="button"
        {...item('home')}
        onClick={() => onDesk?.('home')}
        aria-label={hi ? 'मुख्य पृष्ठ' : 'Home'}
      >
        <Home size={20} aria-hidden="true" />
        <span>{hi ? 'होम' : 'Home'}</span>
      </button>

      <button
        type="button"
        {...item('desks')}
        onClick={() => onOpenDesks?.()}
        aria-label={hi ? 'डेस्क नेविगेशन' : 'Browse desks'}
        aria-expanded={desksOpen}
        aria-controls={desksOpen ? 'desk-rail' : undefined}
      >
        <LayoutGrid size={20} aria-hidden="true" />
        <span>{hi ? 'डेस्क' : 'Desks'}</span>
      </button>

      <div className="mob-nav-fab-wrap">
        <button
          type="button"
          className={`mob-nav-fab${aiOpen ? ' active' : ''}`}
          onClick={() => onOpenAi?.()}
          aria-pressed={aiOpen}
          aria-label={hi ? 'एआई शोध' : 'Ask AI'}
          title={hi ? 'एआई अनुसंधान सहायक' : 'Ask AI Research Assistant'}
        >
          <Sparkles size={22} aria-hidden="true" />
        </button>
      </div>

      <button
        ref={searchRef}
        type="button"
        className="mob-nav-item"
        onClick={onOpenSearch}
        aria-haspopup="dialog"
        aria-label={hi ? 'खोजें' : 'Search'}
      >
        <Search size={20} aria-hidden="true" />
        <span>{hi ? 'खोजें' : 'Search'}</span>
      </button>

      <button
        ref={accountRef}
        type="button"
        {...item('account')}
        onClick={() => onOpenAccount?.()}
        aria-label={hi ? 'खाता एवं क्रेडिट' : 'Account'}
      >
        <User size={20} aria-hidden="true" />
        <span>{hi ? 'खाता' : 'Account'}</span>
      </button>
    </nav>
  );
}
