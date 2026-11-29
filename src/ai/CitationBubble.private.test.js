import { describe, expect, it } from 'vitest';
import { isReadableCitation } from './CitationBubble.jsx';

// F455: the citation research-chat now sends for a private file's chunk (title = file name, source_origin, file_id) is
// shown as a marker the reader can open; the one it sent before (no title, read as a public document) was dropped.
const base = {
  id: 1, kind: 'text', chunk_id: '1f985c08-07c6-4870-b539-c44e1561f13a', document_id: '7a7843db-5e43-41e0-9f28-cf314949da81',
  char_from: 0, char_to: 0, text_hash: 'fc7aaa44bc833af624488cbff782bf226ceb75ecfa21cd3405b917f279c3a16c',
  source_kind: 'document', page_number: 97,
};

describe('F455: private file citations', () => {
  it('a private file citation with its file name is readable', () => {
    expect(isReadableCitation({ ...base, title: 'staged-test-long-120p.pdf', source_origin: 'private', file_id: base.document_id })).toBe(true);
  });

  it('the shape sent before the fix (empty title, no origin) is not, which is why its marker was dropped', () => {
    expect(isReadableCitation({ ...base, title: '' })).toBe(false);
  });
});
