// F512: the Back stack must listen for popstate before any router does (listeners on window run in the order they were
// added), so App.jsx creates it while the module is evaluated, before App renders or runs an effect.
import { expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => []);
vi.mock('./shell/backStack.js', () => ({ pageBackStack: vi.fn(() => { calls.push('pageBackStack'); return null; }) }));
vi.mock('./marketing/MarketingSite.jsx', () => ({ default: () => { calls.push('render'); return null; } }));
vi.mock('./shell/TerminalShell.jsx', () => ({ default: () => null }));
vi.mock('./admin/AdminApp.jsx', () => ({ default: () => null }));
vi.mock('./shell/PersonaChooser.jsx', () => ({ default: () => null }));
vi.mock('./lib/siteHead.js', () => ({ startSiteHead: vi.fn(() => calls.push('startSiteHead')), trackGoogleLoginReturn: vi.fn() }));
vi.mock('./lib/personas.js', () => ({ applyPersonaForUser: vi.fn(), readPersonaId: vi.fn(() => 'analyst') }));
vi.mock('./lib/supabaseClient.js', () => ({ supabase: { auth: { onAuthStateChange: vi.fn() } } }));
vi.mock('./lib/entitlementStore.js', () => ({ serverEntitlement: () => null, refreshEntitlement: vi.fn(async () => null) }));

it('importing App.jsx creates the page Back stack once, before anything renders or a router is added', async () => {
  expect(calls).toEqual([]);
  await import('./App.jsx');
  expect(calls).toEqual(['pageBackStack']);
});
