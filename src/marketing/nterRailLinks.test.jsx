// F534 (LNK-22): a story without a link rendered <a href="#" target="_blank"> (a new tab onto this page).
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const rows = vi.hoisted(() => ({ list: [] }));
vi.mock('../lib/nterNewsClient.js', () => ({
  useNterLatest: () => ({ rows: rows.list, loading: false, error: '', checked_at: null, archive: false, stale: false, waiting: false, note: '', refresh() {} }),
}));
import NterLatestRail from './NterLatestRail.jsx';

describe('rail story cards', () => {
  it('links a story that has a link, in a new tab', () => {
    rows.list = [{ id: 1, title: 'Linked story', link: 'https://nter.news/a/' }];
    const html = renderToStaticMarkup(<NterLatestRail />);
    expect(html).toMatch(/<a href="https:\/\/nter\.news\/a\/" target="_blank" rel="noreferrer" class="nter-news-card"/);
  });
  it('shows a story without a link as plain content: no anchor, no "#", no new tab', () => {
    rows.list = [{ id: 2, title: 'Unlinked story' }];
    const html = renderToStaticMarkup(<NterLatestRail />);
    const grid = html.slice(html.indexOf('data-testid="nter-latest-grid"'));
    expect(grid).toContain('Unlinked story');
    expect(grid).toContain('<div class="nter-news-card">');
    expect(grid).not.toContain('href="#"');
    expect(grid).not.toMatch(/<a [^>]*class="nter-news-card"/);
  });
});
