import { materializeAiDrop } from '../lib/aiDrop.js';
import { indexedDocumentKeys, readyDocumentIds } from '../lib/corpusCoverage.js';

export const QUESTION_FEATURE = 'Parliamentary Question Database';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isIndexedQuestionCard(result) {
  return typeof result?.document_id === 'string' && UUID.test(result.document_id) &&
    typeof result.title === 'string' && Boolean(result.title.trim());
}

/** Document chips are lookup pointers. The research server resolves and authorizes their contents. */
export async function questionCardAttachments(question) {
  if (!question?.row) {
    if (!isIndexedQuestionCard(question)) return [];
    return [{ kind: 'document', document_id: question.document_id, title: question.title.trim(), feature: QUESTION_FEATURE }];
  }

  const [record] = await materializeAiDrop(
    { kind: 'row', row: question.row, tab: 'national', feature: QUESTION_FEATURE },
    { hydrate: false },
  );
  try {
    await indexedDocumentKeys([record.document_key]);
  } catch {
    return [record];
  }
  const sources = [...new Set(readyDocumentIds(record))].filter(id => typeof id === 'string' && UUID.test(id));
  return [record, ...sources.map((id, index) => ({
    kind: 'document', document_id: id, feature: QUESTION_FEATURE,
    title: record.title + ' — official source' + (sources.length > 1 ? ' ' + (index + 1) : ''),
  }))];
}

export function selectionForResearch(focus, attachments, selected) {
  const questionPinned = attachments?.some(({ kind, feature }) =>
    feature === QUESTION_FEATURE && (kind === 'row' || kind === 'document'));
  return focus === 'attached' && questionPinned ? null : selected;
}
