// F431: the AI reads a private file only once it is indexed. An attached private file that is not indexed says so,
// with Index for AI and its estimated credits; one being indexed says it is; an indexed one says nothing extra.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../lib/supabaseClient.js', () => ({ supabase: null }));
import AttachmentTray from './AttachmentTray.jsx';
import { indexEstimateCredits } from '../fileManager/fileManagerService.js';

const pf = (id) => ({ id: `a-${id}`, kind: 'private_file', file_id: id, title: `${id}.pdf` });
const render = (status, lang = 'en', onIndexFile = () => {}) => renderToStaticMarkup(
  <AttachmentTray attachments={[pf('f1')]} indexedKeys={new Set()} locked={false} onRemove={() => {}} lang={lang}
    privateStatus={status} onIndexFile={onIndexFile} />,
);

describe('AttachmentTray: private files and their index state (F431)', () => {
  it('an unindexed file says the AI cannot read it yet, and offers to index it with its estimated credits', () => {
    const html = render({ f1: { id: 'f1', index_status: 'not_indexed', page_count: null, size_bytes: 150000 } });
    expect(html).toContain('Not readable yet — the AI sees only its name until it is indexed.');
    expect(html).toMatch(/<button type="button" class="ai-v2-file-index">Index for AI \(about 120 credits\)<\/button>/);
  });

  it('a file being indexed says so, without the button', () => {
    const html = render({ f1: { id: 'f1', index_status: 'indexing_chunking', page_count: 3, size_bytes: 1 } });
    expect(html).toContain('Indexing — the AI can read it once this finishes.');
    expect(html).not.toContain('ai-v2-file-index');
  });

  it('an indexed file, or one whose state is not known, shows neither', () => {
    for (const status of [{ f1: { id: 'f1', index_status: 'indexed' } }, {}, undefined]) {
      const html = render(status);
      expect(html).not.toContain('Not readable yet');
      expect(html).not.toContain('ai-v2-file-index');
    }
  });

  it('Hindi', () => {
    const html = render({ f1: { id: 'f1', index_status: 'not_indexed', page_count: 2 } }, 'hi');
    expect(html).toContain('अभी पढ़ी नहीं जा सकती');
    expect(html).toContain('लगभग 80 क्रेडिट');
  });
});

describe('indexEstimateCredits mirrors user_file_enqueue_indexing (40 per page, at least one)', () => {
  it.each([
    [{ page_count: 7 }, 280],
    [{ page_count: 0 }, 40],
    [{ page_count: null, size_bytes: 60000 }, 40],
    [{ page_count: null, size_bytes: 60001 }, 80],
    [{ size_bytes: 0 }, 40],
    [{}, 40],
  ])('%o -> %i credits', (file, credits) => {
    expect(indexEstimateCredits(file)).toBe(credits);
  });
});
