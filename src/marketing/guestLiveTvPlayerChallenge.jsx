import { useEffect, useRef } from 'react';

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let pendingScript;

function loadTurnstile() {
  if (globalThis.turnstile?.render) return Promise.resolve(globalThis.turnstile);
  if (!pendingScript) {
    pendingScript = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      const fail = () => {
        clearTimeout(timeout);
        script.remove();
        reject(new Error('Verification could not load'));
      };
      const timeout = setTimeout(fail, 10000);
      script.src = SCRIPT_URL;
      script.async = true;
      script.onload = () => {
        if (!globalThis.turnstile?.render) { fail(); return; }
        clearTimeout(timeout);
        resolve(globalThis.turnstile);
      };
      script.onerror = fail;
      document.head.append(script);
    }).catch(error => {
      pendingScript = null;
      throw error;
    });
  }
  return pendingScript;
}

export default function GuestLiveTvPlayerChallenge({ siteKey, onToken, onFailure }) {
  const container = useRef(null);
  useEffect(() => {
    let mounted = true;
    let widget;
    let api;
    const clear = () => { if (mounted) onToken(''); };
    const fail = () => { if (mounted) onFailure(); };
    loadTurnstile().then(turnstile => {
      if (!mounted) return;
      api = turnstile;
      widget = api.render(container.current, {
        sitekey: siteKey,
        action: 'f556_preview',
        size: 'flexible',
        'response-field': false,
        callback: token => { if (mounted) onToken(token); },
        'expired-callback': clear,
        'error-callback': fail,
        'timeout-callback': fail,
        'unsupported-callback': fail,
        'refresh-expired': 'auto',
      });
      if (widget == null) fail();
    }).catch(fail);
    return () => {
      mounted = false;
      if (widget != null) api.remove(widget);
    };
  }, [siteKey, onToken, onFailure]);

  return <div className="mkt-live-tv-challenge" ref={container} />;
}
