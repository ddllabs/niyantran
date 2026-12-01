// F513: the two conditions the file manager reads from the browser, and that the stylesheet shares the phone one.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness } from '../shell/hookHarness.js';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal()),
  ...harness.patch(),
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
}));

const { default: useFileManagerLayout, PHONE_QUERY, TOUCH_QUERY } = await import('./useFileManagerLayout.js');

/** A window whose media queries are exactly those in `matching`. */
const windowWith = (matching) => ({
  matchMedia: (query) => ({ matches: matching.includes(query), addEventListener() {}, removeEventListener() {} }),
});
const layout = () => harness.render(() => useFileManagerLayout(), {});

beforeEach(() => harness.reset());
afterEach(() => {
  harness.unmount();
  vi.unstubAllGlobals();
});

describe('F513 useFileManagerLayout', () => {
  it('is the desktop layout with no window (server rendering, tests)', () => {
    expect(layout()).toEqual({ phone: false, tap: false });
  });

  it('is the desktop layout on a wide window with a fine pointer', () => {
    vi.stubGlobal('window', windowWith([]));
    expect(layout()).toEqual({ phone: false, tap: false });
  });

  it('is the phone layout but keeps desktop selection for a mouse in a narrow window', () => {
    vi.stubGlobal('window', windowWith([PHONE_QUERY]));
    expect(layout()).toEqual({ phone: true, tap: false });
  });

  it('is the phone layout, and a tap opens, on a phone (narrow and coarse)', () => {
    vi.stubGlobal('window', windowWith([PHONE_QUERY, TOUCH_QUERY]));
    expect(layout()).toEqual({ phone: true, tap: true });
  });

  it('keeps the wide layout but opens by tap on a coarse pointer (a tablet)', () => {
    vi.stubGlobal('window', windowWith([TOUCH_QUERY]));
    expect(layout()).toEqual({ phone: false, tap: true });
  });
});

describe('F513 the stylesheet and the script share the phone width', () => {
  const css = readFileSync(new URL('./fileManager.css', import.meta.url), 'utf8');

  it('is the width of the stylesheet\'s phone blocks (it was 639 px here and 768 px there)', () => {
    expect(PHONE_QUERY).toBe('(max-width: 768px)');
    expect(css).toContain(`@media ${PHONE_QUERY}`);
  });

  it('is the only thing DriveBrowser reads the window width through', () => {
    const jsx = readFileSync(new URL('./DriveBrowser.jsx', import.meta.url), 'utf8');
    expect(jsx).not.toMatch(/innerWidth|matchMedia/);
    expect(jsx).toContain("from './useFileManagerLayout.js'");
  });
});
