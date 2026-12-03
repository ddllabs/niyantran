// 2026-12-03, phone Live TV round 2: the markup of items 1 (compact chips), 5 (the stream error card) and 6 (now
// playing). The page draws the same tile at every width; the phone-only parts are hidden from 769px by CSS
// (phoneRound2.layout.test.js). Where the markup depends on the width (`phone`), desktop is what it was.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { channelShortName } from './channelView.js';
import { ChannelBar } from './ChannelBar.jsx';
import { renderNowPlaying } from './NowPlaying.jsx';
import { renderHlsDownCard, renderStreamOfflineCard } from './PlayerCards.jsx';

const text = (h) => h.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const LISTS = [{ id: 'top-hi', name: 'Top · Hindi news', short: 'Hindi', kind: 'top' }];
const ch = (id, name, over = {}) => ({ id, name, short: over.short || name.slice(0, 3).toUpperCase(), color: '#123456', category: 'NEWS', status: 'recent', lang: 'Hindi', lists: ['top-hi'], deskId: 'national', ...over });

describe('1: a short name for every channel, never cut mid-word', () => {
  it('keeps a name of twelve characters or fewer', () => {
    expect(channelShortName(ch('a', 'DD News'))).toBe('DD News');
    expect(channelShortName(ch('b', 'News18 India'))).toBe('News18 India');
  });
  it('drops what follows a separator and a bracketed note', () => {
    expect(channelShortName(ch('c', 'Sansad TV 1 · Lok Sabha', { short: 'STV1' }))).toBe('Sansad TV 1');
    expect(channelShortName(ch('d', 'BJP (official)', { short: 'BJP' }))).toBe('BJP');
    expect(channelShortName(ch('e', 'CPI(M)', { short: 'CPM' }))).toBe('CPI(M)');
  });
  it('takes the first two words when they are short and do not end on a little word', () => {
    expect(channelShortName(ch('f', 'Times Now Navbharat', { short: 'TNN' }))).toBe('Times Now');
    expect(channelShortName(ch('g', 'Ravish Kumar Official', { short: 'RKO' }))).toBe('Ravish Kumar');
    expect(channelShortName(ch('h', 'Ministry of External Affairs', { short: 'MEA' }))).toBe('MEA');
  });
  it('else the channel\'s own short code', () => {
    expect(channelShortName(ch('i', 'Observer Research Foundation', { short: 'ORF' }))).toBe('ORF');
    expect(channelShortName(ch('j', 'Khan GS Research Centre', { short: 'KGS' }))).toBe('Khan GS');
    expect(channelShortName({ name: 'Supercalifragilistic Network' })).toBe('Supercalifragilistic');
    expect(channelShortName(null)).toBe('');
  });
});

describe('1: the strip tile carries its short name and status', () => {
  const html = renderToStaticMarkup(
    <ChannelBar channels={[ch('dd-news', 'DD News', { status: 'live' }), ch('sansad', 'Sansad TV 1 · Lok Sabha', { short: 'STV1' })]} lists={LISTS} activeChannelId="dd-news" playbackMode="live" onSelectChannel={() => {}} />,
  );
  it('a short name the screen reader skips (the full name and status stay in the tile)', () => {
    expect(html).toMatch(/<span class="ltv-chip-short" aria-hidden="true">DD News<\/span>/);
    expect(html).toMatch(/<span class="ltv-chip-short" aria-hidden="true">Sansad TV 1<\/span>/);
    expect(html).toContain('<span class="ltv-chip-name">Sansad TV 1 · Lok Sabha</span>');
  });
  it('the status as data for the live ring; the full name in the tooltip', () => {
    expect(html).toMatch(/<button[^>]*class="ltv-channel-chip active"[^>]*data-status="live"/);
    expect(html).toMatch(/title="Sansad TV 1 · Lok Sabha \(Hindi\)"[^>]*data-status="recent"/);
  });
  it('the short name comes after the name, so the desktop tile reads as before', () => {
    expect(html.indexOf('ltv-chip-text')).toBeLessThan(html.indexOf('ltv-chip-short'));
  });
});

const npBase = {
  preChannel: false, linkId: '', activeChannel: ch('dd-news', 'DD News'), titleRef: { current: null }, programTitle: 'DD News', playbackMode: 'live',
  streamError: false, hlsNoSrc: false, hlsHintOffline: false, hlsPlayedKey: null, frameKey: 'k', channelCard: null, ytOnly: false, liveSwitchedId: '',
  keepCurated: false, labelFresh: false, activeVideo: null, selectedArchiveItem: null, infoNow: null, hlsMode: false, refusedLiveId: '', liveEmbedUrl: 'x',
  followNote: '', stoppedPlaying: false, playerError: null, handleReturnToLive() {}, handleBackToChannels() {}, externalWatchUrl: 'https://www.youtube.com',
  followed: false, toggleFollow() {}, handleOpenDesk() {}, nothingPlaying: false, setIsPlaying() {}, isPlaying: true, applyMute() {}, isMuted: true,
  toggleFullscreen() {}, reloadFeed() {}, reloadArmed: false, playerKind: 'iframe',
};
const np = (over = {}) => renderToStaticMarkup(renderNowPlaying({ ...npBase, ...over }));

describe('6: now playing on a phone', () => {
  it('one meta line: the state, the language and the kind in words (no raw ids or capitals)', () => {
    const html = np({ phone: true });
    expect(html).toMatch(/<p class="ltv-np-meta"><span class="ltv-np-dot ltv-np-dot--recent" aria-hidden="true"><\/span>Curated feed · Hindi · News<\/p>/);
    expect(np({ phone: true, liveSwitchedId: 'abcdefghijk', labelFresh: true })).toContain('Live · Hindi · News</p>');
    expect(np({ phone: true, hlsMode: true, streamError: true, activeChannel: ch('sansad', 'Sansad TV 1', { category: 'POLITICS' }) })).toContain('Offline · Hindi · Politics</p>');
  });
  it('Open desk is a compact text button that names the desk in words', () => {
    const html = np({ phone: true });
    expect(html).toMatch(/<button type="button" class="ltv-action-btn ltv-np-desk"[^>]*>Open National desk<\/button>/);
    expect(html).not.toMatch(/class="ltv-action-btn primary"/);
  });
  it('desktop is what it was: no meta line, the primary Open Desk: National', () => {
    const html = np();
    expect(html).not.toContain('ltv-np-meta');
    expect(html).toMatch(/<button type="button" class="ltv-action-btn primary"[^>]*>Open Desk: (<!-- -->)?National<\/button>/);
  });
});

describe('5: the stream error card on a phone', () => {
  const hls = { activeChannel: ch('sansad', 'Sansad TV 1', { channelUrl: '' }), streamError: true, hlsHintOffline: false, reloadHls() {} };
  it('one plain sentence and one Try again; no heading, no second link', () => {
    const html = renderToStaticMarkup(renderHlsDownCard({ ...hls, phone: true }));
    expect(html).toMatch(/^<div class="ltv-offline-card ltv-errcard" role="alert"><p class="ltv-errcard-text">[^<]+<\/p><button type="button" class="ltv-action-btn primary ltv-errcard-btn">Try again<\/button><\/div>$/);
    expect(text(html)).toBe("Sansad TV 1's stream isn't answering. Try again");
    expect(text(renderToStaticMarkup(renderHlsDownCard({ ...hls, hlsHintOffline: true, phone: true })))).toBe("Sansad TV 1 isn't streaming right now. Try again");
  });
  it('Try again does what it did (reloadHls)', () => {
    let n = 0;
    const card = renderHlsDownCard({ ...hls, reloadHls: () => { n += 1; }, phone: true });
    [card.props.children].flat().find((c) => c?.type === 'button').props.onClick();
    expect(n).toBe(1);
  });
  it('the embed that failed: the same card, its Try again reloads the player as Retry Broadcast Feed did', () => {
    const calls = [];
    const args = { playbackMode: 'live', selectedArchiveItem: null, activeChannel: ch('dd-news', 'DD News'), externalWatchUrl: 'https://www.youtube.com', setStreamError: (v) => calls.push(['err', v]), setReloadKey: (f) => calls.push(['key', f(1)]) };
    const card = renderStreamOfflineCard({ ...args, phone: true });
    expect(text(renderToStaticMarkup(card))).toBe("DD News can't be played here right now. Try again");
    [card.props.children].flat().find((c) => c?.type === 'button').props.onClick();
    expect(calls).toEqual([['err', false], ['key', 2]]);
    expect(text(renderToStaticMarkup(renderStreamOfflineCard(args)))).toContain('Retry Broadcast Feed');
  });
  it('desktop keeps its card', () => {
    const t = text(renderToStaticMarkup(renderHlsDownCard(hls)));
    expect(t).toContain("The stream isn't answering");
    expect(t).toContain('Watch on YouTube');
  });
  it('no second, separate Reload Feed under the video while the card has its own Try again', () => {
    const phoneCard = np({ phone: true, playerKind: 'card', cardRetry: true, hlsMode: true, streamError: true });
    expect(text(phoneCard)).not.toContain('Reload Feed');
    expect(text(np({ playerKind: 'card', cardRetry: true, hlsMode: true, streamError: true }))).toContain('Reload Feed'); // desktop
    expect(text(np({ phone: true, playerKind: 'card', channelCard: 'refused' }))).toContain('Reload Feed'); // a card with no retry of its own
  });
});
