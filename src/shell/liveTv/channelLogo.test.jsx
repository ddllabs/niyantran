// 2026-12-03 (phone Live TV feedback, items 4 and 5): a channel's own YouTube avatar in its tile and in the
// now-playing tile, as a round image over the old coloured tag (which shows while it loads and stays when it fails or
// there is none); and the Open Desk button names the desk by its label, not its id.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { channelLogo } from './channelView.js';
import { channelMark } from './ChannelMark.jsx';
import { ChannelCard } from './ChannelCard.jsx';
import { ChannelBar } from './ChannelBar.jsx';
import { renderNowPlaying } from './NowPlaying.jsx';

const LOGO = 'https://yt3.ggpht.com/abc=s88-c-k-c0x00ffffff-no-rj';
const dd = { id: 'dd-news', name: 'DD News', short: 'DD', color: '#0f766e', category: 'NEWS', status: 'live', lang: 'Hindi', lists: ['top-hi'], deskId: 'national', logoUrl: LOGO };
const plain = { id: 'sansad-tv', name: 'Sansad TV 1', short: 'STV1', color: '#1b365d', category: 'NEWS', status: 'live', lang: 'Hindi', lists: ['top-hi'] };
const LISTS = [{ id: 'top-hi', name: 'Top · Hindi news', short: 'Hindi', kind: 'top' }];

describe('channelLogo', () => {
  it('takes only an https avatar on YouTube\'s image hosts', () => {
    expect(channelLogo(dd)).toBe(LOGO);
    expect(channelLogo({ logoUrl: 'https://yt3.googleusercontent.com/x=s88' })).toBe('https://yt3.googleusercontent.com/x=s88');
    for (const bad of ['http://yt3.ggpht.com/x', 'https://evil.example/x.png', 'javascript:alert(1)', 'https://yt3.ggpht.com.evil.example/x', '', null, 42]) {
      expect(channelLogo({ logoUrl: bad }), String(bad)).toBe('');
    }
    expect(channelLogo(plain)).toBe('');
    expect(channelLogo(null)).toBe('');
  });
});

describe('the channel mark', () => {
  it('draws a round, lazy, no-referrer image with an empty alt over the tag, which keeps the short name', () => {
    const html = renderToStaticMarkup(channelMark(dd, 'ltv-chip-tag', 'ltv-chip-logo'));
    expect(html).toMatch(/class="ltv-chip-tag has-logo"[^>]*style="background:#0f766e"/);
    expect(html).toContain('>DD<');
    expect(html).toMatch(/<img[^>]*class="ltv-chip-logo"/);
    expect(html).toMatch(/<img[^>]*src="https:\/\/yt3\.ggpht\.com\/abc=s88-c-k-c0x00ffffff-no-rj"/);
    expect(html).toMatch(/<img[^>]*alt=""/);
    expect(html).toMatch(/<img[^>]*loading="lazy"/);
    expect(html).toMatch(/<img[^>]*referrerPolicy="no-referrer"/i);
  });
  it('is the old tag, with no image, for a channel without a logo', () => {
    const html = renderToStaticMarkup(channelMark(plain, 'ltv-chip-tag', 'ltv-chip-logo'));
    expect(html).toMatch(/^<span class="ltv-chip-tag" style="background:#1b365d"[^>]*>STV1<\/span>$/);
  });
  it('falls back to the tag when the image fails: the image goes and the tag is square again', () => {
    const mark = channelMark(dd, 'ltv-chip-tag', 'ltv-chip-logo');
    const img = [mark.props.children].flat().find((c) => c?.type === 'img');
    const removed = [];
    const parent = { classList: { remove: (c) => removed.push(c) } };
    const el = { style: {}, parentElement: parent };
    img.props.onError({ currentTarget: el });
    expect(el.style.display).toBe('none');
    expect(removed).toEqual(['has-logo']);
  });
  it('is keyed by its logo, so a new channel in the same place starts from a fresh element', () => {
    expect(channelMark(dd, 'a', 'b').key).toBe(LOGO);
    expect(channelMark(plain, 'a', 'b').key).toBe('tag');
  });
});

describe('where the mark is drawn', () => {
  it('in the channel card tiles', () => {
    const html = renderToStaticMarkup(<ChannelCard channels={[dd, plain]} visible={[dd, plain]} categories={['ALL']} selectedCategory="ALL" onSelectCategory={() => {}} activeChannelId="dd-news" playbackMode="live" loading={false} onSelectChannel={() => {}} />);
    expect(html.match(/<img[^>]*class="ltv-chip-logo"/g)).toHaveLength(1);
    expect(html).toContain('>STV1<');
  });
  it('in the channel bar\'s strip', () => {
    const html = renderToStaticMarkup(<ChannelBar channels={[dd, plain]} lists={LISTS} activeChannelId="dd-news" playbackMode="live" loading={false} onSelectChannel={() => {}} />);
    expect(html.match(/<img[^>]*class="ltv-chip-logo"/g)).toHaveLength(1);
  });
  const np = (channel, over = {}) => renderToStaticMarkup(renderNowPlaying({
    preChannel: false, linkId: '', activeChannel: channel, titleRef: { current: null }, programTitle: channel.name, playbackMode: 'live', channelCard: null,
    handleOpenDesk() {}, setIsPlaying() {}, applyMute() {}, toggleFullscreen() {}, reloadFeed() {}, toggleFollow() {}, playerKind: 'iframe', ...over,
  }));
  it('in the now-playing tile, and not for a pasted link', () => {
    expect(np(dd)).toMatch(/class="ltv-np-tile has-logo"[^>]*aria-hidden="true"/);
    expect(np(dd)).toMatch(/<img[^>]*class="ltv-np-logo"/);
    expect(np(plain)).not.toMatch(/<img/);
    expect(np(dd, { linkId: 'abcdefghijk' })).not.toMatch(/<img/);
  });
  it('Open Desk names the desk by its label', () => {
    expect(np(dd)).toContain('Open Desk: National');
    expect(np(dd)).not.toContain('Open Desk: national');
    expect(np({ ...dd, deskId: 'global' })).toContain('Open Desk: Global');
  });
});
