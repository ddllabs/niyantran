import { useEffect, useRef, useState } from 'react';
import { applyPersonaForUser } from '../lib/personas.js';
import {
  localIdentityIsCurrent,
  identityRefusalMessage,
  resumeLocalIdentityAfterSignIn,
  subscribeLocalIdentity,
  verifiedLocalIdentity,
  setSessionUser,
  userFromSupabase,
  userTypeOf,
} from '../lib/userStore.js';
import { hydrateUserPrefs } from '../lib/userPrefsSync.js';
import { supabase } from '../lib/supabaseClient.js';
import HeroVideo from './HeroVideoSlot.jsx';
import { prefetchTerminal } from '../lib/loadTerminal.js';
import GoogleSignInButton from './GoogleSignInButton.jsx';
import { trackGaEvent } from '../lib/siteHead.js';
import { mailProviderFor } from './mailProvider.js';

// A rate limit is not a wrong password: Supabase answers HTTP 429 or one of its rate-limit codes.
function isRateLimit(error) {
  const code = String(error?.code || '').toLowerCase();
  return error?.status === 429 || code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit'
    || String(error?.message || '').toLowerCase().includes('rate limit');
}

export default function LoginPage({ onSuccess, onSignup, onForgotPassword, embedded = false, onAuthStart }) {
  const Card = embedded ? 'div' : 'main';
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [userId, setUserId] = useState('');
  const [pass, setPass] = useState('');
  const root = useRef(null);
  const errorBox = useRef(null);
  const [verifiedNotice] = useState(() => {
    if (typeof location === 'undefined') return false;
    return location.href?.includes('verified=true') || location.hash?.includes('verified=true');
  });

  // F145: likely to sign in next, so fetch the terminal in the background.
  useEffect(() => { prefetchTerminal(); }, []);

  useEffect(() => {
    const lastEmail = sessionStorage.getItem('lastRegisteredEmail');
    if (lastEmail) {
      setUserId(lastEmail);
    }
  }, []);

  // F514: on a short phone the error used to land below the fold; bring it into view when it appears.
  useEffect(() => {
    if (error) errorBox.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);

  function onMove(e) {
    const el = root.current;
    if (!el) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / Math.max(1, r.width);
    const y = (e.clientY - r.top) / Math.max(1, r.height);
    el.style.setProperty('--mx', `${(x * 100).toFixed(2)}%`);
    el.style.setProperty('--my', `${(y * 100).toFixed(2)}%`);
    el.style.setProperty('--px', `${((x - 0.5) * 16).toFixed(2)}px`);
    el.style.setProperty('--py', `${((y - 0.5) * 10).toFixed(2)}px`);
  }



  async function handleSubmit(e) {
    e.preventDefault();
    const fd = new FormData(e.target);
    const user = String(fd.get('user') || '').trim();
    const pass = String(fd.get('pass') || '');
    setPending(true);
    setError('');

    let cancelled = false;
    const observedAccounts = new Set();
    let expectedAccount;
    // A deliberate logout while password authentication is pending must not be
    // reopened by its late success, even if the SDK retains the old session.
    const unsubscribe = subscribeLocalIdentity((id, event) => {
      if (event === 'INITIAL_SESSION') return;
      if (!id || (expectedAccount && id !== expectedAccount)) cancelled = true;
      else observedAccounts.add(id);
    });
    try {
      onAuthStart?.();
      const result = await supabase.auth.signInWithPassword({ email: user, password: pass });
      if (result.error) {
        const unconfirmed = String(result.error.message || '').toLowerCase().includes('email not confirmed');
        setError(unconfirmed
          ? 'Please confirm your email address before logging in. Check your inbox for the confirmation link.'
          : isRateLimit(result.error)
            ? 'Too many sign-in attempts. Wait a few minutes, then try again.'
            : 'Sign-in failed. Check your email and password.');
        return;
      }
      const session = result.data?.session;
      if (cancelled || [...observedAccounts].some((id) => id !== session?.user?.id)
          || !session?.access_token || !session.user?.id
          || result.data?.user?.id !== session.user.id
          || !Number.isFinite(session.expires_at) || session.expires_at * 1000 <= Date.now()) {
        setError('Your session could not be verified. Sign in again.');
        return;
      }
      expectedAccount = session.user.id;
      const identity = await resumeLocalIdentityAfterSignIn(session);
      if (cancelled || !identity || identity.id !== session.user.id || identity.token !== session.access_token) {
        setError('Your session could not be verified. Sign in again.');
        return;
      }
      const profile = await supabase.from('user_profiles').select('*').eq('user_id', identity.id).maybeSingle();
      if (profile.error || profile.data?.user_id !== identity.id || profile.data.status !== 'active') {
        setError('This account does not have an active profile.');
        return;
      }
      if (!await localIdentityIsCurrent(identity) || cancelled) {
        setError('Your session changed. Sign in again.');
        return;
      }
      // Persona is a preference from the matching profile. Neither cached Auth
      // metadata nor a local demo seat supplies account authority.
      const pub = userFromSupabase({ id: identity.id, email: identity.email }, profile.data);
      await hydrateUserPrefs(identity.email);
      const current = await verifiedLocalIdentity();
      if (!current || current.id !== identity.id || current.token !== identity.token
          || !await localIdentityIsCurrent(identity) || cancelled) {
        setError(identityRefusalMessage('Your session changed. Sign in again.'));
        return;
      }
      applyPersonaForUser(pub);
      setSessionUser(pub);
      const priorLand = sessionStorage.getItem('niyantranLand');
      if (!priorLand) {
        sessionStorage.setItem('niyantranLand', userTypeOf(pub.type).startTab);
      }
      trackGaEvent('login', { method: 'email' }); // F483: after every check has passed
      onSuccess();
    } catch {
      setError('Unable to verify your account. Please try again.');
    } finally {
      unsubscribe();
      setPending(false);
    }
  }

  const mailProvider = mailProviderFor(userId);

  return (
    <div className={embedded ? undefined : 'mkt-login mkt-login-globe mkt-login-earth'} ref={root} onMouseMove={embedded ? undefined : onMove}>
      {!embedded && <>
        <div className="mkt-login-art" aria-hidden="true">
          <span className="mkt-pr-gridlines mkt-login-grid" />
          <span className="sh navy" />
          <span className="sh sand" />
          <span className="sh red" />
        </div>
        {/* 2026-12-03 (client): the Live TV fact-check video replaces the globe. */}
        <div className="mkt-login-video">
          <div className="mkt-login-phone"><HeroVideo /></div>
        </div>
      </>}
      <Card className={embedded ? 'mkt-login-card mkt-login-card--embedded' : 'mkt-login-card'}>
        {!embedded && <>
          <p className="live">
            <i /> SYS/READY
          </p>
          <div className="mark">
            <img src="/brand/logo-128.webp" alt="" />
          </div>
          <h1>TERMINAL</h1>
          <div className="tag">DESK ACCESS</div>
        </>}

        {verifiedNotice && (
          <div style={{ padding: '12px 14px', background: 'rgba(34, 197, 94, 0.12)', border: '1px solid rgba(34, 197, 94, 0.4)', borderRadius: '6px', color: '#4ade80', fontSize: '13px', lineHeight: '1.5', margin: '14px 0', textAlign: 'left' }} role="status">
            <strong>✓ Email verified successfully!</strong> Please enter your password to sign in.
          </div>
        )}

        <form onSubmit={handleSubmit} autoComplete="off">
          <label className="mkt-field">
            <span>Email</span>
            <input
              name="user"
              type="text"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="username"
              spellCheck={false}
              required
              autoFocus={!embedded && typeof window !== 'undefined' && window.innerWidth >= 768}
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
            />
          </label>
          {/* F532: the label holds only its text and names the input; Forgot password sits beside it, outside the label. */}
          <div className="mkt-field">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label htmlFor="mkt-login-pass"><span>Password</span></label>
              <button
                type="button"
                onClick={onForgotPassword || (() => { window.location.hash = '#forgot-password'; })}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--mkt-blue)',
                  fontSize: '12px',
                  cursor: 'pointer',
                  // 44px tap area without moving the label row (F514)
                  minHeight: '44px',
                  padding: '0 0 0 8px',
                  margin: '-14px 0',
                  textDecoration: 'none',
                }}
              >
                Forgot password?
              </button>
            </div>
            <input
              id="mkt-login-pass"
              name="pass"
              type="password"
              autoComplete="current-password"
              required
              value={pass}
              onChange={(e) => setPass(e.target.value)}
            />
          </div>
          <button className="mkt-cta" type="submit" disabled={pending}>
            {pending ? 'Signing in…' : 'Sign in'}
          </button>

          {/* F514: directly under the button it belongs to, above the Google button, and scrolled into view */}
          <div className="mkt-err" role="alert" ref={errorBox} style={error ? { scrollMarginBottom: '16px' } : { minHeight: 0, marginTop: 0 }}>
            {error}
            {error.includes('confirm your email') && mailProvider && (
              <div style={{ marginTop: '10px' }}>
                <a
                  href={mailProvider.href}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    minHeight: '44px',
                    boxSizing: 'border-box',
                    background: mailProvider.name === 'Gmail' ? '#ea4335' : 'var(--brand-blue)',
                    color: '#ffffff',
                    padding: '8px 14px',
                    borderRadius: '6px',
                    fontSize: '12px',
                    fontWeight: '600',
                    textDecoration: 'none',
                  }}
                >
                  Open {mailProvider.name} ↗
                </a>
              </div>
            )}
          </div>

          <div className="mkt-google-block mkt-google-below">
            <div className="mkt-auth-or" aria-hidden="true">
              <span>or</span>
            </div>
            <GoogleSignInButton
              disabled={pending}
              onClick={onAuthStart}
              onError={(err) => setError(err.message || 'Google Sign-In failed.')}
            />
          </div>

        </form>

        {!embedded && <p className="mkt-auth-switch">
          New here?{' '}
          <button type="button" onClick={onSignup}>
            Create an account
          </button>
        </p>}
      </Card>
    </div>
  );
}
