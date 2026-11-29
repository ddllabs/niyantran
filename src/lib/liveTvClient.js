/**
 * Live TV API client.
 * Backend requests for channels, videos, live streams, schedule, and archive.
 */

// A read of the channel list started before the page asks (the shell does it when the address is Live TV, or when
// the LIVE TV button is pointed at), so the page's first read can reuse it. Used once, and only while young.
const PREFETCH_MAX_AGE_MS = 15000;
let prefetched = null; // { at, promise }

/** Starts reading the channel list now (or returns the read already started and still young). Never rejects. */
export function prefetchLiveTvChannels() {
  if (!prefetched || Date.now() - prefetched.at >= PREFETCH_MAX_AGE_MS) {
    prefetched = { at: Date.now(), promise: readChannels() };
  }
  return prefetched.promise;
}

export async function fetchLiveTvChannels(category) {
  const unfiltered = !category || category === 'ALL';
  if (prefetched && Date.now() - prefetched.at >= PREFETCH_MAX_AGE_MS) prefetched = null; // too old to be believed
  if (unfiltered && prefetched) {
    const { promise } = prefetched;
    prefetched = null; // used once: a later read (a retry, a reload) asks the server again
    const data = await promise;
    if (data && data.ok) return data;
  }
  return readChannels(category);
}

async function readChannels(category) {
  try {
    const q = category && category !== 'ALL' ? '?category=' + encodeURIComponent(category) : '';
    const res = await fetch('/api/livetv/channels' + q);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } catch (err) {
    return { ok: false, error: err.message, channels: [], categories: [] };
  }
}

export async function fetchLiveTvVideos(channelId) {
  if (!channelId) return { ok: false, error: 'channelId required', recentVideos: [], upcomingVideos: [] };
  try {
    const res = await fetch('/api/livetv/videos?channelId=' + encodeURIComponent(channelId));
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } catch (err) {
    return { ok: false, error: err.message, recentVideos: [], upcomingVideos: [] };
  }
}

export async function fetchLiveTvSchedule(channelId) {
  try {
    const p = channelId ? '?channel=' + encodeURIComponent(channelId) : '';
    const res = await fetch('/api/livetv/schedule' + p);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } catch (err) {
    return { ok: false, error: err.message, items: [] };
  }
}

export async function fetchLiveTvArchive(channelId) {
  try {
    const p = channelId ? '?channel=' + encodeURIComponent(channelId) : '';
    const res = await fetch('/api/livetv/archive' + p);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } catch (err) {
    return { ok: false, error: err.message, items: [] };
  }
}
