import { useEffect, useRef, useState } from 'react';
import bundledAds from '../data/home-ads.json';
import {
  homeCacheHasRows,
  isHomeCacheFresh,
  kickHomeRefreshIfDue,
  loadHomeCache,
  saveHomeCache,
} from '../lib/homeCache.js';
import { REGISTER_WINDOW } from '../lib/conflictRegister.js';
import { homeMarketsFromStatic, homePulseFromStatic } from '../lib/homeStatic.js';
import { homeLiveApiEnabled, liveApiEnabled } from '../lib/apiMode.js';
import { loadRefreshCfg } from '../lib/refreshStore.js';
import { aiDragProps } from '../lib/aiDrop.js';
import { dedupeNewsRows } from '../lib/newsDedup.js';
import { applyRecordChecklistToFeed } from '../lib/recordChecklist.js';
import { prepareHomeMarketQuotes } from '../lib/homeMarkets.js';
import { fetchNterLatest } from '../lib/nterNewsClient.js';
import { savedHomeNews, newsCheckLabel, newsPublication, NEWS_POLL_MS, afterNewsCheck, homeNewsState, newsAgo } from '../lib/homeNews.js';
import HomeNewsImage from './HomeNewsImage.jsx';
import PublisherBrand from './PublisherBrand.jsx';
import './homeHeadings.css';
import { trackProductEvent } from '../lib/productAnalytics.js';
import { plainNote, technicalTitle } from '../lib/plainSourceNote.js';
import { loadWatchlist, subscribeWatchlist } from '../lib/watchlistStore.js';
import { TABS } from './tabs.js';
import { Icon, TAB_ICON } from '../shell/Icons.jsx';

function NewsSectionHeading({ title, meta }) {
  return <div className="bh nh-section-heading">
    <div className="nh-heading-copy">
      <h2>{title}</h2>
      <div className="nh-heading-source">
        <PublisherBrand />
        <span className="nh-agent" title={meta?.checked_at ? `Last successful check: ${meta.checked_at}` : 'Waiting for published stories'}>{newsCheckLabel(meta)}</span>
      </div>
    </div>
    <a className="nh-link" href="https://nter.news" target="_blank" rel="noreferrer">Open nter.news →</a>
  </div>;
}

/* F545 (developer, 2026-12-03): on phones Home is a landing page like the desk front pages. The parts below are
   rendered on every width and shown only at 768 px and below (index.css, F545 block); the desktop Home is unchanged. */
const DESK_CAPTIONS = {
  global: 'Geopolitics and conflicts',
  national: 'Parliament and policy',
  state: 'States and elections',
  law: 'Courts and regulators',
  economics: 'Markets and the economy',
  carbon: 'Climate and energy',
  sports: 'Sport',
  entertainment: 'Film and media',
};
const PHONE_NEWS_FIRST = 6;

export function homeGreeting(hour) {
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function deskLabel(id) {
  return TABS.find((t) => t.id === id)?.label || '';
}

/** The phone top: a greeting, what Home is for, every desk as a card and the watchlist as chips. */
export function HomeLaunch({ onOpen, watchlist, hour }) {
  const desks = TABS.filter((t) => t.id !== 'home');
  return <section className="nh-launch" aria-labelledby="nh-launch-title">
    <p className="nh-launch-eyebrow">Your terminal</p>
    <h1 className="nh-launch-title" id="nh-launch-title">{homeGreeting(hour)}</h1>
    <p className="nh-launch-lede">Today&rsquo;s markets and news, your watchlist and every desk, in one place.</p>
    <h2 className="nh-launch-h">Desks</h2>
    <div className="nh-launch-desks">
      {desks.map((d) => (
        <button type="button" key={d.id} className="nh-desk-card" data-desk={d.id} onClick={() => onOpen({ tab: d.id, feature: '' })}>
          <span className="nh-desk-icon"><Icon name={TAB_ICON[d.id] || 'globe'} size={20} /></span>
          <span className="nh-desk-copy"><b>{d.label}</b><small>{DESK_CAPTIONS[d.id] || 'Desk'}</small></span>
        </button>
      ))}
    </div>
    <h2 className="nh-launch-h">Your watchlist</h2>
    {watchlist.length ? (
      <ul className="nh-launch-watch">
        {watchlist.map((w) => (
          <li key={`${w.tab}:${w.feature}`}>
            <button type="button" className="nh-watch-chip" onClick={() => onOpen({ tab: w.tab, feature: w.feature })}>
              <span className="nh-watch-icon"><Icon name={TAB_ICON[w.tab] || 'globe'} size={16} /></span>
              <span className="nh-watch-copy"><b>{w.label}</b><small>{deskLabel(w.tab) ? `${deskLabel(w.tab)} desk` : 'Module'}</small></span>
            </button>
          </li>
        ))}
      </ul>
    ) : <p className="nh-launch-empty">No saved desks yet.</p>}
  </section>;
}

/** The one phone news section: story cards, earlier stories saved on this device, or one line with Retry. */
export function PhoneNews({ state, stories, total, expanded, checking, meta, onRetry, onMore }) {
  const retry = <button type="button" className="ui-btn ui-btn--text nh-pn-retry" disabled={checking} onClick={onRetry}>{checking ? 'Checking\u2026' : 'Retry'}</button>;
  return <section className="nh-phone-news" aria-labelledby="nh-pn-title">
    <div className="nh-pn-head">
      <div className="nh-pn-heading">
        <h2 id="nh-pn-title">Latest news</h2>
        <div className="nh-pn-source">
          <PublisherBrand />
          {state === 'live' ? <span className="nh-pn-status">{newsCheckLabel(meta)}</span> : null}
        </div>
      </div>
      <a className="nh-pn-open" href="https://nter.news" target="_blank" rel="noreferrer">Open nter.news</a>
    </div>
    {state === 'loading' && <p className="nh-pn-notice">Loading stories&hellip;</p>}
    {state === 'down' && (
      <div className="nh-pn-notice is-down" role="status">
        <span title={technicalTitle(meta?.note, 'No stories from nter.news right now.')}>No stories from nter.news right now.</span>
        {retry}
      </div>
    )}
    {state === 'saved' && (
      <div className="nh-pn-notice is-saved" role="status">
        <span>Earlier stories, saved on this device.</span>
        {retry}
      </div>
    )}
    {stories.length > 0 && (
      <ul className="nh-pn-list">
        {stories.map((r, i) => (
          <li key={`${r.link}-${i}`}>
            <a
              className={`nh-pn-card${i === 0 ? ' is-lead' : ''}`}
              href={r.link}
              target="_blank"
              rel="noreferrer"
              {...aiDragProps({ kind: 'row', title: r.title, row: { title: r.title, source_url: r.link, src: r.src, img: r.img } })}
            >
              <HomeNewsImage className="nh-pn-img" src={r.img} />
              <span className="nh-pn-copy">
                {r.category ? <span className="nh-pn-cat">{r.category}</span> : null}
                <strong className="nh-pn-title">{r.title}</strong>
                <span className="nh-pn-meta">{[r.src || 'nter.news', r.ago].filter(Boolean).join(' \u00b7 ')}</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    )}
    {(expanded || total > stories.length) && total > PHONE_NEWS_FIRST && (
      <button type="button" className="ui-btn ui-btn--secondary nh-pn-more" onClick={onMore}>
        {expanded ? 'Show fewer stories' : `Show all ${total} stories`}
      </button>
    )}
  </section>;
}

function StripIcon({ paused }) {
  return <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
    {paused
      ? <path d="M8 5.5v13l11-6.5z" fill="currentColor" />
      : <><rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor" /><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor" /></>}
  </svg>;
}

async function getJson(path, signal) {
  const route = String(path).split('?')[0];
  const homeRoute = route.startsWith('/api/home/') || route === '/api/ohlc';
  const tryApi = homeRoute ? homeLiveApiEnabled() : liveApiEnabled();
  if (tryApi) {
    try {
      const res = await fetch(path, { signal });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body) {
        /* fall through to static */
      } else if (Array.isArray(body.rows) && body.rows.length) {
        return body;
      } else if (body.last != null) {
        return body;
      }
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
    }
  }
  if (route === '/api/home/markets') return homeMarketsFromStatic(signal);
  if (route === '/api/home/pulse') return homePulseFromStatic(signal);
  throw new Error(`HTTP ${route} unavailable`);
}

function fmtPx(n) {
  if (n == null || Number.isNaN(Number(n))) return '…';
  const v = Number(n);
  return v.toLocaleString('en-IN', { maximumFractionDigits: v > 999 ? 0 : 2 });
}

function chClass(n) {
  if (n == null) return '';
  return n >= 0 ? 'up' : 'dn';
}

function chText(n, digits = 2) {
  if (n == null || Number.isNaN(Number(n))) return '';
  const v = Number(n);
  return `${v >= 0 ? '▲' : '▼'}${Math.abs(v).toFixed(digits)}%`;
}

function Spark({ values, up }) {
  const c = (values || []).filter((v) => v != null && Number.isFinite(Number(v))).map(Number);
  if (c.length < 2) return null;
  const w = 56;
  const h = 16;
  const min = Math.min(...c);
  const max = Math.max(...c);
  const r = max - min || 1;
  const pts = c
    .map((v, i) => `${((i / (c.length - 1)) * w).toFixed(1)},${(h - 2 - ((v - min) / r) * (h - 4)).toFixed(1)}`)
    .join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} preserveAspectRatio="none" aria-hidden="true" className="nh-spark">
      <polyline points={pts} fill="none" stroke={up ? '#72C36B' : '#C1524B'} strokeWidth="1.4" opacity="0.9" />
    </svg>
  );
}

/** F165: the note shown when no nter.news headlines are on screen, in plain words. */
export function latestNewsNote(note, fallback) {
  return plainNote(note, 'No nter.news headlines yet.') || fallback;
}

export function SnapshotBadge({ ageH, archive, waiting, source }) {
  if (waiting) {
    return (
      <span className="nh-agent" title="nter.news has not sent any stories yet">
        waiting for stories
      </span>
    );
  }
  if (archive) {
    return <span className="nh-agent" title="Stored snapshot — not live ticks">snapshot · not live</span>;
  }
  if (ageH == null || !Number.isFinite(Number(ageH))) {
    return (
      <span className="nh-agent" title={source === 'nter.news' ? 'Live · no time stamp yet' : 'Delayed / snapshot quotes'}>
        {source === 'nter.news' ? 'live' : 'snapshot'}
      </span>
    );
  }
  const label = ageH < 1 ? '<1h' : `${Math.round(ageH)}h`;
  return (
    <span className="nh-agent" title={source === 'nter.news' ? 'Time since the latest nter.news story' : 'Quote age from last successful pull'}>
      {source === 'nter.news' ? `live · ${label} ago` : `snapshot · ${label} ago`}
    </span>
  );
}

export default function HomeDesk({ onOpen, onFeed, onSelect, onLoading, reload }) {
  const cachedHome = loadHomeCache();
  const boot = cachedHome ? { ...cachedHome, latest: savedHomeNews(cachedHome.latest) } : null;
  const [markets, setMarkets] = useState(boot?.markets?.rows || []);
  const [latest, setLatest] = useState(boot?.latest?.rows || []);
  const [pulse, setPulse] = useState(boot?.pulse?.rows || []);
  const [meta, setMeta] = useState({
    markets: boot?.markets || null,
    latest: boot?.latest || null,
    pulse: boot?.pulse || null,
  });
  const [ads, setAds] = useState(() => (Array.isArray(bundledAds) ? bundledAds : []));
  const [ad, setAd] = useState(0);
  const [loading, setLoading] = useState(!homeCacheHasRows(boot));
  const [newsLoading, setNewsLoading] = useState(!boot?.latest);
  const latestRef = useRef(boot?.latest || null);
  const [newsFailed, setNewsFailed] = useState(false);
  const [phoneNewsAll, setPhoneNewsAll] = useState(false);
  const retryNewsRef = useRef(null);
  const [watchlist, setWatchlist] = useState(() => loadWatchlist());
  const prevReload = useRef(reload);

  useEffect(() => subscribeWatchlist(setWatchlist), []);

  const latestShown = dedupeNewsRows(
    (latest || []).map((r) => ({
      title: r.title,
      source_url: r.link,
      date: r.pub || r.ago,
      outlet: r.src,
      link: r.link,
      src: r.src,
      ago: r.ago,
      dek: r.dek,
      pub: r.pub,
      img: r.img,
      category: r.category,
    })),
  ).map((r) => ({
    title: r.title,
    link: r.link || r.source_url,
    src: r.src || r.outlet,
    ago: newsPublication(r.pub || r.published || r.date),
    dek: r.dek,
    pub: r.pub || r.published || r.date,
    img: r.img || '',
    category: r.category || '',
    related_count: r.related_count,
  }));
  // Keep publisher order elsewhere; only the hero prioritizes verified publication time.
  const featured = latestShown.reduce((newest, row) => {
    const time = Date.parse(row.pub);
    const previous = Date.parse(newest?.pub);
    return Number.isFinite(time) && (!Number.isFinite(previous) || time > previous) ? row : newest;
  }, latestShown[0] || null);
  const topics = latestShown.map(row => ({ key: row.link, text: row.title, cat: row.category || 'NTER.NEWS', link: row.link }));
  const remainingNews = latestShown.filter(row => row !== featured);
  const newsLead = remainingNews[0] || null;
  // F165: the latest-news note can describe the ingest route ("POST /api/news/ingest"); a reader sees
  // plain words, and the original stays as the line's title.
  const newsEmptyNote = latestNewsNote(meta.latest?.note, 'nter.news headlines aren\u2019t available right now. No headlines were invented.');
  const railEmptyNote = latestNewsNote(meta.latest?.note, 'Waiting for nter.news stories.');
  const newsRest = remainingNews.slice(1, 13);
  // F545: the phone shows every story in one list, the newest first.
  const phoneStories = (featured ? [featured, ...remainingNews] : []).map((r) => ({ ...r, ago: newsAgo(r.pub) || r.ago }));
  const phoneNewsState = homeNewsState({ rows: phoneStories.length, loading: newsLoading, failed: newsFailed });
  const pulseShown = dedupeNewsRows(
    (pulse || []).map((r) => ({
      title: r.title,
      source_url: r.link,
      date: r.time,
      region: r.region,
      link: r.link,
      time: r.time,
      dek: r.dek,
    })),
  ).map((r) => ({
    ...r,
    link: r.link || r.source_url,
    time: r.time || r.published || r.date,
  }));

  useEffect(() => {
    const ac = new AbortController();
    // Editable without rebuild — public/data/home-ads.json overrides the bundled file.
    fetch('/data/home-ads.json', { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (Array.isArray(body) && body.length) setAds(body);
      })
      .catch(() => {});
    return () => ac.abort();
  }, [reload]);

  useEffect(() => {
    if (!ads.length) return undefined;
    const t = setInterval(() => setAd((i) => (i + 1) % ads.length), 5000);
    return () => clearInterval(t);
  }, [ads.length]);

  // News has its own freshness policy, independent of the six-hour market refresh setting.
  useEffect(() => {
    const ac = new AbortController();
    let busy = false;
    async function refreshNews(fresh = false) {
      if (busy) return;
      busy = true;
      try {
        const result = await fetchNterLatest({ signal: ac.signal, limit: 24, fresh });
        if (ac.signal.aborted) return;
        // F545: a failed check keeps the stories saved on this device; the phone labels them as earlier stories.
        const { body: next, failed } = afterNewsCheck(result, savedHomeNews(latestRef.current));
        setNewsFailed(failed);
        latestRef.current = next;
        setLatest(next.rows || []);
        setMeta(current => ({ ...current, latest: next }));
        saveHomeCache({ latest: next });
      } catch (err) {
        if (err?.name !== 'AbortError') {
          setNewsFailed(true);
          setMeta(current => ({ ...current, latest: { ...current.latest, stale: true, archive: true } }));
        }
      } finally {
        busy = false;
        if (!ac.signal.aborted) setNewsLoading(false);
      }
    }
    refreshNews(Boolean(reload));
    retryNewsRef.current = () => { setNewsLoading(true); refreshNews(true); };
    const refreshVisible = () => { if (!document.hidden) refreshNews(); };
    const timer = setInterval(refreshVisible, NEWS_POLL_MS);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => { ac.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', refreshVisible); };
  }, [reload]);

  useEffect(() => {
    trackProductEvent('home_open', {});
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    const force = prevReload.current !== reload;
    prevReload.current = reload;
    const hours = loadRefreshCfg().intervalHours;
    const cached = loadHomeCache();
    const hasCache = homeCacheHasRows(cached);

    function paintCache(c) {
      if (!c) return;
      setMarkets(c.markets?.rows || []);
      setPulse(c.pulse?.rows || []);
      setMeta(current => ({ ...current, markets: c.markets, pulse: c.pulse }));
      setLoading(false);
      onLoading?.(false);
    }

    async function pullSnapshots(fresh) {
      const q = `maxAgeH=${encodeURIComponent(hours)}${fresh ? '&fresh=1' : ''}`;
      const [m, p] = await Promise.allSettled([
        getJson(`/api/home/markets?${q}`, ac.signal),
        getJson(`/api/home/pulse?${q}`, ac.signal),
      ]);
      if (ac.signal.aborted) return;
      const marketsBody = m.status === 'fulfilled' ? m.value : null;
      const pulseBody = p.status === 'fulfilled' ? p.value : null;
      if (marketsBody?.rows) setMarkets(marketsBody.rows);
      if (pulseBody?.rows) setPulse(pulseBody.rows);
      setMeta(current => ({ ...current, markets: marketsBody, pulse: pulseBody }));
      saveHomeCache({ markets: marketsBody, pulse: pulseBody });
    }

    if (hasCache) {
      paintCache(cached);
    } else {
      setLoading(true);
      onLoading?.(true);
    }

    const cfg = loadRefreshCfg();
    const skipLive = !force && hasCache && (!cfg.auto || isHomeCacheFresh(hours, cached));

    (async () => {
      try {
        if (!skipLive && !force && hasCache) await kickHomeRefreshIfDue();
        if (ac.signal.aborted) return;
        await pullSnapshots(force);
      } catch (err) {
        if (err?.name === 'AbortError') return;
      } finally {
        if (!ac.signal.aborted) {
          setLoading(false);
          onLoading?.(false);
        }
      }
      try {
        if (ac.signal.aborted || force) return;
        const saved = loadHomeCache();
        if ((saved?.markets?.rows?.length || 0) < 9) {
          await new Promise((r) => setTimeout(r, 20000));
          if (ac.signal.aborted) return;
          await pullSnapshots(false);
        }
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    })();

    return () => ac.abort();
  }, [onLoading, reload]);

  useEffect(() => {
    const body = latest.length ? meta.latest : meta.pulse;
    if (!body?.rows?.length) { onFeed(null); onSelect(null); return; }
    const rows = dedupeNewsRows(body.rows.map(row => ({ title: row.title, source_url: row.link, date: row.pub || row.time, status: '' })));
    onFeed(applyRecordChecklistToFeed({ feature: latest.length ? 'Home' : 'Conflict Pulse', rows,
      source: { adapter: latest.length ? 'nter.news' : 'embedded', note: body.note }, fallback: Boolean(body.archive) }));
    onSelect(null);
  }, [latest, meta.latest, meta.pulse, onFeed, onSelect]);

  const [mobileTab, setMobileTab] = useState('news');
  const [stripPaused, setStripPaused] = useState(false);
  const quotes = prepareHomeMarketQuotes(markets.length ? markets : TICKER_PLACEHOLDERS);

  return (
    <div className="nh" data-mob-tab={mobileTab}>
      {topics.length ? (
        <div className="nh-topics" aria-label="Hot topics">
          <div className="nh-topics-label">
            <i className="nh-topics-pulse" aria-hidden="true" />
            <span>Hot topics</span>
          </div>
          <div className="nh-topics-viewport">
            <div className="nh-topics-track">
              {[0, 1].map((copy) =>
                topics.map((it, i) => (
                  <button
                    key={`${copy}-${it.key}-${i}`}
                    type="button"
                    className="nh-topic"
                    aria-hidden={copy === 1 || undefined}
                    tabIndex={copy === 1 ? -1 : undefined}
                    onClick={() => window.open(it.link, '_blank', 'noopener,noreferrer')}
                  >
                    <span className="nh-topic-cat">{it.cat}</span>
                    <span className="nh-topic-text">{it.text}</span>
                  </button>
                )),
              )}
            </div>
          </div>
        </div>
      ) : null}
      <HomeLaunch onOpen={onOpen} watchlist={watchlist} hour={new Date().getHours()} />
      <div className="nh-strip" aria-label="Market quotes">
        <div className={`nh-strip-track${stripPaused ? ' is-paused' : ''}`}>
          {[0, 1].map((copy) =>
            quotes.map((q) => (
              <div key={`${copy}-${q.name}`} className="nh-q" aria-hidden={copy === 1 || undefined}>
                <b>{q.name}</b>
                <span>{fmtPx(q.last)}</span>
                <span className={chClass(q.chg)} title={q.changeWindow ? `${q.changeWindow} change` : 'Change'}>
                  {chText(q.chg)}
                </span>
                {(q.asOf || q.as_of) && (
                  <span className="muted nh-q-asof" title={`As of ${q.asOf || q.as_of}`}>
                    as of {String(q.asOf || q.as_of).slice(0, 10)}
                  </span>
                )}
              </div>
            )),
          )}
        </div>
        {/* DSN-24: the strip paused only on hover; a touch screen has no hover, so phones get a button (see index.css). */}
        <button type="button" className="nh-strip-pause" aria-pressed={stripPaused} aria-label={stripPaused ? 'Resume the moving quotes' : 'Pause the moving quotes'} onClick={() => setStripPaused((v) => !v)}>
          <StripIcon paused={stripPaused} />
        </button>
      </div>

      <div className="home-mobile-tabs" role="tablist" aria-label="Home mobile views">
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === 'news'}
          className={`home-tab-btn ${mobileTab === 'news' ? 'active' : ''}`}
          onClick={() => setMobileTab('news')}
        >
          Top Stories
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === 'markets'}
          className={`home-tab-btn ${mobileTab === 'markets' ? 'active' : ''}`}
          onClick={() => setMobileTab('markets')}
        >
          Markets & Pulse
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === 'watchlist'}
          className={`home-tab-btn ${mobileTab === 'watchlist' ? 'active' : ''}`}
          onClick={() => setMobileTab('watchlist')}
        >
          Watchlist & Health
        </button>
      </div>

      <div className="nh-grid">
        <div className="nh-main">
          {ads.length > 0 && (
            <div className="nh-ads" aria-label="Sponsored">
              <span className="ad-tag">SPONSORED</span>
              {ads.map((a, i) => (
                <a
                  key={a.name}
                  className={`ad-slide${i === ad ? ' on' : ''}`}
                  href={a.url}
                  target="_blank"
                  rel="noopener noreferrer sponsored"
                  aria-label={a.name}
                >
                  <img alt={a.name} src={a.img} />
                </a>
              ))}
              <div className="ad-dots">
                {ads.map((a, i) => (
                  <i key={a.name} className={i === ad ? 'on' : ''} onClick={() => setAd(i)} />
                ))}
              </div>
            </div>
          )}
          <PhoneNews
            state={phoneNewsState}
            stories={phoneNewsAll ? phoneStories : phoneStories.slice(0, PHONE_NEWS_FIRST)}
            total={phoneStories.length}
            expanded={phoneNewsAll}
            checking={newsLoading}
            meta={meta.latest}
            onRetry={() => retryNewsRef.current?.()}
            onMore={() => setPhoneNewsAll((v) => !v)}
          />
          {featured && (
            <article className="nh-hero">
              <div className="nh-hero-copy">
                <div className="nh-kicker">
                  <span className="nh-tag inv">{featured.category || 'Briefing'}</span>
                </div>
                <h2>{featured.title}</h2>
                <p>{featured.dek}</p>
                <div className="nh-story-meta">
                  <PublisherBrand />
                  {featured.pub ? <span>· {newsPublication(featured.pub)}</span> : null}
                </div>
                <a className="nh-cta" href={featured.link} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'none' }}>
                  Read on nter.news
                </a>
              </div>
              <HomeNewsImage className="nh-hero-img" src={featured.img} />
            </article>
          )}

          <section className="nh-news" aria-label="Selected from nter.news">
            <div className="nh-news-head">
              <NewsSectionHeading title="News & analysis" meta={meta.latest} />
            </div>

            {newsLoading && !latest.length && <p className="muted nh-news-empty">Loading…</p>}
            {!newsLoading && !latestShown.length && (
              <p className="muted nh-news-empty" title={technicalTitle(meta.latest?.note, newsEmptyNote)}>
                {newsEmptyNote}
              </p>
            )}

            {newsLead && (
              <a
                className={`nh-news-lead${newsLead.img ? '' : ' no-img'}`}
                href={newsLead.link}
                target="_blank"
                rel="noreferrer"
                {...aiDragProps({
                  kind: 'row',
                  title: newsLead.title,
                  row: { title: newsLead.title, source_url: newsLead.link, src: newsLead.src, img: newsLead.img },
                })}
              >
                {newsLead.img ? <HomeNewsImage className="nh-news-lead-img" src={newsLead.img} /> : null}
                <div className="nh-news-lead-copy">
                  <div className="nh-kicker">
                    <span className="nh-tag">{newsLead.category || 'nter.news'}</span>
                  </div>
                  <h3>{newsLead.title}</h3>
                  {newsLead.dek ? <p>{newsLead.dek}</p> : null}
                  <span className="nh-story-meta">
                    <span>{newsLead.src || 'nter.news'}</span>
                    {newsLead.ago ? <span>· {newsLead.ago}</span> : null}
                  </span>
                </div>
              </a>
            )}

            {newsRest.length > 0 && (
              <div className="nh-news-grid">
                {newsRest.map((r, i) => (
                  <a
                    key={`${r.link}-${i}`}
                    className={`nh-news-card${r.img ? '' : ' no-img'}`}
                    href={r.link}
                    target="_blank"
                    rel="noreferrer"
                    {...aiDragProps({
                      kind: 'row',
                      title: r.title,
                      row: { title: r.title, source_url: r.link, src: r.src, img: r.img },
                    })}
                  >
                    <HomeNewsImage src={r.img} />
                    <div className="nh-news-card-copy">
                      {r.category ? <span className="nh-news-cat">{r.category}</span> : null}
                      <strong>{r.title}</strong>
                      <span className="s">
                        {r.src || 'nter.news'}
                        {r.ago ? ` · ${r.ago}` : ''}
                      </span>
                    </div>
                  </a>
                ))}
              </div>
            )}
          </section>
        </div>

        <aside className="nh-rail">
          <section className="nh-box nh-rail-latest-box">
            <NewsSectionHeading title="Publisher picks" meta={meta.latest} />
            <ul className="nh-rail-latest-list">
              {latestShown.slice(0, 4).map((r, i) => (
                <li key={`rail-latest-${r.link || i}`} className="nh-rail-latest-item">
                  <a
                    href={r.link}
                    target="_blank"
                    rel="noreferrer"
                    {...aiDragProps({
                      kind: 'row',
                      title: r.title,
                      row: { title: r.title, source_url: r.link, src: r.src, img: r.img },
                    })}
                  >
                    {r.category ? <span className="nh-rail-cat">{r.category}</span> : null}
                    <strong>{r.title}</strong>
                    <span className="nh-rail-meta">
                      {r.src || 'nter.news'}
                      {r.ago ? ` · ${r.ago}` : ''}
                    </span>
                  </a>
                </li>
              ))}
              {!latestShown.length && (
                <li className="muted" style={{ padding: '0.5rem 0', fontSize: '0.8rem' }} title={technicalTitle(meta.latest?.note, railEmptyNote)}>
                  {railEmptyNote}
                </li>
              )}
            </ul>
          </section>

          <section className="nh-box nh-rail-watchlist-box">
            <h2 className="bh">MY WATCHLIST</h2>
            <ul className="nh-watchlist">
              {watchlist.length === 0 && <li className="muted" style={{ fontSize: 12 }}>No saved desks yet.</li>}
              {watchlist.map((w) => (
                <li key={`${w.tab}:${w.feature}`}>
                  <button type="button" onClick={() => onOpen({ tab: w.tab, feature: w.feature })}>
                    {w.label}
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="nh-box nh-rail-health-box">
            <h2 className="bh">FEED HEALTH</h2>
            <div className="nh-health">
              <div>
                <span>Markets</span>
                <b>{meta.markets?.ageH != null ? `${Number(meta.markets.ageH).toFixed(1)}h` : loading ? '…' : '—'}</b>
              </div>
              <div>
                <span>News (nter.news)</span>
                <b>{newsLoading ? '…' : newsCheckLabel(meta.latest)}</b>
              </div>
              <div>
                <span>Conflict pulse</span>
                <b>
                  {meta.pulse?.ageH != null
                    ? `${Number(meta.pulse.ageH).toFixed(1)}h`
                    : meta.pulse?.meta?.window === REGISTER_WINDOW && meta.pulse?.rows?.length
                      ? 'register'
                      : loading ? '…' : '—'}
                </b>
              </div>
            </div>
          </section>
          <section className="nh-box nh-rail-markets-box">
            <div className="bh">
              <span>
                MARKETS (DELAYED SNAPSHOT)
                <SnapshotBadge ageH={meta.markets?.ageH} archive={Boolean(meta.markets?.archive)} />
              </span>
              <button type="button" className="nh-link" onClick={() => onOpen({ tab: 'economics', feature: 'NSE/BSE Delayed Market Feed' })} {...aiDragProps({ kind: 'feature', tab: 'economics', feature: 'NSE/BSE Delayed Market Feed', title: 'NSE/BSE Delayed Market Feed' })}>
                NSE/BSE market feed →
              </button>
            </div>
            <p className="nh-asof muted" style={{ margin: '0 0 0.5rem', fontSize: '0.75rem' }}>
              {meta.markets?.archive
                ? 'Delayed snapshot — not live ticks. '
                : 'Delayed quotes (not streaming). '}
              {(meta.markets?.as_of || meta.markets?.updated || quotes.find((q) => q.asOf || q.as_of)) && (
                <>
                  As of{' '}
                  {String(
                    meta.markets?.as_of ||
                      meta.markets?.updated ||
                      quotes.find((q) => q.asOf || q.as_of)?.asOf ||
                      quotes.find((q) => q.as_of)?.as_of ||
                      '',
                  )
                    .replace('T', ' ')
                    .replace(/\.\d+Z$/, ' UTC')
                    .replace(/Z$/, ' UTC')}
                </>
              )}
              {!meta.markets?.as_of && !meta.markets?.updated && !quotes.find((q) => q.asOf || q.as_of) && (
                <span>No time stamp on these quotes, so treat them as a stored snapshot.</span>
              )}
            </p>
            <table className="nh-moves">
              <tbody>
                {quotes.map((q) => (
                  <tr key={`m-${q.name}`} {...aiDragProps({ kind: 'row', tab: 'economics', feature: 'NSE/BSE Delayed Market Feed', title: q.name, row: q })}>
                    <td>{q.name}</td>
                    <td className="spk">
                      <Spark values={q.spark} up={(q.chg || 0) >= 0} />
                    </td>
                    <td className="px">{fmtPx(q.last)}</td>
                    <td className={chClass(q.chg)} title={q.changeWindow ? `${q.changeWindow} change` : 'Change'}>
                      {q.last == null ? '…' : chText(q.chg)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="nh-box nh-rail-pulse-box">
            <div className="bh">
              CONFLICT PULSE{' '}
              <small>{meta.pulse?.rows?.length ? 'OPEN FRONTS' : ''}</small>
              <SnapshotBadge ageH={meta.pulse?.ageH} archive={Boolean(meta.pulse?.archive)} />
            </div>
            <ul className="nh-pulse">
              {loading && !pulse.length && <li className="muted">Loading…</li>}
              {!loading && !pulseShown.length && (
                <li className="muted">
                  Conflict wire quiet.{' '}
                  <button type="button" className="nh-inline" onClick={() => onOpen({ tab: 'global', feature: 'Open Fronts' })} {...aiDragProps({ kind: 'feature', tab: 'global', feature: 'Open Fronts', title: 'Open Fronts' })}>
                    Open Fronts
                  </button>
                </li>
              )}
              {pulseShown.slice(0, 5).map((r, i) => (
                <li key={`${r.link || r.title}-${i}`} {...aiDragProps({ kind: 'row', tab: 'global', feature: 'Open Fronts', title: r.title, row: r })}>
                  <span className="nh-story-kicker">
                    {r.region || 'Theatre'}
                    {r.time ? ` · ${r.time}` : ''}
                    {r.related_count > 0 ? ` · +${r.related_count} related` : ''}
                  </span>
                  {r.link ? (
                    <a href={r.link} target="_blank" rel="noreferrer">
                      {r.title}
                    </a>
                  ) : (
                    <span className="nh-ptitle">{r.title}</span>
                  )}
                  {r.dek ? <span className="nh-story-dek">{r.dek}</span> : null}
                </li>
              ))}
            </ul>
          </section>

        </aside>
      </div>
    </div>
  );
}

const TICKER_PLACEHOLDERS = [
  'NIFTY 50',
  'SENSEX',
  'USD/INR',
  'BRENT',
  'GOLD',
  'NIFTY BANK',
  'INDIA VIX',
  'S&P 500',
  'BITCOIN',
].map((name) => ({ name, last: null, d1: null, dM: null }));
