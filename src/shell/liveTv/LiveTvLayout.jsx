import { useEffect, useState } from 'react';
import { PHONE_QUERY } from '../backStack.js';

// F500 T2: the width at which the page is a phone (liveTv.css uses the same query). Two choices are made in script
// from it: where the paste field lives, and which lower tab opens first. Everything else is CSS.
export function useLiveTvPhone() {
  const read = () => {
    try { return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches === true; } catch { return false; }
  };
  const [phone, setPhone] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    let query = null;
    try { query = window.matchMedia(PHONE_QUERY); } catch { return undefined; }
    const sync = () => setPhone(query.matches === true);
    sync();
    query.addEventListener?.('change', sync);
    return () => query.removeEventListener?.('change', sync);
  }, []);
  return phone;
}

// Keep the desktop grid and the phone's single scrolling column in the same DOM order.
export function renderLiveTvLayout({
  channelBar, hasBar = Boolean(channelBar), abovePlayer, player, panel,
  hasPanel = Boolean(panel), lowerTabs, inert, bodyInert,
}) {
  const split = hasPanel ? ' has-panel' : '';
  return (
    <div className="ltv-main" inert={inert ? true : undefined}>
      <div className={`ltv-grid${split}`}>
        <div className={`ltv-barwrap${hasBar ? ' has-bar' : ''}`}>{channelBar}</div>
        {abovePlayer}
        <div className={`ltv-body${split}`} inert={bodyInert ? true : undefined}>
          <div className={`ltv-split${split}`}>
            <div className="ltv-videocol">{player}</div>
            {hasPanel ? <div className="ltv-panelcol">{panel}</div> : null}
          </div>
          {lowerTabs}
        </div>
      </div>
    </div>
  );
}
