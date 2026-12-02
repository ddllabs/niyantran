/**
 * The desk rail on module pages (F195, docs/specs/2026-10-15-desk-left-rail.md). Collapsed it is a
 * column of desk icons; the toggle at the start of the category row (DeskRailToggle, in DeskNav) slides
 * it open over the page with the names. At 900 px and below it is a drawer. It closes on Escape (which
 * hands focus back to whatever opened it), a press outside or on the scrim, focus leaving it, the
 * toggle, or picking a desk. The shell also closes it on any change of page.
 */
import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { Icon, TAB_ICON } from './Icons.jsx';
import { phoneNow, useBackClose } from './backStack.js';
import './deskRail.css';

/** Three lines that become a cross when the rail is open (F195 follow-up, owner 2026-10-15). */
export function DeskRailToggle({ open, onToggle, lang = 'en' }) {
  const hi = lang === 'hi';
  const label = open ? (hi ? 'डेस्क छिपाएँ' : 'Hide desks') : (hi ? 'डेस्क दिखाएँ' : 'Show desks');
  return (
    <button type="button" className="desk-rail-toggle" aria-expanded={open} aria-controls="desk-rail" aria-label={label} title={label} onClick={() => onToggle()}>
      <svg className="desk-rail-glyph" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <line className="desk-rail-glyph-top" x1="5" x2="19" y1="7" y2="7" />
        <line className="desk-rail-glyph-middle" x1="5" x2="19" y1="12" y2="12" />
        <line className="desk-rail-glyph-bottom" x1="5" x2="19" y1="17" y2="17" />
      </svg>
    </button>
  );
}

export function RailList({ tab, lang, tabs, lockedIds, onPick }) {
  const locked = lockedIds instanceof Set ? lockedIds : new Set(lockedIds || []);
  return (
    <ul id="desk-rail-list">
      {tabs.map((desk) => {
        const name = lang === 'hi' ? desk.labelHi : desk.label;
        const isLocked = locked.has(desk.id);
        return (
          <li key={desk.id}>
            <button type="button" aria-current={desk.id === tab ? 'page' : undefined} className={isLocked ? 'desk-locked' : undefined}
              title={isLocked ? `${desk.label} · Upgrade` : desk.label} onClick={() => onPick(desk.id)}>
              <span className="desk-rail-icon"><Icon name={TAB_ICON[desk.id] || 'globe'} size={18} /></span>
              <span className="desk-rail-name">{name}</span>
              {isLocked ? <small>Upgrade</small> : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * F479: phones have no top-bar LIVE TV button, so the drawer carries it after the desks (CSS-hidden above 768 px).
 * DSN-13: its dot sits in the same 44 px tile as a desk's icon, so its name lines up with the desks' names.
 */
export function RailLiveTv({ lang, open = false, onPick, onWarm }) {
  return (
    <button type="button" className="desk-rail-livetv" aria-current={open ? 'page' : undefined} onClick={() => onPick()} onPointerDown={onWarm} onFocus={onWarm}>
      <span className="desk-rail-icon" aria-hidden="true"><span className="live-dot" /></span>
      <span className="desk-rail-name">{lang === 'hi' ? 'लाइव टीवी' : 'Live TV'}</span>
    </button>
  );
}

/**
 * DSN-13: the phone drawer lies over the header's menu button, so it has its own Close at the top, a 44 px row on the
 * desks' grid (CSS-hidden above 768 px, where the rail is a column with its own toggle).
 */
export function RailClose({ lang, onClose }) {
  const label = lang === 'hi' ? 'मेनू बंद करें' : 'Close menu';
  return (
    <button type="button" className="desk-rail-close" aria-label={label} onClick={() => onClose()}>
      <span className="desk-rail-icon" aria-hidden="true"><X size={20} /></span>
      <span className="desk-rail-name" aria-hidden="true">{lang === 'hi' ? 'बंद करें' : 'Close'}</span>
    </button>
  );
}

/** What controls the rail: the toggle, and anything that says it controls it (the phone menu button and Desks, F511). */
export const RAIL_CONTROLS = '.desk-rail-toggle, [aria-controls="desk-rail"]';
const RAIL_OWNERS = `${RAIL_CONTROLS}, .desk-rail-scrim`;

export default function DeskRail({ tab, lang, tabs, lockedIds, onDesk, open = false, onOpenChange, onLiveTv, onWarmLiveTv, liveTvOpen = false }) {
  const nav = useRef(null);
  const opener = useRef(null);
  const hi = lang === 'hi';
  // F512: on phones the drawer holds a history entry, so Android Back closes it (focus goes back to the menu button).
  useBackClose(open && phoneNow(), () => { onOpenChange(false); opener.current?.focus?.({ preventScroll: true }); });

  useEffect(() => {
    if (!open) return undefined;
    const doc = nav.current?.ownerDocument;
    if (!doc) return undefined;
    // Whatever opened it (the toggle, as a rule) gets focus back on Escape.
    opener.current = doc.activeElement;
    (nav.current.querySelector('[aria-current="page"]') || nav.current.querySelector('li button'))?.focus({ preventScroll: true });
    const close = (refocus) => {
      onOpenChange(false);
      if (refocus) opener.current?.focus?.({ preventScroll: true });
    };
    // A dialog opened over the rail (search, an upgrade) owns its Escape and its focus.
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || doc.querySelector('dialog[open], [aria-modal="true"]')) return;
      close(true);
    };
    // The scrim closes from its own click, so a tap on it does not reach the page under it. A control of the
    // rail (the toggle, and on phones the menu button and Desks, F511) closes it from its own click too: closed
    // here first, its click would open it again.
    const onDown = (e) => {
      if (nav.current?.contains(e.target) || e.target?.closest?.(RAIL_OWNERS)) return;
      close(false);
    };
    // Focus moving to a control of the rail is that control's own business (its click closes the rail), not a leave.
    const onFocusOut = (e) => { const to = e.relatedTarget; if (to && !nav.current?.contains(to) && !to.closest?.(RAIL_CONTROLS)) close(false); };
    const root = nav.current;
    doc.addEventListener('keydown', onKey);
    doc.addEventListener('mousedown', onDown);
    root.addEventListener('focusout', onFocusOut);
    return () => {
      doc.removeEventListener('keydown', onKey);
      doc.removeEventListener('mousedown', onDown);
      root.removeEventListener('focusout', onFocusOut);
    };
  }, [open, onOpenChange]);

  return (
    <>
      <nav ref={nav} className={`desk-rail${open ? ' open' : ''}`} id="desk-rail" aria-label={hi ? 'डेस्क' : 'Desks'}>
        {open ? <RailClose lang={lang} onClose={() => { onOpenChange(false); opener.current?.focus?.({ preventScroll: true }); }} /> : null}
        <RailList tab={tab} lang={lang} tabs={tabs} lockedIds={lockedIds} onPick={(id) => { onOpenChange(false); onDesk(id); }} />
        {onLiveTv ? <RailLiveTv lang={lang} open={liveTvOpen} onWarm={onWarmLiveTv} onPick={() => { onOpenChange(false); onLiveTv(); }} /> : null}
      </nav>
      {open ? <div className="desk-rail-scrim" aria-hidden="true" onClick={() => onOpenChange(false)} /> : null}
    </>
  );
}
