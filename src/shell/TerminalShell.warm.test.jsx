// When the address is already Live TV as the shell's code loads, the page's code and the channel list are asked for
// at once (module scope), not after the shell has rendered and found the page wanted.
import { afterEach, describe, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ pageLoads: 0, channelReads: 0 }));
vi.mock('./LiveTvPage.jsx', () => { seen.pageLoads += 1; return { default: () => null }; });
vi.mock('../lib/liveTvClient.js', () => ({ prefetchLiveTvChannels: () => { seen.channelReads += 1; } }));
vi.mock('../lib/userStore.js', () => ({ sessionUser: () => ({ id: 'u1', type: 'policy', active: true }), userTypeOf: () => ({ id: 'policy', startTab: 'national' }), clearSessionUser: vi.fn() }));
vi.mock('./SidePanel.jsx', () => ({ default: () => null, useSidePanel: () => ({ collapsed: false, aiOpen: false, act() {} }) }));
vi.mock('../desks/DeskView.jsx', () => ({ default: () => null }));
vi.mock('../desks/DeskLandingView.jsx', () => ({ default: () => null }));
vi.mock('../desks/HomeDesk.jsx', () => ({ default: () => null }));
vi.mock('./OnboardingTour.jsx', () => ({ default: () => null }));
vi.mock('./CommandSearch.jsx', () => ({ default: () => null }));

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); seen.pageLoads = 0; seen.channelReads = 0; });

describe('the shell loading at a Live TV address', () => {
  it('asks for the page code and the channel list as the module loads', async () => {
    vi.stubGlobal('location', { hash: '#/livetv' });
    await import('./TerminalShell.jsx');
    expect(seen.pageLoads).toBe(1);
    expect(seen.channelReads).toBe(1);
  });

  it('asks for neither at any other address', async () => {
    vi.stubGlobal('location', { hash: '#/national' });
    await import('./TerminalShell.jsx');
    expect(seen.pageLoads).toBe(0);
    expect(seen.channelReads).toBe(0);
  });
});
