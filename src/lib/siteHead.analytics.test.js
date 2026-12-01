// F483: Google Analytics page views are sent by the site itself, once per page, from a hash-routed app.
// There is no DOM library in this repo, so the browser globals are small stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ID = 'G-FQ331RLD48';

function fakeDocument() {
  const head = [];
  const el = (tag) => {
    const attrs = {};
    return {
      tag, attrs, textContent: '', style: {}, async: false, src: '',
      setAttribute: (k, v) => { attrs[k] = String(v); },
      getAttribute: (k) => attrs[k],
      hasAttribute: (k) => k in attrs,
      remove() { const i = head.indexOf(this); if (i >= 0) head.splice(i, 1); },
    };
  };
  const scripts = (sel) => {
    const names = [...sel.matchAll(/\[(data-niy-[a-z]+)\]/g)].map((m) => m[1]);
    return head.filter((n) => n.tag === 'script' && names.some((a) => a in n.attrs));
  };
  return {
    title: 'Start', body: null, documentElement: { lang: '' },
    head: { querySelector: (sel) => (sel.startsWith('script') ? scripts(sel)[0] || null : null), appendChild: (n) => head.push(n) },
    createElement: el, querySelectorAll: (sel) => (sel.startsWith('script') ? scripts(sel) : []), headNodes: head,
  };
}

function setup(href) {
  const listeners = {};
  const win = {
    addEventListener: vi.fn((t, f) => { (listeners[t] ||= []).push(f); }),
    removeEventListener: vi.fn(),
    gtag: vi.fn(),
  };
  const loc = {};
  const go = (h) => {
    const u = new URL(h);
    Object.assign(loc, { href: u.href, origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash });
  };
  go(href);
  vi.stubGlobal('window', win);
  vi.stubGlobal('location', loc);
  vi.stubGlobal('CSS', { escape: (s) => s });
  const doc = fakeDocument();
  vi.stubGlobal('document', doc);
  return { win, doc, go, fire: (t) => (listeners[t] || []).forEach((f) => f()) };
}

const pageViews = (win) => win.gtag.mock.calls.filter((c) => c[0] === 'event' && c[1] === 'page_view').map((c) => c[2]);
const gaScripts = (doc) => doc.headNodes.filter((n) => n.tag === 'script' && n.textContent.includes('gtag('));

describe('Google Analytics page views (F483)', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.resetModules(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('the published measurement ID is accepted', async () => {
    const { SITE_SETTINGS } = await import('./siteSettings.js');
    expect(SITE_SETTINGS.googleAnalyticsId).toBe(ID);
    expect(SITE_SETTINGS.googleTagManagerId).toBe('');
  });

  it('injects the tag and its config once, with automatic page views off', async () => {
    const { win, doc } = setup('https://t.example/#/national/bills');
    const { startSiteHead } = await import('./siteHead.js');
    startSiteHead();
    startSiteHead(); // StrictMode runs the effect twice
    const src = doc.headNodes.filter((n) => n.src && n.src.includes('googletagmanager.com/gtag/js'));
    expect(src).toHaveLength(1);
    expect(src[0].src).toContain(ID);
    expect(gaScripts(doc)).toHaveLength(1);
    expect(gaScripts(doc)[0].textContent).toContain(`gtag('config',"${ID}",{send_page_view:false})`);
    expect(win.addEventListener.mock.calls.filter((c) => c[0] === 'hashchange')).toHaveLength(1);
    expect(win.addEventListener.mock.calls.filter((c) => c[0] === 'popstate')).toHaveLength(1);
  });

  it('re-applying the head does not add a second tag', async () => {
    const { doc } = setup('https://t.example/#/livetv');
    const { startSiteHead, applySiteHead } = await import('./siteHead.js');
    startSiteHead();
    applySiteHead();
    expect(doc.headNodes.filter((n) => n.src)).toHaveLength(1);
    expect(gaScripts(doc)).toHaveLength(1);
  });

  it('sends one page view after start, 300 ms later', async () => {
    const { win, doc } = setup('https://t.example/#/national/bills');
    const { startSiteHead } = await import('./siteHead.js');
    startSiteHead();
    doc.title = 'Bills · NIYANTRAN TERMINAL'; // the app sets its own title after the head is applied
    expect(pageViews(win)).toHaveLength(0);
    vi.advanceTimersByTime(299);
    expect(pageViews(win)).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(pageViews(win)).toEqual([{ page_location: 'https://t.example/#/national/bills', page_title: 'Bills · NIYANTRAN TERMINAL' }]);
  });

  it('a hashchange then a title change within 300 ms give one page view with the final title', async () => {
    const { win, doc, go, fire } = setup('https://t.example/#/national/bills');
    const { startSiteHead, setPageTitle } = await import('./siteHead.js');
    startSiteHead();
    vi.advanceTimersByTime(300);
    expect(pageViews(win)).toHaveLength(1);
    go('https://t.example/#/livetv');
    fire('hashchange');
    vi.advanceTimersByTime(100);
    setPageTitle('Live TV');
    vi.advanceTimersByTime(299);
    expect(pageViews(win)).toHaveLength(1);
    vi.advanceTimersByTime(1);
    const views = pageViews(win);
    expect(views).toHaveLength(2);
    expect(views[1]).toEqual({ page_location: 'https://t.example/#/livetv', page_title: doc.title });
    expect(doc.title).toContain('Live TV');
  });

  it('popstate also counts as a change, and the same address twice sends nothing new', async () => {
    const { win, go, fire } = setup('https://t.example/#/files');
    const { startSiteHead, setPageTitle } = await import('./siteHead.js');
    startSiteHead();
    vi.advanceTimersByTime(300);
    setPageTitle('Files');
    fire('popstate');
    vi.advanceTimersByTime(300);
    expect(pageViews(win)).toHaveLength(1);
    go('https://t.example/#/account/credits');
    fire('popstate');
    vi.advanceTimersByTime(300);
    expect(pageViews(win)).toHaveLength(2);
  });

  it('removes the query string from page_location', async () => {
    const { win } = setup('https://t.example/pricing?email=a%40b.c&q=secret#/national/bills?term=typed');
    const { startSiteHead } = await import('./siteHead.js');
    startSiteHead();
    vi.advanceTimersByTime(300);
    const [view] = pageViews(win);
    expect(view.page_location).toBe('https://t.example/pricing#/national/bills');
    expect(JSON.stringify(win.gtag.mock.calls)).not.toMatch(/secret|typed|a%40b/);
  });

  it('keeps only the campaign tags of the query string, in order', async () => {
    const { win } = setup('https://t.example/?q=secret&utm_source=google&gclid=abc&token=x&utm_medium=cpc#/pricing');
    const { startSiteHead } = await import('./siteHead.js');
    startSiteHead();
    vi.advanceTimersByTime(300);
    const [view] = pageViews(win);
    expect(view.page_location).toBe('https://t.example/?utm_source=google&gclid=abc&utm_medium=cpc#/pricing');
    expect(JSON.stringify(win.gtag.mock.calls)).not.toMatch(/secret|token/);
  });

  it('reports no ? when the address has no campaign tag, and drops a ? inside the hash', async () => {
    const { win } = setup('https://t.example/?q=secret&token=x#/national/bills?utm_source=typed');
    const { startSiteHead } = await import('./siteHead.js');
    startSiteHead();
    vi.advanceTimersByTime(300);
    const [view] = pageViews(win);
    expect(view.page_location).toBe('https://t.example/#/national/bills');
    expect(view.page_location).not.toContain('?');
  });

  it('exports the allowlist of campaign parameters', async () => {
    const { GA_CAMPAIGN_PARAMS } = await import('./siteHead.js');
    expect(GA_CAMPAIGN_PARAMS).toEqual(expect.arrayContaining(['utm_source', 'utm_campaign', 'gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'ttclid', 'li_fat_id']));
    expect(GA_CAMPAIGN_PARAMS).not.toContain('q');
    expect(GA_CAMPAIGN_PARAMS).toHaveLength(19);
  });

  it('loads nothing and sends nothing on the admin area', async () => {
    for (const path of ['/admin', '/admin/']) {
      vi.resetModules();
      const { win, doc } = setup(`https://t.example${path}#/x`);
      const { startSiteHead, setPageTitle } = await import('./siteHead.js');
      startSiteHead();
      setPageTitle('Admin');
      vi.advanceTimersByTime(1000);
      expect(doc.headNodes.filter((n) => n.src || n.textContent.includes('gtag('))).toHaveLength(0);
      expect(win.gtag).not.toHaveBeenCalled();
    }
  });

  it('loads nothing and sends nothing with an empty or invalid ID', async () => {
    for (const bad of ['', '   ', 'not an id', 'G-<script>']) {
      vi.resetModules();
      vi.doMock('./siteSettings.js', async (orig) => {
        const m = await orig();
        return { ...m, loadSiteSettings: () => ({ ...m.SITE_SETTINGS, googleAnalyticsId: bad }) };
      });
      const { win, doc } = setup('https://t.example/#/files');
      const { startSiteHead, setPageTitle } = await import('./siteHead.js');
      startSiteHead();
      setPageTitle('Files');
      vi.advanceTimersByTime(1000);
      expect(doc.headNodes.filter((n) => n.src || n.textContent.includes('gtag('))).toHaveLength(0);
      expect(win.gtag).not.toHaveBeenCalled();
      vi.doUnmock('./siteSettings.js');
    }
  });

  it('never sets a user identifier', async () => {
    const { win, doc } = setup('https://t.example/#/files');
    const { startSiteHead } = await import('./siteHead.js');
    startSiteHead();
    vi.advanceTimersByTime(300);
    expect(JSON.stringify(win.gtag.mock.calls)).not.toMatch(/user_id|email/);
    expect(gaScripts(doc)[0].textContent).not.toMatch(/user_id|email/);
  });

  describe('conversion events', () => {
    const events = (win) => win.gtag.mock.calls.filter((c) => c[0] === 'event' && c[1] !== 'page_view');

    it('sends an allowed event with only its allowed parameters', async () => {
      const { win } = setup('https://t.example/#/signup');
      const { startSiteHead, trackGaEvent } = await import('./siteHead.js');
      startSiteHead();
      trackGaEvent('sign_up', { method: 'email', email: 'a@b.c', name: 'A' });
      trackGaEvent('login', { method: 'google', user_id: 'u1' });
      trackGaEvent('purchase', { transaction_id: 'pay_1', value: 399, currency: 'INR', email: 'a@b.c', items: [{ item_id: 'pro', name: 'A B' }] });
      expect(events(win)).toEqual([
        ['event', 'sign_up', { method: 'email' }],
        ['event', 'login', { method: 'google' }],
        ['event', 'purchase', { transaction_id: 'pay_1', value: 399, currency: 'INR', items: [{ item_id: 'pro' }] }],
      ]);
      expect(JSON.stringify(win.gtag.mock.calls)).not.toMatch(/a@b\.c|user_id|A B/);
    });

    it('drops unknown events and values outside the allowed ones', async () => {
      const { win } = setup('https://t.example/#/signup');
      const { startSiteHead, trackGaEvent } = await import('./siteHead.js');
      startSiteHead();
      trackGaEvent('page_view', { page_location: 'x' });
      trackGaEvent('toString', {});
      trackGaEvent('sign_up', { method: 'a@b.c' });
      trackGaEvent('purchase', { transaction_id: 'p', value: '399', currency: 'inr' });
      expect(events(win)).toEqual([['event', 'sign_up', {}], ['event', 'purchase', { transaction_id: 'p' }]]);
    });

    it('sends nothing on /admin or with Analytics off, and never throws', async () => {
      const a = setup('https://t.example/admin#/x');
      let mod = await import('./siteHead.js');
      mod.startSiteHead();
      mod.trackGaEvent('login', { method: 'email' });
      expect(a.win.gtag).not.toHaveBeenCalled();
      vi.resetModules();
      const b = setup('https://t.example/#/x');
      mod = await import('./siteHead.js'); // start never called: Analytics is not on
      mod.trackGaEvent('login', { method: 'email' });
      expect(b.win.gtag).not.toHaveBeenCalled();
      vi.resetModules();
      const c = setup('https://t.example/#/x');
      mod = await import('./siteHead.js');
      mod.startSiteHead();
      c.win.gtag.mockImplementation(() => { throw new Error('blocked'); });
      expect(() => mod.trackGaEvent('login', { method: 'email' })).not.toThrow();
    });

    it('counts a Google login only after a Google click, once', async () => {
      const store = new Map();
      const { win } = setup('https://t.example/#/x');
      vi.stubGlobal('sessionStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) });
      const { startSiteHead, markGoogleAuthStart, trackGoogleLoginReturn } = await import('./siteHead.js');
      startSiteHead();
      trackGoogleLoginReturn('SIGNED_IN'); // a restored session: no click
      expect(events(win)).toHaveLength(0);
      markGoogleAuthStart();
      trackGoogleLoginReturn('TOKEN_REFRESHED');
      expect(events(win)).toHaveLength(0);
      trackGoogleLoginReturn('SIGNED_IN');
      trackGoogleLoginReturn('SIGNED_IN');
      expect(events(win)).toEqual([['event', 'login', { method: 'google' }]]);
      markGoogleAuthStart();
      vi.advanceTimersByTime(11 * 60 * 1000);
      trackGoogleLoginReturn('SIGNED_IN'); // an abandoned attempt
      expect(events(win)).toHaveLength(1);
    });

    // F483: an account created by this very sign-in is a sign-up; an older one, or an unknown age, is a login.
    it('counts a Google return as a sign-up when the account was just created', async () => {
      const store = new Map();
      const { win } = setup('https://t.example/#/x');
      vi.stubGlobal('sessionStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) });
      const { startSiteHead, markGoogleAuthStart, trackGoogleLoginReturn } = await import('./siteHead.js');
      startSiteHead();
      const ago = (ms) => new Date(Date.now() - ms).toISOString();
      markGoogleAuthStart();
      trackGoogleLoginReturn('SIGNED_IN', async () => ago(20 * 1000));
      await vi.advanceTimersByTimeAsync(0);
      markGoogleAuthStart();
      trackGoogleLoginReturn('SIGNED_IN', async () => ago(40 * 24 * 3600 * 1000));
      await vi.advanceTimersByTimeAsync(0);
      markGoogleAuthStart();
      trackGoogleLoginReturn('SIGNED_IN', async () => { throw new Error('no session'); });
      await vi.advanceTimersByTimeAsync(0);
      markGoogleAuthStart();
      trackGoogleLoginReturn('SIGNED_IN', async () => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(events(win)).toEqual([
        ['event', 'sign_up', { method: 'google' }],
        ['event', 'login', { method: 'google' }],
        ['event', 'login', { method: 'google' }],
        ['event', 'login', { method: 'google' }],
      ]);
    });
  });
});
