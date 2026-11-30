import { useEffect } from 'react';

/**
 * F479: the Account sheet on phones. The desktop profile popover lives in the top bar, which phones hide, so
 * Account (bottom nav) opens this instead: who is signed in, the plan, and the popover's actions. Each action
 * closes the sheet first, as the popover's do. CSS shows it under 768 px only (mobileNav.css).
 */
export default function MobileAccountSheet({
  user,
  planLabel,
  lang = 'en',
  onClose,
  onCredits,
  onFiles,
  onChangePlan,
  onChangePersona,
  onLogout,
}) {
  const hi = lang === 'hi';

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
      <div className="mob-account-sheet" role="dialog" aria-modal="true" aria-label={hi ? 'खाता' : 'Account'}>
        <div className="mob-account-id">
          <strong>{user?.name || (hi ? 'विश्लेषक' : 'Analyst')}</strong>
          <span>{user?.email || '—'}</span>
          {planLabel ? <span>{hi ? 'प्लान' : 'Plan'}: {planLabel}</span> : null}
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
