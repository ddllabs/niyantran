/**
 * F485: the page key and the landing properties of a page view.
 *
 * The key is a closed set: a path or hash the site knows, or an "(other)" key, so nothing typed into
 * an address is stored. The server imports isPageKey, so this file imports nothing but the tab list.
 */
import { TABS } from '../desks/tabs.js';

const PATH_KEYS = new Set([
  '/', '/privacy', '/terms', '/about', '/contact', '/refunds', '/delivery', '/forgot-password', '/reset-password',
]);
// Legal pages are reachable as a path or as #/<name>; both give the path key.
const LEGAL_HASHES = ['privacy', 'terms', 'about', 'contact', 'refunds', 'delivery'];
const ACCOUNT_SECTIONS = ['credits', 'usage', 'activity', 'billing'];
const DESKS = new Set(TABS.filter((t) => t.id !== 'home').map((t) => t.id));

const OTHER = '(other)';
const MAX_KEY = 120;
const MAX_MODULE = 80;
// Letters, digits, space and & ( ) / + , ' – — -
const MODULE_CHARS = /^[\p{L}\p{N} &()/+,'–—-]+$/u;
// F485: five or more digits in all, however they are spaced or dashed, could be a phone or ID number.
const MAX_DIGITS = 4;
const digitCount = (text) => (text.match(/\p{N}/gu) || []).length;

const FIXED_KEYS = new Set([
  ...PATH_KEYS, '/pricing', '/login', '/signup', '/(other)', '#/home', '#/livetv', '#/files', '#/(other)',
  ...ACCOUNT_SECTIONS.map((s) => `#/account/${s}`),
  ...[...DESKS].flatMap((d) => [`#/${d}`, `#/${d}/${OTHER}`]),
]);

function validModule(text) {
  return typeof text === 'string' && text.length >= 1 && text.length <= MAX_MODULE && MODULE_CHARS.test(text) && digitCount(text) <= MAX_DIGITS;
}

function decode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

/** The key of an address, or null on the admin area (never recorded). */
export function pageKey({ pathname = '/', hash = '' } = {}) {
  const path = String(pathname || '/').replace(/\/+$/, '') || '/';
  if (/^\/admin(\/|$)/.test(path)) return null;
  if (path !== '/') return PATH_KEYS.has(path) ? path : '/(other)';

  const bare = String(hash || '').split('?')[0];
  if (bare.includes('=')) return '/'; // sign-in tokens and error hashes: the path alone
  const raw = bare.replace(/^#/, '');
  if (raw === '') return '/';
  const trimmed = raw.replace(/^\/+/, '');
  const lower = trimmed.toLowerCase();

  // Marketing pages, read as the marketing site reads them (a prefix of the hash).
  if (lower.startsWith('forgot-password') || lower.startsWith('forgotpassword')) return '/forgot-password';
  if (lower.startsWith('reset-password') || lower.startsWith('resetpassword')) return '/reset-password';
  if (lower.startsWith('pricing')) return '/pricing';
  if (lower.startsWith('signup') || lower.startsWith('register')) return '/signup';
  if (lower.startsWith('login')) return '/login';
  const legal = LEGAL_HASHES.find((name) => lower.startsWith(name));
  if (legal) return `/${legal}`;

  const [head, ...rest] = trimmed.split('/');
  const desk = head.toLowerCase();
  const tail = rest.join('/');
  if (desk === '') return '#/home'; // "#/"
  if (desk === 'home') return rest.length ? '#/(other)' : '#/home';
  if (desk === 'livetv') return rest.length ? '#/(other)' : '#/livetv';
  if (desk === 'files') return rest.length ? '#/(other)' : '#/files';
  if (desk === 'account') {
    const section = rest[0] ? rest[0].toLowerCase() : '';
    return `#/account/${ACCOUNT_SECTIONS.includes(section) ? section : 'credits'}`;
  }
  const tab = desk === 'local' ? 'state' : desk;
  if (!DESKS.has(tab)) return '#/(other)';
  if (tail === '') return `#/${tab}`;
  const module = decode(tail);
  return `#/${tab}/${validModule(module) ? module : OTHER}`;
}

/** True only for a string pageKey can produce. */
export function isPageKey(text) {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_KEY) return false;
  if (FIXED_KEYS.has(text)) return true;
  const match = /^#\/([a-z]+)\/(.+)$/s.exec(text);
  return Boolean(match) && DESKS.has(match[1]) && validModule(match[2]);
}

const UTM_NAMES = ['source', 'medium', 'campaign', 'content', 'term', 'id'];
const CLICK_IDS = ['fbclid', 'gclid', 'gbraid', 'wbraid', 'dclid', 'msclkid', 'ttclid', 'li_fat_id'];
const MAX_UTM = 100;

/** The campaign tags, first click-id name and outside referrer host of a landing. Keys appear only when present. */
export function landingProps({ search = '', referrer = '', host = '' } = {}) {
  const out = {};
  let params;
  try {
    params = new URLSearchParams(String(search || ''));
  } catch {
    params = new URLSearchParams();
  }

  const utm = {};
  for (const name of UTM_NAMES) {
    const value = (params.get(`utm_${name}`) || '').trim().slice(0, MAX_UTM).trim();
    if (value) utm[name] = value;
  }
  if (Object.keys(utm).length) out.utm = utm;

  const click = CLICK_IDS.find((id) => (params.get(id) || '') !== '');
  if (click) out.click = click;

  try {
    const url = new URL(String(referrer || ''));
    const site = (name) => name.replace(/^www\./, ''); // www.<host> and <host> are one site
    const ownHost = site(String(host || '').toLowerCase().replace(/:\d+$/, ''));
    const refHost = url.hostname.toLowerCase();
    if ((url.protocol === 'http:' || url.protocol === 'https:') && /^[a-z0-9.-]{1,253}$/.test(refHost) && site(refHost) !== ownHost) {
      out.ref = refHost;
    }
  } catch {
    /* no referrer, or not a web address */
  }
  return out;
}
