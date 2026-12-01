// F485: the page key is a closed set, so nothing typed into an address can reach the analytics table.
import { describe, expect, it } from 'vitest';
import { isPageKey, landingProps, pageKey } from './pageKey.js';

const key = (pathname, hash = '') => pageKey({ pathname, hash });

describe('pageKey: paths', () => {
  it.each([
    ['/', '/'],
    ['/privacy', '/privacy'],
    ['/terms', '/terms'],
    ['/about', '/about'],
    ['/contact', '/contact'],
    ['/refunds', '/refunds'],
    ['/delivery', '/delivery'],
    ['/forgot-password', '/forgot-password'],
    ['/reset-password', '/reset-password'],
    ['/privacy/', '/privacy'],
  ])('%s -> %s', (path, expected) => expect(key(path)).toBe(expected));

  it('turns any other path into /(other)', () => {
    expect(key('/some/random/path')).toBe('/(other)');
    expect(key('/pricing')).toBe('/(other)');
  });

  it('is null on the admin area', () => {
    for (const p of ['/admin', '/admin/', '/admin/users']) expect(key(p, '#/national')).toBeNull();
    expect(key('/administrator')).toBe('/(other)');
  });
});

describe('pageKey: marketing hashes', () => {
  it.each([
    ['#pricing', '/pricing'],
    ['#/pricing', '/pricing'],
    ['#/login', '/login'],
    ['#login', '/login'],
    ['#/signup', '/signup'],
    ['#/register', '/signup'],
    ['#/forgot-password', '/forgot-password'],
    ['#/reset-password', '/reset-password'],
    ['#/privacy', '/privacy'],
    ['#terms', '/terms'],
    ['#/refunds', '/refunds'],
    ['#/delivery', '/delivery'],
    ['#/about', '/about'],
    ['#/contact', '/contact'],
  ])('%s -> %s', (hash, expected) => expect(key('/', hash)).toBe(expected));
});

describe('pageKey: hashes with = (sign-in tokens)', () => {
  it('ignores them and keys by the path alone', () => {
    expect(key('/', '#access_token=abc&type=recovery')).toBe('/');
    expect(key('/', '#error_code=otp_expired&error=access_denied')).toBe('/');
    expect(key('/privacy', '#type=recovery&token=x')).toBe('/privacy');
  });
  it('never lets a token reach the key', () => {
    expect(JSON.stringify(key('/', '#access_token=SECRET'))).not.toContain('SECRET');
  });
});

describe('pageKey: terminal', () => {
  it('maps the bare terminal address and home', () => {
    expect(key('/', '')).toBe('/');
    expect(key('/', '#')).toBe('/');
    expect(key('/', '#/')).toBe('#/home');
    expect(key('/', '#/home')).toBe('#/home');
  });

  it('maps live TV including the old address, and files', () => {
    expect(key('/', '#/livetv')).toBe('#/livetv');
    expect(key('/', '#livetv')).toBe('#/livetv');
    expect(key('/', '#/files')).toBe('#/files');
  });

  it('maps the account sections and an unknown one to credits', () => {
    for (const s of ['credits', 'usage', 'activity', 'billing']) expect(key('/', `#/account/${s}`)).toBe(`#/account/${s}`);
    expect(key('/', '#/account/whatever')).toBe('#/account/credits');
    expect(key('/', '#/account')).toBe('#/account/credits');
  });

  it('drops a ? inside the hash first', () => {
    expect(key('/', '#/account/billing?plan=pro')).toBe('#/account/billing');
    expect(key('/', '#/national?q=secret')).toBe('#/national');
  });

  it('maps the eight desks, with local read as state', () => {
    for (const d of ['global', 'national', 'state', 'law', 'economics', 'carbon', 'sports', 'entertainment']) {
      expect(key('/', `#/${d}`)).toBe(`#/${d}`);
    }
    expect(key('/', '#/local')).toBe('#/state');
  });

  it('keeps a module name with spaces and symbols, URI-decoded', () => {
    expect(key('/', '#/national/Bills%20%26%20Acts')).toBe('#/national/Bills & Acts');
    expect(key('/', '#/national/Bills & Acts')).toBe('#/national/Bills & Acts');
    expect(key('/', "#/law/Rights (Women's) / Children, 1+2 – ok — fine-x")).toBe("#/law/Rights (Women's) / Children, 1+2 – ok — fine-x");
  });

  it('turns a bad module into the (other) module of its desk', () => {
    expect(key('/', `#/national/${'a'.repeat(81)}`)).toBe('#/national/(other)');
    expect(key('/', '#/national/Order12345')).toBe('#/national/(other)');
    expect(key('/', '#/national/Order1234')).toBe('#/national/Order1234');
    expect(key('/', '#/national/<script>')).toBe('#/national/(other)');
    expect(key('/', '#/national/%E0%A4%A')).toBe('#/national/(other)');
    expect(key('/', '#/national/a@b.c')).toBe('#/national/(other)');
  });

  it('rejects a module with five or more digits in total, across spaces and separators', () => {
    expect(key('/', '#/national/Rahul Sharma 9876 543 210')).toBe('#/national/(other)');
    expect(key('/', '#/national/Rahul%20Sharma%209876%20543%20210')).toBe('#/national/(other)');
    expect(key('/', '#/national/98-76-5')).toBe('#/national/(other)');
    expect(key('/', '#/national/9 8 7 6 5')).toBe('#/national/(other)');
    expect(key('/', '#/national/Order 12345')).toBe('#/national/(other)');
  });

  it('counts any Unicode digit, such as Devanagari', () => {
    expect(key('/', '#/national/\u0967\u0968\u0969\u096A\u096B')).toBe('#/national/(other)');
    expect(key('/', '#/national/\u0967\u0968 \u0969\u096A\u096B')).toBe('#/national/(other)');
    expect(key('/', '#/national/\u0967\u0968\u0969\u096A')).toBe('#/national/\u0967\u0968\u0969\u096A');
  });

  it('keeps an ordinary name with a year', () => {
    expect(key('/', '#/economics/Budget 2026')).toBe('#/economics/Budget 2026');
    expect(key('/', '#/economics/Budget%202026-27')).toBe('#/economics/(other)'); // six digits
    expect(key('/', '#/law/Section 302')).toBe('#/law/Section 302');
  });

  it('treats a trailing slash as no module', () => {
    expect(key('/', '#/national/')).toBe('#/national');
  });

  it('turns any other hash into #/(other)', () => {
    expect(key('/', '#/nonsense')).toBe('#/(other)');
    expect(key('/', '#/nonsense/deeper')).toBe('#/(other)');
    expect(key('/', '#section-2')).toBe('#/(other)');
  });
});

describe('isPageKey', () => {
  it('accepts every key pageKey makes', () => {
    const samples = [
      ['/', ''], ['/privacy', ''], ['/zzz', ''], ['/', '#/pricing'], ['/', '#/'], ['/', '#/livetv'], ['/', '#/files'],
      ['/', '#/account/usage'], ['/', '#/local'], ['/', '#/national/Bills%20%26%20Acts'], ['/', '#/national/Order12345'], ['/', '#/national/Rahul Sharma 9876 543 210'], ['/', '#/economics/Budget 2026'],
      ['/', '#/nope'], ['/', '#/law/Rights (Women\'s)'],
    ];
    for (const [p, h] of samples) expect(isPageKey(key(p, h))).toBe(true);
  });

  it.each([
    [undefined], [null], [42], [{}], [''], ['/admin'], ['/anything'], ['#/'], ['#/local'], ['#/nope'],
    ['#/national/Rahul Sharma 9876 543 210'], ['#/national/\u0967\u0968\u0969\u096A\u096B'],
    ['#/national/<b>'], ['#/national/'], ['#/national/Order12345'], ['#/account/other'], ['#/national/' + 'a'.repeat(81)],
    ['x'.repeat(121)], ['#/(other)/x'], ['https://example.com/'], ['#/home/x'],
  ])('rejects %j', (value) => expect(isPageKey(value)).toBe(false));

  it('accepts the fixed (other) keys', () => {
    expect(isPageKey('/(other)')).toBe(true);
    expect(isPageKey('#/(other)')).toBe(true);
    expect(isPageKey('#/national/(other)')).toBe(true);
  });
});

describe('landingProps', () => {
  const base = { search: '', referrer: '', host: 'terminal.example' };

  it('is empty with no tags and no referrer', () => {
    expect(landingProps(base)).toEqual({});
  });

  it('reads the six utm tags, trimmed, and nothing else', () => {
    expect(
      landingProps({
        ...base,
        search: '?utm_source=%20Instagram%20&utm_medium=paid&utm_campaign=Launch&utm_content=a&utm_term=b&utm_id=123&q=secret&email=a@b.c',
      }),
    ).toEqual({ utm: { source: 'Instagram', medium: 'paid', campaign: 'Launch', content: 'a', term: 'b', id: '123' } });
  });

  it('drops empty utm values and omits utm when none remain', () => {
    expect(landingProps({ ...base, search: '?utm_source=&utm_medium=%20%20' })).toEqual({});
    expect(landingProps({ ...base, search: '?utm_source=&utm_campaign=x' })).toEqual({ utm: { campaign: 'x' } });
  });

  it('limits a utm value to 100 characters', () => {
    const { utm } = landingProps({ ...base, search: `?utm_campaign=${'c'.repeat(150)}` });
    expect(utm.campaign).toHaveLength(100);
  });

  it('reports the name of the first click id in the fixed order, never its value', () => {
    expect(landingProps({ ...base, search: '?ttclid=T&fbclid=VALUE123' })).toEqual({ click: 'fbclid' });
    expect(landingProps({ ...base, search: '?gclid=G' })).toEqual({ click: 'gclid' });
    expect(landingProps({ ...base, search: '?li_fat_id=L&msclkid=M' })).toEqual({ click: 'msclkid' });
    expect(JSON.stringify(landingProps({ ...base, search: '?fbclid=VALUE123' }))).not.toContain('VALUE123');
    expect(landingProps({ ...base, search: '?fbclid=' })).toEqual({});
  });

  it('keeps only the lower-case host of an outside referrer', () => {
    expect(landingProps({ ...base, referrer: 'https://L.Instagram.com/path?token=secret#frag' })).toEqual({ ref: 'l.instagram.com' });
    expect(JSON.stringify(landingProps({ ...base, referrer: 'https://l.instagram.com/path?token=secret' }))).not.toMatch(/secret|path/);
  });

  it('treats www.<host> and <host> as the same site', () => {
    expect(landingProps({ ...base, referrer: 'https://www.terminal.example/x' })).toEqual({});
    expect(landingProps({ ...base, host: 'www.terminal.example', referrer: 'https://terminal.example/x' })).toEqual({});
    expect(landingProps({ ...base, host: 'www.terminal.example:5173', referrer: 'http://www.terminal.example:5173/' })).toEqual({});
    expect(landingProps({ ...base, referrer: 'https://www.instagram.com/' })).toEqual({ ref: 'www.instagram.com' });
    expect(landingProps({ ...base, referrer: 'https://nottest.example/' })).toEqual({ ref: 'nottest.example' });
    expect(landingProps({ ...base, referrer: 'https://www.terminal.example.evil.com/' })).toEqual({ ref: 'www.terminal.example.evil.com' });
  });

  it('omits a referrer from our own host, an unparseable one and a non-web one', () => {
    expect(landingProps({ ...base, referrer: 'https://terminal.example/somewhere' })).toEqual({});
    expect(landingProps({ ...base, host: 'terminal.example:5173', referrer: 'http://terminal.example:5173/x' })).toEqual({});
    expect(landingProps({ ...base, referrer: 'not a url' })).toEqual({});
    expect(landingProps({ ...base, referrer: 'android-app://com.instagram.android' })).toEqual({});
  });

  it('survives missing arguments', () => {
    expect(landingProps()).toEqual({});
    expect(landingProps({})).toEqual({});
  });
});
