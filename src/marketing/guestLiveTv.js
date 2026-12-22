export const GUEST_LIVE_TV_PATH = '/live-tv';

export const guestLiveTvEnabled = () => import.meta.env.VITE_F556_GUEST_LIVE_TV === '1';

export const GUEST_LIVE_TV_TERMINAL_HASH = '#/livetv?channel=sansad-tv';

const TAB_HANDOFF = 'nterGuestLiveTvHandoff';
const SIGNUP_HANDOFF = 'nterGuestLiveTvSignup';
const AUTH_TTL_MS = 30 * 60_000;
const SIGNUP_TTL_MS = 24 * 60 * 60_000;

function isFresh(value, ttl) {
  if (!value) return false;
  const age = Date.now() - Number(value);
  return age >= 0 && age <= ttl;
}

export function rememberGuestLiveTvHandoff() {
  try { sessionStorage.setItem(TAB_HANDOFF, String(Date.now())); } catch { /* History still opens sign-in. */ }
}

// Email verification may open a new tab. The hint is only for the account that just signed up.
export function rememberGuestSignup(userId) {
  if (!guestLiveTvEnabled() || !userId) return;
  try {
    if (isFresh(sessionStorage.getItem(TAB_HANDOFF), AUTH_TTL_MS)) {
      localStorage.setItem(SIGNUP_HANDOFF, JSON.stringify({ userId, at: Date.now() }));
    }
  } catch { /* Same-tab handoff still works. */ }
}

export function takeGuestLiveTvHandoff(userId) {
  if (!guestLiveTvEnabled() || !userId) return false;
  let fromTab = false;
  try {
    fromTab = isFresh(sessionStorage.getItem(TAB_HANDOFF), AUTH_TTL_MS);
    sessionStorage.removeItem(TAB_HANDOFF);
  } catch { /* Try the registration hint. */ }
  try {
    const signup = JSON.parse(localStorage.getItem(SIGNUP_HANDOFF) || 'null');
    if (signup?.userId === userId && isFresh(signup.at, SIGNUP_TTL_MS)) {
      localStorage.removeItem(SIGNUP_HANDOFF);
      return true;
    }
    if (signup && !isFresh(signup.at, SIGNUP_TTL_MS)) localStorage.removeItem(SIGNUP_HANDOFF);
  } catch { /* The tab hint is independent. */ }
  return fromTab;
}
