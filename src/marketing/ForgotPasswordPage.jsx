import { useRef, useState } from 'react';
import { supabase } from '../lib/supabaseClient.js';
import { mailProviderFor } from './mailProvider.js';

const linkButton = {
  background: 'none',
  border: 'none',
  color: 'var(--brand-blue)',
  fontSize: '13px',
  cursor: 'pointer',
  textDecoration: 'underline',
  padding: '0 8px',
  minHeight: 44,
};

export default function ForgotPasswordPage({ onLogin }) {
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [successNotice, setSuccessNotice] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const root = useRef(null);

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
    const trimmed = email.trim().toLowerCase();
    if (!trimmed || !trimmed.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }

    if (cooldown > 0) return;

    setPending(true);
    setError('');
    setSuccessNotice('');

    try {
      const redirectTo = typeof window !== 'undefined' ? `${window.location.origin}/#/reset-password` : undefined;
      const { error: resetErr } = await supabase.auth.resetPasswordForEmail(trimmed, {
        redirectTo,
      });
      if (resetErr) {
        console.warn('Supabase resetPasswordForEmail notice:', resetErr.message);
      }
      // Anti-enumeration: always display friendly confirmation
      setSuccessNotice(
        'If an account exists for this email address, a password reset link has been sent.'
      );
      setCooldown(60);
      const timer = setInterval(() => {
        setCooldown((c) => {
          if (c <= 1) {
            clearInterval(timer);
            return 0;
          }
          return c - 1;
        });
      }, 1000);
    } catch {
      // Even on network error, maintain friendly message
      setSuccessNotice(
        'If an account exists for this email address, a password reset link has been sent.'
      );
    } finally {
      setPending(false);
    }
  }

  const mailProvider = mailProviderFor(email);

  return (
    <div className="mkt-login mkt-login-globe" ref={root} onMouseMove={onMove}>
      <div className="mkt-login-art" aria-hidden="true">
        <img className="mkt-login-bg" src="/brand/bg.png?v=1" alt="" />
        <span className="mkt-pr-gridlines mkt-login-grid" />
        <div className="mkt-login-orb">
          <span className="mkt-halo" />
          <img className="mkt-globe mkt-globe-slow" src="/brand/globe.webp" alt="" />
        </div>
        <span className="sh navy" />
        <span className="sh sand" />
        <span className="sh red" />
      </div>

      <main className="mkt-login-card">
        <p className="live">
          <i /> SYS/READY
        </p>
        <div className="mark">
          <img src="/brand/logo-128.webp" alt="" />
        </div>
        <h1>TERMINAL</h1>
        <div className="tag">RECOVERY ACCESS</div>

        <h2 style={{ fontSize: '18px', fontWeight: '700', color: '#131313', margin: '14px 0 6px 0' }}>
          Forgot your password?
        </h2>
        <p style={{ fontSize: '13px', color: '#5c564e', lineHeight: '1.5', margin: '0 0 18px 0' }}>
          Enter the email address associated with your account and we&apos;ll send you a secure password reset link.
        </p>

        {successNotice ? (
          <>
          <div
            style={{
              padding: '14px',
              background: 'rgba(56, 189, 248, 0.1)',
              border: '1px solid rgba(56, 189, 248, 0.3)',
              borderRadius: '8px',
              color: 'var(--brand-blue)',
              fontSize: '13px',
              lineHeight: '1.5',
              marginBottom: '18px',
              textAlign: 'left',
            }}
            role="status"
          >
            <strong>✓ Reset request received</strong>
            <div style={{ marginTop: '4px', color: '#3d3a36' }}>{successNotice}</div>
            <div style={{ marginTop: '8px', fontSize: '12px', color: '#5c564e' }}>
              Check your inbox and spam folder.
            </div>
            {mailProvider && (
              <div style={{ marginTop: '12px' }}>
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
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '4px', marginBottom: '8px' }}>
            <button type="button" onClick={handleSubmit} disabled={pending || cooldown > 0} style={{ ...linkButton, color: cooldown > 0 ? '#64748b' : 'var(--brand-blue)', cursor: cooldown > 0 || pending ? 'default' : 'pointer' }}>
              {pending ? 'Sending…' : cooldown > 0 ? `Send again in ${cooldown}s` : 'Send again'}
            </button>
            <button type="button" onClick={() => { setSuccessNotice(''); setError(''); setEmail(''); }} style={{ ...linkButton, color: '#5c564e' }}>
              Use a different email
            </button>
          </div>
          </>
        ) : (
          <form onSubmit={handleSubmit} autoComplete="off">
            <label className="mkt-field">
              <span>Email Address</span>
              <input
                name="email"
                type="email"
                autoComplete="email"
                spellCheck="false"
                required
                autoFocus
                placeholder="you@domain.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={pending}
              />
            </label>

            {error && (
              <div className="mkt-err" role="alert" style={{ marginBottom: '12px' }}>
                {error}
              </div>
            )}

            <button
              className="mkt-cta"
              type="submit"
              disabled={pending || cooldown > 0}
              style={{ width: '100%', marginTop: '6px' }}
            >
              {pending
                ? 'Sending reset link…'
                : cooldown > 0
                ? `Wait ${cooldown}s`
                : 'Send reset link'}
            </button>
          </form>
        )}

        <div style={{ marginTop: '20px', textAlign: 'center' }}>
          <button
            type="button"
            onClick={onLogin}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--brand-blue)',
              fontSize: '13px',
              cursor: 'pointer',
              textDecoration: 'underline',
              padding: '6px 12px',
              minHeight: 44,
            }}
          >
            ← Back to sign in
          </button>
        </div>
      </main>
    </div>
  );
}
