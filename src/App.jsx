import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import MarketingSite from './marketing/MarketingSite.jsx';
import { isLegalPathname, isLegalHash, deskDeepLink, stashDeskDeepLink } from './marketing/legalRoutes.js';
import './shell/terminalStyles.js';
import { GUEST_LIVE_TV_PATH, guestLiveTvEnabled, takeGuestLiveTvHandoff } from './marketing/guestLiveTv.js';
import { startSiteHead, trackGoogleLoginReturn } from './lib/siteHead.js';
import { supabase } from './lib/supabaseClient.js';
import { applyPersonaForUser, readPersonaId } from './lib/personas.js';
import { publishVerifiedSessionUser, sessionUser, subscribeLocalIdentity, userTypeOf } from './lib/userStore.js';
import { loadTerminal, reloadForStaleChunk } from './lib/loadTerminal.js';
import ChunkBoundary from './shell/ChunkBoundary.jsx';
import { pageBackStack } from './shell/backStack.js';
import './shell/onboarding.css';

// F145: the terminal, admin and persona chooser load on demand, so a signed-out visitor does not
// download them. Their stylesheets stay in the entry (terminalStyles.js), so the cascade is unchanged.
const TerminalShell = lazy(loadTerminal);
const AdminApp = lazy(() => import('./admin/AdminApp.jsx'));
const PersonaChooser = lazy(() => import('./shell/PersonaChooser.jsx'));
const loading = <div className="app-loading" aria-busy="true" />;
// A deploy since the page opened: fetch the new file names instead of failing (ChunkBoundary
// catches what a reload cannot fix).
if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('vite:preloadError', (e) => reloadForStaleChunk(e));

function pathKey() {
  return location.pathname.replace(/\/+$/, '') || '/';
}

function isAdminPath() {
  return pathKey() === '/admin';
}

function isLegalPath() {
  return isLegalPathname(pathKey());
}

function isMarketingOverlayPath() {
  const path = location.pathname.replace(/\/+$/, '') || '/';
  if (path === '/forgot-password' || path === '/reset-password') return true;
  const raw = String(location.hash || '')
    .replace(/^#/, '')
    .replace(/^\/+/, '')
    .toLowerCase();
  return (
    raw.startsWith('pricing') ||
    raw.startsWith('login') ||
    raw.startsWith('signup') ||
    raw.startsWith('forgot-password') ||
    raw.startsWith('reset-password') ||
    raw.includes('type=recovery') ||
    raw.includes('error_code=') ||
    // F534 (LNK-4): a policy page's own links (#/terms, #/privacy, #/refunds ...) open the policy for a
    // signed-in reader too, not the terminal home.
    isLegalHash(raw)
  );
}

/** Signed in means the session flag is set and a signed-in user is stored. */
function isSignedIn() {
  return sessionStorage.getItem('niyantranAuthed') === '1' && sessionUser() !== null;
}

/**
 * A Supabase session left in this browser's localStorage by an earlier tab. supabase-js stores it
 * under `sb-<project-ref>-auth-token` and removes the key on sign-out, so the key is matched by
 * prefix and suffix rather than deriving the project ref. A synchronous read, no network: it only
 * says that the account may still be signed in, not that it is (the auth bootstrap decides).
 */
export function hasPersistedSupabaseSession() {
  try {
    if (typeof localStorage === 'undefined') return false;
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith('sb-') || !key.endsWith('-auth-token')) continue;
      try {
        const stored = JSON.parse(localStorage.getItem(key));
        if (stored && typeof stored === 'object' && (stored.refresh_token || stored.access_token)) return true;
      } catch {
        /* an unreadable value is not a session; keep looking */
      }
    }
  } catch {
    /* unreadable storage: treat as no session */
  }
  return false;
}

/** A new tab of a signed-in browser: sessionStorage is empty but a Supabase session persists. */
function isBootingSession() {
  if (typeof location === 'undefined') return false;
  return !isAdminPath() && !isLegalPath() && !isMarketingOverlayPath() && !isSignedIn() && hasPersistedSupabaseSession();
}

// F512: the Back stack (phone sheets and overlays) listens for popstate before any router or the page-view counter adds
// its listener, so a Back that only closes an overlay never reaches them (listeners on window run in the order added).
pageBackStack();

function replaceWithTerminalLiveTv() {
  history.replaceState(history.state ?? null, '', `/${location.search || ''}#/livetv`);
}

// With F556 off, retain the original shared URL redirect for every visitor.
if (typeof history !== 'undefined' && typeof location !== 'undefined' && history.replaceState
    && pathKey() === GUEST_LIVE_TV_PATH && !guestLiveTvEnabled()) {
  replaceWithTerminalLiveTv();
}

function openGuestLiveTvHandoff(userId) {
  const channelId = takeGuestLiveTvHandoff(userId);
  if (!channelId) return false;
  history.replaceState(history.state ?? null, '', `/${location.search || ''}#/livetv?channel=${channelId}`);
  return true;
}

function isGuestLiveTvPath() {
  return guestLiveTvEnabled() && pathKey() === GUEST_LIVE_TV_PATH;
}

// Never wait longer than this for the auth bootstrap before showing the marketing site.
const BOOT_CAP_MS = 6000;

// A signed-in visitor goes straight to the terminal: start its download now, alongside the rest of
// the start-up, rather than after the first render. So does a new tab with a persisted session.
if (typeof sessionStorage !== 'undefined' && (isSignedIn() || isBootingSession())) loadTerminal().catch(() => {});

function ensurePersonaFromSession() {
  if (readPersonaId()) return true;
  const user = sessionUser();
  if (!user) return false;
  const type = userTypeOf(user.personaId || user.type).id;
  applyPersonaForUser({ ...user, type, personaId: type });
  // A desk saved before sign-in (a desk link, a globe label) wins over the persona's start desk, as in LoginPage.jsx.
  if (!sessionStorage.getItem('niyantranLand')) sessionStorage.setItem('niyantranLand', userTypeOf(type).startTab);
  return Boolean(readPersonaId());
}

export default function App() {
  const [admin, setAdmin] = useState(isAdminPath);
  const [legal, setLegal] = useState(isLegalPath);
  const [authed, setAuthed] = useState(isSignedIn);
  const [mktOverlay, setMktOverlay] = useState(isMarketingOverlayPath);
  const [guestLiveTvPath, setGuestLiveTvPath] = useState(isGuestLiveTvPath);
  // True only at start-up of a new tab with a persisted session, until the auth bootstrap answers.
  // Never set back to true, so a later sign-out shows the marketing site at once.
  const [booting, setBooting] = useState(isBootingSession);
  // An account whose profile has no saved persona chooses one once; the
  // chooser saves it to the profile, so the question is not asked again.
  const needsPersona = () => isSignedIn() && sessionUser()?.personaSaved === false;
  const [choosingPersona, setChoosingPersona] = useState(needsPersona);
  const [personaReady, setPersonaReady] = useState(() => {
    if (!isSignedIn()) return Boolean(readPersonaId());
    return ensurePersonaFromSession();
  });
  // Bumped when App's own verified publish stores a session user: the gate reads sessionStorage
  // during render, so a change that leaves every other state as it was would never re-render.
  const [, setSessionVersion] = useState(0);
  useEffect(() => startSiteHead(), []);
  // F534 (LNK-10): the desk address this tab was opened on, kept only for a visitor who turns out to be signed out.
  const openedOnDesk = useRef(typeof location !== 'undefined' ? deskDeepLink(location.hash) : null);
  // Known to be signed out: no saved session at start-up, or the identity check answered with none. The start-up cap
  // ending the loading screen is not an answer (close-out review): a signed-in session that arrives after it must
  // keep its desk, not be sent to the sign-in form.
  const [signedOutKnown, setSignedOutKnown] = useState(() => !isSignedIn() && !isBootingSession());
  useEffect(() => {
    if (!openedOnDesk.current) return;
    if (authed) {
      if (isSignedIn()) openedOnDesk.current = null;
      return;
    }
    if (!signedOutKnown) return; // a saved session is still being checked
    openedOnDesk.current = null;
    // Keep the destination for after sign-in and show the sign-in page, replacing the entry so Back does not
    // come straight back to an address that would redirect again.
    stashDeskDeepLink(sessionStorage, location.hash);
    history.replaceState(null, '', `${location.pathname}${location.search}#/login`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }, [authed, signedOutKnown]);
  useEffect(() => {
    let mounted = true;
    // supabase-js can announce the identity more than once at start-up; only the latest publish
    // may decide, so a superseded answer never ends the loading screen or changes state.
    let generation = 0;
    const cap = setTimeout(() => setBooting(false), BOOT_CAP_MS);
    const unsubscribe = subscribeLocalIdentity((id, event) => {
      if (id) {
        // F483: a Google account created moments ago is a sign-up; the session read is local, no request.
        trackGoogleLoginReturn(event, () => supabase.auth.getSession().then((r) => r.data?.session?.user?.created_at));
        loadTerminal().catch(() => {});
        setAuthed(true);
        if (sessionUser()) setBooting(false);
        setPersonaReady(ensurePersonaFromSession());
        // A Google OAuth return has a verified identity but no login form to
        // publish the session user. Leave the Auth callback first: calling Auth
        // methods from inside it can deadlock the client.
        if (!sessionUser()) {
          const mine = ++generation;
          setTimeout(() => {
            publishVerifiedSessionUser().then((user) => {
              if (!mounted || mine !== generation) return;
              setBooting(false);
              if (!user) return;
              if (pathKey() === '/' && !isMarketingOverlayPath() && openGuestLiveTvHandoff(user.id)) {
                setMktOverlay(false);
              }
              setSessionVersion((v) => v + 1);
              setAuthed(true);
              setChoosingPersona(needsPersona());
              setPersonaReady(ensurePersonaFromSession());
            });
          }, 0);
        }
      } else {
        generation += 1;
        setBooting(false);
        setAuthed(false);
        setSignedOutKnown(true);
      }
    });
    return () => {
      mounted = false;
      clearTimeout(cap);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const sync = () => {
      setAdmin(isAdminPath());
      setLegal(isLegalPath());
      setMktOverlay(isMarketingOverlayPath());
      setGuestLiveTvPath(isGuestLiveTvPath());
    };
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('hashchange', sync);
    };
  }, []);

  // Resolve the clean URL before the terminal reads its initial hash.
  const openingTerminalLiveTv = guestLiveTvPath && !mktOverlay && authed && isSignedIn();
  useLayoutEffect(() => {
    if (!openingTerminalLiveTv) return;
    replaceWithTerminalLiveTv();
    setGuestLiveTvPath(false);
  }, [openingTerminalLiveTv]);

  if (openingTerminalLiveTv) return loading;
  if (admin) return <ChunkBoundary><Suspense fallback={loading}><AdminApp /></Suspense></ChunkBoundary>;

  // A persisted session is being checked: wait for the answer rather than flash the marketing page.
  if (booting && !legal && !mktOverlay && !isSignedIn()) return loading;

  // A-10: pricing / login / signup hash must still resolve when already signed in.
  if (legal || !authed || !isSignedIn() || mktOverlay) {
    return (
      <MarketingSite
        onAuthed={() => {
          setAuthed(true);
          setMktOverlay(false);
          setChoosingPersona(needsPersona());
          setPersonaReady(ensurePersonaFromSession());
          if (openGuestLiveTvHandoff(sessionUser()?.id)) return;
          const h = location.hash.toLowerCase();
          if (h.includes('login') || h.includes('signup') || h.includes('pricing') || h.includes('forgot') || h.includes('reset')) {
            location.hash = '#/';
          }
        }}
      />
    );
  }

  if (choosingPersona) {
    return (
      <ChunkBoundary>
        <Suspense fallback={loading}>
          <PersonaChooser
            onDone={() => {
              setChoosingPersona(false);
              setPersonaReady(ensurePersonaFromSession());
            }}
          />
        </Suspense>
      </ChunkBoundary>
    );
  }

  // Persona is set at signup / restored on login, or chosen once above.
  if (!personaReady) ensurePersonaFromSession();

  return (
    <ChunkBoundary>
      <Suspense fallback={loading}>
        <TerminalShell
          onLogout={() => {
            setAuthed(false);
            setPersonaReady(false);
          }}
        />
      </Suspense>
    </ChunkBoundary>
  );
}
