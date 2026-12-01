// F344 T6: should this account be shown the Fact-check button?
//
// Reads the public app_flags row `livetv_factcheck`. The server applies the same rules again when a
// session starts (supabase private.factcheck_flag); this only decides what to show, so every doubt
// (no row, a malformed value, a read error, signed out) means off.
import { supabase } from '../../lib/supabaseClient.js';

const KEY = 'livetv_factcheck';
const MAX_PRICE = 5000;
const MAX_RECHECK = 1000;
const MAX_UNLOCK = 1000;
const CACHE_MS = 60000;

// The server rounds prices to four decimals; one that rounds to zero is no price.
function roundedPrice(value, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > max) return null;
  const rounded = Math.round(value * 10000) / 10000;
  return rounded > 0 ? rounded : null;
}

// F493: the remote off switches of fact-check on devices without tab sharing (phones, Safari, Firefox), read from
// the optional `phone_capture` key of the same row. The developer's decision: on unless switched off. It fails safe:
// absent or true is all on; an object is read key by key (enabled, microphone, element, ios, android), each on only
// when absent or exactly true; any other value, of the key or of a part, is off. Desktop Chromium never reads it.
export const PHONE_CAPTURE_ON = Object.freeze({ enabled: true, microphone: true, element: true, ios: true, android: true });
export function parsePhoneCapture(value) {
  const keys = Object.keys(PHONE_CAPTURE_ON);
  if (value === undefined || value === true) return { ...PHONE_CAPTURE_ON };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return Object.fromEntries(keys.map((k) => [k, false]));
  return Object.fromEntries(keys.map((k) => [k, value[k] === undefined || value[k] === true]));
}

/** The flag's value as { audience, creditsPerMinute, recheckCredits, sharing, phoneCapture }, or null when the feature is off. */
export function parseFactCheckFlag(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.enabled !== true) return null;
  if (value.audience !== 'admin' && value.audience !== 'all') return null;
  const price = roundedPrice(value.credits_per_minute, MAX_PRICE);
  if (price === null) return null;
  // The re-check price is optional: absent or out of range switches re-check off, nothing else.
  const recheckCredits = roundedPrice(value.recheck_credits, MAX_RECHECK);
  // Sharing recorded videos is on only with share_recorded exactly true and a usable unlock price.
  const unlock = roundedPrice(value.unlock_credits_per_minute, MAX_UNLOCK);
  const sharing = value.share_recorded === true && unlock !== null ? { unlockCreditsPerMinute: unlock } : null;
  return { audience: value.audience, creditsPerMinute: price, recheckCredits, sharing, phoneCapture: parsePhoneCapture(value.phone_capture) };
}

const off = (userId = null) => ({ available: false, creditsPerMinute: null, recheckCredits: null, sharing: null, userId });

let cache = null; // { userId, at, result }

// The last answer for an account, kept in the browser so the page's first paint can pick its layout before the
// flag read is over. localStorage (shared by the browser's tabs, not sessionStorage) so that a new tab also gets the
// right first layout instead of regridding once when the flag arrives. It is never used to decide access (the server
// enforces that); the real answer replaces it.
const OFFER_KEY = 'ntr.livetv.factcheck-offered.';
const browserStorage = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };

/** true / false as last answered for this account in this browser, or null (unknown, signed out, no storage). */
export function readOfferMemory(userId, storage = browserStorage()) {
  if (!userId || !storage) return null;
  try {
    const v = storage.getItem(OFFER_KEY + userId);
    return v === '1' ? true : v === '0' ? false : null;
  } catch { return null; }
}

export function writeOfferMemory(userId, available, storage = browserStorage()) {
  if (!userId || !storage) return;
  try { storage.setItem(OFFER_KEY + userId, available === true ? '1' : '0'); } catch { /* storage is full or blocked */ }
}

export function clearFactCheckFlagCache() { cache = null; }

/**
 * { available, creditsPerMinute, recheckCredits, userId } for the signed-in account. Read once and kept for a minute
 * per account; an answer is kept, a failed read never. `fresh` skips the kept answer (the price a
 * user is about to agree to must be current). Never rejects.
 */
export async function readFactCheckFlag({ client = supabase, now = Date.now, fresh = false } = {}) {
  let userId = null;
  try {
    const { data } = await client.auth.getSession();
    userId = data?.session?.user?.id ?? null;
    if (!userId) return off();
    if (!fresh && cache && cache.userId === userId && now() - cache.at < CACHE_MS) return cache.result;

    const row = await client.from('app_flags').select('value').eq('key', KEY).maybeSingle();
    if (row.error) return off(userId);
    const flag = parseFactCheckFlag(row.data?.value);
    let result = off(userId);
    if (flag) {
      let allowed = true;
      if (flag.audience === 'admin') {
        const admin = await client.rpc('is_platform_admin');
        if (admin.error) return off(userId);
        allowed = admin.data === true;
      }
      if (allowed) result = { available: true, creditsPerMinute: flag.creditsPerMinute, recheckCredits: flag.recheckCredits, sharing: flag.sharing, phoneCapture: flag.phoneCapture, userId };
    }
    cache = { userId, at: now(), result };
    return result;
  } catch {
    return off(userId);
  }
}
