/**
 * What Enter does in the composer. Enter sends, except while an IME candidate window is open (it commits
 * the candidate), with Shift (a new line), and on a touch screen (F510, CHAT-5): a soft keyboard has no
 * Shift+Enter, so there Enter adds a new line and the Send button sends. A touch screen can also have a
 * hardware keyboard (a tablet), so Ctrl+Enter and Cmd+Enter always send, on every pointer type.
 */
export function composerEnterSends(event, { coarse = false } = {}) {
  if (event.key !== 'Enter' || event.nativeEvent?.isComposing) return false;
  if (event.ctrlKey || event.metaKey) return true;
  return !event.shiftKey && !coarse;
}
