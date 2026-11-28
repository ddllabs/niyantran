// F426: the page tells the panel it may seek only for a recorded YouTube video playing in the page.
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const seen = { panels: [], seeks: [] };
let startMode = 'live';
// The page starts in 'live'; a test can make the first state it declares 'video' (a recorded video).
vi.mock('react', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, useState: (init) => real.useState(init === 'live' ? startMode : init) };
});
vi.mock('./useFactCheck.js', () => ({
  useFactCheck: () => ({ view: { flag: { available: true }, session: { status: 'idle' } }, actions: {} }),
}));
vi.mock('./FactCheckPanel.jsx', () => ({ FactCheckPanel: (props) => { seen.panels.push(props); return null; } }));
vi.mock('./PastSessions.jsx', () => ({ PastSessions: () => null }));
vi.mock('../liveTv/useYoutubePlayer.js', () => ({
  useYoutubePlayer: () => ({ iframeRef: { current: null }, requestMute() {}, getPositionS: () => 0, getPosition: () => null, seekS: (s) => { seen.seeks.push(s); return true; } }),
}));
const { default: LiveTvPage } = await import('../LiveTvPage.jsx');
const { canSeekVideo } = await import('./factCheckText.js');

beforeEach(() => { seen.panels = []; seen.seeks = []; startMode = 'live'; });

describe('canSeek and onSeekTo', () => {
  it('the panel seeks through the page player', () => {
    startMode = 'video';
    renderToStaticMarkup(<LiveTvPage open onClose={() => {}} />);
    const props = seen.panels.at(-1);
    expect(props.canSeek).toBe(false); // no video chosen yet: nothing to move
    props.onSeekTo(61);
    expect(seen.seeks).toEqual([61]);
  });

  it('only a recorded video in the page qualifies: not live, not HLS, not the YouTube window, and one with an id', () => {
    const recorded = { live: false, hls: false, external: false, videoId: 'abcdefghijk' };
    expect(canSeekVideo(recorded)).toBe(true);
    expect(canSeekVideo({ ...recorded, live: true })).toBe(false);
    expect(canSeekVideo({ ...recorded, hls: true })).toBe(false);
    expect(canSeekVideo({ ...recorded, external: true })).toBe(false);
    expect(canSeekVideo({ ...recorded, videoId: null })).toBe(false);
  });

  it('live mode never can', () => {
    renderToStaticMarkup(<LiveTvPage open onClose={() => {}} />);
    expect(seen.panels.at(-1).canSeek).toBe(false);
  });
});
