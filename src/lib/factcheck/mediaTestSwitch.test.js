// F491: the hidden switch for the stream-audio test. Read from ?fcmedia=1 once, then remembered for the tab.
import { describe, expect, it } from 'vitest';
import { MEDIA_TEST_KEY, readMediaTestSwitch } from './mediaTestSwitch.js';

function storage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (Object.hasOwn(data, k) ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v); },
    removeItem: (k) => { delete data[k]; },
  };
}
const env = (search, store = storage()) => ({ location: { search }, sessionStorage: store });

describe('readMediaTestSwitch', () => {
  it('is off with no query and nothing remembered', () => {
    expect(readMediaTestSwitch(env(''))).toBe(false);
  });
  it('is on with ?fcmedia=1 and remembers it for the tab', () => {
    const store = storage();
    expect(readMediaTestSwitch(env('?fcmedia=1', store))).toBe(true);
    expect(store.data[MEDIA_TEST_KEY]).toBe('1');
    // in-app navigation drops the query; the tab still has it
    expect(readMediaTestSwitch(env('', store))).toBe(true);
  });
  it('?fcmedia=0 turns it off and forgets it', () => {
    const store = storage({ [MEDIA_TEST_KEY]: '1' });
    expect(readMediaTestSwitch(env('?fcmedia=0', store))).toBe(false);
    expect(readMediaTestSwitch(env('', store))).toBe(false);
  });
  it('any other value is off', () => {
    for (const q of ['?fcmedia=true', '?fcmedia=', '?fcmedia=2', '?other=1']) expect(readMediaTestSwitch(env(q))).toBe(false);
  });
  it('storage that throws never breaks the read: the query alone still decides', () => {
    const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
    expect(readMediaTestSwitch(env('?fcmedia=1', broken))).toBe(true);
    expect(readMediaTestSwitch(env('', broken))).toBe(false);
    const throwing = { get location() { throw new Error('x'); }, get sessionStorage() { throw new Error('x'); } };
    expect(readMediaTestSwitch(throwing)).toBe(false);
  });
  it('a missing window (node) is off', () => {
    expect(readMediaTestSwitch({})).toBe(false);
    expect(readMediaTestSwitch(undefined)).toBe(false);
  });
});
