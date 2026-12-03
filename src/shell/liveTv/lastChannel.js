// 2026-12-03 round 2 (8): the channel and list watched last on a phone, remembered in this browser
// (localStorage nterLiveTvLast, { channelId, list }) and restored on the next visit if the channel still exists.
// A channel named in the address (#/livetv?channel=<id>) wins. Every storage access is wrapped: a private window,
// blocked site data or a stub that throws simply means nothing is remembered.

export const LAST_KEY = 'nterLiveTvLast';
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const okId = (v) => (typeof v === 'string' && ID.test(v) ? v : '');

/** { channelId, list } from `storage`, or null when there is nothing usable. `list` is '' when it is not an id. */
export function readLast(storage) {
  try {
    const raw = storage?.getItem?.(LAST_KEY);
    if (typeof raw !== 'string') return null;
    const v = JSON.parse(raw);
    const channelId = okId(v?.channelId);
    return channelId ? { channelId, list: okId(v.list) } : null;
  } catch {
    return null;
  }
}

/** Writes { channelId, list }; does nothing (and never throws) when the storage cannot be written. */
export function writeLast(storage, { channelId, list }) {
  if (!okId(channelId)) return;
  try { storage?.setItem?.(LAST_KEY, JSON.stringify({ channelId, list: okId(list) })); } catch { /* not remembered */ }
}

/** The channel id of #/livetv?channel=<id> (any case for the page part, a trailing slash allowed); '' otherwise. */
export function channelFromHash(hash) {
  const m = /^#\/?livetv\/?\?(.*)$/i.exec(typeof hash === 'string' ? hash : '');
  if (!m) return '';
  try { return okId(new URLSearchParams(m[1]).get('channel') || ''); } catch { return ''; }
}

/**
 * The list the strip opens on for `channelId`: `list` while it still exists and holds the channel ('my' while a
 * followed channel is still there and the channel is followed), else the first top list holding the channel, else ''
 * (the bar's own default).
 */
export function startList({ list, channelId, lists = [], channels = [], following = [] }) {
  const channel = channels.find((c) => c.id === channelId);
  if (!channel) return '';
  const tops = lists.filter((l) => l.kind === 'top');
  if (list === 'my' && following.includes(channelId)) return 'my';
  if (list && tops.some((l) => l.id === list) && channel.lists?.includes(list)) return list;
  return tops.find((l) => channel.lists?.includes(l.id))?.id || '';
}
