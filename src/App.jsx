import { lazy, Suspense, useEffect, useState } from 'react';
import MarketingSite from './marketing/MarketingSite.jsx';
import { isLegalPathname } from './marketing/legalRoutes.js';
import './shell/terminalStyles.js';
import { startSiteHead } from './lib/siteHead.js';
import { applyPersonaForUser, readPersonaId } from './lib/personas.js';
import { publishVerifiedSessionUser, sessionUser, subscribeLocalIdentity, userTypeOf } from './lib/userStore.js';
import { loadTerminal, reloadForStaleChunk } from './lib/loadTerminal.js';
import ChunkBoundary from './shell/ChunkBoundary.jsx';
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
    raw.includes('error_code=')
  );
}

/** Signed in means the session flag is set and a signed-in user is stored. */
function isSignedIn() {
  return sessionStorage.getItem('niyantranAuthed') === '1' && sessionUser() !== null;
}

// A signed-in visitor goes straight to the terminal: start its download now, alongside the rest of
// the start-up, rather than after the first render.
if (typeof sessionStorage !== 'undefined' && isSignedIn()) loadTerminal().catch(() => {});

function ensurePersonaFromSession() {
  if (readPersonaId()) return true;
  const user = sessionUser();
  if (!user) return false;
  const type = userTypeOf(user.personaId || user.type).id;
  applyPersonaForUser({ ...user, type, personaId: type });
  sessionStorage.setItem('niyantranLand', userTypeOf(type).startTab);
  return Boolean(readPersonaId());
}

export default function App() {
  const [admin, setAdmin] = useState(isAdminPath);
  const [legal, setLegal] = useState(isLegalPath);
  const [authed, setAuthed] = useState(isSignedIn);
  const [mktOverlay, setMktOverlay] = useState(isMarketingOverlayPath);
  // An account whose profile has no saved persona chooses one once; the
  // chooser saves it to the profile, so the question is not asked again.
  const needsPersona = () => isSignedIn() && sessionUser()?.personaSaved === false;
  const [choosingPersona, setChoosingPersona] = useState(needsPersona);
  const [personaReady, setPersonaReady] = useState(() => {
    if (!isSignedIn()) return Boolean(readPersonaId());
    return ensurePersonaFromSession();
  });
  useEffect(() => startSiteHead(), []);
  useEffect(() => {
    let mounted = true;
    const unsubscribe = subscribeLocalIdentity((id) => {
      if (id) {
        loadTerminal().catch(() => {});
        setAuthed(true);
        setPersonaReady(ensurePersonaFromSession());
        // A Google OAuth return has a verified identity but no login form to
        // publish the session user. Leave the Auth callback first: calling Auth
        // methods from inside it can deadlock the client.
        if (!sessionUser()) {
          setTimeout(() => {
            publishVerifiedSessionUser().then((user) => {
              if (!mounted || !user) return;
              setAuthed(true);
              setChoosingPersona(needsPersona());
              setPersonaReady(ensurePersonaFromSession());
            });
          }, 0);
        }
      } else {
        // In local development, allow authenticated test sessions to persist across hydration;
        // In production, strictly enforce authoritative Supabase Auth sign-out.
        if (typeof import.meta !== 'undefined' && import.meta.env?.DEV && isSignedIn()) {
          setAuthed(true);
        } else {
          setAuthed(false);
        }
      }
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const sync = () => {
      setAdmin(isAdminPath());
      setLegal(isLegalPath());
      setMktOverlay(isMarketingOverlayPath());
    };
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('hashchange', sync);
    };
  }, []);

  if (admin) return <ChunkBoundary><Suspense fallback={loading}><AdminApp /></Suspense></ChunkBoundary>;

  // A-10: pricing / login / signup hash must still resolve when already signed in,
  // EXCEPT when an already-authenticated user visits #/login or #/signup (redirect immediately to #/).
  const rawHash = typeof window !== 'undefined' ? String(location.hash || '').replace(/^#/, '').replace(/^\/+/, '').toLowerCase() : '';
  const isAuthPath = rawHash.startsWith('login') || rawHash.startsWith('signup') || rawHash.startsWith('signin');
  if (authed && isSignedIn() && isAuthPath && !rawHash.includes('pricing') && !rawHash.includes('forgot') && !rawHash.includes('reset') && !rawHash.includes('type=recovery') && !rawHash.includes('error_code=')) {
    if (typeof window !== 'undefined') {
      window.location.hash = '#/';
    }
  }

  if (legal || !authed || !isSignedIn() || mktOverlay) {
    return (
      <MarketingSite
        onAuthed={() => {
          setAuthed(true);
          setMktOverlay(false);
          setChoosingPersona(needsPersona());
          setPersonaReady(ensurePersonaFromSession());
          const h = location.hash.toLowerCase();
          if (h.includes('login') || h.includes('signup') || h.includes('pricing') || h.includes('forgot') || h.includes('reset')) {
            location.hash = '#/';
          } else {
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
