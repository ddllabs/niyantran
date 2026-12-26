import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import HomePage from './HomePage.jsx';
import GuestLiveTvPage from './GuestLiveTvPage.jsx';
import { GUEST_LIVE_TV_PATH, guestLiveTvEnabled, rememberGuestLiveTvHandoff } from './guestLiveTv.js';
import LoginPage from './LoginPage.jsx';
import SignupPage from './SignupPage.jsx';
import ForgotPasswordPage from './ForgotPasswordPage.jsx';
import ResetPasswordPage from './ResetPasswordPage.jsx';
import PricingPage from './PricingPage.jsx';
import PrivacyPage from './PrivacyPage.jsx';
import TermsPage from './TermsPage.jsx';
import { AboutPage, ContactPage, DeliveryPage, RefundPage } from './PolicyPages.jsx';
import { LEGAL_PATHS as LEGAL, isLegalPathname } from './legalRoutes.js';
import { SITE_SETTINGS, loadSiteSettings } from '../lib/siteSettings.js';
import { setPageTitle } from '../lib/siteHead.js';
import { sessionUser } from '../lib/userStore.js';
import './marketing.css';

// F145: the default logo, with or without a ?v= query, is drawn from its 128 px copy (the full logo
// is 164 KB); any other favicon address is shown as given.
const FULL_LOGO = SITE_SETTINGS.faviconUrl.split('?')[0];
export const brandLogo = (url) => (!url || url.split('?')[0] === FULL_LOGO ? '/brand/logo-128.webp' : url);

function pageFromRoute() {
  const path = location.pathname.replace(/\/+$/, '') || '/';
  const legalPage = Object.keys(LEGAL).find((key) => LEGAL[key] === path);
  if (legalPage) return legalPage;
  if (path === '/forgot-password') return 'forgot-password';
  if (path === '/reset-password') return 'reset-password';
  const raw = String(location.hash || '')
    .replace(/^#/, '')
    .replace(/^\/+/, '')
    .toLowerCase();
  if (raw.startsWith('forgot-password') || raw.startsWith('forgotpassword')) return 'forgot-password';
  if (raw.startsWith('reset-password') || raw.startsWith('resetpassword') || raw.includes('type=recovery') || raw.includes('error_code=')) return 'reset-password';
  if (raw.startsWith('pricing')) return 'pricing';
  if (raw.startsWith('signup') || raw.startsWith('register')) return 'signup';
  if (raw.startsWith('login')) return 'login';
  const legalHash = Object.keys(LEGAL).find((key) => raw.startsWith(key));
  if (legalHash) return legalHash;
  if (path === GUEST_LIVE_TV_PATH && guestLiveTvEnabled()) return 'live-tv';
  return 'home';
}

const AUTH_PATHS = ['/forgot-password', '/reset-password'];

// F534 (LNK-17): /pricing, /login and /signup rendered the marketing home (the pages live at hash routes).
// The path is replaced by its hash route at start-up, keeping any query string.
const PATH_TO_HASH = { '/pricing': '#/pricing', '/login': '#/login', '/signup': '#/signup' };
export function hashRouteForPath(pathname, search = '', hash = '') {
  // An address that already has a hash (an auth redirect's #access_token=...) is left alone, so nothing it holds is lost.
  if (hash && hash !== '#') return null;
  const target = PATH_TO_HASH[String(pathname || '').replace(/\/+$/, '')];
  return target ? `/${search || ''}${target}` : null;
}
if (typeof location !== 'undefined' && typeof history !== 'undefined' && history.replaceState) {
  const next = hashRouteForPath(location.pathname, location.search, location.hash);
  if (next) history.replaceState(null, '', next);
}

// F534 (LNK-7): the footer shows a social icon only for a profile URL that is set here. None is supplied yet, so
// none is shown; adding a URL shows its icon.
export const SOCIAL_LINKS = { x: '', linkedin: '', youtube: '' };
const SOCIAL_ICONS = [['x', '𝕏', 'X'], ['linkedin', 'in', 'LinkedIn'], ['youtube', '▶', 'YouTube']];
export function configuredSocials(links = SOCIAL_LINKS) {
  return SOCIAL_ICONS.filter(([key]) => /^https:\/\//i.test(String(links[key] || '').trim()))
    .map(([key, text, label]) => ({ key, text, label, href: String(links[key]).trim() }));
}

/** Signed in means the session flag is set and a signed-in user is stored (as App and Pricing decide). */
const signedInNow = () => {
  try {
    return sessionStorage.getItem('niyantranAuthed') === '1' && sessionUser() !== null;
  } catch {
    return false;
  }
};

/**
 * Where a marketing link goes from `path`: `push` a new address (a legal page's clean path, or a hash route at the
 * root when leaving a clean path), set `hash`, or `stay` on the page already shown.
 */
export function marketingNav(path, next) {
  const legalHref = LEGAL[next];
  if (legalHref) return path === legalHref ? { stay: true } : { push: legalHref };
  const hash = next === 'home' ? '#/' : `#/${next}`;
  // Leave clean marketing paths at the root so clearing a hash also returns to the homepage.
  if (isLegalPathname(path) || AUTH_PATHS.includes(path) || path === GUEST_LIVE_TV_PATH) return { push: `/${hash}` };
  return { hash };
}

export default function MarketingSite({ onAuthed }) {
  const [page, setPage] = useState(pageFromRoute);
  const [menu, setMenu] = useState(false);
  const site = loadSiteSettings();

  // F501: the marker frees the page root below 1000 px; set before the first paint so no frame shows
  // the app's bounded, non-scrolling root on a marketing page.
  useLayoutEffect(() => {
    document.documentElement.classList.add('mkt-doc');
    document.body.classList.add('mkt-doc');
    const onHash = () => {
      setPage(pageFromRoute());
      setMenu(false);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onHash);
    return () => {
      document.documentElement.classList.remove('mkt-doc');
      document.body.classList.remove('mkt-doc');
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('popstate', onHash);
    };
  }, []);

  useEffect(() => {
    if (!menu) return;
    const onKey = (e) => {
      if (e.key === 'Escape') setMenu(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menu]);

  useEffect(() => {
    if (page === 'privacy') setPageTitle('Privacy Policy');
    else if (page === 'terms') setPageTitle('Terms & Conditions');
    else if (page === 'pricing') setPageTitle('Pricing');
    else if (page === 'live-tv') setPageTitle('Live TV Preview');
    else if (page === 'about') setPageTitle('About us');
    else if (page === 'contact') setPageTitle('Contact us');
    else if (page === 'refunds') setPageTitle('Refund & Cancellation Policy');
    else if (page === 'delivery') setPageTitle('Shipping & Delivery Policy');
    else if (page === 'login') setPageTitle('Sign in');
    else if (page === 'signup') setPageTitle('Create account');
    else if (page === 'forgot-password') setPageTitle('Forgot Password');
    else if (page === 'reset-password') setPageTitle('Reset Password');
    else setPageTitle('');
  }, [page, site.siteName, site.metaTitle]);

  function go(next) {
    setMenu(false);
    const path = location.pathname.replace(/\/+$/, '') || '/';
    const nav = marketingNav(path, next);
    if (nav.push) {
      history.pushState({}, '', nav.push);
      window.dispatchEvent(new Event('popstate'));
    } else if (nav.hash && location.hash !== nav.hash) {
      location.hash = nav.hash;
    } else {
      setPage(next);
      window.scrollTo(0, 0);
    }
  }

  // F140: "Data coverage" from another page scrolls once the home page has rendered the section,
  // after the route change has put the window at the top, instead of after a guessed delay.
  const pendingSection = useRef(null);
  useEffect(() => {
    if (page !== 'home' || !pendingSection.current) return;
    const id = pendingSection.current;
    pendingSection.current = null;
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
  }, [page]);

  function onCoverage() {
    if (page !== 'home') {
      pendingSection.current = 'coverage';
      go('home');
      return;
    }
    document.getElementById('coverage')?.scrollIntoView({ behavior: 'smooth' });
  }

  const year = new Date().getFullYear();
  const socials = configuredSocials();
  const short = site.shortName || 'TERMINAL';
  // F534 (LNK-13): a signed-in reader of a policy or Pricing page is offered the terminal, not the sign-in forms.
  const signedIn = signedInNow();
  const auth = page === 'login' || page === 'signup' || page === 'forgot-password' || page === 'reset-password';

  return (
    <div className={`mkt${auth ? ' mkt-auth' : ''}`}>
      <header className="mkt-header">
        <div className="mkt-header-inner">
          <button type="button" className="mkt-brand" aria-label="Niyantran Terminal Home" onClick={() => go('home')}>
            <img src={brandLogo(site.faviconUrl)} alt="" />
            <span>{short}<small>BY NTER.PRO</small></span>
          </button>
          {/* F140 (client design, owner 2026-10-13): Home · Data coverage · Pricing, then Sign in beside
              Get started. The header stays sticky and 72px. */}
          <nav className={`mkt-nav-links${menu ? ' open' : ''}`} id="mkt-nav-links" aria-label="Main navigation">
            <button type="button" className={`mkt-nav-link${page === 'home' ? ' on' : ''}`} aria-current={page === 'home' ? 'page' : undefined} onClick={() => go('home')}>
              Home
            </button>
            <button type="button" className="mkt-nav-link" onClick={() => { setMenu(false); onCoverage(); }}>
              Data coverage
            </button>
            <button type="button" className={`mkt-nav-link${page === 'pricing' ? ' on' : ''}`} aria-current={page === 'pricing' ? 'page' : undefined} onClick={() => go('pricing')}>
              Pricing
            </button>
            <span className="mkt-nav-actions">
              {signedIn ? (
                <button type="button" className="mkt-cta mkt-start" onClick={() => go('home')}>
                  Open terminal
                </button>
              ) : (
                <>
                  <button type="button" className={`mkt-sign-in${page === 'login' ? ' on' : ''}`} onClick={() => go('login')}>
                    Sign in
                  </button>
                  <button type="button" className={`mkt-cta mkt-start${page === 'signup' ? ' on' : ''}`} onClick={() => go('signup')}>
                    Get started
                  </button>
                </>
              )}
            </span>
          </nav>
          <button
            type="button"
            className="mkt-menu-btn"
            aria-label="Menu"
            aria-expanded={menu}
            aria-controls="mkt-nav-links"
            onClick={() => setMenu((v) => !v)}
          >
            {menu ? (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M6 18L18 6M6 6l12 12" />
              </svg>
            ) : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M4 7h16M4 12h16M4 17h16" />
              </svg>
            )}
          </button>
        </div>
      </header>
      {menu && <div className="mkt-nav-scrim" onClick={() => setMenu(false)} aria-hidden="true" />}

      {page === 'home' && (
        <HomePage onLogin={() => go('login')} onCoverage={onCoverage} onPricing={() => go('pricing')} />
      )}
      {page === 'live-tv' && (
        <GuestLiveTvPage
          onSignIn={(channelId) => { rememberGuestLiveTvHandoff(channelId); go('login'); }}
          onSignUp={(channelId) => { rememberGuestLiveTvHandoff(channelId); go('signup'); }}
        />
      )}
      {page === 'pricing' && (
        <PricingPage
          onLogin={(planId) => {
            // Signed in: open Plan & billing in the terminal with this plan chosen.
            if (sessionStorage.getItem('niyantranAuthed') === '1' && sessionUser()) {
              sessionStorage.setItem('niyOpenBilling', planId || '');
              location.hash = '#/';
            } else go('signup');
          }}
          onContact={() => go('contact')}
        />
      )}
      {page === 'privacy' && <PrivacyPage />}
      {page === 'terms' && <TermsPage />}
      {page === 'about' && <AboutPage />}
      {page === 'contact' && <ContactPage />}
      {page === 'refunds' && <RefundPage />}
      {page === 'delivery' && <DeliveryPage />}
      {page === 'login' && <LoginPage onSuccess={onAuthed} onSignup={() => go('signup')} onForgotPassword={() => go('forgot-password')} />}
      {page === 'signup' && <SignupPage onSuccess={onAuthed} onLogin={() => go('login')} />}
      {page === 'forgot-password' && <ForgotPasswordPage onLogin={() => go('login')} />}
      {page === 'reset-password' && <ResetPasswordPage onLogin={() => go('login')} onForgotPassword={() => go('forgot-password')} />}

      {!auth && <footer className="mkt-footer">
        <span className="mkt-red-shard" aria-hidden="true" />
        <div className="mkt-wrap mkt-footer-grid">
          <div>
            <div className="mark">
              <img src={brandLogo(site.faviconUrl)} alt="" />
              {short}
            </div>
            <p>{site.tagline}</p>
            {socials.length > 0 && (
              <div className="mkt-soc">
                {socials.map((soc) => (
                  <a key={soc.key} href={soc.href} target="_blank" rel="noreferrer" aria-label={soc.label}>
                    {soc.text}
                  </a>
                ))}
              </div>
            )}
          </div>
          <div>
            <h4>Product</h4>
            <ul>
              <li>
                <button type="button" onClick={() => go(signedIn ? 'home' : 'login')}>
                  {signedIn ? 'Open terminal' : 'Live Terminal'}
                </button>
              </li>
              <li>
                <button type="button" onClick={onCoverage}>
                  Desks Overview
                </button>
              </li>
            </ul>
          </div>
          <div>
            <h4>Resources</h4>
            <ul>
              <li>
                <button type="button" onClick={() => go('pricing')}>
                  Pricing
                </button>
              </li>
            </ul>
          </div>
          <div>
            <h4>Legal</h4>
            <ul>
              <li>
                <button type="button" onClick={() => go('privacy')}>
                  Privacy Policy
                </button>
              </li>
              <li>
                <button type="button" onClick={() => go('terms')}>
                  Terms & Conditions
                </button>
              </li>
              <li>
                <button type="button" onClick={() => go('refunds')}>
                  Refund & Cancellation
                </button>
              </li>
              <li>
                <button type="button" onClick={() => go('delivery')}>
                  Shipping & Delivery
                </button>
              </li>
              <li>
                <button type="button" onClick={() => go('about')}>
                  About us
                </button>
              </li>
              <li>
                <button type="button" onClick={() => go('contact')}>
                  Contact us
                </button>
              </li>
            </ul>
          </div>
          <div className="mkt-box">
            <p>Ready to power your decisions with real-time intelligence?</p>
            <button type="button" className="mkt-cta" onClick={() => go(signedIn ? 'home' : 'signup')}>
              {signedIn ? 'Open terminal →' : 'Request Access →'}
            </button>
          </div>
        </div>
        <div className="mkt-wrap mkt-copy">
          <div className="mkt-copy-row">
            <span>
              © {year} {site.siteName}. All rights reserved. Operated by Niyantran Strategy Consulting Private Limited, Kolkata.
            </span>
            <span className="mkt-credit">
              Earth imagery adapted from{' '}
              <a href="https://ssi.solarsystemscope.com/textures/" target="_blank" rel="noopener noreferrer">Solar System Scope</a>
              {' · '}
              <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>
            </span>
            <div className="mkt-legal-links">
              <button type="button" onClick={() => go('privacy')}>
                Privacy Policy
              </button>
              <button type="button" onClick={() => go('terms')}>
                Terms & Conditions
              </button>
            </div>
          </div>
        </div>
      </footer>}
    </div>
  );
}
