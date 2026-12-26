// A new tab of a signed-in browser has an empty sessionStorage but a persisted Supabase session.
// It must show the loading fallback (not the marketing site) until the auth bootstrap answers.
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./marketing/MarketingSite.jsx', () => ({ default: ({ onAuthed }) => {
  auth.onAuthed = onAuthed;
  return 'MARKETING';
} }));
vi.mock('./shell/TerminalShell.jsx', () => ({ default: () => 'TERMINAL' }));
vi.mock('./admin/AdminApp.jsx', () => ({ default: () => 'ADMIN' }));
vi.mock('./shell/PersonaChooser.jsx', () => ({ default: () => 'CHOOSER' }));
const ga = vi.hoisted(() => ({ googleReturn: vi.fn() }));
vi.mock('./lib/siteHead.js', () => ({ startSiteHead: vi.fn(), trackGoogleLoginReturn: (...args) => ga.googleReturn(...args) }));
vi.mock('./lib/personas.js', () => ({ applyPersonaForUser: vi.fn(), readPersonaId: vi.fn(() => 'analyst') }));
vi.mock('./lib/supabaseClient.js', () => ({ supabase: { auth: { onAuthStateChange: vi.fn() } } }));
vi.mock('./lib/entitlementStore.js', () => ({ serverEntitlement: () => null, refreshEntitlement: vi.fn(async () => null) }));

// The auth bootstrap, driven by the test: the listener App registers and the answer of the
// verified-session publish.
const auth = vi.hoisted(() => ({ listener: null, publish: null, subscribed: 0, onAuthed: null }));
vi.mock('./lib/userStore.js', async (importOriginal) => ({
  ...(await importOriginal()),
  subscribeLocalIdentity: (fn) => { auth.listener = fn; auth.subscribed += 1; return () => { auth.listener = null; }; },
  publishVerifiedSessionUser: () => auth.publish(),
}));

import App, { hasPersistedSupabaseSession } from './App.jsx';
import { setSessionUser } from './lib/userStore.js';
import { rememberGuestLiveTvHandoff, rememberGuestSignup } from './marketing/guestLiveTv.js';

// A minimal DOM, enough for react-dom/client (the suite runs in the node environment).
function node(type, name) {
  const n = {
    nodeType: type, nodeName: name, childNodes: [], style: {}, attrs: {}, ownerDocument: null, parentNode: null,
    appendChild(c) { c.parentNode = n; n.childNodes.push(c); return c; },
    removeChild(c) { n.childNodes = n.childNodes.filter((x) => x !== c); c.parentNode = null; return c; },
    insertBefore(c, b) { c.parentNode = n; const i = n.childNodes.indexOf(b); if (i < 0) n.childNodes.push(c); else n.childNodes.splice(i, 0, c); return c; },
    setAttribute(k, v) { n.attrs[k] = v; }, removeAttribute(k) { delete n.attrs[k]; },
    addEventListener() {}, removeEventListener() {},
    get firstChild() { return n.childNodes[0] ?? null; },
    get textContent() { return n.childNodes.map((c) => (c.nodeType === 3 ? c.data : c.textContent)).join(''); },
    set textContent(v) { n.childNodes = v === '' ? [] : [text(v)]; },
  };
  return n;
}
function text(data) {
  const n = node(3, '#text');
  n.data = data;
  Object.defineProperty(n, 'nodeValue', { get: () => n.data, set: (v) => { n.data = v; } });
  return n;
}
function memoryStorage() {
  const values = new Map();
  return {
    get length() { return values.size; }, key: (i) => [...values.keys()][i] ?? null,
    getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), removeItem: (k) => values.delete(k),
  };
}

const KEY = 'sb-someprojectref-auth-token';
const persist = () => localStorage.setItem(KEY, JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_at: 1 }));
let root;
let container;

async function mount() {
  const { createRoot } = await import('react-dom/client');
  root = createRoot(container);
  await act(async () => { root.render(createElement(App)); });
}
const shown = () => (container.firstChild?.nodeType === 1 && container.firstChild.attrs.class === 'app-loading' ? 'LOADING' : container.textContent);
const settle = () => act(async () => { await Promise.resolve(); });
// The Auth callback announces an identity the way supabase-js does on start-up.
const announce = (id, event = 'INITIAL_SESSION') => act(async () => { auth.listener(id, event); });

beforeEach(() => {
  vi.useFakeTimers();
  const doc = node(9, '#document');
  doc.createElement = (t) => { const e = node(1, t.toUpperCase()); e.tagName = e.nodeName; e.ownerDocument = doc; return e; };
  doc.createTextNode = (t) => { const x = text(t); x.ownerDocument = doc; return x; };
  doc.activeElement = null;
  doc.documentElement = doc.createElement('html');
  const win = Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {} });
  doc.defaultView = win;
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('location', { pathname: '/', hash: '', search: '' });
  container = doc.createElement('div');
  auth.listener = null;
  auth.onAuthed = null;
  auth.subscribed = 0;
  auth.publish = async () => null;
});
afterEach(async () => {
  if (root) await act(async () => { root.unmount(); });
  root = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('persisted session check', () => {
  it('finds a Supabase auth-token entry with a token, and nothing else', () => {
    expect(hasPersistedSupabaseSession()).toBe(false);
    localStorage.setItem('sb-x-auth-token-code-verifier', '"v"');
    localStorage.setItem('other', JSON.stringify({ refresh_token: 'r' }));
    localStorage.setItem('sb-y-auth-token', 'not json');
    localStorage.setItem('sb-z-auth-token', JSON.stringify({}));
    expect(hasPersistedSupabaseSession()).toBe(false);
    persist();
    expect(hasPersistedSupabaseSession()).toBe(true);
  });
});

describe('new tab with a persisted session', () => {
  it('shows loading, never the marketing site, then the terminal once the session resolves signed in', async () => {
    persist();
    auth.publish = async () => setSessionUser({ id: 'uid-1', email: 'person@example.org', type: 'student' });
    const seen = [];
    await mount();
    seen.push(shown());
    await announce('uid-1');
    seen.push(shown());
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await settle();
    seen.push(shown());
    expect(seen[0]).toBe('LOADING');
    expect(seen.slice(0, -1).every((v) => v !== 'MARKETING')).toBe(true);
    expect(shown()).toBe('TERMINAL');
  });

  it('shows loading, then the marketing site when the session turns out signed out or expired', async () => {
    persist();
    await mount();
    expect(shown()).toBe('LOADING');
    await announce(null);
    expect(shown()).toBe('MARKETING');
  });

  it('shows the marketing site when the verified publish refuses the session', async () => {
    persist();
    await mount();
    await announce('uid-1');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(shown()).toBe('MARKETING');
  });

  it('shows the marketing site after the cap when the bootstrap never answers', async () => {
    persist();
    await mount();
    expect(shown()).toBe('LOADING');
    await act(async () => { await vi.advanceTimersByTimeAsync(5900); });
    expect(shown()).toBe('LOADING');
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(shown()).toBe('MARKETING');
  });
});

it('F556 keeps the guest URL until a persisted session is verified, then opens terminal Live TV', async () => {
  vi.stubEnv('VITE_F556_GUEST_LIVE_TV', '1');
  Object.assign(location, { pathname: '/live-tv/', search: '?ref=home' });
  vi.stubGlobal('history', {
    replaceState: vi.fn((state, title, url) => {
      const next = new URL(url, 'https://example.test');
      Object.assign(location, { pathname: next.pathname, search: next.search, hash: next.hash });
    }),
  });
  persist();
  auth.publish = async () => setSessionUser({ id: 'uid-1', email: 'person@example.org', type: 'student' });
  await mount();
  expect(shown()).toBe('LOADING');
  expect(history.replaceState).not.toHaveBeenCalled();
  await announce('uid-1');
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(location.pathname + location.search + location.hash).toBe('/?ref=home#/livetv');
  expect(shown()).toBe('TERMINAL');
});

describe('F556 guest preview handoff', () => {
  const user = { id: 'uid-1', email: 'person@example.org', type: 'student' };
  const watchUrl = () => {
    vi.stubGlobal('history', {
      replaceState: vi.fn((state, title, url) => {
        const next = new URL(url, 'https://example.test');
        Object.assign(location, { pathname: next.pathname, search: next.search, hash: next.hash });
      }),
    });
  };

  it('returns an email sign-in to the selected catalogue channel', async () => {
    vi.stubEnv('VITE_F556_GUEST_LIVE_TV', '1');
    location.hash = '#/login';
    watchUrl();
    rememberGuestLiveTvHandoff('dd-news');
    await mount();
    expect(shown()).toBe('MARKETING');
    expect(history.replaceState).not.toHaveBeenCalled();
    await act(async () => { setSessionUser(user); auth.onAuthed(); });
    expect(shown()).toBe('TERMINAL');
    expect(location.hash).toBe('#/livetv?channel=dd-news');
  });

  it('waits for the verified OAuth session to publish before consuming the guest destination', async () => {
    vi.stubEnv('VITE_F556_GUEST_LIVE_TV', '1');
    watchUrl();
    rememberGuestLiveTvHandoff();
    persist();
    await mount();
    expect(shown()).toBe('LOADING');
    auth.publish = async () => null;
    await announce('uid-1', 'SIGNED_IN');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(history.replaceState).not.toHaveBeenCalled();
    auth.publish = async () => setSessionUser(user);
    await announce('uid-1', 'SIGNED_IN');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(shown()).toBe('TERMINAL');
    expect(location.hash).toBe('#/livetv?channel=sansad-tv');
  });

  it('restores an email verification opened in another tab for the matching new account', async () => {
    vi.stubEnv('VITE_F556_GUEST_LIVE_TV', '1');
    watchUrl();
    rememberGuestLiveTvHandoff('sansad-tv-2');
    rememberGuestSignup(user.id);
    vi.stubGlobal('sessionStorage', memoryStorage());
    persist();
    auth.publish = async () => setSessionUser(user);
    await mount();
    await announce('uid-1', 'SIGNED_IN');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(shown()).toBe('TERMINAL');
    expect(location.hash).toBe('#/livetv?channel=sansad-tv-2');
  });
});

describe('several identity events at start-up (new tab)', () => {
  const user = { id: 'uid-1', email: 'person@example.org', type: 'student' };
  const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

  it('lets only the latest publish decide: a superseded null never ends the loading screen', async () => {
    persist();
    const first = deferred();
    const second = deferred();
    const queue = [first, second];
    auth.publish = () => queue.shift().promise;
    const seen = [];
    await mount();
    await announce('uid-1');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await announce('uid-1');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    seen.push(shown());
    await act(async () => { first.resolve(null); });
    seen.push(shown());
    await act(async () => { second.resolve(setSessionUser(user)); });
    seen.push(shown());
    expect(seen).toEqual(['LOADING', 'LOADING', 'TERMINAL']);
  });

  it('keeps the terminal when the stale first publish resolves null after the latest succeeded', async () => {
    persist();
    const first = deferred();
    const second = deferred();
    const queue = [first, second];
    auth.publish = () => queue.shift().promise;
    await mount();
    await announce('uid-1');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await announce('uid-1');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await act(async () => { second.resolve(setSessionUser(user)); });
    expect(shown()).toBe('TERMINAL');
    await act(async () => { first.resolve(null); });
    expect(shown()).toBe('TERMINAL');
  });

  it('shows the marketing site when the latest of two publishes resolves null', async () => {
    persist();
    await mount();
    await announce('uid-1');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await announce('uid-1');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(shown()).toBe('MARKETING');
  });

  it('re-renders to the terminal when the stored user appears although authed state was already true', async () => {
    persist();
    const first = deferred();
    auth.publish = () => first.promise;
    await mount();
    await announce('uid-1');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    // booting ended by the cap path would leave MARKETING; here the user appears while loading.
    await act(async () => { first.resolve(setSessionUser(user)); });
    expect(shown()).toBe('TERMINAL');
  });
});

describe('F483 Google login event', () => {
  it('passes the Auth event of an announced identity on, and nothing for a sign-out', async () => {
    ga.googleReturn.mockClear();
    persist();
    auth.publish = () => new Promise(() => {});
    await mount();
    await announce('uid-1', 'SIGNED_IN');
    expect(ga.googleReturn).toHaveBeenCalledExactlyOnceWith('SIGNED_IN', expect.any(Function));
    await announce(null, 'SIGNED_OUT');
    expect(ga.googleReturn).toHaveBeenCalledTimes(1);
  });
});

describe('unchanged behaviour', () => {
  it('shows the marketing site at once with no persisted session', async () => {
    await mount();
    expect(shown()).toBe('MARKETING');
  });

  it.each([
    ['/', '#/pricing'], ['/', '#/login'], ['/', '#/signup'], ['/', '#/forgot-password'],
    ['/', '#access_token=x&type=recovery'], ['/', '#error_code=otp_expired'],
    ['/forgot-password', ''], ['/reset-password', ''],
  ])('shows the marketing site at once for %s%s even with a persisted session', async (pathname, hash) => {
    persist();
    vi.stubGlobal('location', { pathname, hash, search: '' });
    await mount();
    expect(shown()).toBe('MARKETING');
  });

  it('shows a legal page at once even with a persisted session', async () => {
    persist();
    const { LEGAL_PATHS } = await import('./marketing/legalRoutes.js');
    const path = Object.values(LEGAL_PATHS)[0];
    expect(path).toBeTruthy();
    vi.stubGlobal('location', { pathname: path, hash: '', search: '' });
    await mount();
    expect(shown()).toBe('MARKETING');
  });

  it('after a sign-out in the same tab shows the marketing site, never loading', async () => {
    persist();
    setSessionUser({ id: 'uid-1', email: 'person@example.org', type: 'student' });
    await mount();
    expect(shown()).toBe('TERMINAL');
    // supabase-js removes its key on signOut and announces no identity.
    localStorage.removeItem(KEY);
    sessionStorage.removeItem('niyantranAuthed');
    await announce(null);
    expect(shown()).toBe('MARKETING');
  });
});

describe('/live-tv address', () => {
  it('is rewritten to the #/livetv route before routing', async () => {
    const replaceState = vi.fn();
    vi.stubGlobal('history', { replaceState });
    vi.stubGlobal('location', { pathname: '/live-tv/', hash: '', search: '?a=1' });
    vi.resetModules();
    await import('./App.jsx');
    expect(replaceState).toHaveBeenCalledWith(null, '', '/?a=1#/livetv');
  });
});

// F534 (LNK-10) review: a signed-out visitor on a desk link goes to sign-in with the destination kept, but only on a
// real signed-out answer. The 6 s start-up cap is not an answer: a signed-in user whose session arrives later must
// stay on the desk, not be left on the sign-in form.
describe('a desk link opened by a visitor who may be signed out', () => {
  let historyStub;
  beforeEach(() => {
    vi.stubGlobal('location', { pathname: '/', hash: '#/national/Bills', search: '' });
    historyStub = { replaceState: vi.fn((_s, _t, url) => { location.hash = url.slice(url.indexOf('#')); }) };
    vi.stubGlobal('history', historyStub);
    vi.stubGlobal('HashChangeEvent', class extends Event {});
  });

  it('keeps a signed-in user on the desk when the session arrives after the start-up cap', async () => {
    persist();
    auth.publish = async () => setSessionUser({ id: 'uid-1', email: 'person@example.org', type: 'student' });
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(6100); });
    expect(location.hash).toBe('#/national/Bills');
    await announce('uid-1');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await settle();
    expect(location.hash).toBe('#/national/Bills');
    expect(historyStub.replaceState).not.toHaveBeenCalled();
    expect(shown()).toBe('TERMINAL');
  });

  it('sends a visitor the session check finds signed out to sign-in, keeping the desk', async () => {
    persist();
    await mount();
    await announce(null);
    expect(location.hash).toBe('#/login');
    expect(sessionStorage.getItem('niyantranLand')).toBe('national');
  });

  it('sends a visitor with no saved session to sign-in at once', async () => {
    await mount();
    expect(location.hash).toBe('#/login');
    expect(sessionStorage.getItem('niyantranLand')).toBe('national');
  });
});

// Close-out review: a Google sign-in returns with no stored persona, so the persona is set from the profile; that also
// wrote the persona's start desk over the desk a signed-out visitor had been sent to sign-in from (LNK-10). Email
// sign-in already kept it (LoginPage.jsx); the Google return now does too.
describe('the persona start desk after a Google return', () => {
  it('keeps a desk saved before sign-in', async () => {
    const personas = await import('./lib/personas.js');
    personas.readPersonaId.mockReturnValue(null);
    try {
      persist();
      sessionStorage.setItem('niyantranLand', 'sports'); // not the student persona's start desk (national)
      auth.publish = async () => setSessionUser({ id: 'uid-1', email: 'person@example.org', type: 'student' });
      await mount();
      await announce('uid-1', 'SIGNED_IN');
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      await settle();
      expect(sessionStorage.getItem('niyantranLand')).toBe('sports');
    } finally { personas.readPersonaId.mockReturnValue('analyst'); }
  });
});
