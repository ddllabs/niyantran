import { useEffect, useState } from 'react';
import { browserStorage, readFollowing, writeFollowing, toggleFollowing, FOLLOW_KEY, FOLLOW_FULL, FOLLOW_MAX } from './following.js';

// "My list" of the Live TV page (moved out of LiveTvPage.jsx unchanged): the followed ids, the note when the list
// is full, the toggle for the channel shown, and the storage listener.
export function useFollowing(activeChannel) {
  const [followNote, setFollowNote] = useState('');
  const [followIds, setFollowIds] = useState(() => readFollowing(browserStorage())); // "My list", this browser only
  const followed = Boolean(activeChannel) && followIds.includes(activeChannel.id);
  // Ids that are no longer channels are only hidden (the bar shows the known ones): they stay stored, so a list is not
  // wiped by an older deployment that does not know a channel yet. They count toward the cap.
  function toggleFollow() {
    if (!activeChannel) return;
    if (!followed && followIds.length >= FOLLOW_MAX) { setFollowNote(FOLLOW_FULL); return; }
    setFollowNote('');
    const next = toggleFollowing(followIds, activeChannel.id);
    setFollowIds(next);
    writeFollowing(browserStorage(), next);
  }
  // Another tab changed My list: take its version, so two tabs do not overwrite each other.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    const onStorage = (e) => { if (!e || e.key === null || e.key === undefined || e.key === FOLLOW_KEY) setFollowIds(readFollowing(browserStorage())); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  return { followIds, followNote, setFollowNote, followed, toggleFollow };
}
