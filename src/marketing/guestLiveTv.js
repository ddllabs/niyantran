export const GUEST_LIVE_TV_PATH = '/live-tv';

export const guestLiveTvEnabled = () => import.meta.env.VITE_F556_GUEST_LIVE_TV === '1';

const TAB_HANDOFF = 'nterGuestLiveTvHandoff';
const SIGNUP_HANDOFF = 'nterGuestLiveTvSignup';
const AUTH_TTL_MS = 30 * 60_000;
const SIGNUP_TTL_MS = 24 * 60 * 60_000;

function isFresh(value, ttl) {
  if (!value) return false;
  const age = Date.now() - Number(value);
  return age >= 0 && age <= ttl;
}

const previewChannel = (channelId) => typeof channelId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(channelId) ? channelId : 'sansad-tv';

function readTabChannel() {
  const hint = JSON.parse(sessionStorage.getItem(TAB_HANDOFF) || 'null');
  // Before channel selection this hint was just a timestamp.
  return isFresh(hint?.at ?? hint, AUTH_TTL_MS) ? previewChannel(hint?.channelId) : null;
}

export function rememberGuestLiveTvHandoff(channelId) {
  try { sessionStorage.setItem(TAB_HANDOFF, JSON.stringify({ at: Date.now(), channelId: previewChannel(channelId) })); } catch { /* History still opens sign-in. */ }
}

// Email verification may open a new tab. The hint is only for the account that just signed up.
export function rememberGuestSignup(userId) {
  if (!guestLiveTvEnabled() || !userId) return;
  try {
    const channelId = readTabChannel();
    if (channelId) {
      localStorage.setItem(SIGNUP_HANDOFF, JSON.stringify({ userId, channelId, at: Date.now() }));
    }
  } catch { /* Same-tab handoff still works. */ }
}

export function takeGuestLiveTvHandoff(userId) {
  if (!guestLiveTvEnabled() || !userId) return null;
  let fromTab = null;
  try {
    fromTab = readTabChannel();
    sessionStorage.removeItem(TAB_HANDOFF);
  } catch { /* Try the registration hint. */ }
  try {
    const signup = JSON.parse(localStorage.getItem(SIGNUP_HANDOFF) || 'null');
    if (signup?.userId === userId && isFresh(signup.at, SIGNUP_TTL_MS)) {
      localStorage.removeItem(SIGNUP_HANDOFF);
      return previewChannel(signup.channelId);
    }
    if (signup && !isFresh(signup.at, SIGNUP_TTL_MS)) localStorage.removeItem(SIGNUP_HANDOFF);
  } catch { /* The tab hint is independent. */ }
  return fromTab;
}
