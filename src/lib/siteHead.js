import { loadSiteSettings } from './siteSettings.js';
import { pageKey } from './pageKey.js';
import { trackPageView } from './productAnalytics.js';

const MARK = 'data-niy-site';

function upsertMeta(attr, key, content) {
  const sel = `meta[${attr}="${CSS.escape(key)}"]`;
  let el = document.head.querySelector(sel);
  if (!String(content || '').trim()) {
    if (el?.hasAttribute(MARK)) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    el.setAttribute(MARK, '1');
    document.head.appendChild(el);
  } else {
    el.setAttribute(MARK, '1');
  }
  el.setAttribute('content', content);
}

function upsertLink(rel, href) {
  let el = document.head.querySelector(`link[rel="${rel}"][${MARK}]`);
  if (!String(href || '').trim()) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', rel);
    el.setAttribute(MARK, '1');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

function validId(raw, re) {
  const id = String(raw || '').trim();
  return re.test(id) ? id : '';
}

function stripInjectedScripts() {
  document.querySelectorAll(`script[${MARK}], noscript[${MARK}], style[${MARK}]`).forEach((n) => n.remove());
}

// F483: the Analytics tag is marked apart from the other head tags so re-applying the head never
// strips it and loads it a second time.
const GA_MARK = 'data-niy-ga';

function injectGa(id) {
  if (document.head.querySelector(`script[${GA_MARK}]`)) return;
  const s1 = document.createElement('script');
  s1.async = true;
  s1.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
  s1.setAttribute(GA_MARK, '1');
  document.head.appendChild(s1);
  const address = cleanAddress(); // '' where there is no address (not a browser)
  const s2 = document.createElement('script');
  s2.setAttribute(GA_MARK, '1');
  // F483: page views are sent by trackPageViews below, once per page, not by Google's history listener.
  s2.textContent =
    `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}` +
    `gtag('js',new Date());gtag('config',${JSON.stringify(id)},${JSON.stringify(address ? { send_page_view: false, page_location: address } : { send_page_view: false })});`;
  document.head.appendChild(s2);
}

// F483: one page view per page. The address and the title settle at different moments, so a
// change waits PAGE_VIEW_DELAY_MS, replacing any pending one, then sends once.
// F485: the same call sends our own page view (always) and Google's (when Google Analytics is on),
// so the two counts agree.
const PAGE_VIEW_DELAY_MS = 300;
let gaOn = false;
let pageViewTimer = null;
let lastPageLocation = '';
let trackingStarted = false;

const onAdminPath = () => typeof location !== 'undefined' && /^\/admin(\/|$)/.test(location.pathname || '');

// F483: the only query parameters an address may report: the campaign tags that ads put on landing URLs.
export const GA_CAMPAIGN_PARAMS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'utm_source_platform', 'utm_creative_format', 'utm_marketing_tactic',
  'gclid', 'gbraid', 'wbraid', 'dclid', 'gad_source', 'gad_campaignid',
  'fbclid', 'msclkid', 'ttclid', 'li_fat_id',
];

// F485: Google takes its page path from the path of page_location and ignores the hash, so every
// terminal page would report as "/". The address we give it is therefore built from the page key:
// origin + key for a path key, origin + "/" + the key after "#/" for a hash key (each segment
// encoded), then the campaign tags of the query string in their original order. It is given in the
// config, in a `set` before each page_view, on the page_view itself and on every conversion event,
// so no hit we trigger or Google triggers automatically (session_start, first_visit, scroll, ...)
// falls back to the document URL with its whole query. Nothing typed into a URL leaves the browser.
function virtualLocation(key) {
  const path = key.startsWith('#/') ? `/${key.slice(2).split('/').map(encodeURIComponent).join('/')}` : key;
  const kept = String(location.search || '').replace(/^\?/, '').split('&')
    .filter((pair) => GA_CAMPAIGN_PARAMS.includes(pair.split('=')[0]));
  const search = kept.length ? `?${kept.join('&')}` : '';
  return `${location.origin}${path}${search}`;
}

/** The cleaned address of the current page; on the admin area (no page key) just origin + /admin. */
export function cleanAddress() {
  if (typeof location === 'undefined') return '';
  const key = pageKey({ pathname: location.pathname, hash: location.hash });
  return key ? virtualLocation(key) : `${location.origin}/admin`;
}

function sendPageView() {
  pageViewTimer = null;
  if (onAdminPath() || typeof window === 'undefined') return;
  const key = pageKey({ pathname: location.pathname, hash: location.hash });
  if (!key) return;
  const page_location = virtualLocation(key);
  if (page_location === lastPageLocation) return;
  lastPageLocation = page_location;
  try {
    trackPageView(key); // F485: ours, with the key only; never the title
  } catch { /* analytics must never break the app */ }
  if (gaOn && typeof window.gtag === 'function') {
    window.gtag('set', { page_location }); // F485: later hits (automatic ones too) use the cleaned address
    window.gtag('event', 'page_view', { page_location, page_title: document.title });
  }
}

function schedulePageView() {
  if (pageViewTimer !== null) clearTimeout(pageViewTimer);
  pageViewTimer = setTimeout(sendPageView, PAGE_VIEW_DELAY_MS);
}

function trackPageViews() {
  if (trackingStarted || typeof window === 'undefined' || !window.addEventListener) return;
  trackingStarted = true;
  window.addEventListener('hashchange', schedulePageView);
  window.addEventListener('popstate', schedulePageView);
}

function injectGtm(id) {
  const s = document.createElement('script');
  s.setAttribute(MARK, '1');
  s.textContent =
    `(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});` +
    `var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;` +
    `j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;j.setAttribute('${MARK}','1');` +
    `f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer',${JSON.stringify(id)});`;
  document.head.appendChild(s);
  if (document.body) {
    const nos = document.createElement('noscript');
    nos.setAttribute(MARK, '1');
    nos.innerHTML = `<iframe src="https://www.googletagmanager.com/ns.html?id=${encodeURIComponent(id)}" height="0" width="0" style="display:none;visibility:hidden"></iframe>`;
    document.body.prepend(nos);
  }
}

function injectCustomHtml(html) {
  const raw = String(html || '').trim();
  if (!raw) return;
  const box = document.createElement('template');
  box.innerHTML = raw;
  for (const node of [...box.content.childNodes]) {
    if (node.nodeType !== 1) continue;
    const tag = node.tagName.toLowerCase();
    if (tag === 'script') {
      const s = document.createElement('script');
      for (const a of node.attributes) s.setAttribute(a.name, a.value);
      s.textContent = node.textContent || '';
      s.setAttribute(MARK, '1');
      document.head.appendChild(s);
      continue;
    }
    if (tag === 'meta' || tag === 'link' || tag === 'style' || tag === 'noscript') {
      const el = node.cloneNode(true);
      el.setAttribute(MARK, '1');
      (tag === 'noscript' && document.body ? document.body : document.head).appendChild(el);
    }
  }
}

export function applySiteHead(settings) {
  const s = settings || loadSiteSettings();
  const title = s.metaTitle || s.siteName || 'NIYANTRAN TERMINAL';
  document.title = title;

  upsertMeta('name', 'description', s.metaDescription || s.description);
  upsertMeta('name', 'keywords', s.metaKeywords);
  upsertMeta('name', 'robots', s.robots);
  upsertMeta('name', 'author', s.author || s.siteName);
  upsertMeta('name', 'theme-color', s.themeColor);
  upsertMeta('name', 'application-name', s.siteName);
  const lang = String(s.locale || 'en_IN').replace('_', '-');
  document.documentElement.lang = lang.slice(0, 2) || 'en';
  upsertMeta('name', 'language', lang);

  const ogTitle = s.ogTitle || s.metaTitle || s.siteName;
  const ogDesc = s.ogDescription || s.metaDescription || s.description;
  upsertMeta('property', 'og:title', ogTitle);
  upsertMeta('property', 'og:description', ogDesc);
  upsertMeta('property', 'og:type', s.ogType || 'website');
  upsertMeta('property', 'og:site_name', s.siteName);
  upsertMeta('property', 'og:locale', s.locale || 'en_IN');
  upsertMeta('property', 'og:image', s.ogImage);
  const url = String(s.canonicalUrl || '').trim();
  upsertMeta('property', 'og:url', url);
  upsertLink('canonical', url);

  upsertMeta('name', 'twitter:card', s.twitterCard || 'summary_large_image');
  upsertMeta('name', 'twitter:title', ogTitle);
  upsertMeta('name', 'twitter:description', ogDesc);
  upsertMeta('name', 'twitter:image', s.ogImage);
  upsertMeta('name', 'twitter:site', s.twitterHandle);

  upsertLink('icon', s.faviconUrl);

  stripInjectedScripts();
  const ld = document.createElement('script');
  ld.type = 'application/ld+json';
  ld.setAttribute(MARK, '1');
  ld.textContent = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: s.siteName,
    alternateName: s.shortName,
    description: s.description || s.metaDescription,
    url: url || (typeof location !== 'undefined' ? location.origin : ''),
  });
  document.head.appendChild(ld);

  const ga = validId(s.googleAnalyticsId, /^(G-[A-Z0-9]+|UA-\d+-\d+|AW-[A-Z0-9]+|GT-[\w]+)$/i);
  const gtm = validId(s.googleTagManagerId, /^GTM-[A-Z0-9]+$/i);
  // F483: nothing is loaded on the internal admin area.
  if (!onAdminPath()) {
    if (gtm) injectGtm(gtm);
    if (ga) {
      injectGa(ga);
      gaOn = true;
    }
    schedulePageView(); // F485: ours is sent whether or not Google Analytics is on
  }
  injectCustomHtml(s.customHeadHtml);
}

// The published values never change while the page is open, so one application is enough.
export function startSiteHead() {
  applySiteHead();
  trackPageViews(); // F483: added once, however often this runs (StrictMode runs effects twice)
  return () => {};
}

export function setPageTitle(pageTitle) {
  const s = loadSiteSettings();
  const name = s.siteName || 'NIYANTRAN TERMINAL';
  document.title = pageTitle ? `${pageTitle} · ${name}` : s.metaTitle || name;
  schedulePageView(); // F483
}

// F483: conversion events. Only these events and these parameter keys ever reach Google, so no caller
// can send a name, an email address or anything typed by accident. A failure here never reaches the app.
const GA_METHODS = ['email', 'google'];
const GA_EVENTS = {
  sign_up: { method: (v) => GA_METHODS.includes(v) },
  login: { method: (v) => GA_METHODS.includes(v) },
  purchase: {
    transaction_id: (v) => typeof v === 'string' && v.length > 0 && v.length <= 100,
    value: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
    currency: (v) => typeof v === 'string' && /^[A-Z]{3}$/.test(v),
    items: (v) => Array.isArray(v) && v.length <= 10 && v.every((i) => i && typeof i.item_id === 'string'),
  },
};

export function trackGaEvent(name, params) {
  try {
    const rules = Object.prototype.hasOwnProperty.call(GA_EVENTS, name) ? GA_EVENTS[name] : null;
    if (!rules || !gaOn || onAdminPath() || typeof window === 'undefined' || typeof window.gtag !== 'function') return;
    const clean = {};
    for (const [key, ok] of Object.entries(rules)) {
      if (params && Object.prototype.hasOwnProperty.call(params, key) && ok(params[key])) {
        clean[key] = key === 'items' ? params[key].map((i) => ({ item_id: i.item_id })) : params[key];
      }
    }
    const address = cleanAddress();
    if (address) clean.page_location = address;
    window.gtag('event', name, clean);
  } catch { /* analytics must never break the app */ }
}

// F483: Google sign-in returns after a page load, so the click leaves a short-lived mark in this tab.
// Only a return that follows that click counts as a login; a restored session never does.
const GOOGLE_MARK = 'niyantranGoogleAuthStart';
const GOOGLE_MARK_TTL_MS = 10 * 60 * 1000;

export function markGoogleAuthStart() {
  try { sessionStorage.setItem(GOOGLE_MARK, String(Date.now())); } catch { /* restricted storage */ }
}

// F483: `createdAtOf` answers when the account was created (may be async). An account made within the last ten
// minutes was made by this very sign-in, so it is a sign-up; any other return is a login.
const NEW_ACCOUNT_MS = 10 * 60 * 1000;

export function trackGoogleLoginReturn(event, createdAtOf) {
  try {
    if (event !== 'SIGNED_IN' && event !== 'INITIAL_SESSION') return; // either may be the first announcement
    const at = Number(sessionStorage.getItem(GOOGLE_MARK));
    if (!at) return;
    sessionStorage.removeItem(GOOGLE_MARK);
    if (Date.now() - at > GOOGLE_MARK_TTL_MS) return;
    const send = (createdAt) => {
      const made = Date.parse(createdAt);
      const fresh = Number.isFinite(made) && Date.now() - made >= 0 && Date.now() - made <= NEW_ACCOUNT_MS;
      trackGaEvent(fresh ? 'sign_up' : 'login', { method: 'google' });
    };
    if (typeof createdAtOf !== 'function') { send(null); return; }
    Promise.resolve().then(createdAtOf).then(send, () => send(null));
  } catch { /* analytics must never break the app */ }
}
