// F500 fix round A: on phones the Follow star is drawn at the top right of the now-playing row, before the chips that
// wrap under the title, so it comes first in the keyboard order too. From 601px the row is exactly as it was: Follow
// after Return to Live Feed (a recording). renderNowPlaying is a plain function, so it is called directly.
import { describe, expect, it } from 'vitest';
import { renderNowPlaying } from './NowPlaying.jsx';

const channel = { id: 'dd-news', name: 'DD News', short: 'DD', color: '#123', deskId: 'national' };
const props = (over = {}) => ({
  preChannel: false, linkId: null, activeChannel: channel, titleRef: { current: null }, programTitle: 'DD News',
  playbackMode: 'archive', selectedArchiveItem: { title: 'A recording' }, followed: false, toggleFollow() {},
  handleReturnToLive() {}, handleOpenDesk() {}, setIsPlaying() {}, applyMute() {}, toggleFullscreen() {}, reloadFeed() {},
  isPlaying: true, isMuted: true, playerKind: 'iframe', nothingPlaying: false, hlsMode: false, ...over,
});
const kids = (el) => [el?.props?.children].flat(Infinity).filter((k) => k && typeof k === 'object');
const controls = (out) => kids(out).find((k) => /ltv-player-controls/.test(k.props?.className || ''));
// The controls in document order (fragments flattened), named by their title.
const order = (row) => {
  const out = [];
  const walk = (n) => {
    for (const k of [n].flat(Infinity)) {
      if (!k || typeof k !== 'object') continue;
      if (k.type === 'button' || k.type === 'a') out.push(k.props.title || 'link');
      else walk(k.props?.children);
    }
  };
  walk(row.props.children);
  return out;
};

describe('Follow in the keyboard order', () => {
  it('comes first on phones, where the star is drawn top right before the chips', () => {
    const names = order(controls(renderNowPlaying(props({ phone: true }))));
    expect(names[0]).toBe('Add to My list');
    expect(names).toContain('Return to Live Broadcast stream');
  });
  it('stays after Return to Live Feed from 601px, as before', () => {
    const names = order(controls(renderNowPlaying(props({ phone: false }))));
    expect(names.indexOf('Return to Live Broadcast stream')).toBe(0);
    expect(names.indexOf('Add to My list')).toBe(1);
    expect(names.filter((n) => n === 'Add to My list')).toHaveLength(1);
  });
  it('is one button on phones too (not drawn twice)', () => {
    expect(order(controls(renderNowPlaying(props({ phone: true })))).filter((n) => n === 'Add to My list')).toHaveLength(1);
  });
});
