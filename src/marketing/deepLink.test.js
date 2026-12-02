// F534 (LNK-10): a signed-out visitor opening /#/national/Bills saw the marketing home and lost the destination.
import { describe, expect, it } from 'vitest';
import { deskDeepLink, stashDeskDeepLink } from './deepLink.js';

const memory = () => {
  const map = new Map();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
};

describe('deskDeepLink', () => {
  it('reads the desk and the module from a desk address', () => {
    expect(deskDeepLink('#/national/Bills')).toEqual({ tab: 'national', feature: 'Bills' });
    expect(deskDeepLink('#/law')).toEqual({ tab: 'law', feature: '' });
    expect(deskDeepLink('#/national/Bill%20Passage%20Probability%20Index')).toEqual({ tab: 'national', feature: 'Bill Passage Probability Index' });
    expect(deskDeepLink('#/local/Wards')).toEqual({ tab: 'state', feature: 'Wards' });
  });
  it('ignores the marketing pages, the terminal home, Files, Live TV and auth returns', () => {
    for (const hash of ['', '#', '#/', '#/home', '#/login', '#/signup', '#/pricing', '#/terms', '#/livetv', '#/files', '#/account/credits',
      '#access_token=abc&type=signup', '#/reset-password?type=recovery', '#error_code=otp_expired']) {
      expect(deskDeepLink(hash), hash).toBeNull();
    }
  });
});

describe('stashDeskDeepLink', () => {
  it('stores the destination where TerminalShell reads it after sign-in', () => {
    const storage = memory();
    expect(stashDeskDeepLink(storage, '#/national/Bills')).toBe(true);
    expect(storage.map.get('niyantranLand')).toBe('national');
    expect(storage.map.get('niyantranFeature')).toBe('Bills');
  });
  it('clears an older module when the new address has none', () => {
    const storage = memory();
    storage.setItem('niyantranFeature', 'Old');
    stashDeskDeepLink(storage, '#/law');
    expect(storage.map.get('niyantranLand')).toBe('law');
    expect(storage.map.has('niyantranFeature')).toBe(false);
  });
  it('stores nothing for an address that is not a desk', () => {
    const storage = memory();
    expect(stashDeskDeepLink(storage, '#/login')).toBe(false);
    expect(storage.map.size).toBe(0);
  });
});
