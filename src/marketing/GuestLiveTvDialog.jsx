import { useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useBackClose } from '../shell/backStack.js';
import { RovingTabs } from '../shell/factcheck/FactCheckTabs.jsx';
import { channelMark } from '../shell/liveTv/ChannelMark.jsx';
import { trapTab } from '../shell/liveTv/focusTrap.js';
import { rememberGuestLiveTvHandoff } from './guestLiveTv.js';
import LoginPage from './LoginPage.jsx';
import SignupPage from './SignupPage.jsx';

export default function GuestLiveTvDialog({ channel, ended, phone, onAuthed, onForgotPassword, onDismiss }) {
  const [tab, setTab] = useState('signup');
  const rememberChannel = () => rememberGuestLiveTvHandoff(channel?.id);
  const dialog = useRef(null);
  useLayoutEffect(() => {
    const box = dialog.current;
    box.showModal();
    return () => box.close();
  }, []);

  function dismiss(review = false) {
    dialog.current.close();
    onDismiss();
    // Stop and the channel sheet's tiles disappear before the prompt opens.
    if (review || document.activeElement === document.body) {
      const target = ended ? '.fc-panel [role="tab"][aria-selected="true"]' : phone ? '.ltv-sheet-open' : '.ltv-seg-open';
      document.querySelector(target)?.focus();
    }
  }
  useBackClose(phone, dismiss);

  return (
    <dialog ref={dialog} className="ltv-guest-dialog" aria-labelledby="guest-account-title" aria-describedby="guest-account-channel"
      onCancel={event => { event.preventDefault(); dismiss(); }}
      onKeyDown={event => {
        if (event.key === 'Escape') event.stopPropagation();
        trapTab(event, dialog.current);
      }}>
      <div className="ltv-guest-dialog-head">
        {channel?.name && channelMark(channel, 'ltv-chip-tag', 'ltv-chip-logo', { ariaHidden: true })}
        <div>
          <h2 id="guest-account-title" aria-live="polite">{ended ? 'Your preview has ended' : 'Switch channels'}</h2>
          <p id="guest-account-channel">Sign up or sign in to watch {channel?.name || 'Live TV'}.</p>
        </div>
        <button type="button" aria-label="Close" onClick={() => dismiss()}><X size={20} aria-hidden="true" /></button>
      </div>
      <RovingTabs idBase="guest-account" label="Account access" active={tab} onChange={setTab}
        tabs={[{ id: 'signup', label: 'Sign up' }, { id: 'login', label: 'Sign in' }]} />
      <div id="guest-account-panel-signup" role="tabpanel" aria-labelledby="guest-account-tab-signup" hidden={tab !== 'signup'}>
        {tab === 'signup' && (
          <SignupPage embedded onSuccess={onAuthed} onAuthStart={rememberChannel}
            onLogin={() => { setTab('login'); document.getElementById('guest-account-tab-login')?.focus(); }} />
        )}
      </div>
      <div id="guest-account-panel-login" role="tabpanel" aria-labelledby="guest-account-tab-login" hidden={tab !== 'login'}>
        {tab === 'login' && (
          <LoginPage embedded onSuccess={onAuthed} onAuthStart={rememberChannel}
            onForgotPassword={() => { rememberChannel(); onForgotPassword(); }} />
        )}
      </div>
      <button type="button" className="ltv-guest-review" onClick={() => dismiss(ended)}>{ended ? 'Review results' : 'Back to preview'}</button>
    </dialog>
  );
}
