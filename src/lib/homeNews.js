/** News freshness is independent of market/conflict refresh preferences. */
export const NEWS_CACHE_MS = 5 * 60_000;
export const NEWS_POLL_MS = 60_000;
const MAX_SAVED_AGE_MS = 24 * 60 * 60_000;

export function savedHomeNews(body, now = Date.now()) {
  if (body?.delivery !== 'publisher' || !Array.isArray(body.rows)) return null;
  const checked = Date.parse(body.checked_at);
  if (!Number.isFinite(checked) || now - checked > MAX_SAVED_AGE_MS || checked > now + 60_000) return null;
  const stale = Boolean(body.stale || body.archive || now - checked >= NEWS_CACHE_MS);
  return { ...body, stale, archive: stale, ageH: body.updated ? Math.max(0, (now - Date.parse(body.updated)) / 3600000) : null };
}

export function newsPublication(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '';
}

export function newsCheckLabel(body, now = Date.now()) {
  const checked = Date.parse(body?.checked_at);
  if (!Number.isFinite(checked)) return 'waiting for stories';
  const minutes = Math.max(0, Math.floor((now - checked) / 60_000));
  const when = minutes < 1 ? 'just now' : minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
  const stale = body.stale || body.archive || now - checked >= NEWS_CACHE_MS;
  return `${stale ? 'previously fetched' : 'checked'} · ${when}`;
}

export function isPublisherArtwork(src) {
  return /\/article-default\.svg(?:[?#].*)?$/i.test(String(src || ''));
}

/**
 * F545: the news body Home shows after a check, and whether that check failed. A failed check keeps the stories
 * saved on this device (marked stale), so a phone can show them as earlier stories instead of an error.
 */
export function afterNewsCheck(result, previous) {
  if (result?.ok) return { body: result, failed: false };
  return { body: previous ? { ...previous, stale: true, archive: true, note: result?.note } : result, failed: true };
}

/** F545: what the phone news section shows: live stories, saved (earlier) stories, a loading line or a down line. */
export function homeNewsState({ rows = 0, loading = false, failed = false } = {}) {
  if (rows > 0) return failed ? 'saved' : 'live';
  return loading ? 'loading' : 'down';
}

/** F545: a story's age for a card: minutes or hours for today's stories, else its date. */
export function newsAgo(iso, now = Date.now()) {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 0 || minutes >= 24 * 60) return newsPublication(iso);
  if (minutes < 1) return 'just now';
  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
}
