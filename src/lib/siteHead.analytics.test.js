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
});
