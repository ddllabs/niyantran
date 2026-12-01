// F491: hidden switch, first for the test of fact-check on direct streams. F493: it no longer decides any capture
// route; it only turns on the diagnostic line under the fact-check panel and the console lines per piece.
// `?fcmedia=1` turns it on for the browser tab, `?fcmedia=0` off; the choice is kept in sessionStorage so it
// survives in-app navigation. Nothing in the interface mentions it. Every storage access is guarded: a blocked or
// missing store leaves the query alone to decide.
export const MEDIA_TEST_PARAM = 'fcmedia';
export const MEDIA_TEST_KEY = 'nter.fcmedia';

export function readMediaTestSwitch(env = globalThis) {
  let value = null;
  try { value = new URLSearchParams(env?.location?.search || '').get(MEDIA_TEST_PARAM); } catch { value = null; }
  let store = null;
  try { store = env?.sessionStorage ?? null; } catch { store = null; }
  if (value === '1') {
    try { store?.setItem(MEDIA_TEST_KEY, '1'); } catch { /* not remembered; the query still counts */ }
    return true;
  }
  if (value === '0') {
    try { store?.removeItem(MEDIA_TEST_KEY); } catch { /* nothing to forget */ }
    return false;
  }
  try { return store?.getItem(MEDIA_TEST_KEY) === '1'; } catch { return false; }
}
