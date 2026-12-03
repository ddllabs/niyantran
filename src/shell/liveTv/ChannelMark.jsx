// 2026-12-03: a channel's mark in its tile and in the now-playing row. The coloured tag with the short name, as
// before; with a logo (channelLogo) the channel's own YouTube avatar lies over it as a round image, and the tag is
// round too while it does. The tag shows while the image loads; if the image fails it is removed and the tag is
// square again. A plain function (no state, so it renders the same in the page's hook harness); the element is keyed
// by its logo, so a different channel in the same place starts from a fresh element, not one a failure changed.
import { channelLogo } from './channelView.js';

function dropLogo(e) {
  const img = e.currentTarget;
  img.style.display = 'none';
  img.parentElement?.classList?.remove('has-logo');
}

/** `ch` the channel; `tagClass` the tag's class (ltv-chip-tag, ltv-np-tile); `logoClass` the image's. */
export function channelMark(ch, tagClass, logoClass, { text, color, ariaHidden = false } = {}) {
  const logo = channelLogo(ch);
  const label = text ?? (ch ? ch.short || ch.name.slice(0, 3) : '');
  return (
    <span key={logo || 'tag'} className={logo ? `${tagClass} has-logo` : tagClass} style={{ background: color || ch?.color || '#3b82f6' }} aria-hidden={ariaHidden ? 'true' : undefined}>
      {label}
      {logo ? <img className={logoClass} src={logo} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={dropLogo} /> : null}
    </span>
  );
}
