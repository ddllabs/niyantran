import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabaseClient.js';
import { markGoogleAuthStart } from '../lib/siteHead.js';

function GoogleMark() {
  return (
    <svg className="mkt-google-mark" width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

/**
 * Native Supabase Auth Google OAuth button.
 */
export default function GoogleSignInButton({
  onError,
  onClick,
  text = 'signin_with',
  disabled = false,
  label,
}) {
  const [busy, setBusy] = useState(false);
  const facadeLabel =
    label ||
    (text === 'signup_with' ? 'Sign up with Google' : text === 'continue_with' ? 'Continue with Google' : 'Sign in with Google');

  // F514: after the redirect to Google, Back can restore this page from the back/forward cache with the
  // button still busy and disabled. A restored (persisted) page shows it ready again.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const restored = (event) => { if (event.persisted) setBusy(false); };
    window.addEventListener('pageshow', restored);
    return () => window.removeEventListener('pageshow', restored);
  }, []);

  async function handleGoogleClick() {
    if (disabled || busy) return;
    onClick?.();
    setBusy(true);
    try {
      markGoogleAuthStart(); // F483: so the return after the redirect counts as one Google login
      const redirectUrl = typeof window !== 'undefined' ? `${window.location.origin}/` : undefined;
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: redirectUrl,
        },
      });
      if (error) throw error;
    } catch (err) {
      setBusy(false);
      onError?.(err);
    }
  }

  return (
    <div className="mkt-google-wrap">
      <button
        type="button"
        className={`mkt-google-shell on${disabled || busy ? ' is-disabled' : ''}`}
        aria-label={busy ? 'Connecting to Google…' : facadeLabel}
        onClick={handleGoogleClick}
        disabled={disabled || busy}
        style={{ width: '100%', cursor: disabled || busy ? 'not-allowed' : 'pointer' }}
      >
        <div className="mkt-google-facade" aria-hidden="true">
          <GoogleMark />
          <span>{busy ? 'Connecting to Google…' : facadeLabel}</span>
        </div>
      </button>
    </div>
  );
}
