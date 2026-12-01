import { useCallback, useSyncExternalStore } from 'react';

/** A touch screen as the main input (a phone or tablet): no hardware Shift+Enter, no hover. */
export const COARSE_QUERY = '(pointer: coarse)';

const mediaList = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(COARSE_QUERY) : null);

/** F510 (CHAT-5): whether the primary pointer is coarse. False without a window (server rendering, tests). */
export default function useCoarsePointer() {
  const subscribe = useCallback((onChange) => {
    const list = mediaList();
    list?.addEventListener?.('change', onChange);
    return () => list?.removeEventListener?.('change', onChange);
  }, []);
  return useSyncExternalStore(subscribe, () => Boolean(mediaList()?.matches), () => false);
}
