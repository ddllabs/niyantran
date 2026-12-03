import { TABS } from '../desks/tabs.js';

/**
 * F534 (LNK-10): a signed-out visitor who opens a desk address (`/#/national/Bills`) used to see the marketing
 * home with no prompt, and the destination was lost. The address is kept in the same two keys the globe labels and
 * the coverage carousel use (`niyantranLand`, `niyantranFeature`, read by TerminalShell after sign-in) and the
 * visitor is sent to sign in.
 */
const DESKS = new Set(TABS.filter((t) => t.id !== 'home').map((t) => t.id));

/** The desk and module a hash names, or null when it is not a desk address (marketing pages, auth returns). */
export function deskDeepLink(hash) {
  const raw = String(hash || '').replace(/^#/, '').replace(/^\/+/, '');
  // An auth return (`#access_token=...`, `#error_code=...`) is never a desk.
  if (!raw || /[=&]/.test(raw)) return null;
  const slash = raw.indexOf('/');
  let tab = slash === -1 ? raw : raw.slice(0, slash);
  let feature = slash === -1 ? '' : raw.slice(slash + 1);
  try {
    tab = decodeURIComponent(tab);
    feature = decodeURIComponent(feature);
  } catch {
    /* keep the raw segments */
  }
  if (tab === 'local') tab = 'state'; // the Local desk is folded into State (parseDeskHash)
  return DESKS.has(tab) ? { tab, feature: feature.trim() } : null;
}

/** Keeps the destination for after sign-in. Returns true when `hash` named a desk. */
export function stashDeskDeepLink(storage, hash) {
  const link = deskDeepLink(hash);
  if (!link) return false;
  storage.setItem('niyantranLand', link.tab);
  if (link.feature) storage.setItem('niyantranFeature', link.feature);
  else storage.removeItem('niyantranFeature');
  return true;
}
