// F545 (developer, 2026-12-03): the signed-in Home on phones read as a stack of leftovers: two news sections with the
// same error, a black square at the end of the quote strip and the watchlist as full-width outlined buttons. On phones
// Home is now a landing page: a greeting and what Home is for, the desks as cards, the watchlist as chips that say what
// each item is, one news section with story cards, saved stories when the feed is down, and one line with Retry when
// nothing is saved. These tests check the markup; homePhoneLayout.css.test.js checks the phone stylesheet.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const cache = vi.hoisted(() => ({ boot: null }));
vi.mock('../lib/homeCache.js', () => ({
  loadHomeCache: () => cache.boot,
  homeCacheHasRows: (c) => Boolean(c?.markets?.rows?.length || c?.latest?.rows?.length || c?.pulse?.rows?.length),
  isHomeCacheFresh: () => true,
  kickHomeRefreshIfDue: () => {},
  saveHomeCache: () => {},
}));
vi.mock('../lib/supabaseClient.js', () => ({ supabase: null }));
import HomeDesk, { HomeLaunch, PhoneNews, homeGreeting } from './HomeDesk.jsx';
import { TABS } from './tabs.js';

const nodes = (tree) => { if (!tree || typeof tree !== 'object') return []; if (Array.isArray(tree)) return tree.flatMap(nodes); return [tree, ...nodes(tree.props?.children)]; };
const textOf = (node) => (typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('') : node?.props ? textOf(node.props.children) : '');
const cls = (n) => String(n?.props?.className || '');
const WATCH = [
  { tab: 'global', feature: 'Open Fronts', label: 'Open Fronts' },
  { tab: 'national', feature: 'Bill Passage Probability Index', label: 'Bill Passage' },
  { tab: 'economics', feature: 'NSE/BSE Delayed Market Feed', label: 'Markets' },
];
const NOW = Date.now();
const story = (i, extra = {}) => ({ title: `Story ${i}`, link: `https://nter.news/s/${i}`, src: 'nter.news', pub: new Date(NOW - i * 3600_000 - 60_000).toISOString(), ago: '', img: i % 2 ? `https://nter.news/i/${i}.jpg` : '', category: 'National', ...extra });

describe('the phone Home top: greeting, purpose and the desks (outcome 1)', () => {
  it('greets by the time of day', () => {
    expect(homeGreeting(8)).toBe('Good morning');
    expect(homeGreeting(14)).toBe('Good afternoon');
    expect(homeGreeting(20)).toBe('Good evening');
    expect(homeGreeting(2)).toBe('Good evening');
  });
  it('says what Home is for and opens every desk from a card with an icon', () => {
    const onOpen = vi.fn();
    const html = renderToStaticMarkup(<HomeLaunch onOpen={onOpen} watchlist={WATCH} hour={9} />);
    expect(html).toMatch(/<h1[^>]*class="nh-launch-title"[^>]*>Good morning<\/h1>/);
    expect(html).toMatch(/class="nh-launch-lede"[^>]*>[^<]*desk/i);
    const desks = TABS.filter((t) => t.id !== 'home');
    const cards = nodes(HomeLaunch({ onOpen, watchlist: WATCH, hour: 9 })).filter((n) => n.type === 'button' && /nh-desk-card/.test(cls(n)));
    expect(cards.map((c) => c.props['data-desk'])).toEqual(desks.map((d) => d.id));
    for (const card of cards) {
      card.props.onClick();
      expect(onOpen).toHaveBeenLastCalledWith({ tab: card.props['data-desk'], feature: '' });
    }
    // every card carries an icon (an svg) and the desk's name
    expect(html.match(/class="nh-desk-card"[\s\S]*?<\/button>/g).every((b) => /<svg/.test(b))).toBe(true);
    for (const d of desks) expect(html).toContain(`<b>${d.label}</b>`);
  });
  it('is part of the Home page, ahead of the quote strip', () => {
    cache.boot = null;
    const html = renderToStaticMarkup(<HomeDesk onOpen={() => {}} onFeed={() => {}} onSelect={() => {}} onLoading={() => {}} />);
    expect(html.indexOf('class="nh-launch"')).toBeGreaterThan(-1);
    expect(html.indexOf('class="nh-launch"')).toBeLessThan(html.indexOf('class="nh-strip"'));
  });
});

describe('the quote strip pause control (outcome 2)', () => {
  it('draws pause and play as icons, not the ❚❚ and ▶ text glyphs that iOS shows as a black square', () => {
    cache.boot = null;
    const html = renderToStaticMarkup(<HomeDesk onOpen={() => {}} onFeed={() => {}} onSelect={() => {}} onLoading={() => {}} />);
    const button = html.match(/<button[^>]*class="nh-strip-pause"[\s\S]*?<\/button>/)[0];
    expect(button).toMatch(/<svg/);
    expect(button).not.toMatch(/❚|▶/);
    expect(button).toMatch(/aria-label="Pause the moving quotes"/);
  });
});

describe('one news section on phones (outcome 3)', () => {
  const props = (over = {}) => ({ state: 'live', stories: [story(1), story(2)], total: 2, expanded: false, checking: false, meta: { checked_at: new Date().toISOString() }, onRetry: vi.fn(), onMore: vi.fn(), ...over });

  it('shows story cards with image, title, source and time, each a link to the story', () => {
    const html = renderToStaticMarkup(<PhoneNews {...props({ stories: [story(1, { ago: '1h ago' }), story(2, { ago: '2h ago' })] })} />);
    const cards = html.match(/<a[^>]*class="nh-pn-card[^"]*"[\s\S]*?<\/a>/g);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatch(/href="https:\/\/nter.news\/s\/1"/);
    expect(cards[0]).toMatch(/target="_blank"/);
    expect(cards[0]).toMatch(/<img[^>]*class="nh-pn-img"[^>]*src="https:\/\/nter.news\/i\/1.jpg"/);
    expect(cards[0]).toMatch(/class="nh-pn-title">Story 1</);
    expect(cards[0]).toMatch(/class="nh-pn-meta">nter.news · 1h ago</);
    // a story without an image keeps the image area as a placeholder
    expect(cards[1]).toMatch(/<div class="nh-pn-img" aria-hidden="true">/);
    expect(html).not.toMatch(/Earlier stories|Retry/);
  });

  it('labels saved stories as earlier stories when the feed is down, with Retry', () => {
    const p = props({ state: 'saved' });
    const html = renderToStaticMarkup(<PhoneNews {...p} />);
    expect(html).toMatch(/Earlier stories/);
    expect(html.match(/class="nh-pn-card/g)).toHaveLength(2);
    const retry = nodes(PhoneNews(p)).find((n) => n.type === 'button' && /nh-pn-retry/.test(cls(n)));
    retry.props.onClick();
    expect(p.onRetry).toHaveBeenCalledTimes(1);
  });

  it('with nothing saved: one compact line and Retry, no error paragraphs', () => {
    const p = props({ state: 'down', stories: [], total: 0, meta: { note: 'nter.news stories are temporarily unavailable.' } });
    const tree = nodes(PhoneNews(p));
    const html = renderToStaticMarkup(<PhoneNews {...p} />);
    expect(html.match(/class="nh-pn-notice[^"]*"/g)).toHaveLength(1);
    expect(html).not.toMatch(/<p[^>]*nh-news-empty/);
    expect(html).not.toMatch(/class="nh-pn-card/);
    const retry = tree.find((n) => n.type === 'button' && /nh-pn-retry/.test(cls(n)));
    expect(textOf(retry)).toBe('Retry');
    retry.props.onClick();
    expect(p.onRetry).toHaveBeenCalled();
  });

  it('says it is checking while a retry runs', () => {
    const html = renderToStaticMarkup(<PhoneNews {...props({ state: 'down', stories: [], total: 0, checking: true })} />);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Checking…<\/button>/);
  });

  it('keeps every story reachable: a button shows the rest', () => {
    const p = props({ stories: [story(1), story(2)], total: 9 });
    const more = nodes(PhoneNews(p)).find((n) => n.type === 'button' && /nh-pn-more/.test(cls(n)));
    expect(textOf(more)).toBe('Show all 9 stories');
    more.props.onClick();
    expect(p.onMore).toHaveBeenCalled();
    const fewer = nodes(PhoneNews(props({ total: 9, expanded: true }))).find((n) => n.type === 'button' && /nh-pn-more/.test(cls(n)));
    expect(textOf(fewer)).toBe('Show fewer stories');
    expect(nodes(PhoneNews(props({ total: 2 }))).find((n) => /nh-pn-more/.test(cls(n)))).toBeUndefined();
  });

  it('Home renders one phone news section with every saved story, newest first', () => {
    cache.boot = { latest: { delivery: 'publisher', checked_at: new Date().toISOString(), rows: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => story(i)) } };
    const html = renderToStaticMarkup(<HomeDesk onOpen={() => {}} onFeed={() => {}} onSelect={() => {}} onLoading={() => {}} />);
    expect(html.match(/<section[^>]*class="nh-phone-news"/g)).toHaveLength(1);
    const section = html.match(/<section[^>]*class="nh-phone-news"[\s\S]*?<\/section>/)[0];
    expect(section.match(/class="nh-pn-card/g)).toHaveLength(6);
    expect(section).toMatch(/Show all 8 stories/);
    expect(section.indexOf('Story 1<')).toBeLessThan(section.indexOf('Story 2<'));
  });
});

describe('the watchlist as chips that say what each item is (outcome 4)', () => {
  it('names the desk of each item and opens it', () => {
    const onOpen = vi.fn();
    const chips = nodes(HomeLaunch({ onOpen, watchlist: WATCH, hour: 9 })).filter((n) => n.type === 'button' && /nh-watch-chip/.test(cls(n)));
    expect(chips).toHaveLength(3);
    expect(textOf(chips[0])).toMatch(/Open Fronts/);
    expect(textOf(chips[0])).toMatch(/Global desk/);
    expect(textOf(chips[1])).toMatch(/National desk/);
    expect(textOf(chips[2])).toMatch(/Economics desk/);
    chips[1].props.onClick();
    expect(onOpen).toHaveBeenCalledWith({ tab: 'national', feature: 'Bill Passage Probability Index' });
  });
  it('says so when nothing is saved', () => {
    expect(renderToStaticMarkup(<HomeLaunch onOpen={() => {}} watchlist={[]} hour={9} />)).toMatch(/No saved desks yet/);
  });
});
