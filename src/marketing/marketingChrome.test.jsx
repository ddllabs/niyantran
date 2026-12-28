// F534: marketing chrome outcomes that are behaviour, not styling.
//  LNK-7  footer social icons only for a configured profile URL (none is set, so none shows)
//  LNK-13 a signed-in reader of a policy page is offered "Open terminal", not the sign-in forms
//  LNK-14 footer "Documentation" scrolled to Data coverage like "Desks Overview"; it is removed
//  LNK-17 /pricing, /login and /signup rendered the marketing home; they become their hash routes
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ user: null }));
vi.mock('../lib/supabaseClient.js', () => ({ supabase: { auth: {} } }));
vi.mock('../lib/userStore.js', () => ({ sessionUser: () => session.user }));
vi.mock('./HomePage.jsx', () => ({ default: () => <main data-home /> }));

let MarketingSite;
let mod;
beforeAll(async () => {
  globalThis.location = { pathname: '/', hash: '#/', search: '' };
  mod = await import('./MarketingSite.jsx');
  MarketingSite = mod.default;
});
afterEach(() => {
  session.user = null;
  delete globalThis.sessionStorage;
  Object.assign(location, { pathname: '/', hash: '#/', search: '' });
  vi.unstubAllEnvs();
});

const signIn = () => {
  session.user = { id: 'u1' };
  globalThis.sessionStorage = { getItem: (k) => (k === 'niyantranAuthed' ? '1' : null) };
};
const render = () => renderToStaticMarkup(<MarketingSite onAuthed={() => {}} />);
const slice = (html, from, to) => html.slice(html.indexOf(from), html.indexOf(to));

describe('LNK-13 signed in', () => {
  it('signed out keeps Sign in, Get started and Live Terminal', () => {
    const html = render();
    expect(slice(html, '<header', '</header>')).toMatch(/Sign in<\/button>.*Get started<\/button>/);
    expect(html).toContain('Live Terminal');
    expect(html).not.toContain('Open terminal');
  });
  it('offers Open terminal in the header, the footer list and the footer box', () => {
    signIn();
    const html = render();
    const header = slice(html, '<header', '</header>');
    expect(header).toContain('Open terminal');
    expect(header).not.toContain('Sign in');
    expect(header).not.toContain('Get started');
    const footer = html.slice(html.indexOf('<footer'));
    expect(footer).toContain('Open terminal');
    expect(footer).not.toContain('Live Terminal');
    expect(footer).not.toContain('Request Access');
  });
});

it('F556 loads the guest workspace only when enabled and waits for admission status', async () => {
  location.pathname = '/live-tv/';
  vi.stubEnv('VITE_F556_GUEST_LIVE_TV', '0');
  expect(render()).toContain('data-home');
  vi.stubEnv('VITE_F556_GUEST_LIVE_TV', '1');
  const html = render();
  expect(html).toMatch(/<h1[^>]*>Live TV<\/h1>/);
  expect(html).toContain('<p role="status">Loading Live TV…</p>');
  expect(html).not.toMatch(/<(video|iframe)[\s>]/);
  expect(mod.marketingNav('/live-tv', 'home')).toEqual({ push: '/#/' });

  const { default: GuestLiveTvPlayerPage } = await import('./guestLiveTvPlayerPage.jsx');
  const preview = renderToStaticMarkup(<GuestLiveTvPlayerPage />);
  expect(preview).toContain('Checking whether the Live TV preview is available');
  expect(preview).toMatch(/<button[^>]*disabled=""[^>]*>Unmute and check for 5 minutes<\/button>/);
  expect(preview).not.toMatch(/<(video|iframe)[\s>]/);
});

describe('LNK-7 footer social icons', () => {
  it('shows none until a profile URL is configured', () => {
    expect(mod.configuredSocials()).toEqual([]);
    expect(render()).not.toContain('mkt-soc');
    expect(render()).not.toContain('https://x.com');
  });
  it('shows an icon for each configured https URL only', () => {
    const shown = mod.configuredSocials({ x: 'https://x.com/nter', linkedin: '', youtube: 'http://insecure.example' });
    expect(shown.map((s) => s.key)).toEqual(['x']);
    expect(shown[0]).toMatchObject({ label: 'X', href: 'https://x.com/nter' });
  });
});

describe('LNK-14 footer Documentation', () => {
  it('is gone: no link scrolls to Data coverage under that name', () => {
    expect(render()).not.toContain('Documentation');
  });
});

describe('LNK-17 path to hash route', () => {
  it.each([['/pricing', '/#/pricing'], ['/login', '/#/login'], ['/signup/', '/#/signup']])('%s becomes %s', (path, next) => {
    expect(mod.hashRouteForPath(path, '')).toBe(next);
  });
  it('keeps the query string and leaves other paths alone', () => {
    expect(mod.hashRouteForPath('/login', '?ref=x')).toBe('/?ref=x#/login');
    for (const path of ['/', '/terms', '/privacy', '/forgot-password', '/reset-password', '/admin']) expect(mod.hashRouteForPath(path, ''), path).toBeNull();
  });
  // Close-out review: an address that already carries a hash (an auth redirect's #access_token=..., or #error=...)
  // is left as it is, so the rewrite never drops what the hash holds.
  it('leaves an address with a hash alone', () => {
    expect(mod.hashRouteForPath('/login', '', '#access_token=abc&type=signup')).toBeNull();
    expect(mod.hashRouteForPath('/signup', '?x=1', '#error=denied')).toBeNull();
    expect(mod.hashRouteForPath('/login', '', '')).toBe('/#/login');
  });
});
