import { useCallback, useSyncExternalStore } from 'react';

/** The phone layout's width, the shell's own phone breakpoint (mobileNav.css). */
export const PHONE_QUERY = '(max-width: 768px), (max-width: 960px) and (max-height: 500px)';

const mediaList = query => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query) : null);

/**
 * F433: whether the AI chat uses its phone layout. False when rendered without a window (server
 * rendering, tests), so the desktop layout is the default.
 */
export default function usePhoneLayout(query = PHONE_QUERY) {
  const subscribe = useCallback((onChange) => {
    const list = mediaList(query);
    list?.addEventListener?.('change', onChange);
    return () => list?.removeEventListener?.('change', onChange);
  }, [query]);
  return useSyncExternalStore(subscribe, () => Boolean(mediaList(query)?.matches), () => false);
}

/** Tablet layouts keep the docked panel and share the phone's bill actions. */
export const useBillActions = () => usePhoneLayout('(max-width: 1100px)');
