import { beforeEach, describe, expect, it, vi } from 'vitest';

const coverage = vi.hoisted(() => ({
  indexedDocumentKeys: vi.fn(),
  readyDocumentIds: vi.fn(),
}));
vi.mock('../lib/corpusCoverage.js', () => coverage);

import { billCardAttachments } from './billCardResearch.js';
import { sha256Hex } from '../lib/textNormalise.js';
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

describe('mobile National bill research', () => {
  const bill = { id: 'bill-7', bill_number: '7', bill_name: 'Water Bill, 2026', source_url: row.source_url };
  const card = { document_id: id, title: bill.bill_name, document_role: 'as_introduced', excerpt: 'unverified excerpt' };
  const feature = 'Bill Passage Probability Index';

  it('resolves the whole register identity and keeps only the record when the resolver is offline', async () => {
    coverage.readyDocumentIds.mockReturnValue([id, id, 'unverified']);
    const pins = await billCardAttachments({ row: bill });
    expect(coverage.indexedDocumentKeys).toHaveBeenCalledWith(['desk-record:["national","Bill Passage Probability Index","bill-7"]']);
    expect(pins).toEqual([
      expect.objectContaining({ kind: 'row', feature, row_key: bill.id, title: bill.bill_name, urls: [bill.source_url] }),
      expect.objectContaining({ kind: 'document', feature, document_id: id }),
    ]);
    coverage.indexedDocumentKeys.mockRejectedValue(new Error('offline'));
    await expect(billCardAttachments({ row: bill })).resolves.toEqual([pins[0]]);
  });

  it('attaches a versioned document and the verified reader span, never the excerpt or changed text', async () => {
    const content = 'The authority shall publish its report.';
    const search = { ...card, chunk_id: 'chunk', char_from: 0, char_to: content.length, text_hash: await sha256Hex(content) };
    const doc = { id, ocr_text: 'Prefix ' + content + ' Suffix' };
    const client = { from: table => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: table === 'documents' ? doc : { content } }) }) }) }) };
    const [source, passage] = await billCardAttachments(search, client);
    expect(source).toEqual({ kind: 'document', feature, document_id: id, title: 'Water Bill, 2026 · As introduced' });
    expect(passage).toMatchObject({ kind: 'file', text: content, title: 'Passage · ' + source.title });
    doc.ocr_text = 'Changed text';
    await expect(billCardAttachments(search, client)).resolves.toEqual([source]);
    await expect(billCardAttachments(card, client)).resolves.toEqual([source]);
    await expect(billCardAttachments({ ...card, document_id: 'unknown' }, client)).resolves.toEqual([]);
  });
});
