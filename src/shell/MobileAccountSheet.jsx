import { useEffect, useRef } from 'react';
import { useBackClose } from './backStack.js';

/** What stays live while the sheet is open: the sheet, its scrim, and the bottom nav drawn above the scrim (F511). */
export const SHEET_KEEP = '.mob-account-sheet, .mob-account-scrim, .mobile-bottom-nav';
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * F511 (SHELL-4): the sheet is a modal dialog, so while it is open focus is inside it. Its first control takes focus,
 * Tab and Shift+Tab cycle within it, and the page behind it (the sheet's siblings, except the bottom nav, which sits
 * above the scrim and still toggles the sheet) is inert. Returns the cleanup: the page is live again and focus goes
 * back to `returnTo()` (the Account button), or to whatever had it when the sheet opened.
 */
export function holdSheetFocus(sheet, { returnTo } = {}) {
  const doc = sheet?.ownerDocument;
  if (!doc) return () => {};
  const opener = doc.activeElement;
  const background = [...(sheet.parentElement?.children || [])]
    .filter((el) => el !== sheet && !el.matches?.(SHEET_KEEP) && !el.inert);
  background.forEach((el) => { el.inert = true; });
  const focusables = () => [...sheet.querySelectorAll(FOCUSABLE)];
  (focusables()[0] || sheet).focus?.({ preventScroll: true });
  const onKey = (e) => {
    if (e.key !== 'Tab') return;
    const list = focusables();
    if (!list.length) return;
    const first = list[0];
    const last = list[list.length - 1];
    const at = doc.activeElement;
    const inside = sheet.contains(at);
    if (e.shiftKey && (at === first || !inside)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (at === last || !inside)) { e.preventDefault(); first.focus(); }
  };
  doc.addEventListener('keydown', onKey);
  return () => {
    doc.removeEventListener('keydown', onKey);
    background.forEach((el) => { el.inert = false; });
    const to = returnTo?.() || opener;
    if (to?.isConnected && typeof to.focus === 'function') to.focus({ preventScroll: true });
  };
}

/**
 * F479: the Account sheet on phones. The desktop profile popover lives in the top bar, which phones hide, so
 * Account (bottom nav) opens this instead: who is signed in, the plan, and the popover's actions. Each action
 * closes the sheet first, as the popover's do. CSS shows it under 768 px only (mobileNav.css).
 *
 * F511 (SHELL-1): the top bar's other tools are here too, with the desktop controls' state: Search (the catalogue
 * search), Refresh, Language and Theme. Search and Refresh close the sheet first; Language and Theme switch in
 * place, so the sheet shows the change.
 */
export default function MobileAccountSheet({
  user,
  planLabel,
  lang = 'en',
  theme = 'light',
  refreshLabel = 'Refresh feed',
  returnFocusRef,
  onClose,
  onSearch,
  onRefresh,
  onToggleLang,
  onToggleTheme,
  onCredits,
  onFiles,
  onChangePlan,
  onChangePersona,
  onLogout,
}) {
  const hi = lang === 'hi';
  const dark = theme === 'dark';
  const sheetRef = useRef(null);

  useEffect(() => holdSheetFocus(sheetRef.current, { returnTo: () => returnFocusRef?.current }), [returnFocusRef]);

  // F512: the sheet is rendered on phones only (TerminalShell), so it always holds a history entry: Android Back closes it.
  useBackClose(true, () => onClose?.());

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const run = (handler) => () => { onClose?.(); handler?.(); };
  const actions = [
    ['credits', hi ? 'क्रेडिट' : 'Credits', onCredits],
    ['files', hi ? 'फ़ाइलें' : 'Files', onFiles],
    ['plan', hi ? 'प्लान बदलें' : 'Change plan', onChangePlan],
    ['persona', hi ? 'भूमिका बदलें' : 'Change persona', onChangePersona],
  ];

  return (
    <>
      <div className="mob-account-scrim" onClick={() => onClose?.()} />
      <div ref={sheetRef} className="mob-account-sheet" role="dialog" aria-modal="true" aria-label={hi ? 'खाता' : 'Account'} tabIndex={-1}>
        <div className="mob-account-id">
          <strong>{user?.name || (hi ? 'विश्लेषक' : 'Analyst')}</strong>
          <span>{user?.email || '—'}</span>
          {planLabel ? <span>{hi ? 'प्लान' : 'Plan'}: {planLabel}</span> : null}
        </div>
        <div className="mob-account-tools" role="group" aria-label={hi ? 'टूल' : 'Tools'}>
          <button type="button" className="mob-account-action" data-action="search" onClick={run(onSearch)}
            aria-label={hi ? 'डेस्क, मॉड्यूल और रिकॉर्ड खोजें' : 'Search desks, modules and records'}>
            {hi ? 'खोजें' : 'Search'}
          </button>
          <button type="button" className="mob-account-action" data-action="refresh" onClick={run(onRefresh)} aria-label={refreshLabel}>
            {hi ? 'रीफ़्रेश' : 'Refresh'}
          </button>
          <button type="button" className="mob-account-action" data-action="lang" onClick={() => onToggleLang?.()}>
            {hi ? 'English में बदलें' : 'Switch to हिन्दी'}
          </button>
          <button type="button" className="mob-account-action" data-action="theme" aria-pressed={dark} onClick={() => onToggleTheme?.()}>
            {hi ? 'डार्क थीम' : 'Dark theme'}
          </button>
        </div>
        {actions.map(([id, label, handler]) => (
          <button key={id} type="button" className="mob-account-action" data-action={id} onClick={run(handler)}>{label}</button>
        ))}
        <button type="button" className="mob-account-action mob-account-logout" data-action="logout" onClick={run(onLogout)}>
          {hi ? 'लॉग आउट' : 'Log out'}
        </button>
      </div>
    </>
  );
}
