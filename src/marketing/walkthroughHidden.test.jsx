// F534 (LNK-8): "Watch overview" and the play card promised a walkthrough that opened placeholder copy when no
// video was configured. Both are hidden until one is, and shown when it is.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const intro = vi.hoisted(() => ({ current: { enabled: true, videoUrl: '' } }));
vi.mock('../lib/marketingIntroVideo.js', () => ({
  emptyIntroVideo: () => intro.current,
  fetchIntroVideo: async () => intro.current,
  videoPlayback: (meta) => (meta?.videoUrl ? { kind: 'file', src: meta.videoUrl } : meta?.externalUrl ? { kind: 'iframe', src: meta.externalUrl } : { kind: 'none' }),
}));
vi.mock('./SegmentCarousel.jsx', () => ({ default: () => <section id="coverage" /> }));
vi.mock('./NterLatestRail.jsx', () => ({ default: () => null }));
vi.mock('./BillAiDropDemo.jsx', () => ({ default: () => null }));

const render = async () => {
  const { default: HomePage } = await import('./HomePage.jsx');
  return renderToStaticMarkup(<HomePage onLogin={() => {}} onCoverage={() => {}} onPricing={() => {}} />);
};

describe('walkthrough video', () => {
  it('is hidden when none is configured', async () => {
    intro.current = { enabled: true, videoUrl: '', externalUrl: '' };
    const html = await render();
    expect(html).not.toContain('Watch overview');
    expect(html).not.toContain('mkt-walk-video-face');
    expect(html).not.toContain('Play product walkthrough');
    expect(html).toContain('mkt-showcase-top no-video');
    expect(html).toContain('Open the terminal');
  });
  it('is hidden when the owner switched it off', async () => {
    intro.current = { enabled: false, videoUrl: '/walkthrough.mp4' };
    const html = await render();
    expect(html).not.toContain('Watch overview');
    expect(html).not.toContain('mkt-walk-video-face');
  });
  it.each([
    ['an uploaded file', { enabled: true, videoUrl: '/walkthrough.mp4' }],
    ['a link', { enabled: true, externalUrl: 'https://www.youtube.com/watch?v=abcdefghijk' }],
  ])('is shown for %s', async (_, meta) => {
    intro.current = meta;
    const html = await render();
    expect(html).toContain('Watch overview');
    expect(html).toContain('Play product walkthrough');
    expect(html).not.toContain('no-video');
  });
});
