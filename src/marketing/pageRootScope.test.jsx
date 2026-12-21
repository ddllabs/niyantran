import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

// F501: below 1000 px marketing.css freed the page root (html, body and #root: height auto, the
// document scrolls, 40 px under #root) for the whole app, because App.jsx imports the marketing site
// and so its stylesheet is always loaded. The signed-in shell and /admin then lost the bounded height
// that index.css gives them. Every rule in marketing.css that sizes or scrolls the page root must be
// scoped to the marketing pages' marker class, mkt-doc, which MarketingSite sets on html and body.

const fake = vi.hoisted(() => ({ states: [], cursor: 0, cleanups: [], layoutOnly: false }));
vi.mock('react', async (original) => ({
  ...(await original()),
  useState: (initial) => {
    const index = fake.cursor++;
    if (!(index in fake.states)) fake.states[index] = typeof initial === 'function' ? initial() : initial;
    return [fake.states[index], () => {}];
  },
  useRef: (init) => ({ current: init }),
  useEffect: (fn, deps) => (fake.layoutOnly ? undefined : runEffect(fn, deps)),
  useLayoutEffect: (fn, deps) => runEffect(fn, deps),
}));
function runEffect(fn, deps) {
  if (!deps || deps.length === 0 || deps.some(Boolean)) {
    const cleanup = fn();
    if (typeof cleanup === 'function') fake.cleanups.push(cleanup);
  }
}
vi.mock('../lib/supabaseClient.js', () => ({ supabase: { auth: {} } }));
vi.mock('../lib/siteSettings.js', () => ({
  SITE_SETTINGS: { faviconUrl: '/favicon.ico', siteName: 'NTER', shortName: 'TERMINAL', metaTitle: '' },
  loadSiteSettings: () => ({ faviconUrl: '/favicon.ico', siteName: 'NTER', shortName: 'TERMINAL', metaTitle: '' }),
}));
vi.mock('../lib/siteHead.js', () => ({ setPageTitle: vi.fn() }));
vi.mock('../lib/userStore.js', () => ({ sessionUser: () => null }));
vi.mock('./HomePage.jsx', () => ({ default: function HomePage() { return null; } }));

/** Selectors in the stylesheet whose subject is html, body or #root without the mkt-doc marker. */
function unscopedRootSelectors(css) {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found = [];
  for (const match of source.matchAll(/([^{};]+)\{/g)) {
    const prelude = match[1].trim();
    if (prelude.startsWith('@') || /^(from|to|\d+%)\b/.test(prelude)) continue;
    for (const selector of prelude.split(',').map((s) => s.trim())) {
      const subject = selector.split(/\s*[\s>+~]\s*/).pop();
      if (/^(html|body)(?![\w-])|^#root(?![\w-])/.test(subject) && !selector.includes('.mkt-doc')) found.push(selector);
    }
  }
  return found;
}

describe('F501 page root scope', () => {
  const css = readFileSync(new URL('./marketing.css', import.meta.url), 'utf8');

  it('finds an unscoped page-root selector when one is present (the check is not vacuous)', () => {
    expect(unscopedRootSelectors('@media(max-width:999px){html,\nbody{height:auto}\n#root,.mkt{padding:0}}')).toEqual([
      'html',
      'body',
      '#root',
    ]);
    expect(unscopedRootSelectors('html:has(.mkt-auth){overflow:auto}')).toEqual(['html:has(.mkt-auth)']);
    expect(unscopedRootSelectors('html.mkt-doc body,body.mkt-doc,html.mkt-doc #root,body .x{height:auto}')).toEqual([]);
  });

  it('scopes every html, body and #root rule in marketing.css to the mkt-doc marker', () => {
    expect(unscopedRootSelectors(css)).toEqual([]);
  });

  it('keeps the freed, scrolling root for marketing pages below 1000 px', () => {
    const block = css.slice(css.indexOf('@media(max-width:999px){\n  html.mkt-doc,'));
    const rootRule = block.slice(0, block.indexOf('.mkt-login,'));
    expect(rootRule).toMatch(/html\.mkt-doc,\s*body\.mkt-doc,\s*html\.mkt-doc body\s*\{[^}]*overflow-y: auto !important/);
    expect(rootRule).toMatch(/html\.mkt-doc #root,\s*\.mkt,\s*\.mkt-auth\s*\{[^}]*padding-bottom: calc\(40px \+ var\(--sab, 0px\)\) !important/);
  });
});

describe('F501 marker on every marketing and sign-in route', () => {
  const routes = [
    ['/', '#/', 'HomePage'],
    ['/', '', 'HomePage'],
    ['/live-tv', '', 'GuestLiveTvPage'],
    ['/', '#/pricing', 'PricingPage'],
    ['/', '#/login', 'LoginPage'],
    ['/', '#/signup', 'SignupPage'],
    ['/', '#/register', 'SignupPage'],
    ['/forgot-password', '', 'ForgotPasswordPage'],
    ['/', '#/forgot-password', 'ForgotPasswordPage'],
    ['/reset-password', '', 'ResetPasswordPage'],
    ['/', '#/reset-password', 'ResetPasswordPage'],
    ['/', '#access_token=x&type=recovery', 'ResetPasswordPage'],
    ['/privacy', '', 'PrivacyPage'],
    ['/terms', '', 'TermsPage'],
    ['/about', '', 'AboutPage'],
    ['/contact', '', 'ContactPage'],
    ['/refunds', '', 'RefundPage'],
    ['/delivery', '', 'DeliveryPage'],
    ['/', '#/privacy', 'PrivacyPage'],
  ];
  let classes;

  function stubDocument() {
    const set = (bag) => ({ add: (c) => bag.add(c), remove: (c) => bag.delete(c), contains: (c) => bag.has(c) });
    classes = { html: new Set(), body: new Set() };
    vi.stubGlobal('document', {
      documentElement: { classList: set(classes.html) },
      body: { classList: set(classes.body) },
      getElementById: () => null,
    });
    vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {}, scrollTo: () => {} });
    vi.stubGlobal('history', { pushState: () => {} });
  }

  afterEach(() => {
    fake.states = [];
    fake.cleanups = [];
    fake.layoutOnly = false;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(routes)('marks html and body on %s%s (%s)', async (pathname, hash, page) => {
    stubDocument();
    vi.stubGlobal('location', { pathname, hash, search: '' });
    vi.stubEnv('VITE_F556_GUEST_LIVE_TV', '1');
    vi.resetModules();
    const { default: MarketingSite } = await import('./MarketingSite.jsx');
    fake.cursor = 0;
    const tree = MarketingSite({ onAuthed: () => {} });
    expect(tree.props.className.split(' ')).toContain('mkt');
    const pages = [tree.props.children].flat(Infinity).filter((c) => c && typeof c.type === 'function').map((c) => c.type.name);
    expect(pages).toEqual([page]);
    expect(classes.html.has('mkt-doc')).toBe(true);
    expect(classes.body.has('mkt-doc')).toBe(true);
    // Leaving the marketing site (signing in, or opening /admin) removes the marker again.
    fake.cleanups.forEach((cleanup) => cleanup());
    expect(classes.html.has('mkt-doc')).toBe(false);
    expect(classes.body.has('mkt-doc')).toBe(false);
  });

  // Review fix: set in a passive effect, the marker arrived after the first paint, so one frame showed
  // the bounded, non-scrolling root. It is set in a layout effect, before paint.
  it('sets the marker in a layout effect, before the first paint', async () => {
    stubDocument();
    vi.stubGlobal('location', { pathname: '/', hash: '#/login', search: '' });
    vi.resetModules();
    const { default: MarketingSite } = await import('./MarketingSite.jsx');
    fake.cursor = 0;
    fake.layoutOnly = true;
    MarketingSite({ onAuthed: () => {} });
    expect(classes.html.has('mkt-doc')).toBe(true);
    expect(classes.body.has('mkt-doc')).toBe(true);
  });

  it('renders the marketing and sign-in pages only through MarketingSite', () => {
    const app = readFileSync(new URL('../App.jsx', import.meta.url), 'utf8');
    const marketingImports = [...app.matchAll(/from '\.\/marketing\/([^']+)'/g)].map((m) => m[1]);
    expect(marketingImports.sort()).toEqual(['MarketingSite.jsx', 'guestLiveTv.js', 'legalRoutes.js']);
  });
});
