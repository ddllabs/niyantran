import { useCallback, useSyncExternalStore } from 'react';

/** The phone layout's width, the shell's own phone breakpoint (mobileNav.css). */
export const PHONE_QUERY = '(max-width: 768px)';

const mediaList = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(PHONE_QUERY) : null);

/**
 * F433: whether the AI chat uses its phone layout. False when rendered without a window (server
 * rendering, tests), so the desktop layout is the default.
 */
export default function usePhoneLayout() {
  const subscribe = useCallback((onChange) => {
    const list = mediaList();
    list?.addEventListener?.('change', onChange);
    return () => list?.removeEventListener?.('change', onChange);
  }, []);
  return useSyncExternalStore(subscribe, () => Boolean(mediaList()?.matches), () => false);
}
