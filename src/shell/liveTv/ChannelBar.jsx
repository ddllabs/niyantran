// B6: the channel bar. From 1081px one row: "My list", Hindi and English tabs, a strip of tiles with arrows, a
// segment chooser (opens All channels, with a chip per segment) and a search box; narrower windows may wrap it.
// A segment, All, or a search opens a panel that overlays the page under the bar (it never pushes the video down).
// On phones a "Channels" button opens the same choices as a full sheet.
// Presentational: the page owns the playing channel and the followed list; this owns only what is open.
import { useEffect, useRef, useState } from 'react';
import { channelSubline, channelStatusKey, channelShortName } from './channelView.js';
import { matchChannels, regionChips, primaryLanguage } from './channelSearch.js';
import { trapTab } from './focusTrap.js';
import { channelMark } from './ChannelMark.jsx';
import { phoneNow, PHONE_QUERY, useBackClose } from '../backStack.js';

export const EMPTY_SEARCH = 'No channel matches that. Paste its YouTube link at the top to watch and fact-check it anyway.';
export const EMPTY_MY_LIST = 'Follow a channel and it shows up here for one-tap access.';

function scrollStrip(el, direction) {
  if (!el || typeof el.scrollBy !== 'function') return;
  let calm = false;
  try { calm = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { /* ignore */ }
  el.scrollBy({ left: direction * Math.max(160, Math.round(el.clientWidth * 0.8)), behavior: calm ? 'auto' : 'smooth' });
}

function Tile({ ch, active, onPick, className = '' }) {
  const sub = channelSubline(ch);
  return (
    <button
      type="button"
      className={`ltv-channel-chip${active ? ' active' : ''}${className ? ` ${className}` : ''}`}
      aria-current={active ? 'true' : undefined}
      onClick={() => onPick(ch)}
      title={`${ch.name}${ch.lang ? ` (${ch.lang})` : ''}`}
      data-status={channelStatusKey(ch)}
    >
      {channelMark(ch, 'ltv-chip-tag', 'ltv-chip-logo')}
      <span className="ltv-chip-text">
        <span className="ltv-chip-name">{ch.name}</span>
        {sub ? <span className={`ltv-chip-status ltv-chip-status-${channelStatusKey(ch)}`}>{sub}</span> : null}
      </span>
      {/* 2026-12-03 round 2: the phone strip's short name (channelBar.css shows it there only; the name and status
          above stay the accessible name, visually hidden there). */}
      <span className="ltv-chip-short" aria-hidden="true">{channelShortName(ch)}</span>
    </button>
  );
}

function Grid({ groups, activeId, onPick, empty }) {
  const total = groups.reduce((n, g) => n + g.tiles.length, 0);
  if (!total) return <p className="ltv-pop-empty" role="status">{empty}</p>;
  return (
    <div className="ltv-pop-groups">
      {groups.map((g) => (g.tiles.length ? (
        <div key={g.id}>
          {g.title ? <div className="ltv-pop-group-title">{g.title}</div> : null}
          <div className="ltv-pop-grid">
            {g.tiles.map((ch) => <Tile key={ch.id} ch={ch} active={ch.id === activeId} onPick={onPick} />)}
          </div>
        </div>
      ) : null))}
    </div>
  );
}

/**
 * channels   every channel, with the status to show; lists   the ten lists ({ id, name, short, kind });
 * following  followed channel ids, in the order followed;   activeChannelId, playbackMode   what is playing
 * initial    { top, pop, query, region, sheet } opens the bar in a given state (previews and tests)
 * pasteOpen, onTogglePaste, pasteSlot   (phones) the Paste a link icon button, whether its field is open, and the field
 *            itself, drawn under the buttons. The page owns all three; without onTogglePaste there is no button.
 * onListChange  told the list the strip shows (its id, or 'my') when it is first drawn and when it changes; the page
 *            remembers it with the channel (2026-12-03 round 2, item 8).
 */
export function ChannelBar({ channels, lists, activeChannelId, playbackMode, loading, following = [], guest = false, onSelectChannel, onModalChange, initial = {}, pasteOpen = false, onTogglePaste, pasteSlot = null, onListChange }) {
  const tops = lists.filter((l) => l.kind === 'top');
  const segs = lists.filter((l) => l.kind !== 'top');
  // Opens on My list when the user follows a channel that is still there, otherwise on the first top list.
  const [top, setTop] = useState(() => initial.top || (following.some((id) => channels.some((c) => c.id === id)) ? 'my' : tops[0]?.id || 'my'));
  const [pop, setPop] = useState(initial.pop || null); // null | { kind: 'all' | 'seg' | 'search', id? }
  const [query, setQuery] = useState(initial.query || '');
  const [region, setRegion] = useState(initial.region || 'All');
  const [sheet, setSheet] = useState(initial.sheet || null); // null | { view: 'home' | 'all' | <segment id> }
  const strip = useRef(null);
  const heading = useRef(null);
  const searchInput = useRef(null);
  const sheetHeading = useRef(null);
  const keepFocus = useRef(false); // a chip switched the panel: focus stays on the chip
  const back = useRef(null); // the control to give focus back to when a panel closes
  const section = useRef(null);
  const sheetBox = useRef(null);
  const restoreFocus = useRef(null);
  const modalCallback = useRef(onModalChange);
  modalCallback.current = onModalChange;
  const listCallback = useRef(onListChange);
  listCallback.current = onListChange;
  useEffect(() => { listCallback.current?.(top); }, [top]);
  // Phones: the playing tile is scrolled into the strip when the strip is drawn or shows another list (a restored
  // channel may be far along it). Only the strip moves: its scrollLeft, never the page.
  useEffect(() => {
    if (!phoneNow(PHONE_QUERY)) return; // phones only: desktop is unchanged
    const box = strip.current;
    const tile = box?.querySelector?.('.ltv-channel-chip.active');
    if (!box || !tile || typeof tile.getBoundingClientRect !== 'function' || typeof box.getBoundingClientRect !== 'function') return;
    const t = tile.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    if (t.left < b.left || t.right > b.right) box.scrollLeft += t.left - b.left - 8;
  }, [top, activeChannelId, loading]);

  const byId = new Map(channels.map((c) => [c.id, c]));
  const inList = (id) => channels.filter((c) => c.lists?.includes(id));
  const mine = following.map((id) => byId.get(id)).filter(Boolean);
  const topChannels = top === 'my' ? mine : inList(top);
  const active = (ch) => ch.id === activeChannelId && playbackMode === 'live';
  const emptySearch = guest ? 'No preview channel matches that.' : EMPTY_SEARCH;

  const listName = (id) => lists.find((l) => l.id === id)?.name || '';
  const openPop = (next, e) => { back.current = e?.currentTarget || null; setPop(next); setRegion('All'); };
  const popKey = pop ? `${pop.kind}:${pop.id || ''}` : '';
  const switchPop = (next) => { if (`${next.kind}:${next.id || ''}` !== popKey) keepFocus.current = true; setPop(next); setRegion('All'); };
  const closePop = () => {
    setPop(null);
    if (query) setQuery('');
    const target = pop?.kind === 'search' ? searchInput.current : back.current;
    back.current = null;
    target?.focus?.();
  };
  const pick = (ch) => {
    onSelectChannel(ch);
    setPop(null);
    // A pick in the phone sheet closes it: focus goes back to the button that opened it (after the sheet is gone).
    if (sheet) restoreFocus.current = back.current;
    setSheet(null);
    setQuery('');
    back.current = null;
  };
  // Focus goes back to the button that opened the sheet only after the sheet has closed and the bar behind it is
  // no longer inert (an inert control cannot take focus), so the close just notes where to go.
  const closeSheet = () => {
    setSheet(null);
    setQuery('');
    restoreFocus.current = back.current;
    back.current = null;
  };
  const onKeyDown = (e) => {
    if (e.key !== 'Escape' || (!pop && !sheet)) return;
    e.preventDefault?.();
    if (sheet) closeSheet(); else closePop();
  };
  const onQuery = (value, fromSheet) => {
    setQuery(value);
    if (fromSheet) return;
    if (value.trim()) { if (!pop || pop.kind !== 'search') setPop({ kind: 'search' }); }
    else if (pop?.kind === 'search') { setPop(null); }
  };

  // The desktop panel is not modal, but focus may never sit on a control it covers: a click outside it, or focus
  // moving outside the bar, closes it (focus stays where the user put it).
  const segOpen = pop?.kind === 'all' || pop?.kind === 'seg';
  const popOpen = Boolean(pop);
  useEffect(() => {
    if (!popOpen || typeof document === 'undefined') return undefined;
    const outside = (e) => {
      const box = section.current;
      if (box && e.target && !box.contains(e.target)) { setPop(null); setQuery(''); back.current = null; }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside); };
  }, [popOpen]);

  // The phone sheet covers the page: the page behind it is told so, and it closes if the window grows past phones.
  const sheetOpen = Boolean(sheet);
  useEffect(() => { onModalChange?.(sheetOpen); }, [sheetOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  // F512: Android Back closes the sheet; from a list inside it (All, a segment), Back returns to the sheet's first view.
  const sheetOnPhone = sheetOpen && phoneNow(PHONE_QUERY);
  useBackClose(sheetOnPhone, closeSheet);
  useBackClose(sheetOnPhone && sheet.view !== 'home', () => setSheet({ view: 'home' }));
  useEffect(() => {
    if (sheetOpen || !restoreFocus.current) return;
    const target = restoreFocus.current;
    restoreFocus.current = null;
    target.focus?.();
  }, [sheetOpen]);
  // If the bar goes away with the sheet open, the page behind it must not stay inert.
  useEffect(() => () => modalCallback.current?.(false), []);
  useEffect(() => {
    if (!sheetOpen || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(PHONE_QUERY);
    const onChange = (e) => { if (!e.matches) { setSheet(null); setQuery(''); back.current = null; } };
    media.addEventListener?.('change', onChange);
    return () => media.removeEventListener?.('change', onChange);
  }, [sheetOpen]);

  // Focus moves into a panel opened from a button; a search panel leaves it in the box the user is typing in.
  useEffect(() => {
    if (keepFocus.current) { keepFocus.current = false; return; }
    if (pop && pop.kind !== 'search') heading.current?.focus();
  }, [popKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const sheetKey = sheet ? sheet.view : '';
  useEffect(() => { if (sheet) sheetHeading.current?.focus(); }, [sheetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const regionalChips = pop?.kind === 'seg' && pop.id === 'regional' ? regionChips(inList('regional')) : [];
  function panel() {
    if (!pop) return null;
    let title; let groups;
    if (pop.kind === 'search') {
      title = 'Search results';
      groups = [{ id: 'q', title: '', tiles: matchChannels(channels, query, lists) }];
    } else if (pop.kind === 'all') {
      title = 'All channels';
      groups = lists.map((l) => ({ id: l.id, title: l.name, tiles: channels.filter((c) => (c.lists?.[0] || '') === l.id) }));
      const rest = channels.filter((c) => !c.lists?.length || !lists.some((l) => l.id === c.lists[0]));
      groups.push({ id: 'rest', title: 'Other', tiles: rest });
    } else {
      title = listName(pop.id);
      const tiles = inList(pop.id).filter((c) => pop.id !== 'regional' || region === 'All' || primaryLanguage(c.lang) === region);
      groups = [{ id: pop.id, title: '', tiles }];
    }
    const count = groups.reduce((n, g) => n + g.tiles.length, 0);
    const note = pop.kind === 'seg' ? lists.find((l) => l.id === pop.id)?.note : '';
    return (
      <div className="ltv-pop" role="dialog" aria-label={title}>
        <div className="ltv-pop-head">
          <h3 className="ltv-pop-title" tabIndex={-1} ref={heading}>{title} <span className="ltv-pop-count">{count}</span></h3>
          <button type="button" className="ltv-arrow ltv-pop-close" aria-label="Close channel menu" onClick={closePop}><span aria-hidden="true">×</span></button>
        </div>
        {pop.kind !== 'search' ? (
          <div className="ltv-pop-segs" role="group" aria-label="Segments">
            <button type="button" className={`ltv-category-pill${pop.kind === 'all' ? ' active' : ''}`} aria-current={pop.kind === 'all' ? 'true' : undefined} onClick={() => switchPop({ kind: 'all' })}>
              All <span className="ltv-category-count">{channels.length}</span>
            </button>
            {segs.map((s) => {
              const on = pop.kind === 'seg' && pop.id === s.id;
              return (
                <button type="button" key={s.id} className={`ltv-category-pill${on ? ' active' : ''}`} aria-current={on ? 'true' : undefined} onClick={() => switchPop({ kind: 'seg', id: s.id })}>
                  {s.short || s.name} <span className="ltv-category-count">{inList(s.id).length}</span>
                </button>
              );
            })}
          </div>
        ) : null}
        {note ? <p className="ltv-pop-note">{note}</p> : null}
        {regionalChips.length ? (
          <div className="ltv-region-chips" role="group" aria-label="Language">
            {[{ label: 'All', count: inList('regional').length }, ...regionalChips].map((r) => (
              <button type="button" key={r.label} className={`ltv-category-pill${region === r.label ? ' active' : ''}`} aria-pressed={region === r.label} onClick={() => setRegion(r.label)}>
                {r.label} <span className="ltv-category-count">{r.count}</span>
              </button>
            ))}
          </div>
        ) : null}
        <div className="ltv-pop-body"><Grid groups={groups} activeId={activeChannelId && playbackMode === 'live' ? activeChannelId : ''} onPick={pick} empty={pop.kind === 'search' ? emptySearch : 'No channels in this list yet.'} /></div>
      </div>
    );
  }

  function sheetBody() {
    const view = sheet.view;
    if (query.trim()) {
      return <Grid groups={[{ id: 'q', title: '', tiles: matchChannels(channels, query, lists) }]} activeId={activeChannelId} onPick={pick} empty={emptySearch} />;
    }
    if (view === 'all') {
      return <Grid groups={lists.map((l) => ({ id: l.id, title: l.name, tiles: channels.filter((c) => (c.lists?.[0] || '') === l.id) }))} activeId={activeChannelId} onPick={pick} empty="No channels." />;
    }
    if (view !== 'home') {
      const note = lists.find((l) => l.id === view)?.note;
      return (
        <>
          {note ? <p className="ltv-pop-note">{note}</p> : null}
          <Grid groups={[{ id: view, title: listName(view), tiles: inList(view) }]} activeId={activeChannelId} onPick={pick} empty="No channels in this list yet." />
        </>
      );
    }
    return (
      <>
        <div className="ltv-sheet-label">TOP CHANNELS</div>
        <div className="ltv-toptabs" role="group" aria-label="Top channel list">
          {topTabs.map((t) => (
            <button type="button" key={t.id} className="ltv-toptab" aria-pressed={top === t.id} onClick={() => setTop(t.id)}>{t.label} <span className="ltv-category-count">{t.n}</span></button>
          ))}
        </div>
        {topChannels.length
          ? <div className="ltv-pop-grid">{topChannels.map((ch) => <Tile key={ch.id} ch={ch} active={ch.id === activeChannelId} onPick={pick} />)}</div>
          : <p className="ltv-pop-empty">{top === 'my' ? EMPTY_MY_LIST : 'No channels in this list yet.'}</p>}
        <div className="ltv-sheet-label">SEGMENTS</div>
        <div className="ltv-sheet-segs">
          <button type="button" className="ltv-category-pill" onClick={() => setSheet({ view: 'all' })}>All <span className="ltv-category-count">{channels.length}</span></button>
          {segs.map((s) => (
            <button type="button" key={s.id} className="ltv-category-pill" onClick={() => setSheet({ view: s.id })}>{s.short || s.name} <span className="ltv-category-count">{inList(s.id).length}</span></button>
          ))}
        </div>
      </>
    );
  }

  const topTabs = tops.map((l) => ({ id: l.id, label: l.short || l.name, n: inList(l.id).length }));
  if (!guest) topTabs.unshift({ id: 'my', label: 'My list', n: mine.length });

  return (
    <section className="ltv-channelcard ltv-channelbar" aria-label="Channels" ref={section} onKeyDown={onKeyDown}>
      <div className="ltv-bar-rows" inert={sheetOpen ? true : undefined}>
      <div className="ltv-row">
        <div className="ltv-row-head">
          <div className="ltv-toptabs" role="group" aria-label="Top channel list">
            {topTabs.map((t) => (
              <button type="button" key={t.id} className="ltv-toptab" aria-pressed={top === t.id} onClick={() => setTop(t.id)}>
                {t.label} <span className="ltv-category-count">{t.n}</span>
              </button>
            ))}
          </div>
        </div>
        {/* 2026-12-03, phones: one switching row. The list chip ("Hindi ▾") names the list the strip shows and opens the
            Channels sheet (lists, segments, All, search); then the strip; then Paste a link, and the paste field on a
            line of its own when open. The tabs above are the desktop's (hidden up to 768px, channelBar.css); the chip
            and Paste a link are hidden from 769px. DOM order is visual order. */}
        <button type="button" className="ltv-action-btn ltv-sheet-open" aria-haspopup="dialog" aria-expanded={Boolean(sheet)} title="Channels" onClick={(e) => { back.current = e.currentTarget; setSheet({ view: 'home' }); }}>
          <span className="ltv-list-chip-label">{topTabs.find((t) => t.id === top)?.label || 'Channels'}</span>
          <svg className="ltv-seg-caret" width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true" focusable="false"><path d="M2 4h8L6 9z" /></svg>
          <span className="ltv-sr-only"> channels</span>
        </button>
        <nav className="ltv-strip-wrap" aria-label="Available Channels">
          {loading ? (
            <div className="ltv-strip-loading">Loading curated sources...</div>
          ) : topChannels.length === 0 ? (
            <div className="ltv-strip-loading">{top === 'my' ? EMPTY_MY_LIST : 'No channels in this list yet.'}</div>
          ) : (
            <div className="ltv-strip" ref={strip}>
              {topChannels.map((ch) => <Tile key={ch.id} ch={ch} active={active(ch)} onPick={pick} />)}
            </div>
          )}
          <div className="ltv-strip-arrows">
            <button type="button" className="ltv-arrow" aria-label="Scroll channels left" onClick={() => scrollStrip(strip.current, -1)}><span aria-hidden="true">‹</span></button>
            <button type="button" className="ltv-arrow" aria-label="Scroll channels right" onClick={() => scrollStrip(strip.current, 1)}><span aria-hidden="true">›</span></button>
          </div>
        </nav>
        {onTogglePaste ? (
          <button type="button" className="ltv-action-btn ltv-iconbtn ltv-paste-open" aria-label="Paste a link" title="Paste a link" aria-expanded={Boolean(pasteOpen)} aria-controls="ltv-paste-body" onClick={onTogglePaste}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></svg>
          </button>
        ) : null}
        {pasteSlot}
      </div>

      <div className="ltv-row ltv-seg-row">
        <button
          type="button"
          className={`ltv-action-btn ltv-seg-open${segOpen ? ' active' : ''}`}
          aria-haspopup="dialog"
          aria-expanded={segOpen}
          onClick={(e) => (segOpen ? closePop() : openPop({ kind: 'all' }, e))}
        >
          Segments <span className="ltv-seg-caret" aria-hidden="true">▾</span>
        </button>
        <label className="ltv-find">
          <span className="ltv-sr-only">Find a channel</span>
          <input type="search" ref={searchInput} className="ltv-find-input" placeholder="Find a channel" value={query} autoComplete="off" onChange={(e) => onQuery(e.target.value, false)} />
        </label>
      </div>

      {panel()}
      </div>

      {sheet ? (
        <div className="ltv-sheet" role="dialog" aria-modal="true" aria-label="Channels" ref={sheetBox} onKeyDown={(e) => { trapTab(e, sheetBox.current); }}>
          <div className="ltv-sheet-head">
            {sheet.view !== 'home' && !query.trim() ? (
              <button type="button" className="ltv-action-btn" onClick={() => setSheet({ view: 'home' })}>Back</button>
            ) : null}
            <h2 className="ltv-sheet-title" tabIndex={-1} ref={sheetHeading}>Channels</h2>
            <button type="button" className="ltv-arrow" aria-label="Close channels" onClick={closeSheet}><span aria-hidden="true">×</span></button>
          </div>
          <label className="ltv-find ltv-sheet-find">
            <span className="ltv-sr-only">Find a channel</span>
            <input type="search" className="ltv-find-input" placeholder="Find a channel" value={query} autoComplete="off" onChange={(e) => onQuery(e.target.value, true)} />
          </label>
          <div className="ltv-sheet-body">{sheetBody()}</div>
        </div>
      ) : null}
    </section>
  );
}
