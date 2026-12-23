import { BILL_FEATURE } from '../lib/nationalLandingSummary.js';
import { supabase } from '../lib/supabaseClient.js';
import { documentRoleLabel } from '../types/citation.js';
import { isIndexedCard, recordCardAttachments } from './questionCardResearch.js';
import { loadSource } from './SourceReader.jsx';

export async function billCardAttachments(card, client = supabase) {
  if (card.row) return recordCardAttachments(card.row, BILL_FEATURE);
  if (!isIndexedCard(card)) return [];
  const title = [card.title.trim(), documentRoleLabel(card.document_role)].filter(Boolean).join(' · ');
  const pins = [{ kind: 'document', document_id: card.document_id, title, feature: BILL_FEATURE }];
  if (!card.chunk_id || !card.text_hash) return pins;

  // The reader verifies the current span. Text stays untrusted context; only the document ID scopes retrieval.
  const { doc, span } = await loadSource(card, client);
  if (doc && span.to > span.from) {
    pins.push({ kind: 'file', title: 'Passage · ' + title, text: doc.ocr_text.slice(span.from, span.to),
      fingerprint: card.document_id + ':' + card.text_hash });
  }
  return pins;
}
