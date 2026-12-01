// F493: the card of a channel that plays only in its own YouTube window. With tab sharing (desktop Chromium) it is
// unchanged; without it (phones, Safari, Firefox) it says plainly that fact-check for the channel needs a computer
// and gives no tab-sharing instruction.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { renderYoutubeOnlyCard } from './PlayerCards.jsx';
import { NEEDS_COMPUTER_CARD_TEXT } from '../factcheck/factCheckText.js';

const base = {
  activeChannel: { name: 'Republic' }, externalWatch: null, sessionStatus: 'idle', windowBlocked: false, knownLiveId: 'abcdefghijk',
  openYoutubeWindow: () => {}, youtubeOnlyWatchUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
};
const html = (props) => renderToStaticMarkup(renderYoutubeOnlyCard({ ...base, ...props }));
const text = (h) => h.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const TAB = /share|tab audio|YouTube tab|browser's prompt/i;

describe('own-window channel card', () => {
  it('with tab sharing: exactly what it rendered without the new argument', () => {
    for (const extra of [{}, { externalWatch: { videoId: 'abcdefghijk' } }, { windowBlocked: true }]) {
      const old = renderToStaticMarkup(renderYoutubeOnlyCard({ ...base, ...extra }));
      expect(html({ ...extra, tabSharing: true })).toBe(old);
    }
    expect(text(html({ tabSharing: true }))).toContain('Watch on YouTube and fact-check');
  });
  it('without tab sharing: says fact-check needs a computer, with no tab-sharing words and no fact-check button', () => {
    for (const extra of [{}, { externalWatch: { videoId: 'abcdefghijk' } }]) {
      const t = text(html({ ...extra, tabSharing: false }));
      expect(t).toContain(NEEDS_COMPUTER_CARD_TEXT);
      expect(t).not.toMatch(TAB);
      expect(t).not.toContain('Watch on YouTube and fact-check');
      expect(t).toContain('Watch on YouTube ↗');
    }
  });
});
