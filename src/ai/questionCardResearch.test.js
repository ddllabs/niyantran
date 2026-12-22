import { beforeEach, describe, expect, it, vi } from 'vitest';

const coverage = vi.hoisted(() => ({
  indexedDocumentKeys: vi.fn(),
  readyDocumentIds: vi.fn(),
}));
vi.mock('../lib/corpusCoverage.js', () => coverage);

import { QUESTION_FEATURE, questionCardAttachments, selectionForResearch } from './questionCardResearch.js';

const id = '58feec61-3eac-4705-b060-25d477aec089';
const title = 'Lok Sabha Question No. 1402: Rural Water Supply';
const row = { id: 'pq-1402', subject: 'Rural Water Supply', question_no: '1402', source_url: 'https://sansad.in/example.pdf' };
const key = 'desk-record:["national","Parliamentary Question Database","pq-1402"]';

beforeEach(() => {
  vi.clearAllMocks();
  coverage.indexedDocumentKeys.mockResolvedValue(new Set());
  coverage.readyDocumentIds.mockReturnValue([]);
});

describe('Parliamentary Question card handoff', () => {
  it('attaches the indexed search result by document ID without copying excerpts or following a link', async () => {
    const attachment = { kind: 'document', document_id: id, title, feature: QUESTION_FEATURE };
    await expect(questionCardAttachments({ document_id: id, title, excerpt: 'Only a preview', file_url: row.source_url }))
      .resolves.toEqual([attachment]);
    await expect(questionCardAttachments({ document_id: 'unknown', title })).resolves.toEqual([]);
    expect(coverage.indexedDocumentKeys).not.toHaveBeenCalled();
  });

  it('keeps the authoritative question row and attaches each verified readable source once', async () => {
    coverage.readyDocumentIds.mockReturnValue([id, id, 'unverified']);
    const attachments = await questionCardAttachments({ row });
    expect(coverage.indexedDocumentKeys).toHaveBeenCalledWith([key]);
    expect(attachments).toEqual([
      expect.objectContaining({ kind: 'row', title: 'Rural Water Supply', document_key: key, row_key: 'pq-1402', urls: [row.source_url] }),
      expect.objectContaining({ kind: 'document', document_id: id, feature: QUESTION_FEATURE }),
    ]);
  });

  it('keeps the row and provenance when coverage is unavailable', async () => {
    coverage.indexedDocumentKeys.mockRejectedValue(new Error('coverage offline'));
    await expect(questionCardAttachments({ row })).resolves.toEqual([
      expect.objectContaining({ kind: 'row', document_key: key, urls: [row.source_url] }),
    ]);
    expect(coverage.readyDocumentIds).not.toHaveBeenCalled();
  });

  it('excludes ambient selections only while asking about a pinned question in Attached only', () => {
    const unrelated = { id: 'bill-1', title: 'A different bill' };
    const doc = { kind: 'document', feature: QUESTION_FEATURE, document_id: id };
    expect(selectionForResearch('attached', [doc], unrelated)).toBeNull();
    expect(selectionForResearch('attached', [{ kind: 'row', feature: QUESTION_FEATURE }], unrelated)).toBeNull();
    expect(selectionForResearch('selection', [doc], unrelated)).toBe(unrelated);
    expect(selectionForResearch('attached', [{ ...doc, feature: 'Bills' }], unrelated)).toBe(unrelated);
  });
});
