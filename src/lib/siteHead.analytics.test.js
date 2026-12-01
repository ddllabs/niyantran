// F483: Google Analytics page views are sent by the site itself, once per page, from a hash-routed app.
// There is no DOM library in this repo, so the browser globals are small stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// F485: our own page view goes through trackPageView, which has its own tests.
const track = vi.hoisted(() => vi.fn());
vi.mock('./productAnalytics.js', () => ({ trackPageView: track }));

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
  beforeEach(() => { vi.useFakeTimers(); vi.resetModules(); track.mockClear(); });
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
    expect(gaScripts(doc)[0].textContent).toContain(`gtag('config',"${ID}",{"send_page_view":false,"page_location":"https://t.example/national/bills"})`);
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
    expect(pageViews(win)).toEqual([{ page_location: 'https://t.example/national/bills', page_title: 'Bills · NIYANTRAN TERMINAL' }]);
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
    expect(views[1]).toEqual({ page_location: 'https://t.example/livetv', page_title: doc.title });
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
    go('https://t.example/#/account/usage');
    fire('popstate');
    vi.advanceTimersByTime(300);
    expect(pageViews(win)).toHaveLength(2);
  });

  it('removes the query string from page_location', async () => {
    const { win } = setup('https://t.example/privacy?email=a%40b.c&q=secret#/national/bills?term=typed');
    const { startSiteHead } = await import('./siteHead.js');
    startSiteHead();
    vi.advanceTimersByTime(300);
    const [view] = pageViews(win);
    expect(view.page_location).toBe('https://t.example/privacy');
    expect(JSON.stringify(win.gtag.mock.calls)).not.toMatch(/secret|typed|a%40b/);
  });

  it('keeps only the campaign tags of the query string, in order', async () => {
    const { win } = setup('https://t.example/?q=secret&utm_source=google&gclid=abc&token=x&utm_medium=cpc#/pricing');
    const { startSiteHead } = await import('./siteHead.js');
    startSiteHead();
    vi.advanceTimersByTime(300);
    const [view] = pageViews(win);
    expect(view.page_location).toBe('https://t.example/pricing?utm_source=google&gclid=abc&utm_medium=cpc');
    expect(JSON.stringify(win.gtag.mock.calls)).not.toMatch(/secret|token/);
  });

  it('reports no ? when the address has no campaign tag, and drops a ? inside the hash', async () => {
    const { win } = setup('https://t.example/?q=secret&token=x#/national/bills?utm_source=typed');
    const { startSiteHead } = await import('./siteHead.js');
    startSiteHead();
    vi.advanceTimersByTime(300);
    const [view] = pageViews(win);
    expect(view.page_location).toBe('https://t.example/national/bills');
    expect(view.page_location).not.toContain('?');
  });

  it('exports the allowlist of campaign parameters', async () => {
    const { GA_CAMPAIGN_PARAMS } = await import('./siteHead.js');
    expect(GA_CAMPAIGN_PARAMS).toEqual(expect.arrayContaining(['utm_source', 'utm_campaign', 'gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'ttclid', 'li_fat_id']));
    expect(GA_CAMPAIGN_PARAMS).not.toContain('q');
    expect(GA_CAMPAIGN_PARAMS).toHaveLength(19);
  });

  // F485: Google ignores the hash, so it is sent a virtual address built from the page key.
  describe('the address sent to Google (F485)', () => {
    const locationOf = async (href) => {
      vi.resetModules();
      const { win, go, fire } = setup(href);
      const { startSiteHead } = await import('./siteHead.js');
      startSiteHead();
      vi.advanceTimersByTime(300);
      return { win, go, fire, views: pageViews(win) };
    };

    it('is origin + key for a path key', async () => {
      const { views } = await locationOf('https://t.example/privacy');
      expect(views[0].page_location).toBe('https://t.example/privacy');
    });

    it('is origin + / + the key after #/ for a hash key', async () => {
      const { views } = await locationOf('https://t.example/#/law');
      expect(views[0].page_location).toBe('https://t.example/law');
    });

    it('encodes each segment of a module with spaces and an ampersand', async () => {
      const { views } = await locationOf('https://t.example/#/national/Bills%20%26%20Acts');
      expect(views[0].page_location).toBe('https://t.example/national/Bills%20%26%20Acts');
      const again = await locationOf('https://t.example/#/national/Bills & Acts');
      expect(again.views[0].page_location).toBe('https://t.example/national/Bills%20%26%20Acts');
    });

    it('keeps the campaign tags and drops every other query value', async () => {
      const { views } = await locationOf('https://t.example/?q=secret&utm_campaign=Launch%20A&token=x&fbclid=F1#/national/bills');
      expect(views[0].page_location).toBe('https://t.example/national/bills?utm_campaign=Launch%20A&fbclid=F1');
    });

    it('reports a sign-in token hash as the path alone', async () => {
      const { views, win } = await locationOf('https://t.example/#access_token=SECRET&type=recovery');
      expect(views[0].page_location).toBe('https://t.example/');
      expect(JSON.stringify(win.gtag.mock.calls)).not.toContain('SECRET');
    });

    // F485: every Google hit carries the cleaned address, not the document URL with its whole query.
    describe('on every hit', () => {
      const messy = 'https://t.example/?code=PKCE123&q=secret&utm_source=ig#/national/bills';
      const configCall = (doc) => gaScripts(doc)[0].textContent;

      it('puts the cleaned address in the injected config, with nothing typed in it', async () => {
        vi.resetModules();
        const { doc } = setup(messy);
        const { startSiteHead } = await import('./siteHead.js');
        startSiteHead();
        expect(configCall(doc)).toContain(`gtag('config',"${ID}",{"send_page_view":false,"page_location":"https://t.example/national/bills?utm_source=ig"})`);
        expect(configCall(doc)).not.toMatch(/PKCE123|secret/);
      });

      it('sets page_location before the page_view event, so later hits use it', async () => {
        vi.resetModules();
        const { win } = setup(messy);
        const { startSiteHead } = await import('./siteHead.js');
        startSiteHead();
        vi.advanceTimersByTime(300);
        const calls = win.gtag.mock.calls.map((c) => [c[0], c[1]]);
        expect(win.gtag.mock.calls[0]).toEqual(['set', { page_location: 'https://t.example/national/bills?utm_source=ig' }]);
        expect(calls.findIndex((c) => c[0] === 'set')).toBeLessThan(calls.findIndex((c) => c[1] === 'page_view'));
      });

      it('sends a sign_up event on /?code=abc&utm_source=ig with only /?utm_source=ig', async () => {
        vi.resetModules();
        const { win } = setup('https://t.example/?code=abc&utm_source=ig');
        const { startSiteHead, trackGaEvent } = await import('./siteHead.js');
        startSiteHead();
        trackGaEvent('sign_up', { method: 'email' });
        const hit = win.gtag.mock.calls.find((c) => c[1] === 'sign_up');
        expect(hit[2]).toEqual({ method: 'email', page_location: 'https://t.example/?utm_source=ig' });
        expect(JSON.stringify(win.gtag.mock.calls)).not.toContain('abc');
      });

      it('uses origin + /admin for the config address when the page key is null', async () => {
        vi.resetModules();
        const { doc } = setup('https://t.example/admin?token=SECRET#/x');
        const { startSiteHead } = await import('./siteHead.js');
        startSiteHead();
        expect(doc.headNodes.filter((n) => n.textContent.includes('gtag('))).toHaveLength(0); // nothing is injected there
        const { cleanAddress } = await import('./siteHead.js');
        expect(cleanAddress()).toBe('https://t.example/admin');
      });
    });

    it('sends one view for two addresses with the same key, to Google and to us', async () => {
      const { win, go, fire } = await locationOf('https://t.example/#/national/bills');
      go('https://t.example/#/national/bills?term=other');
      fire('hashchange');
      vi.advanceTimersByTime(300);
      go('https://t.example/#/NATIONAL/bills');
      fire('hashchange');
      vi.advanceTimersByTime(300);
      expect(pageViews(win)).toHaveLength(1);
      expect(track).toHaveBeenCalledTimes(1);
    });
  });

  // F485: our own page view is sent from the same call, with or without Google Analytics.
  describe('our own page view (F485)', () => {
    const withGaId = (id) => {
      vi.doMock('./siteSettings.js', async (orig) => {
        const m = await orig();
        return { ...m, loadSiteSettings: () => ({ ...m.SITE_SETTINGS, googleAnalyticsId: id }) };
      });
    };
    afterEach(() => vi.doUnmock('./siteSettings.js'));

    it('is sent with the page key only, 300 ms after start', async () => {
      const { win } = setup('https://t.example/#/national/Bills%20%26%20Acts');
      const { startSiteHead } = await import('./siteHead.js');
      startSiteHead();
      vi.advanceTimersByTime(299);
      expect(track).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(track.mock.calls).toEqual([['#/national/Bills & Acts']]);
      expect(pageViews(win)).toHaveLength(1);
    });

    it('is sent when no Google Analytics id is set, and Google gets nothing', async () => {
      withGaId('');
      const { win, doc, go, fire } = setup('https://t.example/#/files');
      const { startSiteHead, setPageTitle } = await import('./siteHead.js');
      startSiteHead();
      setPageTitle('Files');
      vi.advanceTimersByTime(300);
      expect(track.mock.calls).toEqual([['#/files']]);
      go('https://t.example/#/livetv');
      fire('hashchange');
      vi.advanceTimersByTime(300);
      expect(track.mock.calls).toEqual([['#/files'], ['#/livetv']]);
      expect(win.gtag).not.toHaveBeenCalled();
      expect(doc.headNodes.filter((n) => n.src || n.textContent.includes('gtag('))).toHaveLength(0);
    });

    it('is sent even when the Google tag has not defined gtag', async () => {
      const { win } = setup('https://t.example/#/files');
      delete win.gtag;
      const { startSiteHead } = await import('./siteHead.js');
      startSiteHead();
      vi.advanceTimersByTime(300);
      expect(track.mock.calls).toEqual([['#/files']]);
    });

    it('is one per debounce, and never carries the title', async () => {
      const { go, fire } = setup('https://t.example/#/files');
      const { startSiteHead, setPageTitle } = await import('./siteHead.js');
      startSiteHead();
      go('https://t.example/#/livetv');
      fire('hashchange');
      setPageTitle('Live TV');
      fire('popstate');
      vi.advanceTimersByTime(300);
      expect(track.mock.calls).toEqual([['#/livetv']]);
      expect(JSON.stringify(track.mock.calls)).not.toContain('Live TV');
    });

    it('is not sent on the admin area, and not scheduled there', async () => {
      for (const path of ['/admin', '/admin/']) {
        vi.resetModules();
        track.mockClear();
        setup(`https://t.example${path}#/national`);
        const { startSiteHead, setPageTitle } = await import('./siteHead.js');
        startSiteHead();
        setPageTitle('Admin');
        vi.advanceTimersByTime(1000);
        expect(track).not.toHaveBeenCalled();
      }
    });

    it('is sent by the same call as Google\'s when an id is set, with matching counts', async () => {
      const { win, go, fire } = setup('https://t.example/#/national/bills');
      const { startSiteHead } = await import('./siteHead.js');
      startSiteHead();
      vi.advanceTimersByTime(300);
      for (const hash of ['#/livetv', '#/livetv?x=1', '#/files']) {
        go(`https://t.example/${hash}`);
        fire('hashchange');
        vi.advanceTimersByTime(300);
      }
      expect(pageViews(win)).toHaveLength(3);
      expect(track).toHaveBeenCalledTimes(3);
    });

    it('never lets a failure in it stop Google\'s page view', async () => {
      track.mockImplementationOnce(() => { throw new Error('boom'); });
      const { win } = setup('https://t.example/#/files');
      const { startSiteHead } = await import('./siteHead.js');
      startSiteHead();
      expect(() => vi.advanceTimersByTime(300)).not.toThrow();
      expect(pageViews(win)).toHaveLength(1);
    });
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
      const page_location = 'https://t.example/signup';
      expect(events(win)).toEqual([
        ['event', 'sign_up', { method: 'email', page_location }],
        ['event', 'login', { method: 'google', page_location }],
        ['event', 'purchase', { transaction_id: 'pay_1', value: 399, currency: 'INR', items: [{ item_id: 'pro' }], page_location }],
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
      const page_location = 'https://t.example/signup';
      expect(events(win)).toEqual([['event', 'sign_up', { page_location }], ['event', 'purchase', { transaction_id: 'p', page_location }]]);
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
      expect(events(win)).toEqual([['event', 'login', { method: 'google', page_location: 'https://t.example/(other)' }]]);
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
      const page_location = 'https://t.example/(other)';
      expect(events(win)).toEqual([
        ['event', 'sign_up', { method: 'google', page_location }],
        ['event', 'login', { method: 'google', page_location }],
        ['event', 'login', { method: 'google', page_location }],
        ['event', 'login', { method: 'google', page_location }],
      ]);
    });
  });
});
