// 2026-12-03, phone Live TV round 2, item 8: the last channel and list are remembered (localStorage nterLiveTvLast)
// and restored on the next visit if the channel still exists; a channel named in the address wins; storage that
// throws or holds rubbish is ignored.
import { describe, expect, it } from 'vitest';
import { LAST_KEY, channelFromHash, readLast, startList, writeLast } from './lastChannel.js';

const store = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m };
};
const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
const LISTS = [{ id: 'top-hi', kind: 'top' }, { id: 'top-en', kind: 'top' }, { id: 'politics', kind: 'seg' }];
const CHANNELS = [{ id: 'dd-news', lists: ['top-hi'] }, { id: 'wion', lists: ['top-en'] }, { id: 'lallantop', lists: ['politics'] }];

describe('the remembered pair', () => {
  it('is written and read back under nterLiveTvLast', () => {
    const s = store();
    writeLast(s, { channelId: 'wion', list: 'top-en' });
    expect(LAST_KEY).toBe('nterLiveTvLast');
    expect(JSON.parse(s.map.get('nterLiveTvLast'))).toEqual({ channelId: 'wion', list: 'top-en' });
    expect(readLast(s)).toEqual({ channelId: 'wion', list: 'top-en' });
  });
  it('a storage that throws, is missing or holds rubbish gives nothing and never throws', () => {
    expect(readLast(broken)).toBeNull();
    expect(() => writeLast(broken, { channelId: 'wion', list: 'top-en' })).not.toThrow();
    expect(readLast(null)).toBeNull();
    expect(() => writeLast(undefined, { channelId: 'a', list: 'b' })).not.toThrow();
    for (const bad of ['{', '[]', '"x"', '{"channelId":42}', '{"channelId":"<script>"}', JSON.stringify({ channelId: 'a'.repeat(200) })]) {
      expect(readLast(store({ nterLiveTvLast: bad })), bad).toBeNull();
    }
    expect(readLast(store({ nterLiveTvLast: '{"channelId":"wion","list":7}' }))).toEqual({ channelId: 'wion', list: '' });
  });
});

describe('a channel named in the address', () => {
  it('is read from #/livetv?channel=<id>', () => {
    expect(channelFromHash('#/livetv?channel=wion')).toBe('wion');
    expect(channelFromHash('#/LiveTV/?foo=1&channel=dd-news')).toBe('dd-news');
    expect(channelFromHash('#/livetv')).toBe('');
    expect(channelFromHash('#/livetv?channel=')).toBe('');
    expect(channelFromHash('#/livetv?channel=%3Cscript%3E')).toBe('');
    expect(channelFromHash('#/desk?channel=wion')).toBe('');
    expect(channelFromHash(undefined)).toBe('');
  });
});

describe('the list the strip opens on', () => {
  it('the remembered list when it still exists and holds the channel', () => {
    expect(startList({ list: 'top-en', channelId: 'wion', lists: LISTS, channels: CHANNELS })).toBe('top-en');
  });
  it('My list only when a followed channel is still there', () => {
    expect(startList({ list: 'my', channelId: 'wion', lists: LISTS, channels: CHANNELS, following: ['wion'] })).toBe('my');
    expect(startList({ list: 'my', channelId: 'wion', lists: LISTS, channels: CHANNELS, following: [] })).toBe('top-en');
  });
  it('else the first top list holding the channel; else nothing (the bar\'s own default)', () => {
    expect(startList({ list: 'gone', channelId: 'wion', lists: LISTS, channels: CHANNELS })).toBe('top-en');
    expect(startList({ list: 'top-hi', channelId: 'wion', lists: LISTS, channels: CHANNELS })).toBe('top-en');
    expect(startList({ list: '', channelId: 'lallantop', lists: LISTS, channels: CHANNELS })).toBe('');
    expect(startList({ list: 'top-hi', channelId: 'missing', lists: LISTS, channels: CHANNELS })).toBe('');
  });
});
