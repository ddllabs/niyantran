// F366: small pure helpers for the Live TV channel card and the now-playing row.

/** Per-category channel counts for the Segments chips; ALL is the total. Order follows `categories`. */
export function segmentCounts(channels, categories) {
  const list = Array.isArray(channels) ? channels : [];
  return (Array.isArray(categories) ? categories : []).map((category) => ({
    category,
    count: category === 'ALL' ? list.length : list.filter((c) => c?.category === category).length,
  }));
}

/** True for a channel that cannot play in this page: the server says it plays only on YouTube, or the player refused it here (the page sets `onYoutube`). */
export const isOnYoutubeOnly = (channel) => channel?.playsOnYouTubeOnly === true || channel?.onYoutube === true;

/** The status word's style key: 'onyoutube' for a channel that plays only on YouTube, else the status. */
export const channelStatusKey = (channel) => (isOnYoutubeOnly(channel) ? 'onyoutube' : channel?.status || 'recent');

/** "On YouTube" for a channel that plays only on YouTube (never LIVE); LIVE or SOON; '' for anything else. The server marks every channel 'recent' unless it detects a live stream, so "RECENT" says nothing and is not printed. */
export function channelStatusLabel(channel) {
  if (isOnYoutubeOnly(channel)) return 'On YouTube';
  return channel?.status === 'live' ? 'LIVE' : channel?.status === 'soon' ? 'SOON' : '';
}

/** The second line of a channel tile: LIVE or SOON, then the language when the data has one; '' when neither. */
export function channelSubline(channel) {
  return [channelStatusLabel(channel), typeof channel?.lang === 'string' ? channel.lang.trim() : ''].filter(Boolean).join(' · ');
}

/** "channel · language · kind" under the video. */
export function nowPlayingLine({ mode, channel, item = null }) {
  if (!channel) return '';
  const kind = mode === 'video' ? 'Video' : mode === 'archive' ? item?.segment || 'Archive' : channel.category;
  return [channel.name, channel.lang, kind].filter(Boolean).join(' · ');
}

// 2026-12-03: the channel's own YouTube avatar (the server's `logoUrl`), only as https on YouTube's image hosts; ''
// for anything else, so the tile keeps its coloured tag.
const LOGO_HOSTS = new Set(['yt3.ggpht.com', 'yt3.googleusercontent.com']);
export function channelLogo(channel) {
  const raw = channel?.logoUrl;
  if (typeof raw !== 'string' || !raw) return '';
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && LOGO_HOSTS.has(u.hostname) && !u.username && !u.password && !u.port ? u.href : '';
  } catch { return ''; }
}
