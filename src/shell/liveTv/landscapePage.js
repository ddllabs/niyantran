// 2026-12-03 round 2 (3): a phone held sideways shows only the video (liveTv.css, the query below); its way back to
// the page (.ltv-landexit) sets `page`, which holds until the phone is turned upright again (the query stops matching),
// so the next turn sideways shows the video alone again. Layout only: nothing here asks for fullscreen.
import { useEffect, useState } from 'react';

export const LANDSCAPE_VIDEO_QUERY = '(orientation: landscape) and (max-height: 500px) and (pointer: coarse)';

/**
 * { sideways, page, showPage }: whether the query matches now (the way back is drawn only then, so the markup is
 * unchanged elsewhere) and whether the viewer asked for the whole page.
 */
export function useLandscapePage() {
  const [sideways, setSideways] = useState(false);
  const [page, setPage] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    let query = null;
    try { query = window.matchMedia(LANDSCAPE_VIDEO_QUERY); } catch { return undefined; }
    const sync = () => { setSideways(query.matches === true); setPage(false); };
    sync();
    query.addEventListener?.('change', sync);
    return () => query.removeEventListener?.('change', sync);
  }, []);
  return { sideways, page, showPage: () => setPage(true) };
}
