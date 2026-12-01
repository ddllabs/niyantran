// F485: the admin "Insights" page (docs/specs/2026-12-01-admin-insights.md section 4). Platform shows live visitors, page views,
// paths and the sign-up funnel by campaign from our own events. F490: Google Analytics and Search show Google's figures, or
// say they are not connected.
// The view is a plain function of its inputs, so every state renders without a browser; the component wires it to the two
// controllers of insights.js, which hold the refresh and period rules.
//
// Page keys, sources and campaign names come from visitors' addresses. They are rendered as text only: never as markup and
// never as a link address. The server's error text is never shown; every failure is one fixed sentence.
import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_FACTCHECK_PERIOD, DEFAULT_GOOGLE_PERIOD, DEFAULT_PERIOD, DEFAULT_SEARCH_PERIOD, GOOGLE_ANALYTICS_URL, GOOGLE_PERIODS, INSIGHTS_PERIODS,
  FACTCHECK_PERIODS, SEARCH_CONSOLE_URL, SEARCH_PERIODS,
  createInsightsController, createRealtimePoller, ctrPercent, endLabel, formatIndiaTime, formatPosition, formatReadTime, isFailedEnd,
  loadFactcheckSessions, loadGoogle, loadSearch, platformLabel, routeLabel, stepPercent,
} from './insights.js';

export const LOAD_ERROR = 'The figures could not be loaded.';
export const EMPTY = 'No page views in this period yet.';
export const GOOGLE_EMPTY = 'No data from Google for this period yet.';
export const SEARCH_EMPTY = 'No search data for this period yet. A new site can take a few days to appear.';
const REALTIME_ERROR = 'The live figures could not be read.';
const NOT_CONNECTED_TEXT = 'Figures appear here once the developer adds a Google service account with read access to the Analytics property (Search Console for Search).';

const SUBTABS = [
  { id: 'platform', label: 'Platform' },
  { id: 'analytics', label: 'Google Analytics' },
  { id: 'search', label: 'Search' },
  { id: 'factcheck', label: 'Fact-check' },
];

const list = (v) => (Array.isArray(v) ? v : []);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const fmt = (v) => num(v).toLocaleString('en-US');
const known = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const plural = (n, one, many) => (n === 1 ? one : many);

function Section({ title, children }) {
  return (
    <section className="adm-card adm-ins-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Table({ label, head, rows, empty, lead = 1 }) {
  return (
    <div className="adm-table-wrap adm-ins-wrap">
      <table className="adm-table" aria-label={label}>
        <thead>
          <tr>{head.map((h, i) => <th key={h} scope="col" className={i >= lead ? 'adm-ins-num' : undefined}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.length ? rows : <tr><td className="adm-empty" colSpan={head.length}>{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function PeriodSwitch({ periods, current, onPick }) {
  return (
    <div className="adm-seg adm-ins-periods" role="group" aria-label="Period">
      <span className="adm-seg-label">Period</span>
      {periods.map((p) => (
        <button
          key={p.id}
          type="button"
          className="adm-btn ghost adm-seg-btn"
          aria-pressed={current === p.id}
          onClick={() => onPick(p.id)}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

function Realtime({ realtime }) {
  const { status, data } = realtime;
  if (!data) {
    return (
      <div className="adm-card adm-ins-live" role="status" aria-label="Live visitors">
        <p className="adm-ins-live-line">{status === 'error' ? REALTIME_ERROR : 'Loading…'}</p>
      </div>
    );
  }
  const five = num(data.last5?.sessions);
  const fiveUsers = num(data.last5?.users);
  const thirty = num(data.last30?.sessions);
  const pages = list(data.pages);
  const read = formatReadTime(data.at);
  return (
    <div className="adm-card adm-ins-live" aria-label="Live visitors">
      <p className="adm-ins-live-line" role="status">
        <b>{fmt(five)}</b> {plural(five, 'visitor', 'visitors')} in the last 5 minutes, <b>{fmt(fiveUsers)}</b> signed in
        {' · '}
        <b>{fmt(thirty)}</b> in the last 30 minutes
      </p>
      {pages.length ? (
        <ul className="adm-ins-live-pages" aria-label="Pages open now">
          {pages.map((p, i) => (
            <li key={i}><span className="adm-ins-page">{String(p?.page ?? '')}</span> <span className="adm-muted">{fmt(p?.sessions)}</span></li>
          ))}
        </ul>
      ) : null}
      <p className="adm-ins-live-meta adm-muted">
        {read ? `Read at ${read}.` : ''}
        {status === 'error' ? ` ${REALTIME_ERROR} Showing the last reading.` : ''}
      </p>
    </div>
  );
}

function Days({ days, field = 'views', label = 'Views by day' }) {
  const rows = list(days);
  const max = Math.max(1, ...rows.map((d) => num(d?.[field])));
  return (
    <div className="adm-dist" role="list" aria-label={label}>
      {rows.map((d, i) => (
        <div key={i} className="adm-ins-day" role="listitem">
          <span className="adm-ins-day-label">{String(d?.day ?? '')}</span>
          <div className="adm-bar"><i style={{ width: `${(100 * num(d?.[field])) / max}%`, background: 'var(--adm-blue)' }} /></div>
          <b>{fmt(d?.[field])}</b>
        </div>
      ))}
    </div>
  );
}

function FunnelTable({ funnel }) {
  const rows = list(funnel.rows);
  const totals = funnel.totals && typeof funnel.totals === 'object' ? funnel.totals : null;
  const cells = (r) => (
    <>
      <td className="adm-ins-num">{fmt(r.sessions)}</td>
      <td className="adm-ins-num">{fmt(r.signups)} <span className="adm-ins-pct" title="Sign-ups as a share of sessions">{stepPercent(r.signups, r.sessions)}</span></td>
      <td className="adm-ins-num">{fmt(r.asked)} <span className="adm-ins-pct" title="Asked a question, as a share of sign-ups">{stepPercent(r.asked, r.signups)}</span></td>
      {/* F489: an answer from before the fact-check step has no factchecked; it shows a dash, not 0. */}
      <td className="adm-ins-num">
        {known(r.factchecked)
          ? <>{fmt(r.factchecked)} <span className="adm-ins-pct" title="Started a fact-check, as a share of sign-ups">{stepPercent(r.factchecked, r.signups)}</span></>
          : '—'}
      </td>
      <td className="adm-ins-num">{fmt(r.paid)} <span className="adm-ins-pct" title="Paid, as a share of sign-ups">{stepPercent(r.paid, r.signups)}</span></td>
    </>
  );
  const body = rows.map((r, i) => (
    <tr key={i}>
      <th scope="row">{String(r?.source ?? '')}</th>
      <td>{String(r?.campaign ?? '')}</td>
      {cells(r || {})}
    </tr>
  ));
  if (totals) {
    body.push(
      <tr key="totals" className="adm-ins-total">
        <th scope="row">Total</th>
        <td />
        {cells(totals)}
      </tr>,
    );
  }
  return (
    <>
      <Table
        label="Sign-up funnel by source and campaign"
        head={['Source', 'Campaign', 'Sessions', 'Sign-ups', 'Asked', 'Fact-checked', 'Paid']}
        rows={body}
        empty="No sessions or sign-ups in this period yet."
      />
      <p className="adm-lede adm-ins-note">
        Percentages: sign-ups of sessions; asked, fact-checked and paid of sign-ups. Fact-checked: started a Live TV fact-check. Sign-ups are credited to the visit that brought the person.
      </p>
      {funnel.truncated ? <p className="adm-lede adm-ins-note" role="note">Only the first 50 rows are shown; the total covers every row.</p> : null}
    </>
  );
}

function PlatformFigures({ insights, onRetry }) {
  const { status, data } = insights;
  if (status === 'loading') return <p className="adm-lede" role="status">Loading…</p>;
  if (status === 'error' || !data) {
    return (
      <div className="adm-card adm-ins-error" role="alert">
        <p>{LOAD_ERROR}</p>
        <button type="button" className="adm-btn tiny" onClick={onRetry}>Try again</button>
      </div>
    );
  }
  const traffic = data.traffic || {};
  const flows = data.flows || {};
  const funnel = data.funnel || {};
  const empty = num(traffic.views) === 0;
  return (
    <>
      {empty ? (
        <p className="adm-lede" role="status">{EMPTY}</p>
      ) : (
        <>
          <div className="adm-kpis adm-ins-kpis">
            <article className="adm-kpi"><div className="adm-kpi-label">Page views</div><strong>{fmt(traffic.views)}</strong></article>
            <article className="adm-kpi"><div className="adm-kpi-label">Sessions</div><strong>{fmt(traffic.sessions)}</strong></article>
            <article className="adm-kpi"><div className="adm-kpi-label">Signed-in users</div><strong>{fmt(traffic.users)}</strong></article>
          </div>
          <Section title="Views by day"><Days days={traffic.days} /></Section>
          <div className="adm-ins-pair">
            <Section title="Top pages">
              <Table
                label="Top pages"
                head={['Page', 'Views', 'Sessions']}
                rows={list(traffic.top_pages).map((p, i) => (
                  <tr key={i}><th scope="row" className="adm-ins-page">{String(p?.page ?? '')}</th><td className="adm-ins-num">{fmt(p?.views)}</td><td className="adm-ins-num">{fmt(p?.sessions)}</td></tr>
                ))}
                empty="No pages yet."
              />
            </Section>
            <Section title="Top landing pages">
              <Table
                label="Top landing pages"
                head={['Page', 'Sessions']}
                rows={list(traffic.top_landings).map((p, i) => (
                  <tr key={i}><th scope="row" className="adm-ins-page">{String(p?.page ?? '')}</th><td className="adm-ins-num">{fmt(p?.sessions)}</td></tr>
                ))}
                empty="No landings yet."
              />
            </Section>
          </div>
          <div className="adm-ins-pair">
            <Section title="Transitions">
              <Table
                label="Transitions between pages"
                head={['From → to', 'Count']}
                rows={list(flows.transitions).map((t, i) => (
                  <tr key={i}><th scope="row" className="adm-ins-page">{`${String(t?.from ?? '')} → ${String(t?.to ?? '')}`}</th><td className="adm-ins-num">{fmt(t?.n)}</td></tr>
                ))}
                empty="No transitions yet."
              />
            </Section>
            <Section title="Exits">
              <Table
                label="Last page of a session"
                head={['Page', 'Count']}
                rows={list(flows.exits).map((p, i) => (
                  <tr key={i}><th scope="row" className="adm-ins-page">{String(p?.page ?? '')}</th><td className="adm-ins-num">{fmt(p?.n)}</td></tr>
                ))}
                empty="No exits yet."
              />
            </Section>
          </div>
        </>
      )}
      <Section title="Sign-up funnel by campaign"><FunnelTable funnel={funnel} /></Section>
    </>
  );
}

// F490: Google's strings (paths, titles, queries, sources, campaigns, countries, event names) come from visitors and the web.
// They are rendered as text only: never as markup and never as a link address. A long value wraps and keeps the whole text
// in its title.
const str = (v) => String(v ?? '');
function Txt({ v }) {
  return <span className="adm-ins-text" title={str(v)}>{str(v)}</span>;
}
const sumOf = (rows, field) => list(rows).reduce((n, r) => n + num(r?.[field]), 0);

function Kpi({ label, value }) {
  return <article className="adm-kpi"><div className="adm-kpi-label">{label}</div><strong>{value}</strong></article>;
}

function rangeText(data) {
  const from = str(data.from);
  const to = str(data.to);
  return from && to ? `${from} – ${to}` : '';
}

function GoogleFigures({ data }) {
  const t = data.totals || {};
  const live = num(data.realtime?.users_30m);
  const devices = list(data.devices);
  const deviceSessions = sumOf(devices, 'sessions');
  return (
    <>
      <div className="adm-kpis adm-ins-kpis adm-ins-kpis-wide">
        <Kpi label="Users" value={fmt(t.users)} />
        <Kpi label="New users" value={fmt(t.new_users)} />
        <Kpi label="Sessions" value={fmt(t.sessions)} />
        <Kpi label="Page views" value={fmt(t.views)} />
        <Kpi label="Key events" value={fmt(t.key_events)} />
      </div>
      <div className="adm-card adm-ins-live" aria-label="Users now">
        <p className="adm-ins-live-line" role="status"><b>{fmt(live)}</b> {plural(live, 'user', 'users')} in the last 30 minutes</p>
      </div>
      <Section title="Views by day"><Days days={data.days} /></Section>
      <div className="adm-ins-pair">
        <Section title="Channels">
          <Table
            label="Channels"
            head={['Channel', 'Sessions', 'Users', 'Key events']}
            rows={list(data.channels).map((r, i) => (
              <tr key={i}><th scope="row"><Txt v={r?.channel} /></th><td className="adm-ins-num">{fmt(r?.sessions)}</td><td className="adm-ins-num">{fmt(r?.users)}</td><td className="adm-ins-num">{fmt(r?.key_events)}</td></tr>
            ))}
            empty="No channels yet."
          />
        </Section>
        <Section title="Devices">
          <Table
            label="Devices"
            head={['Device', 'Sessions', 'Share', 'Users']}
            rows={devices.map((r, i) => (
              <tr key={i}><th scope="row"><Txt v={r?.device} /></th><td className="adm-ins-num">{fmt(r?.sessions)}</td><td className="adm-ins-num">{stepPercent(r?.sessions, deviceSessions)}</td><td className="adm-ins-num">{fmt(r?.users)}</td></tr>
            ))}
            empty="No devices yet."
          />
        </Section>
      </div>
      <Section title="Sources">
        <Table
          label="Sources"
          lead={3}
          head={['Source', 'Medium', 'Campaign', 'Sessions', 'Users', 'Key events']}
          rows={list(data.sources).map((r, i) => (
            <tr key={i}><th scope="row"><Txt v={r?.source} /></th><td><Txt v={r?.medium} /></td><td><Txt v={r?.campaign} /></td><td className="adm-ins-num">{fmt(r?.sessions)}</td><td className="adm-ins-num">{fmt(r?.users)}</td><td className="adm-ins-num">{fmt(r?.key_events)}</td></tr>
          ))}
          empty="No sources yet."
        />
      </Section>
      <Section title="Top pages">
        <Table
          label="Top pages"
          lead={2}
          head={['Path', 'Title', 'Views', 'Users']}
          rows={list(data.pages).map((r, i) => (
            <tr key={i}><th scope="row" className="adm-ins-page"><Txt v={r?.path} /></th><td><Txt v={r?.title} /></td><td className="adm-ins-num">{fmt(r?.views)}</td><td className="adm-ins-num">{fmt(r?.users)}</td></tr>
          ))}
          empty="No pages yet."
        />
      </Section>
      <div className="adm-ins-pair">
        <Section title="Countries">
          <Table
            label="Countries"
            head={['Country', 'Users']}
            rows={list(data.countries).map((r, i) => (
              <tr key={i}><th scope="row"><Txt v={r?.country} /></th><td className="adm-ins-num">{fmt(r?.users)}</td></tr>
            ))}
            empty="No countries yet."
          />
        </Section>
        <Section title="Events">
          <Table
            label="Events"
            head={['Event', 'Count']}
            rows={list(data.events).map((r, i) => (
              <tr key={i}><th scope="row"><Txt v={r?.name} /></th><td className="adm-ins-num">{fmt(r?.count)}</td></tr>
            ))}
            empty="No events yet."
          />
        </Section>
      </div>
    </>
  );
}

function SearchFigures({ data }) {
  const t = data.totals || {};
  const ctrRow = (r) => ctrPercent(r?.ctr, r?.impressions);
  const posRow = (r) => formatPosition(r?.position);
  return (
    <>
      <div className="adm-kpis adm-ins-kpis adm-ins-kpis-wide">
        <Kpi label="Clicks" value={fmt(t.clicks)} />
        <Kpi label="Impressions" value={fmt(t.impressions)} />
        <Kpi label="CTR" value={ctrPercent(t.ctr, t.impressions)} />
        <Kpi label="Average position" value={formatPosition(t.position)} />
      </div>
      <Section title="Clicks by day"><Days days={data.days} field="clicks" label="Clicks by day" /></Section>
      <Section title="Queries">
        <Table
          label="Queries"
          head={['Query', 'Clicks', 'Impressions', 'CTR', 'Position']}
          rows={list(data.queries).map((r, i) => (
            <tr key={i}><th scope="row"><Txt v={r?.query} /></th><td className="adm-ins-num">{fmt(r?.clicks)}</td><td className="adm-ins-num">{fmt(r?.impressions)}</td><td className="adm-ins-num">{ctrRow(r)}</td><td className="adm-ins-num">{posRow(r)}</td></tr>
          ))}
          empty="No queries yet."
        />
      </Section>
      <Section title="Pages">
        <Table
          label="Pages"
          head={['Page', 'Clicks', 'Impressions', 'CTR', 'Position']}
          rows={list(data.pages).map((r, i) => (
            <tr key={i}><th scope="row" className="adm-ins-page"><Txt v={r?.page} /></th><td className="adm-ins-num">{fmt(r?.clicks)}</td><td className="adm-ins-num">{fmt(r?.impressions)}</td><td className="adm-ins-num">{ctrRow(r)}</td><td className="adm-ins-num">{posRow(r)}</td></tr>
          ))}
          empty="No pages yet."
        />
      </Section>
      <div className="adm-ins-pair">
        <Section title="Countries">
          <Table
            label="Countries"
            head={['Country', 'Clicks', 'Impressions']}
            rows={list(data.countries).map((r, i) => (
              <tr key={i}><th scope="row"><Txt v={r?.country} /></th><td className="adm-ins-num">{fmt(r?.clicks)}</td><td className="adm-ins-num">{fmt(r?.impressions)}</td></tr>
            ))}
            empty="No countries yet."
          />
        </Section>
        <Section title="Devices">
          <Table
            label="Devices"
            head={['Device', 'Clicks', 'Impressions']}
            rows={list(data.devices).map((r, i) => (
              <tr key={i}><th scope="row"><Txt v={r?.device} /></th><td className="adm-ins-num">{fmt(r?.clicks)}</td><td className="adm-ins-num">{fmt(r?.impressions)}</td></tr>
            ))}
            empty="No devices yet."
          />
        </Section>
      </div>
    </>
  );
}

const googleIsEmpty = (d) => {
  const t = d.totals || {};
  return ['users', 'new_users', 'sessions', 'views', 'key_events'].every((k) => num(t[k]) === 0)
    && ['channels', 'sources', 'pages', 'devices', 'countries', 'events'].every((k) => list(d[k]).length === 0)
    && sumOf(d.days, 'views') === 0 && sumOf(d.days, 'sessions') === 0;
};
const searchIsEmpty = (d) => {
  const t = d.totals || {};
  return ['clicks', 'impressions'].every((k) => num(t[k]) === 0)
    && ['queries', 'pages', 'countries', 'devices'].every((k) => list(d[k]).length === 0)
    && sumOf(d.days, 'clicks') === 0 && sumOf(d.days, 'impressions') === 0;
};

// F490: one sub-tab of Google figures. Not connected keeps its own block; a connected answer shows the period switch, the
// date range, a small link out, and either the figures or the empty sentence.
function GoogleSource({ kind, state, onPeriod, onRetry }) {
  const { status, data } = state;
  if (status === 'ready' && data?.connected === false) return <NotConnected kind={kind} />;
  const search = kind === 'search';
  const link = search ? { href: SEARCH_CONSOLE_URL, label: 'Open in Search Console' } : { href: GOOGLE_ANALYTICS_URL, label: 'Open in Google Analytics' };
  const connected = status === 'ready' && data?.connected === true;
  let body;
  if (status === 'loading') {
    body = <p className="adm-lede" role="status">Loading…</p>;
  } else if (!connected) {
    body = (
      <div className="adm-card adm-ins-error" role="alert">
        <p>{LOAD_ERROR}</p>
        <button type="button" className="adm-btn tiny" onClick={onRetry}>Try again</button>
      </div>
    );
  } else if (search ? searchIsEmpty(data) : googleIsEmpty(data)) {
    body = <p className="adm-lede" role="status">{search ? SEARCH_EMPTY : GOOGLE_EMPTY}</p>;
  } else {
    body = search ? <SearchFigures data={data} /> : <GoogleFigures data={data} />;
  }
  return (
    <>
      <PeriodSwitch periods={search ? SEARCH_PERIODS : GOOGLE_PERIODS} current={state.period} onPick={onPeriod} />
      {connected ? (
        <p className="adm-ins-open">
          {rangeText(data) ? <span className="adm-muted adm-ins-range">{rangeText(data)}</span> : null}
          <a className="adm-btn tiny ghost" href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a>
        </p>
      ) : null}
      {connected && search ? <p className="adm-lede adm-ins-note">Search Console figures run two to three days behind.</p> : null}
      {body}
    </>
  );
}

function NotConnected({ kind }) {
  const link = kind === 'analytics'
    ? { href: GOOGLE_ANALYTICS_URL, label: 'Open Google Analytics' }
    : { href: SEARCH_CONSOLE_URL, label: 'Open Search Console' };
  return (
    <div className="adm-card">
      <h2>Not connected yet.</h2>
      <p className="adm-lede">{NOT_CONNECTED_TEXT}</p>
      <p><a className="adm-btn tiny ghost" href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a></p>
    </div>
  );
}

export const FACTCHECK_EMPTY = 'No fact-check sessions in this period yet.';

// F496: a failed end carries a text tag as well as its words, so it never depends on colour alone.
function EndCell({ end }) {
  return (
    <>
      <Txt v={endLabel(end)} />
      {isFailedEnd(end) ? <> <span className="adm-pill inactive adm-fc-flag">Failed</span></> : null}
    </>
  );
}

const kindLabel = (v) => (v === 'live' ? 'Live' : v === 'recorded' ? 'Recorded' : typeof v === 'string' && v ? v : '—');

// F496: how fact-check sessions ended, by device and route. Every string from the data goes through Txt, as text only.
function FactcheckFigures({ data }) {
  const totals = data.totals || {};
  const groups = list(data.groups);
  const recent = list(data.recent);
  return (
    <>
      <div className="adm-kpis adm-ins-kpis adm-ins-kpis-wide">
        <article className="adm-kpi"><div className="adm-kpi-label">Sessions</div><strong>{fmt(totals.sessions)}</strong></article>
        <article className="adm-kpi"><div className="adm-kpi-label">Minutes charged</div><strong>{fmt(totals.minutes)}</strong></article>
        <article className="adm-kpi"><div className="adm-kpi-label">Claims</div><strong>{fmt(totals.claims)}</strong></article>
        <article className="adm-kpi"><div className="adm-kpi-label">Users</div><strong>{fmt(totals.users)}</strong></article>
      </div>
      <Section title="By device and route">
        <Table
          label="Fact-check sessions by device and route"
          head={['Device', 'Route', 'How it ended', 'Sessions', 'Minutes', 'Claims', 'Sessions with no claims']}
          lead={3}
          rows={groups.map((g, i) => (
            <tr key={i}>
              <th scope="row"><Txt v={platformLabel(g?.platform)} /></th>
              <td><Txt v={routeLabel(g?.route)} /></td>
              <td><EndCell end={g?.end} /></td>
              <td className="adm-ins-num">{fmt(g?.sessions)}</td>
              <td className="adm-ins-num">{fmt(g?.minutes)}</td>
              <td className="adm-ins-num">{fmt(g?.claims)}</td>
              <td className="adm-ins-num">{fmt(g?.no_claims)}</td>
            </tr>
          ))}
          empty="No sessions yet."
        />
      </Section>
      <Section title="Recent sessions">
        <Table
          label="Recent fact-check sessions"
          head={['Started (India time)', 'Channel', 'Type', 'Device', 'Route', 'How it ended', 'Seconds', 'Minutes charged', 'Claims']}
          lead={6}
          rows={recent.map((r, i) => (
            <tr key={i}>
              <th scope="row" className="adm-ins-num">{formatIndiaTime(r?.started_at) || '—'}</th>
              <td><Txt v={r?.channel_id ?? '—'} /></td>
              <td><Txt v={kindLabel(r?.video_kind)} /></td>
              <td><Txt v={platformLabel(r?.platform)} /></td>
              <td><Txt v={routeLabel(r?.route)} /></td>
              <td><EndCell end={r?.end} /></td>
              <td className="adm-ins-num">{fmt(r?.seconds)}</td>
              <td className="adm-ins-num">{fmt(r?.minutes_used)}</td>
              <td className="adm-ins-num">{fmt(r?.claims)}</td>
            </tr>
          ))}
          empty="No sessions yet."
        />
      </Section>
    </>
  );
}

const factcheckIsEmpty = (d) => num(d.totals?.sessions) === 0 && list(d.groups).length === 0 && list(d.recent).length === 0;

function FactcheckSource({ state, onPeriod, onRetry }) {
  const { status, data } = state;
  let body;
  if (status === 'loading') {
    body = <p className="adm-lede" role="status">Loading…</p>;
  } else if (status === 'error' || !data) {
    body = (
      <div className="adm-card adm-ins-error" role="alert">
        <p>{LOAD_ERROR}</p>
        <button type="button" className="adm-btn tiny" onClick={onRetry}>Try again</button>
      </div>
    );
  } else if (factcheckIsEmpty(data)) {
    body = <p className="adm-lede" role="status">{FACTCHECK_EMPTY}</p>;
  } else {
    body = <FactcheckFigures data={data} />;
  }
  return (
    <>
      <PeriodSwitch periods={FACTCHECK_PERIODS} current={state.period} onPick={onPeriod} />
      {body}
    </>
  );
}

const FACTCHECK_INITIAL = { period: DEFAULT_FACTCHECK_PERIOD, status: 'loading', data: null };
const GOOGLE_INITIAL = { period: DEFAULT_GOOGLE_PERIOD, status: 'loading', data: null };
const SEARCH_INITIAL = { period: DEFAULT_SEARCH_PERIOD, status: 'loading', data: null };

export function InsightsView({
  tab, onTab, insights, realtime, onPeriod, onRetry,
  google = GOOGLE_INITIAL, search = SEARCH_INITIAL, onGooglePeriod = () => {}, onGoogleRetry = () => {}, onSearchPeriod = () => {}, onSearchRetry = () => {},
  factcheck = FACTCHECK_INITIAL, onFactcheckPeriod = () => {}, onFactcheckRetry = () => {},
}) {
  return (
    <>
      <h1 className="adm-h1">Insights</h1>
      <p className="adm-lede">Visitors, pages, paths and the sign-up funnel by campaign, from the site's own page views.</p>
      <div className="adm-filters adm-ins-tabs" role="group" aria-label="Insights source">
        {SUBTABS.map((t) => (
          <button key={t.id} type="button" className={`adm-chip${tab === t.id ? ' on' : ''}`} aria-pressed={tab === t.id} onClick={() => onTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'platform' ? (
        <>
          <Realtime realtime={realtime} />
          <PeriodSwitch periods={INSIGHTS_PERIODS} current={insights.period} onPick={onPeriod} />
          <PlatformFigures insights={insights} onRetry={onRetry} />
        </>
      ) : tab === 'analytics' ? (
        <GoogleSource kind="analytics" state={google} onPeriod={onGooglePeriod} onRetry={onGoogleRetry} />
      ) : tab === 'factcheck' ? (
        <FactcheckSource state={factcheck} onPeriod={onFactcheckPeriod} onRetry={onFactcheckRetry} />
      ) : (
        <GoogleSource kind="search" state={search} onPeriod={onSearchPeriod} onRetry={onSearchRetry} />
      )}
    </>
  );
}

// F490: a lazily loaded sub-tab (Google, and F496 Fact-check) reads nothing until it is first opened. The controller then reads the default period; leaving the
// sub-tab keeps the figures, and unmounting the page disposes the controller so a late answer changes nothing.
function useLazySource(load, initialPeriod, active) {
  const [state, setState] = useState({ period: initialPeriod, status: 'loading', data: null });
  const controller = useRef(null);
  useEffect(() => {
    if (!active || controller.current) return;
    const ctl = createInsightsController({ load, onChange: setState, initialPeriod });
    controller.current = ctl;
    ctl.select(initialPeriod);
  }, [active, load, initialPeriod]);
  useEffect(() => () => controller.current?.dispose(), []);
  return [state, (p) => controller.current?.select(p), () => controller.current?.retry()];
}

export function InsightsPage() {
  const [tab, setTab] = useState('platform');
  const [insights, setInsights] = useState({ period: DEFAULT_PERIOD, status: 'loading', data: null });
  const [realtime, setRealtime] = useState({ status: 'loading', data: null });
  const controller = useRef(null);

  useEffect(() => {
    const ctl = createInsightsController({ onChange: setInsights });
    controller.current = ctl;
    ctl.select(DEFAULT_PERIOD);
    return () => ctl.dispose();
  }, []);

  // F485: the live strip reads only while this sub-tab is shown; leaving it or the page stops the timer.
  useEffect(() => {
    if (tab !== 'platform') return undefined;
    const poller = createRealtimePoller({ onUpdate: setRealtime });
    poller.start();
    return () => poller.stop();
  }, [tab]);

  const [google, onGooglePeriod, onGoogleRetry] = useLazySource(loadGoogle, DEFAULT_GOOGLE_PERIOD, tab === 'analytics');
  const [search, onSearchPeriod, onSearchRetry] = useLazySource(loadSearch, DEFAULT_SEARCH_PERIOD, tab === 'search');

  const [factcheck, onFactcheckPeriod, onFactcheckRetry] = useLazySource(loadFactcheckSessions, DEFAULT_FACTCHECK_PERIOD, tab === 'factcheck');

  return (
    <InsightsView
      tab={tab}
      onTab={setTab}
      insights={insights}
      realtime={realtime}
      onPeriod={(p) => controller.current?.select(p)}
      onRetry={() => controller.current?.retry()}
      google={google}
      search={search}
      onGooglePeriod={onGooglePeriod}
      onGoogleRetry={onGoogleRetry}
      onSearchPeriod={onSearchPeriod}
      onSearchRetry={onSearchRetry}
      factcheck={factcheck}
      onFactcheckPeriod={onFactcheckPeriod}
      onFactcheckRetry={onFactcheckRetry}
    />
  );
}

export default InsightsPage;
