// F531 (LNK-2): on the path forms /reset-password and /forgot-password, every button and header link only changed the
// hash, and the page is chosen by the path first, so the user stayed on the same page. Like the legal paths, an auth
// path is left by pushing the hash route at the site root.
import { describe, expect, it } from 'vitest';
import { marketingNav } from './MarketingSite.jsx';

describe('marketingNav', () => {
  it('leaves /reset-password and /forgot-password for the hash route at the root', () => {
    expect(marketingNav('/reset-password', 'login')).toEqual({ push: '/#/login' });
    expect(marketingNav('/reset-password', 'forgot-password')).toEqual({ push: '/#/forgot-password' });
    expect(marketingNav('/forgot-password', 'login')).toEqual({ push: '/#/login' });
    expect(marketingNav('/reset-password', 'pricing')).toEqual({ push: '/#/pricing' });
    expect(marketingNav('/forgot-password', 'home')).toEqual({ push: '/#/' });
  });
  it('keeps the existing behaviour elsewhere', () => {
    expect(marketingNav('/', 'login')).toEqual({ hash: '#/login' });
    expect(marketingNav('/terms', 'login')).toEqual({ push: '/#/login' });
    expect(marketingNav('/', 'terms')).toEqual({ push: '/terms' });
    expect(marketingNav('/terms', 'terms')).toEqual({ stay: true });
  });
});
