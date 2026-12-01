/**
 * What Enter does in the composer. Enter sends, except while an IME candidate window is open (it commits
 * the candidate), with Shift (a new line), and on a touch screen (F510, CHAT-5): a soft keyboard has no
 * Shift+Enter, so there Enter adds a new line and only the Send button sends.
 */
export function composerEnterSends(event, { coarse = false } = {}) {
  return event.key === 'Enter' && !event.shiftKey && !event.nativeEvent?.isComposing && !coarse;
}
