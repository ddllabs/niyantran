import { lazy, useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
const AiPanel = lazy(() => import('../ai/AiPanel.jsx'));
import LazyView from './LazyView.jsx';
import PanelOverlay from './PanelOverlay.jsx';
import RailContent, { railClasses } from './RailContent.jsx';
import {
  PANEL_WIDTH_STORAGE_KEY, availableTabs, dragPanelWidth, initialPanel, panelBounds, panelReducer, readStoredPanelWidth, resolvePanelWidth, stepPanelWidth,
} from './sidePanelModel.js';
import { writeStored } from './resizeModel.js';
import { attachOutsideClose } from '../ai/citationOverlayModel.js';
import { handOffAiDrop, isAiDrag } from '../lib/aiDrop.js';
import usePhoneLayout, { PHONE_QUERY } from '../ai/usePhoneLayout.js';
import { useBackClose } from './backStack.js';

/**
 * The side panel (docs/specs/2026-10-03-side-panel.md): one component for the right of the
 * workspace, with Desk, Record and AI research as tabs of one tablist. It replaces the rail and the
 * AI dock, which took turns in the same grid column.
 *
 * Its state lives in the shell (useSidePanel), so the workspace's layout classes come from the same
 * state in the same render and the desk lays out once per change (panel-loading spec D). A tab once
 * shown stays mounted, hidden when another is active, so AI keeps its thread, draft and a streaming
 * answer, and Desk and Record keep their scroll.
 */

const LABELS = {
  desk: ['Desk', 'डेस्क'],
  record: ['Record', 'रिकॉर्ड'],
  ai: ['AI research', 'एआई अनुसंधान'],
};
/** The form a narrow bar shows (a container query on the bar picks it); the full name stays the label. */
const SHORT = { ai: ['AI', 'एआई'] };
const label = (tab, hi) => LABELS[tab][hi ? 1 : 0];
const shortLabel = (tab, hi) => (SHORT[tab] || LABELS[tab])[hi ? 1 : 0];
const tabId = (tab) => `side-panel-tab-${tab}`;
const panelId = (tab) => `side-panel-${tab}`;

const storage = () => (typeof window !== 'undefined' ? window.localStorage : null);

/**
 * The panel's state, with the desk as context: `hasRail` (the desk shows Desk and Record), the
 * selected row and the module. Row and desk changes are applied during render, so the tab and the
 * layout change in the same render as the selection.
 */
export function useSidePanel({ hasRail, selected, featureName, tab, landing = false }) {
  const ctx = { hasRail, selected, landing };
  const [state, dispatch] = useReducer(
    (s, a) => panelReducer(s, a, a.ctx),
    null,
    () => initialPanel(ctx),
  );
  const [seen, setSeen] = useState({ selected, hasRail, featureName, tab, landing });
  if (seen.selected !== selected || seen.hasRail !== hasRail || seen.featureName !== featureName || seen.tab !== tab || seen.landing !== landing) {
    setSeen({ selected, hasRail, featureName, tab, landing });
    if (seen.hasRail !== hasRail || seen.featureName !== featureName || seen.tab !== tab || seen.landing !== landing) dispatch({ type: 'context', ctx });
    else if (selected) dispatch({ type: 'select', ctx });
    else dispatch({ type: 'clear', ctx });
  }

  // Every "Ask AI" entry point fires niy-ai-open (lib/aiDrop.js). It selects the AI tab and hands
  // the chat its seed: the row, attachments, a prompt or dropped files.
  const [seed, setSeed] = useState(null);
  const listTrigger = useRef(null);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  useEffect(() => {
    function onOpen(e) {
      const detail = e.detail && typeof e.detail === 'object' ? e.detail : {};
      const row = ctxRef.current.selected;
      const intentional = detail.row || detail.drop || detail.prompt || detail.attachFeed || detail.droppedFiles?.length;
      listTrigger.current = detail.billCard?.row ? document.activeElement : null;
      dispatch({ type: 'ai-open', billCard: detail.billCard, ctx: ctxRef.current });
      if (detail.questionCard || detail.billCard) {
        setSeed(detail);
      } else if (Object.keys(detail).length) {
        setSeed({ ...detail, row: detail.row || row || undefined, attachFeed: detail.attachFeed || Boolean(detail.row || row) });
      } else if (intentional && row) {
        setSeed({ row, attachFeed: true });
      }
    }
    window.addEventListener('niy-ai-open', onOpen);
    return () => window.removeEventListener('niy-ai-open', onOpen);
  }, []);

  const aiActive = state.open && state.active === 'ai';
  useLayoutEffect(() => {
    if (aiActive || !listTrigger.current) return;
    if (!state.open && listTrigger.current.isConnected) listTrigger.current.focus({ preventScroll: true });
    listTrigger.current = null;
  }, [aiActive, state.open]);

  // F114: the panel rests collapsed on module pages, so a record picked up anywhere opens AI at once
  // (the first dragenter, on the source itself) rather than waiting for the slim bar to be found.
  const aiActiveRef = useRef(aiActive);
  aiActiveRef.current = aiActive;
  useEffect(() => {
    const act = (a) => dispatch({ ...a, ctx: ctxRef.current });
    const onDrag = (e) => dragOpensAi({ ...ctxRef.current, aiActive: aiActiveRef.current, act })(e);
    document.addEventListener('dragenter', onDrag, true);
    return () => document.removeEventListener('dragenter', onDrag, true);
  }, []);

  // The expand mode (spec point 3): the reader's Expand, on any tab, or a citation open in AI.
  const [userExpanded, setUserExpanded] = useState(false);
  const [citation, setCitation] = useState({ open: false, closeAll: null });
  const citationExpanded = aiActive && citation.open;
  const expanded = state.open && !(hasRail && state.collapsed) && (userExpanded || citationExpanded);
  const { open: citationOpen, closeAll: closeCitation } = citation;

  useEffect(() => {
    if (state.open) return;
    setUserExpanded(false);
    if (citationOpen) closeCitation?.();
  }, [state.open, citationOpen, closeCitation]);

  const railOpen = railDismissible({ hasRail, open: state.open, active: state.active, expanded });
  const keyState = useRef({});
  keyState.current = { aiActive, userExpanded, citationExpanded, railOpen };
  useEffect(() => {
    if (!aiActive && !userExpanded && !railOpen) return undefined;
    // Whether a popup owns this Escape is read first (window, capture), before any popup's own
    // listener closes it.
    let ownerOpen = false;
    function onKeyFirst(e) {
      if (e.key === 'Escape') ownerOpen = escapeOwnerOpen(document, document.querySelector('aside.side-panel'));
    }
    function onKey(e) {
      if (e.key !== 'Escape') return;
      // Hidden under the credits page (F184), the panel leaves Escape to what is on screen.
      if (panelHidden(document)) { ownerOpen = false; return; }
      const modalOpen = ownerOpen || e.defaultPrevented;
      ownerOpen = false;
      const step = escapeAction({ ...keyState.current, modalOpen });
      if (step === 'restore') setUserExpanded(false);
      else if (step === 'close-ai') dispatch({ type: 'close-ai', ctx: ctxRef.current });
      else if (step === 'collapse') dispatch({ type: 'collapse', ctx: ctxRef.current });
    }
    window.addEventListener('keydown', onKeyFirst, true);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKeyFirst, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [aiActive, userExpanded, railOpen]);

  // The docked width (spec point 2): the reader's choice in px, or null for the default. The shell
  // hands it to the grid as --panel-chosen; CSS clamps it to 400 px and 60% on every resize.
  const [width, setWidthState] = useState(() => readStoredPanelWidth(storage(), 0));
  const setWidth = useCallback((px) => {
    setWidthState(px);
    writeStored(storage(), PANEL_WIDTH_STORAGE_KEY, px);
  }, []);

  const act = useCallback((action) => dispatch({ ...action, ctx: ctxRef.current }), []);
  const consumeSeed = useCallback(expected => setSeed(current => !expected || current === expected ? null : current), []);
  return {
    state, act, seed, consumeSeed, aiOpen: aiActive, collapsed: hasRail && state.collapsed, width, setWidth,
    expanded, userExpanded, setUserExpanded, citation, setCitation, citationExpanded,
  };
}

/**
 * F135 (owner 2026-10-13): on a rail desk, the open Desk or Record view collapses to the slim bar on
 * a click outside it or on Escape, as the side-panel plan said. Not while expanded (the first click
 * outside restores the width) and not on AI, which keeps its own rules. The selection is kept, so a
 * row click after the collapse reopens Record and the desks that auto-select a row stay collapsed.
 */
export function railDismissible({ hasRail, open, active, expanded }) {
  return Boolean(hasRail && open && active && active !== 'ai' && !expanded);
}

/** A completed click outside the panel and any open native dialog collapses it. */
export function attachRailDismiss(doc, { aside, act }) {
  return attachOutsideClose(doc, {
    zones: () => [aside(), ...(doc.querySelectorAll?.('dialog[open]') ?? [])],
    onOutside: () => act({ type: 'collapse' }),
  });
}

/**
 * What Escape does. A citation's Esc is the viewer's own (WorkSurface). Otherwise Esc first restores
 * an expanded panel, then on AI closes it as the dock's Esc did, and on Desk or Record collapses it,
 * unless a dialog is open (its Esc is its own).
 */
/** True while the side panel sits inside a hidden workspace (the credits page is open over it). */
export function panelHidden(doc) {
  return Boolean(doc.querySelector('aside.side-panel')?.closest('[hidden]'));
}

export function escapeAction({ userExpanded, citationExpanded, aiActive, railOpen, modalOpen }) {
  if (userExpanded && !citationExpanded) return 'restore';
  // F193: a popup open outside the panel (the credits popover a refusal opened while the reader typed,
  // the account menu, a filter) takes this Escape; AI stays open. Popups inside the panel stop it.
  if (aiActive) return modalOpen ? null : 'close-ai';
  if (railOpen && !modalOpen) return 'collapse';
  return null;
}

/**
 * Popups that own Escape: native and modal dialogs, role="dialog" and role="menu" popovers (filters,
 * columns, account, Live TV, the desk menu, the tour), the monitors' live feeds and the open desk
 * rail (F195). One open outside
 * the panel takes Escape, so the panel does not collapse in the same keystroke.
 */
const ESCAPE_OWNERS = 'dialog[open], [aria-modal="true"], [role="dialog"], [role="menu"], .alw-live, .desk-rail.open';
export function escapeOwnerOpen(doc, aside) {
  return [...(doc?.querySelectorAll?.(ESCAPE_OWNERS) ?? [])].some((el) => !aside?.contains?.(el));
}

/** F114: a page drag opens AI on a module page (rail, not a landing) unless AI is already open. */
export function dragOpensAi({ hasRail, landing, aiActive, act }) {
  return (e) => {
    if (hasRail && !landing && !aiActive && isAiDrag(e.dataTransfer)) act({ type: 'ai-open' });
  };
}

/**
 * F113: a record or file dragged over the panel opens AI (from Desk, Record or collapsed), so it
 * can be dropped without opening AI first. A drop the chat took (it prevents the default) is left
 * to it; one elsewhere on the panel is handed over. Other drags are left alone.
 */
export function panelDragProps({ onAi, act, handOff = handOffAiDrop }) {
  const over = (e) => {
    if (!isAiDrag(e.dataTransfer)) return;
    e.preventDefault();
    if (!onAi) act({ type: 'ai-open' });
  };
  return {
    onDragEnter: over,
    onDragOver: over,
    onDrop(e) {
      if (e.defaultPrevented || !isAiDrag(e.dataTransfer)) return;
      e.preventDefault();
      handOff(e);
    },
  };
}

/** The shell's phone layout (mobileNav.css, src/ai/usePhoneLayout.js); false with no window. */
const isPhone = (doc) => Boolean((doc?.defaultView || (typeof window !== 'undefined' ? window : null))?.matchMedia?.(PHONE_QUERY)?.matches);

/**
 * Where a press does not count as outside the open chat (F479, F511): the panel; on phones the bottom nav and the
 * app header, which hold the chat's own controls; and, on phones only, the open desk drawer with its scrim, which
 * the header's menu button opens over the chat, so dismissing the drawer leaves the chat open. On a desktop the
 * rail is always on the page and a click on a desk still dismisses the chat. Layers the chat portals to body
 * ([data-panel-portal]) are kept by isOutsideTarget itself.
 */
export function chatKeepZones(doc, aside) {
  const phoneOnly = isPhone(doc) ? ['.desk-rail.open', '.desk-rail-scrim'] : [];
  return [aside, ...['.mobile-bottom-nav', '.nter-mobile-header', ...phoneOnly].map((s) => doc?.querySelector?.(s))].filter(Boolean);
}

/** F511 (SHELL-7): a tap on the dim behind the phone's source sheet closes the source, as the sheet's own Back does. */
export function closeSourceSheet(viewer) {
  viewer?.querySelector?.('.ai-work-back')?.click();
}

/**
 * F521 (NAV-2): on a phone the open Desk or Record view is a full-screen sheet above the page, its header and its
 * bottom nav (mobileNav.css). Stacked under the desk, as at tablet widths, a record picked in an 88-row table opened
 * about 5,700 px down the page, out of sight. AI keeps its own phone layout; the collapsed bar stays under the desk.
 * F525 (1): not while a page covers the workspace (`covered`: Live TV or the credits page hide it). The sheet would be
 * hidden with the workspace but still hold the page inert with scrolling off.
 */
export function sheetShown({ phone, hasRail, open, collapsed, active, covered = false }) {
  return Boolean(phone && hasRail && open && !collapsed && active && active !== 'ai' && !covered);
}

/**
 * F521: while the phone sheet is open, focus is on its Close, everything outside it (each sibling of the sheet and of
 * its ancestors up to the body) is inert, and the page under it does not scroll. Returns the release, which undoes
 * only what it set; with `refocus` it returns focus to what had it when the sheet opened (the tapped row).
 */
export function holdSheet(sheet) {
  const doc = sheet?.ownerDocument;
  if (!doc) return () => {};
  const opener = doc.activeElement;
  const changed = [];
  for (let node = sheet; node && node !== doc.body && node.parentElement; node = node.parentElement) {
    for (const sib of node.parentElement.children) {
      if (sib === node || sib.inert) continue;
      sib.inert = true;
      changed.push(sib);
    }
  }
  const root = doc.documentElement?.style;
  const overflow = root?.overflow;
  if (root) root.overflow = 'hidden';
  (sheet.querySelector?.('.side-panel-collapse') || sheet).focus?.({ preventScroll: true });
  return ({ refocus } = {}) => {
    for (const sib of changed) sib.inert = false;
    if (root) root.overflow = overflow;
    if (refocus && opener?.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true });
  };
}

export default function SidePanel({ panel, hasRail, billActions, researchBackLabel, feed, selected, onSelect, lang, loading, vizFilter, tab, featureName, phoneBarSlot, covered = false, onSheetChange }) {
  const { state, act, seed, consumeSeed, width, setWidth, expanded, userExpanded, setUserExpanded, setCitation, citation, citationExpanded } = panel;
  const [viewerSlot, setViewerSlot] = useState(null);
  const [actionsSlot, setActionsSlot] = useState(null);
  const onCitation = useCallback((open, closeAll) => setCitation({ open, closeAll }), [setCitation]);
  // A click outside the expanded panel: with a citation open it closes the citation and the chat
  // (revision 5); otherwise it only restores the panel.
  const onOutside = useCallback(() => {
    if (citationExpanded) citation.closeAll?.();
    else setUserExpanded(false);
  }, [citationExpanded, citation, setUserExpanded]);
  const hi = lang === 'hi';
  const asideRef = useRef(null);
  const phone = usePhoneLayout();
  const sheet = sheetShown({ phone, hasRail, open: state.open, collapsed: state.collapsed, active: state.active, covered });
  // F525 (2): the shell marks the workspace while the sheet is open (it gives up its stacking context then), instead of
  // a .workspace:has() rule that Chrome before 105 and Safari before 15.4 ignore. Before paint, so Close is never under
  // the bars for a frame.
  useLayoutEffect(() => {
    onSheetChange?.(sheet);
  }, [sheet, onSheetChange]);
  useLayoutEffect(() => () => onSheetChange?.(false), [onSheetChange]);
  // F521: Android Back closes the phone sheet (F512); X, Escape and Back all collapse it, keeping the selection.
  useBackClose(sheet, () => act({ type: 'collapse' }));
  const toAi = useRef(false);
  toAi.current = state.open && state.active === 'ai';
  useEffect(() => {
    if (!sheet) return undefined;
    const release = holdSheet(asideRef.current);
    // Focus goes back to the row unless the sheet gave way to the chat.
    return () => release({ refocus: !toAi.current });
  }, [sheet]);
  useEffect(() => {
    if (!state.open || state.active !== 'ai') return undefined;
    return attachOutsideClose(document, {
      // F479: on phones the chat's controls (model, new chat, More) sit in the app header, outside the
      // panel; a tap there is not a tap outside the chat.
      zones: () => chatKeepZones(document, asideRef.current),
      onOutside: () => act({ type: 'dismiss-ai' }),
    });
  }, [state.open, state.active, act]);
  const railOpen = railDismissible({ hasRail, open: state.open, active: state.active, expanded });
  useEffect(() => {
    if (!railOpen) return undefined;
    return attachRailDismiss(document, { aside: () => asideRef.current, act });
  }, [railOpen, act]);
  const drag = useRef(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  useEffect(() => {
    const workspace = asideRef.current?.parentElement;
    const update = () => setWorkspaceWidth(Math.round(workspace?.getBoundingClientRect().width || 0));
    update();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    if (workspace) observer?.observe(workspace);
    window.addEventListener('resize', update);
    return () => { observer?.disconnect(); window.removeEventListener('resize', update); };
  }, []);
  const bounds = panelBounds(workspaceWidth);
  const currentWidth = resolvePanelWidth(width ?? null, workspaceWidth);
  const tabs = availableTabs({ hasRail, selected });
  const tabRefs = useRef({});
  const closeAi = useCallback(() => act({ type: 'close-ai' }), [act]);

  function onTabKey(e) {
    const i = tabs.indexOf(state.active);
    const next =
      e.key === 'ArrowRight' ? tabs[(i + 1) % tabs.length]
        : e.key === 'ArrowLeft' ? tabs[(i - 1 + tabs.length) % tabs.length]
          : e.key === 'Home' ? tabs[0]
            : e.key === 'End' ? tabs[tabs.length - 1]
              : null;
    if (!next) return;
    e.preventDefault();
    act({ type: 'tab', tab: next });
    tabRefs.current[next]?.focus();
  }

  const shown = (t) => state.open && state.active === t;
  const collapsed = hasRail && state.collapsed;

  // The left edge resizes the panel on every tab (spec point 2). A drag writes the grid's variable
  // directly, so the desk is not re-rendered on every move; the width is kept when it ends.
  const workspace = () => asideRef.current?.parentElement ?? null;
  const measure = (el) => Math.round(el?.getBoundingClientRect().width || 0);
  const edge = {
    onPointerDown(e) {
      if (e.button) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      drag.current = { start: measure(asideRef.current), x: e.clientX, ws: measure(workspace()), px: null };
    },
    onPointerMove(e) {
      const d = drag.current;
      if (!d) return;
      d.px = dragPanelWidth(d.start, d.x, e.clientX, d.ws);
      workspace()?.style.setProperty('--panel-chosen', `${d.px}px`);
      e.currentTarget.setAttribute('aria-valuenow', String(d.px));
      e.currentTarget.setAttribute('aria-valuetext', `${d.px} px`);
    },
    onPointerUp() {
      const d = drag.current;
      drag.current = null;
      if (d?.px != null) setWidth(d.px);
    },
    onKeyDown(e) {
      const next = stepPanelWidth(measure(asideRef.current), e.key, { shift: e.shiftKey, workspaceWidth: measure(workspace()) });
      if (next === null) return;
      e.preventDefault();
      setWidth(next);
    },
    onDoubleClick() {
      setWidth(null);
    },
  };
  edge.onPointerCancel = edge.onPointerUp;

  return (
    <aside
      ref={asideRef}
      className={`side-panel${state.active === 'ai' ? ' is-ai' : ''}${collapsed ? ' is-collapsed' : ''}${sheet ? ' is-sheet' : ''}`}
      role={sheet ? 'dialog' : undefined}
      aria-modal={sheet ? 'true' : undefined}
      aria-label={hi ? 'साइड पैनल' : 'Side panel'}
      hidden={!state.open && !collapsed}
      {...panelDragProps({ onAi: state.open && state.active === 'ai', act })}
    >
      {state.open && !collapsed && !expanded ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={hi ? 'पैनल का आकार बदलें' : 'Resize the panel'}
          aria-valuemin={bounds.min}
          aria-valuemax={bounds.max}
          aria-valuenow={currentWidth}
          aria-valuetext={width ? `${width} px` : hi ? 'डिफ़ॉल्ट चौड़ाई' : 'Default width'}
          tabIndex={0}
          className="side-panel-edge"
          title={hi ? 'खींचें; डबल-क्लिक से रीसेट' : 'Drag to resize; double-click to reset'}
          {...edge}
        />
      ) : null}
      <PanelOverlay open={expanded} split={citationExpanded} viewerRef={setViewerSlot} onOutside={state.active === 'ai' ? undefined : onOutside}>
      {collapsed ? (
        <div className="side-panel-handle" role="toolbar" aria-orientation="vertical" aria-label={hi ? 'पैनल खोलें' : 'Open the panel'}>
          {tabs.map((t) => (
            <button key={t} type="button" onClick={() => act({ type: 'reopen', tab: t })} title={label(t, hi)}>
              {label(t, hi)}
            </button>
          ))}
        </div>
      ) : (
        <div className="side-panel-bar">
          <div className="side-panel-tabs" role="tablist" aria-label={hi ? 'पैनल' : 'Panel'} onKeyDown={onTabKey}>
            {tabs.map((t) => (
              <button
                key={t}
                ref={(el) => { tabRefs.current[t] = el; }}
                type="button"
                role="tab"
                id={tabId(t)}
                aria-selected={state.active === t}
                aria-controls={panelId(t)}
                tabIndex={state.active === t ? 0 : -1}
                className={state.active === t ? 'on' : ''}
                onClick={() => act({ type: 'tab', tab: t })}
                aria-label={label(t, hi)}
              >
                <span className="tab-long">{label(t, hi)}</span>
                <span className="tab-short" aria-hidden="true">{shortLabel(t, hi)}</span>
              </button>
            ))}
          </div>
          {/* The active tab's own actions (amendment 2): AI portals its toolbar here. */}
          <div className="side-panel-tab-actions" ref={setActionsSlot} hidden={state.active !== 'ai'} />
          <div className="side-panel-actions">
            {/* F525 (3): the phone sheet already fills the screen, so it has nothing to expand into. */}
            {sheet ? null : (
              <button
                type="button"
                className={`side-panel-expand${expanded ? ' on' : ''}`}
                onClick={() => setUserExpanded(!userExpanded)}
                disabled={citationExpanded}
                aria-pressed={expanded}
                aria-label={expanded ? (hi ? 'पैनल सामान्य करें' : 'Restore the panel') : hi ? 'पैनल बड़ा करें' : 'Expand the panel'}
                title={expanded ? (hi ? 'सामान्य करें' : 'Restore') : hi ? 'बड़ा करें' : 'Expand'}
              >
                <span aria-hidden="true">{expanded ? '⇲' : '⇱'}</span>
              </button>
            )}
            {researchBackLabel ? (
              <button type="button" className="side-panel-collapse is-bill-back" onClick={() => act({ type: 'dismiss-ai' })}
                aria-label={researchBackLabel} title={researchBackLabel}>
                <span aria-hidden="true">←</span>
              </button>
            ) : hasRail ? (
              sheet ? (
                <button type="button" className="side-panel-collapse" onClick={() => act({ type: 'collapse' })} aria-label={hi ? 'बंद करें' : 'Close'} title={hi ? 'बंद करें' : 'Close'}>
                  <span aria-hidden="true">×</span>
                </button>
              ) : (
                <button type="button" className="side-panel-collapse" onClick={() => act({ type: 'collapse' })} aria-label={hi ? 'पैनल छोटा करें' : 'Collapse the panel'} title={hi ? 'छोटा करें' : 'Collapse'}>
                  <span aria-hidden="true">⇥</span>
                </button>
              )
            ) : (
              <button type="button" className="side-panel-collapse" onClick={closeAi} aria-label={hi ? 'बंद करें' : 'Close'} title={hi ? 'बंद करें' : 'Close'}>
                <span aria-hidden="true">×</span>
              </button>
            )}
          </div>
        </div>
      )}
      <div className="side-panel-body" hidden={collapsed}>
        {['desk', 'record'].filter((t) => state.mounted.includes(t)).map((t) => (
          <div
            key={`${t}:${feed?.feature || 'empty'}`}
            role="tabpanel"
            id={panelId(t)}
            aria-labelledby={tabId(t)}
            className={railClasses(feed)}
            hidden={!shown(t) || !tabs.includes(t)}
          >
            <RailContent view={t} billActions={billActions} feed={feed} selected={selected} onSelect={onSelect} loading={loading} vizFilter={vizFilter} />
          </div>
        ))}
        {state.mounted.includes('ai') ? (
          <div role="tabpanel" id={panelId('ai')} aria-labelledby={tabId('ai')} className="ai-dock ai-dock-v2" hidden={!shown('ai')}>
            <LazyView><AiPanel
              embedded
              feed={feed}
              selected={selected}
              tab={tab}
              featureName={featureName}
              lang={lang}
              seed={seed}
              billResearch={Boolean(state.billReturn)}
              open={shown('ai')}
              onSeedConsumed={consumeSeed}
              onClose={closeAi}
              onCitation={onCitation}
              viewerSlot={viewerSlot}
              actionsSlot={actionsSlot}
              phoneBarSlot={phoneBarSlot}
            /></LazyView>
          </div>
        ) : null}
      </div>
      </PanelOverlay>
      {/* F511: the phone source sheet's dim (CSS shows it up to 768 px); outside the overlay, whose chat is inert. */}
      {citationExpanded ? <div className="cov-dim" aria-hidden="true" onClick={() => closeSourceSheet(viewerSlot)} /> : null}
    </aside>
  );
}
