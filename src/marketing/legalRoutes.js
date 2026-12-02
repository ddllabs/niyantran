// Public policy pages served at clean paths (also reachable as #/<page>).
export const LEGAL_PATHS = {
  privacy: '/privacy',
  terms: '/terms',
  about: '/about',
  contact: '/contact',
  refunds: '/refunds',
  delivery: '/delivery',
};

export const isLegalPathname = path => Object.values(LEGAL_PATHS).includes(path);

/** A hash that names a policy page (`#/terms`): the marketing site shows it, signed in or not. */
export const isLegalHash = (hash) => {
  const raw = String(hash || '').replace(/^#/, '').replace(/^\/+/, '').toLowerCase();
  return Object.keys(LEGAL_PATHS).some((page) => raw.startsWith(page));
};

// App.jsx keeps a signed-out visitor's desk address through sign-in (F534, LNK-10); re-exported here because this is the
// marketing routing module App already imports.
export { deskDeepLink, stashDeskDeepLink } from './deepLink.js';
