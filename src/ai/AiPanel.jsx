import DictationButton from '../components/DictationButton.jsx';
import { isPrivateCitation, privateFileId } from './privateFileReader.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis, HardDrive, History, Info, SquarePen, Upload, X } from 'lucide-react';
import FileManagerPickerModal from './FileManagerPickerModal.jsx';
import { fetchFileReadiness, indexForAi, normalizeFileManagerError } from '../fileManager/fileManagerService.js';
import { setChatAttachments } from '../lib/aiThreads.js';
import { attachmentIdentity, filesFromDrop, handOffAiDrop, materializeAiDrop, readAiDrag } from '../lib/aiDrop.js';
import { rowPinKey } from '../lib/sourceUrls.js';
import { documentKey, deskRowKey, recordDocumentKey, recordAttachmentIdentity, attachmentCoverageKey } from '../lib/deskRows.js';
import { COVERAGE_TTL_MS, observeCoverage, publicCorpusCapability, readyDocumentIds, recheckCoverage, refreshCoverage } from '../lib/corpusCoverage.js';
import useResearchThread from './useResearchThread.js';
import './research.css';
import './chat-presentation.css';
import './mobileChatJourney.css';
import AttachmentTray from './AttachmentTray.jsx';
import ChatSubmit from './ChatSubmit.jsx';
import { publishCreditNotice } from './chatCreditNotice.js';
import AiMarkdown from './AiMarkdown.jsx';
import ActivityTicker from './ActivityTicker.jsx';
import WebSourceStrip, { liveStrip } from './WebSourceStrip.jsx';
import ModelPicker, { ModelPlanNotice } from './ModelPicker.jsx';
import { effectivePlan } from '../lib/aiRegistry.js';
import { serverEntitlement, subscribeEntitlement } from '../lib/entitlementStore.js';
import { sessionUser } from '../lib/userStore.js';
import WebSearchToggle, { isWebGated, useWebPrediction } from './WebSearchToggle.jsx';
import MessageRow from './MessageRow.jsx';
import SuggestionPills from './SuggestionPills.jsx';
import WorkSurface from './WorkSurface.jsx';
import usePhoneLayout from './usePhoneLayout.js';
import { useBackClose } from '../shell/backStack.js';
import useCoarsePointer from './useCoarsePointer.js';
import { composerEnterSends } from './composerKeys.js';
import { PORTAL_ATTR } from './outsidePress.js';
import { isReadableCitation } from './CitationBubble.jsx';
import { createStickToBottom } from './stickToBottom.js';
import usePanelPopovers from './usePanelPopovers.js';
import { billCardAttachments } from './billCardResearch.js';
import { questionCardAttachments, selectionForResearch } from './questionCardResearch.js';

/**
 * R6 revision 5, point 1: a click outside the open citation closes the citation and then the chat
 * (the panel's close; a host without one keeps the chat). "← Back" and ✕ close the citation only.
 */
/**
 * The private files a chat seed brings: Ask AI on one file (`file`), or several from the file manager (`files`, F431).
 */
export function seedPrivateFiles(seed) {
  const files = [...(seed?.file ? [seed.file] : []), ...(Array.isArray(seed?.files) ? seed.files : [])];
  return files.filter((f) => f?.id).map((f) => ({
    kind: 'private_file', file_id: f.id, title: f.name, mime_type: f.mime_type, size_bytes: f.size_bytes,
  }));
}

/** F431: no private files attached, no states to show. */
const EMPTY_STATUS = Object.freeze({});

/**
 * F297: the focus a question is sent with. Attached with nothing attached (no chip, no selected row) searched no corpus
 * at all; it searches the whole record instead, as Broad does (developer decision, 2026-11-29).
 */
export function emptyAttachedFocus(focus, { attachments, selection }) {
  return focus === 'attached' && !attachments && !selection ? 'broad' : focus;
}

export function closeCitationAndChat(closeViewer, onClose) {
  return () => {
    closeViewer();
    onClose?.();
  };
}

export const FOCUS_OPTS = [
  { id: 'attached', en: 'Attached only', hi: 'केवल संलग्न', hint: 'Pins and files in this chat' },
  { id: 'selection', en: 'Selection + pins', hi: 'चयन + पिन', hint: 'Selected desk row plus attachments' },
  // retrieval-scope decision 3: desk focus filters document searches to the
  // open module when it has documents, so it is no longer only a row sample.
  { id: 'desk', en: 'Desk', hi: 'डेस्क', hint: 'Rows from the open module plus pins; document searches are limited to this module' },
  { id: 'broad', en: 'Broad context', hi: 'विस्तृत संदर्भ', hint: 'Pins, selection, and desk sample' },
];

const DOCS_EN = [
  'Answers are grounded in the retrieval scope you set — not the whole internet.',
  'If a fact is missing from that scope, the assistant should say “Not in record.”',
  'Attach desk rows or files for evidence. Evidence is listed before interpretation.',
  'No buy / sell / hold language. No invented citations or fake typing.',
];

const DOCS_HI = [
  'उत्तर आपके चुने हुए पुनर्प्राप्ति दायरे में आधारित हैं — पूरे इंटरनेट पर नहीं।',
  'यदि तथ्य दायरे में नहीं है, सहायक को “Not in record” कहना चाहिए।',
  'साक्ष्य के लिए पंक्तियाँ या फ़ाइलें जोड़ें। व्याख्या से पहले साक्ष्य।',
  'खरीद/बेच/होल्ड भाषा नहीं। बनावटी उद्धरण या नकली टाइपिंग नहीं।',
];

// The last line differs by path: work mode used to change the prompt, and now
// opens the evidence instead — answers are evidence-first either way.
const DOCS_WORK_EN = 'Work mode opens the evidence behind an answer: the passage, or the record.';
const DOCS_WORK_HI = 'Work mode उत्तर के पीछे का साक्ष्य खोलता है: अंश, या रिकॉर्ड।';

function contextLabel({ attachments, selected, featureName }) {
  const attached = (attachments || []).map((a) => (/parliamentary question/i.test(a.feature || '') ? a.preview?.subject : '') || a.title || a.feature).filter(Boolean);
  const picked =
    selected?.conflict_name ||
    selected?.bill_name ||
    selected?.subject ||
    selected?.title ||
    selected?.name;
  return String(attached[0] || picked || featureName || 'this material').trim();
}

function contextualPrompts({ attachments, selected, featureName }) {
  const topic = contextLabel({ attachments, selected, featureName });
  const hay = `${featureName || ''} ${topic}`.toLowerCase();

  if (/conflict|front|war|security|defen[cs]e/.test(hay)) {
    return [
      `Build a dated timeline of the recorded changes in ${topic}.`,
      `Separate verified facts, actor claims and unresolved points for ${topic}.`,
      `Which actors, regions and institutions are most relevant to this dossier?`,
    ];
  }
  if (/bill|legislat|parliament|policy|cabinet/.test(hay)) {
    return [
      `Explain the current recorded stage of ${topic} and what changed most recently.`,
      `Which institutions, sectors and provisions does ${topic} touch?`,
      `Compare the attached record with related measures in this packet.`,
    ];
  }
  if (/court|judg|case|law|verdict/.test(hay)) {
    return [
      `State the issue, holding and reasoning documented for ${topic}.`,
      `Identify the provisions and precedents cited in the attached material.`,
      `What is explicit in the record, and what would require further legal research?`,
    ];
  }
  if (/econom|market|budget|trade|carbon|commodit/.test(hay)) {
    return [
      `Summarise the latest recorded change in ${topic} and its measurement basis.`,
      `Which series or entities provide the most useful comparison for ${topic}?`,
      `Flag gaps, revisions or incompatible units in the attached data.`,
    ];
  }
  if (/transit|ship|air|flight|vessel/.test(hay)) {
    return [
      `Explain what this position record confirms about ${topic}.`,
      `Separate live fields from inferred or unavailable route details.`,
      `What should I compare across the attached transit records?`,
    ];
  }
  return [
    `What does the attached material document about ${topic}?`,
    `Organise the evidence into a short chronology and key entities.`,
    `Where is the record specific, and where is more evidence needed?`,
  ];
}

function rowTitle(row) {
  return row.bill_name || row.subject || row.title || row.name || row.conflict_name || row.commodity || 'Selected record';
}

/**
 * Whether `pins` already holds a chip for this desk row. Two bill rows are the
 * same bill when their document keys are: `rowPinKey` reads `bill_number`
 * first, and Bill No. 70 of 2007 and Bill No. 70 of 2010 share one.
 */
export function rowIsPinned(pins, row, tier, feature) {
  if (!row) return false;
  const doc = tier && feature ? recordDocumentKey(tier, feature, deskRowKey(row)) : documentKey(row);
  const key = rowPinKey(row);
  const title = row.bill_name || row.title || row.name;
  return (pins || []).some((a) => {
    if (!['row', 'record'].includes(a?.kind)) return false;
    const identity = recordAttachmentIdentity(a);
    if (!tier && !feature && doc && a.document_key) return doc === a.document_key;
    if (tier && identity?.tier !== tier || feature && identity?.feature !== feature) return false;
    if (doc && identity?.document_key) return identity.document_key === doc;
    if (identity?.row_key) return identity.row_key === deskRowKey(row);
    if (doc?.startsWith('law-record:')) return Boolean(key && rowPinKey(a.preview || {}) === key);
    return key ? rowPinKey(a.preview || {}) === key : Boolean(title && a.title === title);
  });
}

// Match research-chat/validate.ts limits without inventing or truncating keys.
// A changed fallback hash cannot identify the selected authoritative desk row.
export function researchSelection(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const bounded = {};
  let count = 0;
  for (const key in row) {
    if (!Object.hasOwn(row, key) || key.length > 200) continue;
    const value = row[key];
    if (value == null || value === '' || typeof value === 'object') continue;
    bounded[key] = String(value).slice(0, 500);
    if (++count >= 64) break;
  }
  if (!Object.keys(bounded).length) return null;
  if (deskRowKey(bounded) !== deskRowKey(row)) {
    throw new Error('This selection cannot be matched within the research limits. Clear the selected row to ask without selection, or use desk search.');
  }
  return bounded;
}

/**
 * The chips as research-chat attachments. A `document` chip is a pointer to a
 * corpus document, never its text (retrieval-scope spec): it travels as
 * `{kind, title, document_id}` and the server scopes searches to that id.
 */
export function requestAttachments(pins) {
  return (pins || [])
    .map((a) => {
      if (a.kind === 'document') {
        return {
          kind: 'document',
          title: String(a.title || 'Document'),
          document_id: String(a.document_id || ''),
        };
      }
      if (a.kind === 'private_file') {
        return {
          kind: 'private_file',
          title: String(a.title || 'File'),
          file_id: String(a.file_id || ''),
        };
      }
      return {
        kind: a.kind === 'row' || a.kind === 'record' ? a.kind : 'file',
        title: String(a.title || a.feature || 'Attachment'),
        text: String(a.text || a.preview?.record_text || ''),
        ...(a.feature ? { feature: a.feature } : {}),
        ...(a.tab || a.tier ? { tier: a.tab || a.tier } : {}),
        ...(recordAttachmentIdentity(a) || {}),
      };
    })
    .filter((a) => (a.kind === 'document' ? a.document_id : a.kind === 'private_file' ? a.file_id : a.text));
}

/**
 * F130: what the web-search globe predicts from, built the way sendResearch builds the turn, so the
 * prediction counts exactly the records the server will see. `attachments` are the chips as sent
 * (a row chip with no text is dropped there, so it is no record here either). `selectedRecord` is
 * the selected row whenever the send would pin it - sent as the selection with a module name, as an
 * attachment without one - and null when it is already a chip or has nothing to send.
 */
export function webPredictionRecords(pins, selected, tier, feature) {
  let selection = null;
  try { selection = selected && selected.status !== 'source_status' ? researchSelection(selected) : null; }
  catch { selection = null; } // the send itself refuses this row and says why
  const key = selection && tier && feature ? recordDocumentKey(tier, feature, deskRowKey(selected)) : null;
  return {
    attachments: requestAttachments(pins),
    selectedRecord: selection && !rowIsPinned(pins, selected, tier, feature) ? { kind: 'row', ...(key ? { document_key: key, tier, feature, row_key: deskRowKey(selected) } : {}) } : null,
  };
}

/** The chip "Ask about this document" attaches for a text citation, or null. */
export function documentChip(citation) {
  const id = typeof citation?.document_id === 'string' ? citation.document_id.trim() : '';
  const title = typeof citation?.title === 'string' ? citation.title.trim() : '';
  if (!id || !title) return null;
  // F457: a citation of the reader's own file attaches that file, as the File Manager picker does; a document chip
  // would confine the next question to a public document that does not exist.
  if (isPrivateCitation(citation)) return { kind: 'private_file', file_id: privateFileId(citation), title };
  return { kind: 'document', title, document_id: id, ...(typeof citation.desk_feature === 'string' && citation.desk_feature ? { feature: citation.desk_feature } : {}) };
}

/**
 * retrieval-scope decision 2: a document chip confines searches only under a
 * confining focus, so from `broad` or `desk` the button moves focus to
 * `attached`. `attached` and `selection` already confine and are kept.
 */
export function focusForDocument(focus) {
  return focus === 'broad' || focus === 'desk' ? 'attached' : focus;
}

/** Distinct attached items with current usable text. Multiple record pins can share
 * one source, so this is an item count, never a claim about distinct documents. */
export function confiningCount(attachments, indexed) {
  const seen = new Set();
  for (const a of attachments || []) {
    if (!['row', 'record', 'document'].includes(a?.kind)) continue;
    const key = attachmentCoverageKey(a);
    if (!key || (!readyDocumentIds(a).length && publicCorpusCapability(a) !== 'full')) continue;
    seen.add(key);
  }
  return seen.size;
}

/** The one-line notice after "Ask about this document". */
export function documentNotice({ switched, count, hi = false }) {
  const many = count > 1;
  if (hi) {
    const n = many ? ` ${count} संलग्न सामग्री से पाठ उपलब्ध है।` : '';
    return switched ? `फोकस “केवल संलग्न” पर सेट किया गया, ताकि प्रश्न केवल संलग्न दस्तावेज़ों में खोजें।${n}` : `दस्तावेज़ संलग्न किया गया।${n}`;
  }
  const n = many ? ` Text is available from ${count} attached items.` : '';
  return switched ? `Focus set to Attached so questions search only the attached documents.${n}` : `Document attached.${n}`;
}

/**
 * Attaches the cited document and says what the next question will search.
 * Null when nothing was attached: an unusable citation, or a thread that is
 * locked (attach refuses then), in which case focus is left alone.
 */
export async function askAboutDocument(citation, { attach, focus, attachments = [], indexed = null, hi = false }) {
  const chip = documentChip(citation);
  if (!chip || !await attach(async () => [chip])) return null;
  const next = focusForDocument(focus);
  const count = confiningCount([...attachments, chip], indexed);
  return { focus: next, notice: documentNotice({ switched: next !== focus, count, hi }) };
}

function Ico({ name, size = 16 }) {
  const s = size;
  const common = {
    width: s,
    height: s,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.8',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  };
  switch (name) {
    case 'sparkles':
      return (
        <svg {...common}>
          <path d="M12 3l1.2 3.8L17 8l-3.8 1.2L12 13l-1.2-3.8L7 8l3.8-1.2L12 3z" fill="currentColor" stroke="none" />
          <path d="M19 13l.7 2.1L22 16l-2.3.7L19 19l-.7-2.3L16 16l2.3-.9L19 13z" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'doc':
      return (
        <svg {...common}>
          <path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V9z" />
          <path d="M14 3v6h6M9 13h6M9 17h4" />
        </svg>
      );
    case 'doc-plus':
      return (
        <svg {...common} strokeWidth="1.6">
          <path d="M13 3H7a2 2 0 00-2 2v14a2 2 0 002 2h8a2 2 0 002-2V9z" />
          <path d="M13 3v6h6" />
          <path d="M10 14h4M12 12v4" />
        </svg>
      );
    case 'table':
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
          <path d="M3.5 9.5h17M3.5 14.5h17M9.5 9.5v10" />
        </svg>
      );
    case 'clip':
      return (
        <svg {...common}>
          <path d="M21 12.5l-8.2 8.2a5 5 0 01-7.1-7.1l9.2-9.2a3.2 3.2 0 014.5 4.5L10.2 18" />
        </svg>
      );
    case 'send':
      return (
        <svg {...common} fill="currentColor" stroke="none">
          <path d="M3.4 20.6l17.8-8.1c.8-.4.8-1.5 0-1.9L3.4 2.5c-.7-.3-1.4.3-1.2 1l1.7 6.5c.1.4.4.7.8.8l8.1 1.2-8.1 1.2c-.4.1-.7.4-.8.8L2.2 19.6c-.2.7.5 1.3 1.2 1z" />
        </svg>
      );
    case 'chevron':
      return (
        <svg {...common}>
          <path d="M6 14l6-6 6 6" />
        </svg>
      );
    case 'check':
      return (
        <svg {...common}>
          <path d="M5 12l4 4L19 6" />
        </svg>
      );
    case 'export':
      return (
        <svg {...common}>
          <path d="M12 3v12M8 7l4-4 4 4M5 14v5a2 2 0 002 2h10a2 2 0 002-2v-5" />
        </svg>
      );
    case 'info':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 10v6M12 7h.01" />
        </svg>
      );
    case 'history':
      return (
        <svg {...common}>
          <path d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8" />
          <path d="M3 3v5h5" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...common}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      );
    default:
      return null;
  }
}

const FOCUS_KEY = 'niyantranAiFocus';

/**
 * Keeps the coverage badge current for the attached record keys (admin-upload Amendment A, D9).
 * When the attached set changes, its keys are re-queried at once (`refresh`), so a document an
 * admin just linked or unlinked shows without a reload; while any keyed attachment remains, the
 * keys are re-checked every `every` ms (`recheck` asks about every key whatever its age, since
 * the tick drifts against the answers' lifetime, and keeps the last answer if the lookup fails).
 * Answers arriving after the returned stop function ran are dropped. Returns null, starting
 * nothing, when no key is attached.
 * @param {string} attachedKeys  document keys joined with U+0000, as the panel builds them
 * @param {(indexed: Set<string>) => void} onAnswer
 */
export function watchCoverage(attachedKeys, onAnswer, { refresh = refreshCoverage, recheck = recheckCoverage, every = COVERAGE_TTL_MS } = {}) {
  const keys = String(attachedKeys || '').split('\u0000').filter(Boolean);
  if (!keys.length) return null;
  if (refresh === refreshCoverage && recheck === recheckCoverage && every === COVERAGE_TTL_MS) return observeCoverage(keys, onAnswer);
  let alive = true;
  const ask = (lookup) => { lookup(keys).then((set) => { if (alive) onAnswer(set); }).catch(() => {}); };
  ask(refresh);
  const id = setInterval(() => ask(recheck), every);
  return () => { alive = false; clearInterval(id); };
}

/**
 * The verified account's effective plan, for the model picker (F150): the server's entitlement, with a lapsed,
 * ended or unread plan counted as free. Re-read whenever the shell refreshes it.
 */
function useEffectivePlan(ownerId) {
  const read = () => serverEntitlement(ownerId);
  const entitlement = useSyncExternalStore(subscribeEntitlement, read, read);
  // The picker's courtesy only: research-chat checks admin for itself.
  return effectivePlan(entitlement, Date.now(), { admin: sessionUser()?.role === 'admin' });
}

/**
 * F510 (CHAT-6): the phone history scrim and list are portalled to `body`. Inside the app header they were
 * `position: fixed` relative to the header only because its backdrop-filter makes it a containing block.
 * The wrapper carries the panel's classes so the list keeps the panel's tokens (the portal leaves the
 * panel's subtree), draws no box of its own, and is marked as a portalled layer so a press inside it is not
 * an outside press. Without a document (server rendering) the children stay in place.
 */
export function PortalLayer({ innerRef, children }) {
  if (!children || typeof document === 'undefined') return children || null;
  return createPortal(
    <div ref={innerRef} className="ai-shell ai-shell-v2 ai-shell-research ai-v2-history-portal" {...{ [PORTAL_ATTR]: '' }} style={{ display: 'contents' }}>
      {children}
    </div>,
    document.body,
  );
}

export default function AiPanel({ feed, selected, tab, featureName, lang, seed, billResearch, onSeedConsumed, compact, onClose, open = true, embedded = false, onCitation, viewerSlot, actionsSlot, phoneBarSlot }) {
  const hi = lang === 'hi';
  const research = useResearchThread(true);
  const state = research.store;
  const draft = research.draft;
  const setDraft = research.actions.setDraft;
  const busy = research.locked;
  // F111 §8, F193: a turn refused for credits says so once, at the header's balance pill, which holds
  // every credit message; the chat box carries no credit line.
  const creditBlock = research.creditBlock || '';
  const creditHeld = Boolean(research.creditHeld);
  const canRecover = Boolean(research.recoverable && creditBlock === 'credits_unavailable');
  const recoverRef = useRef(null);
  recoverRef.current = research.actions?.recover;
  useEffect(() => {
    publishCreditNotice(creditBlock ? { block: creditBlock, held: creditHeld, retry: canRecover ? () => recoverRef.current?.() : null } : null);
  }, [creditBlock, creditHeld, canRecover]);
  useEffect(() => () => publishCreditNotice(null), []);
  const plan = useEffectivePlan(research.ownerId);
  // Only the refusal itself is hidden (the notice replaces it); any other error still shows (review R, M4).
  const creditError = creditBlock ? research.creditError || '' : '';
  const err = creditError && research.error === creditError ? '' : research.error;
  const [dragOver, setDragOver] = useState(false);
  const [dictationActive, setDictationActive] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  // The model whose reasoning rungs are expanded in the picker, '' for none.
  // Held here rather than in ModelPicker so that stays a function of its props.
  const [effortsOpenFor, setEffortsOpenFor] = useState('');
  // The attached records whose text is in the corpus. Null until the first
  // lookup answers, so a chip shows nothing rather than guessing "Record only".
  const [indexedKeys, setIndexedKeys] = useState(null);
  const [focusOpen, setFocusOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  // The chat whose delete is waiting to be confirmed, null for none. Never '':
  // a new unsent chat has id '', so an empty sentinel reads as that chat being
  // pending (F262). Deleting a conversation removes its messages with it
  // (chat_messages cascades on the conversation) and cannot be undone, so it
  // does not happen on one click.
  const [pendingDelete, setPendingDelete] = useState(null);
  // What the last "Ask about this document" did to the search scope, '' for none.
  const [scopeNotice, setScopeNotice] = useState('');
  const [focus, setFocus] = useState(() => {
    try {
      return localStorage.getItem(FOCUS_KEY) || 'attached';
    } catch {
      return 'attached';
    }
  });
  const viewer = research.viewer;
  // The Work mode control is the viewer (streaming spec §G): its selected
  // state is whether the evidence surface is open.
  const workOn = Boolean(viewer);
  const registry = research.registry;
  // Label for an answer whose served model is not known yet: the registry's
  // default, as the model picker shows it.
  const picked = { label: registry.models.find((m) => m.is_default)?.label || registry.models[0]?.label || 'Niyantran' };
  // One name per model: a saved turn stores only ids, so it is labelled here as the live one is.
  // Stable across renders (panel-loading spec E), so memoised message rows are not redrawn.
  const labelOf = useCallback((id) => registry.models.find((x) => x.model_id === id)?.label || id, [registry.models]);
  const modelChoice = research.choice;
  const seedOwner = useRef(null);
  const explicitFocusContext = useRef(null);
  const scroller = useRef(null);
  const box = useRef(null);
  const fileRef = useRef(null);
  const modelRef = useRef(null);
  const focusRef = useRef(null);
  const historyRef = useRef(null);
  const attachMenuRef = useRef(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [isFmPickerOpen, setIsFmPickerOpen] = useState(false);

  useEffect(() => {
    if (!attachMenuOpen) return;
    const handleOutside = (e) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target)) {
        setAttachMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleOutside);
    return () => document.removeEventListener('pointerdown', handleOutside);
  }, [attachMenuOpen]);

  const handleAttachFromFM = useCallback((chosenFiles) => {
    research.actions.attach(async () => {
      return (chosenFiles || []).map((file) => ({
        kind: 'private_file',
        file_id: file.id,
        title: file.name,
        mime_type: file.mime_type,
        size_bytes: file.size_bytes,
      }));
    }).then(() => {
      setFocus('attached');
      setScopeNotice('');
    });
  }, [research.actions]);

  // F433: on phones the chat has one top bar, the app header: the model in the middle, then new chat and
  // More (history, how it works, export, close). The Focus and Work mode row and the drop zone are not
  // shown; Focus joins the composer, and an answer's sources open from the answer.
  const phone = usePhoneLayout();
  const phoneBarOn = phone && Boolean(phoneBarSlot);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef(null);
  useEffect(() => {
    if (!moreOpen) return undefined;
    const outside = (e) => { if (moreRef.current && !moreRef.current.contains(e.target)) setMoreOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [moreOpen]);
  // DSN-5: the History list and its scrim are portalled to body, so hiding the panel (a page change closes the chat on
  // phones) did not hide them: they stayed over Live TV, Files or the credits page. Whenever the panel hides, they
  // close, and so does the More menu that opens them. Set during render, so they are gone in the same commit.
  if (!open && (historyOpen || moreOpen)) {
    setHistoryOpen(false);
    setMoreOpen(false);
  }

  const historyPortalRef = useRef(null);
  // F510 (CHAT-5): on a touch screen Enter adds a new line; the Send button sends.
  const coarse = useCoarsePointer();
  // Outside-press handling for the model, Focus and history layers lives in usePanelPopovers (F510, CHAT-1).
  usePanelPopovers({ focusOpen, focusRef, focus, setFocusOpen, historyOpen, historyRef, historyPortalRef, pendingDelete, setHistoryOpen,
    modelOpen, modelRef, setModelOpen });

  const chat = useMemo(
    () => state.chats.find((c) => c.id === state.activeId) || state.chats[0] || null,
    [state],
  );
  const [billContext, setBillContext] = useState(null);
  const billPinId = billContext?.pinId;
  const attachments = useMemo(() => {
    const pins = chat?.attachments || [];
    const lead = billPinId && pins.find(pin => pin.id === billPinId);
    return lead ? [lead, ...pins.filter(pin => pin !== lead)] : pins;
  }, [chat?.attachments, billPinId]);
  const billAttached = billPinId && attachments[0]?.id === billPinId;
  // A full tray can accept the operation without admitting the requested source.
  const billMissing = billResearch && !seed?.billCard && !billAttached && (!billContext || billContext.chatId === chat?.id);
  const billBlocked = Boolean(seed?.billCard || billMissing);
  const contextualBill = billBlocked || billAttached;
  const passageAttached = billAttached && billContext.passageId && attachments.some(pin => pin.id === billContext.passageId);
  const pageSelection = focus === 'attached' && billAttached ? null : selectionForResearch(focus, attachments, selected);
  // F431: the AI reads a private file only once it is indexed. Each attached one's state is read, so an unindexed file
  // says so in the tray (with Index for AI) and the chat says it cannot read it.
  const privateKey = attachments.filter((a) => a.kind === 'private_file' && a.file_id).map((a) => a.file_id).join(',');
  const [privateRead, setPrivateRead] = useState({ key: '', status: {} });
  const [readinessTick, setReadinessTick] = useState(0);
  const [indexNotice, setIndexNotice] = useState('');
  useEffect(() => {
    if (!privateKey) return undefined;
    let live = true;
    fetchFileReadiness(privateKey.split(','))
      .then((status) => { if (live) setPrivateRead({ key: privateKey, status }); })
      .catch(() => { if (live) setPrivateRead({ key: privateKey, status: {} }); });
    return () => { live = false; };
  }, [privateKey, readinessTick]);
  const privateStatus = privateKey && privateRead.key === privateKey ? privateRead.status : EMPTY_STATUS;
  const unreadable = privateKey
    ? privateKey.split(',').filter((id) => privateStatus[id] && privateStatus[id].index_status !== 'indexed')
    : [];
  const onIndexFile = useCallback(async (fileId) => {
    setIndexNotice('');
    try {
      await indexForAi(fileId);
      setReadinessTick((n) => n + 1);
    } catch (e) {
      setIndexNotice(normalizeFileManagerError(e));
    }
  }, []);
  const attachedKeys = attachments.map(attachmentCoverageKey).filter(Boolean).join('\u0000');
  useEffect(() => {
    // panel-loading A: a hidden panel stays mounted; its coverage re-check waits until it reopens.
    if (!open) return undefined;
    const stop = watchCoverage(attachedKeys, setIndexedKeys);
    if (!stop) setIndexedKeys(null);
    return stop ?? undefined;
  }, [attachedKeys, open]);
  // F130: the globe's prediction, from the records the next send will carry (webPredictionRecords).
  const predictionRecords = useMemo(
    () => webPredictionRecords(attachments, pageSelection, tab, featureName),
    [attachments, pageSelection, tab, featureName],
  );
  const deskContext = useMemo(
    () => (featureName || tab ? { tier: tab || '', ...(featureName ? { feature: featureName } : {}) } : null),
    [featureName, tab],
  );
  const webPrediction = useWebPrediction({ focus, ...predictionRecords, indexedKeys, deskContext, open });
  const messages = research.messages.filter((m) => m.role !== 'system');
  const emptyThread = messages.length === 0;
  const focusMeta = FOCUS_OPTS.find((o) => o.id === focus) || FOCUS_OPTS[0];

  const stream = research.stream;
  // The turn in flight owns the follow-ups while it is on screen; after that
  // the ones saved with the last assistant message do, the same way the
  // controller falls back to savedSources. Reading only `stream` meant every
  // follow-up was lost on reload, on a chat switch, and on any turn but the
  // newest — the questions were in the database the whole time, unread.
  const followUps = stream?.followUps?.length
    ? stream.followUps
    : [...messages].reverse().find((m) => m.role === 'assistant' && m.followUps?.length)?.followUps || [];
  const streaming = Boolean(stream?.isStreaming);
  const openSource = useCallback((source) => research.actions.openSource(source), [research.actions]);
  const closeViewer = () => research.actions.closeViewer();
  useEffect(() => {
    setDragOver(false); setModelOpen(false); setFocusOpen(false); setHistoryOpen(false); setScopeNotice('');
  }, [research.identityVersion]);

  // .ai-v2-body is the element that scrolls (index.css, .ai-v2-history); the thread opens on its
  // newest message and follows it while the reader is at the bottom (F46).
  const [stick] = useState(() => createStickToBottom(() => scroller.current));
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const seenCount = useRef(0);
  useLayoutEffect(() => {
    stick.reset();
    setAwayFromBottom(false);
    seenCount.current = 0;
  }, [stick, chat?.id]);
  const messageCount = messages.length;
  // The ticker's clock counts from Send. The question joins the thread only after an await, so
  // until it does the clock counts from when the turn went in flight, never from an older question.
  const inFlight = Boolean(research.live || research.submitting);
  const [flightStart, setFlightStart] = useState(0);
  if (inFlight && !flightStart) setFlightStart(Date.now());
  if (!inFlight && flightStart) setFlightStart(0);
  const lastRole = messages[messageCount - 1]?.role;
  const lastUserAt = [...messages].reverse().find((m) => m.role === 'user')?.at || 0;
  const turnStartedAt = Math.max(flightStart, lastUserAt);
  // In flight while the stream is live, or while the question just sent is the last message: the
  // transport clears the stream as the answer is saved, a moment before `submitting` drops, and the
  // block must not render empty beside the saved answer.
  const showFlight = research.live || (research.submitting && lastRole === 'user');
  // panel-loading A: closing hides the panel and closes any open citation (its outside-click
  // listener goes with it); reopening puts the reader back where they were.
  const closeOnHide = research.actions.closeViewer;
  useEffect(() => {
    if (!open) closeOnHide();
  }, [open, closeOnHide]);
  useLayoutEffect(() => {
    if (open) stick.restore();
  }, [open, stick]);
  useLayoutEffect(() => {
    const sent = messageCount > seenCount.current && lastRole === 'user';
    seenCount.current = messageCount;
    stick.follow({ force: sent });
    setAwayFromBottom(!stick.isFollowing());
  }, [stick, messageCount, lastRole, busy, stream?.streamingText]);
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver !== 'function') return undefined;
    // Pills, warnings and badges resize the body after the thread renders.
    const observer = new ResizeObserver(() => stick.follow());
    observer.observe(el);
    if (el.querySelector('.ai-v2-history')) observer.observe(el.querySelector('.ai-v2-history'));
    return () => observer.disconnect();
  }, [stick]);

  // Closing the list abandons a pending delete: reopening it should not still
  // be holding a loaded question from last time.
  useEffect(() => { if (!historyOpen) setPendingDelete(null); }, [historyOpen]);

  useEffect(() => {
    try {
      localStorage.setItem(FOCUS_KEY, focus);
    } catch {
      /* ignore */
    }
  }, [focus]);

  // F206 (owner 2026-10-16): a new chat by default. A change of desk, module or record marks the chat
  // as stale; opening AI then starts a new one (the thread keeps a chat the reader chose, one asked for
  // from the credits page, and any answer still running). Before the seed effect, so a record's Ask AI
  // or a drop lands in the new chat.
  const contextKey = useMemo(() => `${tab || ''}|${featureName || ''}|${selected ? deskRowKey(selected) : ''}`, [tab, featureName, selected]);
  const seenContext = useRef(contextKey);
  useEffect(() => {
    if (seenContext.current === contextKey) return undefined;
    seenContext.current = contextKey;
    research.actions.contextChanged();
    return undefined;
  }, [contextKey, research.actions]);
  useEffect(() => {
    if (open && research.ready) research.actions.freshIfStale({ preservePins: Boolean(seed?.billCard) });
  }, [open, research.ready, research.actions, seed?.billCard]);

  useEffect(() => {
    if (!seed) { seedOwner.current = null; return undefined; }
    if (!research.ready) return undefined;
    if ((seed.questionCard || seed.billCard) && busy) return undefined;
    if (seedOwner.current?.seed === seed) return undefined;
    seedOwner.current = { seed, version: research.identityVersion };
    const version = research.identityVersion;
    setBillContext(null);
    if (seed.billCard) setScopeNotice('');
    let cardIdentity = '', passageIdentity = '';
    // F431: "New chat with selected files" starts a fresh chat before attaching them.
    if (seed.newChat) research.actions.newChat();
    if (seed.prompt) research.actions.setDraft(seed.prompt);
    if (seed.promptSeed) research.actions.setDraft(seed.promptSeed);
    void research.actions.attach(async () => {
      if (seed.questionCard || seed.billCard) {
        const pins = seed.billCard ? await billCardAttachments(seed.billCard) : await questionCardAttachments(seed.questionCard);
        cardIdentity = attachmentIdentity(pins[0]);
        passageIdentity = attachmentIdentity(pins.find(pin => pin.kind === 'file'));
        return pins;
      }
      const bits = [...(seed.droppedFiles || []), ...seedPrivateFiles(seed)];
      // F431: several files from the file manager; the chat is scoped to them alone, so no desk row joins them.
      if (Array.isArray(seed.files) && seed.files.length) return bits;
      const payload = seed.drop || (seed.row ? { kind: 'row', row: seed.row, feature: featureName, tab }
        : seed.attachFeed && feed ? { kind: 'feed', feature: feed.feature, tab }
        : selected ? { kind: 'row', row: selected, feature: featureName, tab } : null);
      if (payload) bits.push(...await materializeAiDrop(payload, { feed, feature: featureName, tier: tab, selected: seed.row || selected }));
      return bits;
    }).then(applied => {
      const current = research.actions.getSnapshot();
      if (current.identityVersion !== version || seedOwner.current?.seed !== seed) return;
      if (!applied && !seed.billCard) return;
      const card = applied && cardIdentity && current.chat?.attachments?.find(pin => attachmentIdentity(pin) === cardIdentity);
      if (card || (!seed.questionCard && !seed.billCard && (seed.file || seed.files?.length || seed.row || seed.drop?.kind === 'row' || (!seed.attachFeed && selected)))) {
        setFocus('attached');
        setScopeNotice('');
      }
      if (!card && seed.billCard) setBillContext({ chatId: current.chat?.id });
      if (card && seed.billCard) {
        const passage = passageIdentity && current.chat.attachments.find(pin => pin.text && attachmentIdentity(pin) === passageIdentity);
        setBillContext({ chatId: current.chat.id, pinId: card.id, passageId: passage?.id });
        if (seed.billCard.chunk_id) setScopeNotice(passage
          ? (hi ? 'चयनित अंश संलग्न है।' : 'Highlighted passage attached.')
          : passageIdentity
            ? (hi ? 'केवल दस्तावेज़ संलग्न है। अंश जोड़ने के लिए जगह बनाएँ और फिर से पूछें।' : 'Document attached. Free a slot and tap Ask AI again to include the passage.')
            : (hi ? 'अंश उपलब्ध नहीं है। दस्तावेज़ संलग्न है।' : 'Passage unavailable. Document attached.'));
        if (!current.draft.trim()) research.actions.setDraft(passage
          ? (hi ? 'इस अंश का अर्थ समझाएँ और विधेयक का संदर्भ दें।' : 'What does this passage mean? Cite the bill.')
          : (hi ? 'इस विधेयक के मुख्य प्रावधान क्या हैं? संलग्न स्रोतों का हवाला दें।' : 'What are the main provisions of this bill? Cite the attached sources.'));
      }
      if (card && seed.questionCard && !current.draft.trim()) {
        research.actions.setDraft(hi
          ? 'क्या पूछा गया था और मंत्रालय ने क्या उत्तर दिया? संलग्न स्रोतों का हवाला दें और बताएं कि उत्तर का कोई हिस्सा उपलब्ध नहीं है।'
          : 'What was asked, and what did the ministry answer? Cite the attached sources and flag any missing answer text.');
      }
      onSeedConsumed?.(seed);
    });
    return undefined;
  }, [seed, feed, featureName, tab, selected, onSeedConsumed, research.ready, research.identityVersion, research.actions, busy, hi]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const resize = () => {
      el.style.height = 'auto';
      el.style.height = `${Math.min(120, el.scrollHeight)}px`;
    };
    resize();
    let width = el.clientWidth;
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== width) { width = el.clientWidth; resize(); }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [draft, open]);

  async function onDrop(e) {
    e.preventDefault();
    setDragOver(false);
    // Opened by the drag itself (F113), the thread may still be loading: the seed waits for it.
    if (!research.ready) { void handOffAiDrop(e); return; }
    const payload = readAiDrag(e);
    const files = [...(e.dataTransfer?.files || [])];
    const applied = await research.actions.attach(async () => [
      ...(payload ? await materializeAiDrop(payload, { feed, feature: featureName, tier: tab, selected }) : []),
      ...await filesFromDrop({ dataTransfer: { files, items: [] } }),
    ]);
    if (applied && payload?.kind === 'row') { setFocus('attached'); setScopeNotice(''); }
  }

  async function onPickFiles(e) {
    const list = [...(e.target.files || [])];
    e.target.value = '';
    if (!list.length) return;
    await research.actions.attach(() => filesFromDrop({ dataTransfer: { files: list, items: [] } }));
  }

  async function onAskAboutDocument(citation) {
    if (busy) return;
    const result = await askAboutDocument(citation, {
      attach: (materialize) => research.actions.attach(materialize),
      focus,
      attachments,
      indexed: indexedKeys,
      hi,
    });
    if (!result) return;
    setFocus(result.focus);
    setScopeNotice(result.notice);
    box.current?.focus();
  }

  function removePin(id) {
    if (!chat || busy) return;
    if (id === billPinId || id === billContext?.passageId) setScopeNotice('');
    setChatAttachments(
      chat.id,
      (chat.attachments || []).filter((a) => a.id !== id),
    );
  }

  /**
   * The research path: one streamed turn through the edge function. The
   * selected row travels with its desk identity so the server can confirm it
   * against desk_rows before letting the model cite it, and its document key
   * scopes the turn's first document search to that bill.
   */
  async function sendResearch(text) {
    const current = chat;
    let pins = [...(current?.attachments || [])];

    let selection;
    try { selection = pageSelection && pageSelection.status !== 'source_status' ? researchSelection(pageSelection) : null; }
    catch (error) { research.actions.reportError(error.message); return; }
    // A selection belongs to this turn only: a reload or a click elsewhere
    // drops it. Pinned as a chip, the row stays with the conversation, and its
    // document key keeps scoping later turns to the bill. The older chat path
    // always pinned it; this one sent the selection and forgot it, so a
    // follow-up asked after a reload - with only the module attached - searched
    // the whole record.
    if (selection && !rowIsPinned(pins, selected, tab, featureName)) {
      const bits = await materializeAiDrop(
        { kind: 'row', row: selected, feature: featureName, tab, title: rowTitle(selected) },
        { feed, feature: featureName, tier: tab, selected, hydrate: false },
      );
      if (await research.actions.attach(async () => bits)) pins = [...pins, ...bits];
    }
    const sendFocus = selectionFocus(focus, selection ? `${current?.id || ''}|${contextKey}` : null, explicitFocusContext.current);
    if (sendFocus !== focus) { setFocus(sendFocus); setScopeNotice(''); }
    const sendsSelection = Boolean(selection && featureName);
    const sentAttachments = requestAttachments(pins.filter((a) => !(sendsSelection && rowIsPinned([a], selected, tab, featureName))));
    // F297: Attached with nothing attached searched nothing; it searches the whole record instead.
    const requestFocus = emptyAttachedFocus(sendFocus, { attachments: sentAttachments.length, selection: sendsSelection });
    if (requestFocus !== sendFocus) {
      setScopeNotice(hi ? 'कुछ संलग्न नहीं है, इसलिए यह प्रश्न पूरे रिकॉर्ड में खोजता है।' : 'Nothing is attached, so this question searches the whole record.');
    }
    const body = {
      ...(current?.id ? { conversation_id: current.id } : {}),
      message: text,
      focus: requestFocus,
      ...(modelChoice.modelId ? { model: modelChoice.modelId } : {}),
      // An explicit value always, including 'off': the server reads an omitted
      // field as its own default, so omission can no longer mean "no reasoning".
      ...(modelChoice.effort ? { reasoning: modelChoice.effort } : {}),
      ...(selection && featureName
        ? {
            selection: {
              tier: tab || '',
              feature: featureName,
              row: selection,
              ...(recordDocumentKey(tab, featureName, deskRowKey(selected)) ? { document_key: recordDocumentKey(tab, featureName, deskRowKey(selected)) } : {}),
            },
          }
        : {}),
      // The selected row's own chip is left out while the selection is sent: the
      // selection carries the same record and key, verified against desk_rows.
      attachments: sentAttachments,
      ...(featureName || tab ? { desk_context: { tier: tab || '', ...(featureName ? { feature: featureName } : {}) } } : {}),
    };

    await research.actions.send(body);
  }
  async function send(e) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || busy || streaming || dictationActive || billBlocked) return;
    setScopeNotice('');
    await sendResearch(text);
  }

  const suggestions = useMemo(() => {
    if (passageAttached) return hi
      ? ['इस अंश का अर्थ क्या है?', 'यह किस पर लागू होता है?', 'क्या अपवाद हैं?']
      : ['Explain this passage.', 'Who does it apply to?', 'Are there exceptions?'];
    if (billAttached) return hi
      ? ['विधेयक से क्या बदलेगा?', 'कौन प्रभावित होगा?', 'विधेयक किस चरण में है?']
      : ['What would change?', 'Who is affected?', 'What stage is the bill at?'];
    return contextualPrompts({ attachments, selected: pageSelection, featureName });
  }, [attachments, pageSelection, featureName, billAttached, passageAttached, hi]);

  const docs = [
    ...(hi ? DOCS_HI : DOCS_EN),
    hi ? DOCS_WORK_HI : DOCS_WORK_EN,
  ];

  // R6 decision 7: the viewer opens beside the chat rather than over it. Since side-panel T4 the
  // side panel expands for it (shell/PanelOverlay.jsx) and hands this chat the viewer pane, into
  // which the viewer is portalled: the chat itself never moves, so it is never remounted.
  const evidence = viewer ? (
    <WorkSurface viewer={viewer} sources={research.sources} onOpen={openSource} onClose={closeViewer} onAskAboutDocument={onAskAboutDocument} locked={busy} />
  ) : null;

  // The panel learns of a citation before paint, so it expands in the same frame the viewer opens.
  const citationOpen = Boolean(viewer);
  const reportRef = useRef(onCitation);
  reportRef.current = onCitation;
  const closeViewerRef = useRef(closeViewer);
  closeViewerRef.current = closeViewer;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useLayoutEffect(() => {
    reportRef.current?.(citationOpen, closeCitationAndChat(() => closeViewerRef.current(), () => onCloseRef.current?.()));
  }, [citationOpen]);

  // F512: on phones Android Back closes the topmost of the model sheet, the chat history and an open citation
  // (shell/backStack.js); on a desktop nothing is pushed.
  useBackClose(phone && citationOpen, () => closeViewerRef.current());
  useBackClose(phone && historyOpen, () => setHistoryOpen(false));
  useBackClose(phone && modelOpen, () => setModelOpen(false));

  // The research controls row (chat-attach-fixes): what it says, and whether Reload is offered.
  const connectionLost = stream?.status === 'unknown';
  const running = Boolean(research.storedRunning || (stream?.status === 'running' && !streaming));
  const stopping = Boolean(research.cancelRequested || stream?.cancelRequested);
  const shownError = err || (creditError && stream?.error === creditError ? '' : stream?.error);
  const needsReload = connectionLost || running || stopping || Boolean(shownError || state.persistenceError)
    || messages.some((m) => m.status === 'running');
  // The pill's credit notice carries its own "Try again" for an unchecked balance; Recover would be a second one.
  const recoverable = research.recoverable && creditBlock !== 'credits_unavailable';
  const showControls = needsReload || research.loading || research.attaching || recoverable || Boolean(research.cancelError || stream?.cancelError);

  // The header's actions: new research, history, docs and download.
  // The chat history list, shown from the header (desktop) or the phone bar's More menu (F433).
  const historyPop = historyOpen ? (
          <>
            <button
              type="button"
              className="ai-v2-history-scrim"
              aria-label={hi ? 'बंद करें' : 'Close history'}
              onClick={() => setHistoryOpen(false)}
            />
            <div className="ai-v2-history-pop" role="dialog" aria-modal="false" tabIndex={-1} aria-label={hi ? 'चैट इतिहास' : 'Chat history'}>
              <div className="ai-v2-history-pop-head">
                <b>{hi ? 'इतिहास' : 'History'}</b>
                <span className="ai-v2-history-count">
                  {(state.chats || []).length}{' '}
                  {(state.chats || []).length === 1 ? (hi ? 'चैट' : 'chat') : hi ? 'चैट' : 'chats'}
                </span>
                {/* F521 (NAV-8): on phones the list covers the chat, so it has its own visible Close (Back, Escape and
                    the scrim close it too). */}
                {phone ? (
                  <button type="button" className="ai-v2-history-close" aria-label={hi ? 'बंद करें' : 'Close history'} title={hi ? 'बंद करें' : 'Close'} onClick={() => setHistoryOpen(false)}>
                    <X size={20} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              <ul className="ai-v2-history-list">
                {(state.chats || []).length ? (
                  (state.chats || []).map((c) => {
                    const n = (c.messages || []).length;
                    const when = c.updatedAt || c.createdAt;
                    const stamp = when
                      ? new Date(when).toLocaleString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : '';
                    if (pendingDelete !== null && c.id === pendingDelete) {
                      return (
                        <li key={c.id} data-chat-id={c.id} className="ai-v2-history-confirm">
                          <p>
                            {hi
                              ? `“${c.title || 'नया अनुसंधान'}” और इसके ${n} संदेश हमेशा के लिए हटाएँ?`
                              : `Delete “${c.title || 'New research'}” and its ${n} ${n === 1 ? 'message' : 'messages'}? This cannot be undone.`}
                          </p>
                          <div>
                            <button
                              type="button"
                              className="danger"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                research.actions.deleteChat(c.id);
                                setPendingDelete(null);
                              }}
                            >
                              {hi ? 'हटाएँ' : 'Delete'}
                            </button>
                            <button type="button" onClick={(e) => { e.stopPropagation(); setPendingDelete(null); }}>
                              {hi ? 'रहने दें' : 'Cancel'}
                            </button>
                          </div>
                        </li>
                      );
                    }
                    return (
                      <li key={c.id} data-chat-id={c.id} className={c.id === chat?.id ? 'on' : ''}>
                        <button
                          type="button"
                          className="ai-v2-history-item"
                          disabled={busy}
                          onClick={() => {
                            research.actions.selectChat(c.id);
                            setHistoryOpen(false);
                          }}
                        >
                          <em>{c.title || (hi ? 'नया अनुसंधान' : 'New research')}</em>
                          <small>
                            {stamp}
                            {n ? ` · ${n} ${hi ? 'संदेश' : n === 1 ? 'message' : 'messages'}` : ''}
                          </small>
                        </button>
                        {(state.chats || []).length > 1 ? (
                          <button
                            type="button"
                            className="ai-v2-history-del"
                            disabled={busy}
                            aria-label={hi ? 'हटाएँ' : 'Delete'}
                            title={hi ? 'हटाएँ' : 'Delete'}
                            onClick={(e) => {
                              e.stopPropagation();
                              setPendingDelete(c.id);
                            }}
                          >
                            ×
                          </button>
                        ) : null}
                      </li>
                    );
                  })
                ) : (
                  <li className="ai-v2-history-empty">{hi ? 'अभी कोई चैट नहीं' : 'No chats yet'}</li>
                )}
              </ul>
            </div>
          </>
        ) : null;

  const focusControl = (
          <div className="ai-v2-focus" ref={focusRef}>
            <button
              type="button"
              className={`ai-v2-tool-btn${focusOpen ? ' open' : ''}`}
              aria-expanded={focusOpen}
              aria-haspopup="menu"
              onKeyDown={event => {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault(); setFocusOpen(true); setModelOpen(false);
                }
              }}
              onClick={() => {
                setFocusOpen((v) => !v);
                setModelOpen(false);
              }}
            >
              <span className="ai-v2-tool-k">{hi ? 'फोकस' : 'Focus'}</span>
              <span className="ai-v2-tool-v">{hi ? focusMeta.hi : focusMeta.en}</span>
              <Ico name="chevron" size={12} />
            </button>
            {focusOpen ? (
              <div className="ai-v2-pop" role="menu" aria-label={hi ? 'फोकस' : 'Focus'}>
                {FOCUS_OPTS.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={o.id === focus}
                    tabIndex={-1}
                    className={`ai-v2-pop-opt${o.id === focus ? ' on' : ''}`}
                    onClick={() => {
                      explicitFocusContext.current = `${chat?.id || ''}|${contextKey}`;
                      setFocus(o.id);
                      setFocusOpen(false);
                      setScopeNotice('');
                      focusRef.current?.querySelector('button')?.focus();
                    }}
                  >
                    <span>{hi ? o.hi : o.en}</span>
                    <small>{o.hint}</small>
                    {o.id === focus ? <Ico name="check" size={14} /> : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
  );

  const modelControl = (
          <div ref={modelRef}>
            <ModelPicker
              phone={phone}
              pending={!research.ready}
              models={registry.models}
              roles={registry.roles}
              plan={plan}
              estimates={research.estimates}
              value={modelChoice}
              open={modelOpen}
              effortsOpenFor={effortsOpenFor}
              onToggleEfforts={setEffortsOpenFor}
              onToggle={() => {
                setModelOpen((v) => !v);
                setFocusOpen(false);
                setEffortsOpenFor('');
              }}
              onChange={(next) => research.actions.setChoice(next)}
            />
          </div>
  );

  const phoneBar = (
    <>
      <div className="ai-phone-model">{modelControl}</div>
      <div className="ai-phone-actions">
        <button
          type="button"
          className="ai-phone-btn"
          disabled={busy}
          aria-label={hi ? 'नई चैट' : 'New chat'}
          title={hi ? 'नई चैट' : 'New chat'}
          onClick={() => {
            research.actions.newChat();
            setHistoryOpen(false);
            setDocsOpen(false);
            setModelOpen(false);
            setFocusOpen(false);
            setMoreOpen(false);
          }}
        >
          <SquarePen size={20} aria-hidden="true" />
        </button>
        <div className="ai-v2-history-wrap ai-phone-more" ref={(el) => { historyRef.current = el; moreRef.current = el; }}>
          <button
            type="button"
            className={`ai-phone-btn${moreOpen ? ' on' : ''}`}
            aria-expanded={moreOpen}
            aria-haspopup="menu"
            aria-label={hi ? 'और विकल्प' : 'More'}
            title={hi ? 'और विकल्प' : 'More'}
            onClick={() => {
              setMoreOpen((v) => !v);
              setModelOpen(false);
              setFocusOpen(false);
            }}
          >
            <Ellipsis size={20} aria-hidden="true" />
          </button>
          {moreOpen ? (
            <div className="ai-phone-menu" role="menu" aria-label={hi ? 'और विकल्प' : 'More'}>
              <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); setDocsOpen(false); setHistoryOpen(true); }}>
                <History size={16} aria-hidden="true" />
                <span>{hi ? 'चैट इतिहास' : 'Chat history'}</span>
              </button>
              <button type="button" role="menuitem" aria-pressed={docsOpen} onClick={() => { setMoreOpen(false); setDocsOpen((v) => !v); }}>
                <Info size={16} aria-hidden="true" />
                <span>{hi ? 'एआई अनुसंधान कैसे काम करता है' : 'How AI research works'}</span>
              </button>
              <button type="button" role="menuitem" disabled title={hi ? 'डाउनलोड अभी बंद है' : 'Downloads disabled for now'}>
                <Ico name="export" size={16} />
                <span>{hi ? 'निर्यात (अभी बंद)' : 'Export (not yet available)'}</span>
              </button>
              {onClose ? (
                <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onClose(); }}>
                  <X size={16} aria-hidden="true" />
                  <span>{hi ? 'चैट बंद करें' : 'Close chat'}</span>
                </button>
              ) : null}
            </div>
          ) : null}
          <PortalLayer innerRef={historyPortalRef}>{historyPop}</PortalLayer>
        </div>
      </div>
    </>
  );

  const headActions = (
    <div className="ai-v2-head-actions">
      <button
        type="button"
        className="ai-v2-icon-btn"
        disabled={busy}
        aria-label={hi ? 'नया अनुसंधान' : 'New research'}
        title={hi ? 'नया अनुसंधान' : 'New research'}
        onClick={() => {
          research.actions.newChat();
          setHistoryOpen(false);
          setDocsOpen(false);
          setModelOpen(false);
          setFocusOpen(false);
        }}
      >
        <Ico name="plus" size={15} />
      </button>
      <div className="ai-v2-history-wrap" ref={historyRef}>
        <button
          type="button"
          className={`ai-v2-icon-btn${historyOpen ? ' on' : ''}`}
          aria-expanded={historyOpen}
          aria-label={hi ? 'चैट इतिहास' : 'Chat history'}
          title={hi ? 'चैट इतिहास' : 'Chat history'}
          onClick={() => {
            setHistoryOpen((v) => !v);
            setDocsOpen(false);
            setModelOpen(false);
            setFocusOpen(false);
          }}
        >
          <Ico name="history" size={15} />
        </button>
        {historyPop}
      </div>
      <button
        type="button"
        className={`ai-v2-icon-btn${docsOpen ? ' on' : ''}`}
        aria-expanded={docsOpen}
        aria-label={hi ? 'दस्तावेज़' : 'Docs'}
        title={hi ? 'दस्तावेज़' : 'How AI research works'}
        onClick={() => setDocsOpen((v) => !v)}
      >
        <Ico name="info" size={15} />
      </button>
      <button
        type="button"
        className="ai-v2-icon-btn"
        aria-label={hi ? 'निर्यात' : 'Download'}
        title={hi ? 'डाउनलोड अभी बंद है' : 'Downloads disabled for now'}
        disabled
      >
        <Ico name="export" size={15} />
      </button>
      {onClose && !embedded ? (
        <button type="button" className="ai-v2-close" onClick={onClose} aria-label={hi ? 'बंद करें' : 'Close'}>
          ×
        </button>
      ) : null}
    </div>
  );

  return (
    <>
    {/* Hosted by the side panel (viewerSlot given, null until its pane exists) the viewer goes into
        the panel's viewer pane; standalone it simply follows the chat. */}
    {evidence && viewerSlot ? createPortal(evidence, viewerSlot) : null}
    {phoneBarOn ? createPortal(phoneBar, phoneBarSlot) : null}
    <div
      className={`ai-shell ai-shell-v2 ai-shell-research${compact ? ' compact' : ''}${dragOver ? ' drop' : ''}${historyOpen ? ' history-open' : ''}${phoneBarOn ? ' phone-bar' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        if (!busy) setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      <div className="ai-panel-background">
      {/* In the side panel (actionsSlot given) the actions sit in the panel's tab bar, which names
          the tab, and the chat has no header row of its own (side-panel amendment 2). */}
      {embedded && actionsSlot !== undefined ? (actionsSlot && !phoneBarOn ? createPortal(headActions, actionsSlot) : null) : (
      <header className={`ai-v2-head${embedded ? ' embedded' : ''}`}>
        {/* On mobile: explicit back button to desk */}
        {onClose ? (
          <button
            type="button"
            className="ai-v2-mob-back"
            onClick={onClose}
            aria-label={hi ? 'डेस्क पर वापस' : 'Back to Desk'}
          >
            ← {hi ? 'डेस्क' : 'Desk'}
          </button>
        ) : null}
        {/* In the side panel its tab names it and the panel closes it (side-panel spec, point 4). */}
        {embedded ? null : (
          <div className="ai-v2-title">
            <Ico name="sparkles" size={18} />
            <b>{hi ? 'एआई अनुसंधान' : 'AI Research'}</b>
          </div>
        )}
        {headActions}
      </header>
      )}

      <div className="ai-v2-chrome" inert={historyOpen || undefined}>
        <div className={`ai-v2-docs${docsOpen ? '' : ' hide'}`} role="note" hidden={!docsOpen}>
          <b>{hi ? 'एआई अनुसंधान कैसे काम करता है' : 'How AI research works'}</b>
          <ul>
            {docs.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>

        <div className="ai-v2-toolbar" aria-label={hi ? 'चैट विकल्प' : 'Chat options'}>
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            accept=".pdf,.csv,.txt,.md,.json,.xlsx,.xls,.ods,.png,.jpg,.jpeg,.webp"
            onChange={onPickFiles}
          />
          {phoneBarOn ? null : focusControl}

          <button
            type="button"
            className={`ai-v2-work${workOn ? ' on' : ''}`}
            aria-pressed={workOn}
            title={
              workOn
                ? hi
                  ? 'Work mode — उत्तर पर लौटें'
                  : 'Work mode — back to the answer'
                : hi
                  ? 'Work mode — उत्तर के स्रोत खोलें'
                  : 'Work mode — open the evidence behind the answer'
            }
            onClick={() => {
              // The button is the viewer: answers are evidence-first either way.
              if (viewer) closeViewer();
              else openSource(null);
            }}
          >
            Work mode
          </button>
        </div>
      </div>

      <div ref={scroller} className="ai-v2-body" inert={historyOpen || undefined} onScroll={() => { stick.onScroll(); setAwayFromBottom(!stick.isFollowing()); }}>
        {(emptyThread && !contextualBill) || dragOver ? <div className={`ai-v2-drop${dragOver ? ' on' : ''}${attachments.length ? ' has-files' : ''}`}>
          <Ico name="doc-plus" size={28} />
          <p>{hi ? 'तालिका से पंक्ति खींचें — या फ़ाइलें यहाँ छोड़ें' : 'Drag a row from the table — or drop files here'}</p>
        </div> : null}

        <div className="ai-v2-history">
          {/* panel-loading spec C: until the thread is in, a placeholder of fixed shape holds its place. */}
          {!research.ready && !research.error ? (
            <div className="ai-thread-skeleton" aria-hidden="true">
              <span /><span /><span />
            </div>
          ) : null}
          {research.ready ? messages.map((m) => (
            <MessageRow key={m.id} m={m} lang={lang} fallbackLabel={picked.label} labelOf={labelOf} onOpenSource={openSource} selectedSource={viewer?.source} credits={research.answerCredits?.[m.id]} />
          )) : null}

          {/* The turn in flight: the ticker, the pages searched (F131), then the answer as it is written. */}
          {/* F66: after a dropped connection the partly written answer stays while its saved result is read. */}
          {showFlight && ((!stream?.error && !research.error) || stream?.errorCode === 'connection_lost') ? (
            <div className="ai-msg ai-msg-assistant" aria-live="polite" aria-atomic="false">
              {/* One indicator from Send (thinking-display spec §1): the ticker opens at once on
                  "Starting…" and runs until the turn ends; the NyAI card it replaced covered only
                  the client's identity re-check before a differently sized ticker took over. */}
              <ActivityTicker
                activity={stream?.activity || []}
                active={Boolean(research.submitting || streaming || (stream?.isPending && stream?.errorCode !== 'connection_lost'))}
                startedAt={turnStartedAt}
                model={stream?.model || { requested: modelChoice.modelId }}
                timing={stream?.timing}
                effort={modelChoice.effort}
                usage={stream?.usage}
                labelOf={labelOf}
                sourceCount={(stream?.sources || []).filter(isReadableCitation).length}
                lang={lang}
              />
              <WebSourceStrip {...liveStrip(stream, Boolean(research.submitting || streaming || stream?.isPending))} onOpen={openSource} />
              {stream?.streamingText ? (
                <AiMarkdown text={stream.streamingText} sources={stream.sources || []} streaming={streaming} allowedLinks={[]} onOpenSource={openSource} selectedSource={viewer?.source} />
              ) : null}
            </div>
          ) : null}

          {stream?.notice?.kind === 'window' ? (
            <p className="ai-foot">
              {hi
                ? `पुराने ${stream.notice.dropped} संदेश इस उत्तर के संदर्भ से बाहर थे।`
                : `The ${stream.notice.dropped} oldest messages fell outside this answer's context.`}
            </p>
          ) : null}

          {emptyThread && !busy && research.ready && !billBlocked ? (
            <div className="ai-v2-empty-chat">
              <span className="ai-v2-empty-logo" aria-hidden="true" />
              <p className="ai-v2-empty muted">
                {attachments.length ? (draft.trim()
                  ? (hi ? 'सवाल बदलें या भेजें दबाएँ।' : 'Edit your question or tap Send.')
                  : (hi ? 'संलग्न सामग्री के बारे में पूछें।' : 'Ask a question about the attached material.'))
                  : hi ? 'चैट खाली है। पंक्ति या फ़ाइल जोड़ें, फिर Send दबाएँ।'
                    : 'Chat is empty. Attach a row or file, then press Send.'}
              </p>
            </div>
          ) : null}
        </div>

      </div>

      <div className="ai-v2-foot" inert={historyOpen || undefined}>
        {awayFromBottom ? <button type="button" className="ai-jump-latest" onClick={() => { stick.follow({ force: true }); setAwayFromBottom(false); }}>↓ {hi ? 'नवीनतम पर जाएँ' : 'Jump to latest'}</button> : null}
        {/* Starters on an empty thread, the answer's follow-ups after that.
            In the foot, not the body: the body is the scroller, and a row at
            the end of it is only reachable by scrolling to the end of the
            answer. The foot is its own grid row, so the questions stay put
            above the composer however long the answer runs. */}
        {research.ready ? (
          <SuggestionPills
            questions={emptyThread ? suggestions : followUps}
            lang={lang}
            disabled={busy}
            held={busy || streaming}
            label={
              emptyThread
                ? hi ? 'सुझाए गए प्रश्न' : 'Suggested questions'
                : hi ? 'आगे के प्रश्न' : 'Follow-up questions'
            }
            onPick={(q) => {
              setDraft(q);
              box.current?.focus();
            }}
          />
        ) : null}
        {billMissing ? <p className="ai-foot warn" role="alert">
          {hi ? 'विधेयक संलग्न नहीं है। ज़रूरत हो तो जगह बनाएँ और फिर से पूछें।' : 'Bill missing. Free a slot if needed, then tap Ask AI again.'}
        </p> : null}
        {scopeNotice ? <p className="ai-foot" role="status">{scopeNotice}</p> : null}
        {/* chat-attach-fixes: the row shows only when it has something to say. Reload fetches the saved
            messages, which matters only when a result is unknown, still running, being stopped or
            failed to load, or a saved message is still running. */}
        {showControls ? (
          <div className="ai-research-controls" aria-live="polite">
            {research.attaching ? <span role="status">{hi ? 'संलग्नक तैयार हो रहे हैं…' : 'Processing attachments…'}</span> : null}
            {research.loading ? <span>Loading research…</span> : null}
            {connectionLost ? <span>Connection lost. The saved outcome is unknown.</span> : null}
            {running ? <span>Research is running.</span> : null}
            {stopping ? <span>Stopping — awaiting the saved result.</span> : null}
            {research.cancelError || stream?.cancelError ? <span role="alert">{research.cancelError || stream.cancelError}</span> : null}
            {recoverable ? <button type="button" onClick={() => research.actions.recover()}>Recover answer</button> : null}
            {needsReload ? <button type="button" disabled={research.loading} onClick={() => research.actions.reload()}>Reload</button> : null}
          </div>
        ) : null}
        {shownError ? (
          research.planBlock === 'model_requires_plan'
            ? <ModelPlanNotice message={shownError} />
            : <p className="ai-foot warn" role="alert">{shownError}</p>
        ) : null}
        {state.persistenceError ? <p className="ai-foot warn" role="alert">{state.persistenceError}</p> : null}
        <div className="ai-composer-stack">
        <AttachmentTray attachments={attachments} indexedKeys={indexedKeys} locked={busy} onRemove={removePin} lang={lang}
          privateStatus={privateStatus} onIndexFile={onIndexFile} />
        {unreadable.length ? (
          <p className="ai-foot ai-attach-note" role="status">
            {hi
              ? `AI अभी ${unreadable.length === 1 ? 'इस निजी फ़ाइल' : `${unreadable.length} निजी फ़ाइलों`} को नहीं पढ़ सकता: इंडेक्स होने तक वह केवल नाम देखता है।`
              : unreadable.length === 1
                ? "The AI can't read this private file yet: it sees only its name until the file is indexed."
                : `The AI can't read ${unreadable.length} of these private files yet: it sees only their names until they are indexed.`}
          </p>
        ) : null}
        {indexNotice ? <p className="ai-foot warn" role="alert">{indexNotice}</p> : null}
        {research.attachNotice ? <p className="ai-foot ai-attach-note" role="status">{research.attachNotice}</p> : null}

        <form className="ai-v2-composer" onSubmit={send}>
          <textarea
            ref={box}
            rows={1}
            value={draft}
            disabled={busy}
            aria-label={hi ? 'आपका प्रश्न' : 'Your question'}
            onChange={(e) => setDraft(e.target.value)}
            enterKeyHint={coarse || contextualBill ? 'enter' : undefined}
            onKeyDown={(e) => {
              // isComposing: Enter while an IME candidate window is open commits
              // the candidate, it does not end the sentence. Sending there would
              // post half a word in Hindi, Japanese or Chinese. On a touch screen
              // Enter is a new line, and Ctrl or Cmd+Enter sends (F510, CHAT-5); see composerEnterSends.
              // Mobile bill research always waits for the explicit Send action, even on a hardware keyboard.
              if (!contextualBill && composerEnterSends(e, { coarse })) {
                e.preventDefault();
                send();
              }
            }}
            placeholder={hi ? 'अपनी फ़ाइलों के बारे में पूछें…' : 'Ask a question about your files...'}
          />
          {/* Under the text and inside the box: choosing a model is part of
              composing the message, not chrome standing beside it. What and how
              on the left, do-it on the right. */}
          <div className="ai-v2-comp-bar">
            <div className="ai-v2-comp-tools">
              <div style={{ position: 'relative' }} ref={attachMenuRef}>
                <button
                  type="button"
                  className="ai-v2-comp-clip"
                  disabled={busy}
                  onClick={() => setAttachMenuOpen((v) => !v)}
                  aria-label={hi ? 'फ़ाइल जोड़ें' : 'Attach a file'}
                  title={hi ? 'फ़ाइल जोड़ें' : 'Attach a file'}
                >
                  <Ico name={phoneBarOn ? 'plus' : 'clip'} size={16} />
                </button>

                {attachMenuOpen && (
                  <div
                    className="ai-v2-attach-menu"
                    style={{
                      position: 'absolute',
                      bottom: '100%',
                      left: 0,
                      marginBottom: 6,
                      background: 'var(--panel, #ffffff)',
                      border: '1px solid var(--line, #e4ddd4)',
                      borderRadius: 8,
                      boxShadow: '0 4px 16px rgba(0,0,0,0.12)',
                      padding: 4,
                      zIndex: 100,
                      minWidth: 190,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                    }}
                  >
                    <button
                      type="button"
                      className="ai-v2-menu-item"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '8px 10px',
                        border: 0,
                        background: 'transparent',
                        borderRadius: 6,
                        fontSize: 12,
                        fontWeight: 500,
                        cursor: 'pointer',
                        textAlign: 'left',
                        color: 'var(--text, #3d3a36)',
                      }}
                      onClick={() => {
                        setAttachMenuOpen(false);
                        setIsFmPickerOpen(true);
                      }}
                    >
                      <HardDrive size={14} style={{ color: 'var(--accent, #012ea1)' }} />
                      <span>{hi ? 'फ़ाइल मैनेजर से चुनें' : 'File Manager'}</span>
                    </button>

                    <button
                      type="button"
                      className="ai-v2-menu-item"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '8px 10px',
                        border: 0,
                        background: 'transparent',
                        borderRadius: 6,
                        fontSize: 12,
                        fontWeight: 500,
                        cursor: 'pointer',
                        textAlign: 'left',
                        color: 'var(--text, #3d3a36)',
                      }}
                      onClick={() => {
                        setAttachMenuOpen(false);
                        fileRef.current?.click();
                      }}
                    >
                      <Upload size={14} style={{ color: 'var(--muted, #6d675f)' }} />
                      <span>{hi ? 'कंप्यूटर से अपलोड करें' : 'Upload from Computer'}</span>
                    </button>
                  </div>
                )}
              </div>
              {phoneBarOn ? focusControl : null}
              <WebSearchToggle
                override={research.webSearch}
                predicted={webPrediction}
                server={research.web}
                gated={isWebGated(registry.models.find((m) => m.model_id === modelChoice.modelId))}
                streaming={busy || streaming}
                focus={focus}
                lang={lang}
                onChange={(next) => research.actions.setWebSearch(next)}
              />
          {phoneBarOn ? null : modelControl}
            </div>

            <div className="ai-v2-comp-act">
              <DictationButton disabled={busy || streaming} lang={lang} onActiveChange={setDictationActive}
                contextKey={`${research.identityVersion}:${state.activeId || ''}`}
                onTranscript={text => { setDraft(`${draft.trim()} ${text}`.trim()); box.current?.focus(); }} />
              <ChatSubmit canStop={research.canStop} stopping={stopping}
                cancelPending={research.cancelPending || stream?.cancelPending}
                disabled={busy || streaming || dictationActive || billBlocked || !draft.trim()} onStop={() => research.actions.stop()} lang={lang} />
            </div>
          </div>
        </form>
        </div>
      </div>
      </div>
    </div>
    {evidence && viewerSlot === undefined ? evidence : null}
    <FileManagerPickerModal
      isOpen={isFmPickerOpen}
      onClose={() => setIsFmPickerOpen(false)}
      onSelectFiles={handleAttachFromFM}
    />
    </>
  );
}

export function selectionFocus(focus, selectionKey, explicitChoiceKey) {
  return selectionKey && explicitChoiceKey !== selectionKey ? 'attached' : focus;
}
