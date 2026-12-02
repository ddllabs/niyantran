import { useCallback, useSyncExternalStore } from 'react';

/**
 * F513: the file manager's two phone conditions, each read from the browser's own media query so the JavaScript and
 * the stylesheet cannot disagree.
 *
 * - PHONE_QUERY is the width at which fileManager.css gives the phone layout (its `@media (max-width: 768px)` blocks,
 *   which is also the shell's phone bar, mobileNav.css). The JS used to switch at 639 px, so from 640 to 768 px the
 *   styles were the phone's while the table (780 px minimum) and the missing Upload button were the desktop's.
 * - TOUCH_QUERY is a coarse primary pointer (a phone, or a tablet wider than the phone layout). It alone decides
 *   tap-to-open, so a mouse in a narrow desktop window keeps desktop selection while the layout follows the width.
 *
 * Both are false when there is no window (server rendering, tests), so the desktop markup is the default.
 */
export const PHONE_QUERY = '(max-width: 768px)';
export const TOUCH_QUERY = '(pointer: coarse)';

const mediaList = (query) => (
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query) : null
);

function useMediaQuery(query) {
  const subscribe = useCallback((onChange) => {
    const list = mediaList(query);
    list?.addEventListener?.('change', onChange);
    return () => list?.removeEventListener?.('change', onChange);
  }, [query]);
  return useSyncExternalStore(subscribe, () => Boolean(mediaList(query)?.matches), () => false);
}

/**
 * @returns {{ phone: boolean, tap: boolean }} `phone`: the phone layout applies (grid forced, upload button, no view
 *   toggle). `tap`: a tap opens an item and selection is by its checkbox. That follows the pointer, not the width: a
 *   mouse at a narrow window keeps click to select, double click to open and Ctrl/Cmd-click.
 */
export default function useFileManagerLayout() {
  const phone = useMediaQuery(PHONE_QUERY);
  const coarse = useMediaQuery(TOUCH_QUERY);
  return { phone, tap: coarse };
}
