// F485: the admin "Insights" page (docs/specs/2026-12-01-admin-insights.md section 4). Platform shows live visitors, page views,
// paths and the sign-up funnel by campaign from our own events; Google Analytics and Search only say they are not connected.
// The view is a plain function of its inputs, so every state renders without a browser; the component wires it to the two
// controllers of insights.js, which hold the refresh and period rules.
//
// Page keys, sources and campaign names come from visitors' addresses. They are rendered as text only: never as markup and
// never as a link address. The server's error text is never shown; every failure is one fixed sentence.
import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_PERIOD, GOOGLE_ANALYTICS_URL, INSIGHTS_PERIODS, SEARCH_CONSOLE_URL,
  createInsightsController, createRealtimePoller, formatReadTime, stepPercent,
} from './insights.js';

export const LOAD_ERROR = 'The figures could not be loaded.';
export const EMPTY = 'No page views in this period yet.';
const REALTIME_ERROR = 'The live figures could not be read.';
const NOT_CONNECTED_TEXT = 'Figures appear here once the developer adds a Google service account with read access to the Analytics property (Search Console for Search).';

const SUBTABS = [
  { id: 'platform', label: 'Platform' },
  { id: 'analytics', label: 'Google Analytics' },
  { id: 'search', label: 'Search' },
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

function Table({ label, head, rows, empty }) {
  return (
    <div className="adm-table-wrap adm-ins-wrap">
      <table className="adm-table" aria-label={label}>
        <thead>
          <tr>{head.map((h, i) => <th key={h} scope="col" className={i > 0 ? 'adm-ins-num' : undefined}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.length ? rows : <tr><td className="adm-empty" colSpan={head.length}>{empty}</td></tr>}
        </tbody>
      </table>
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

function Days({ days }) {
  const rows = list(days);
  const max = Math.max(1, ...rows.map((d) => num(d?.views)));
  return (
    <div className="adm-dist" role="list" aria-label="Views by day">
      {rows.map((d, i) => (
        <div key={i} className="adm-ins-day" role="listitem">
          <span className="adm-ins-day-label">{String(d?.day ?? '')}</span>
          <div className="adm-bar"><i style={{ width: `${(100 * num(d?.views)) / max}%`, background: 'var(--adm-blue)' }} /></div>
          <b>{fmt(d?.views)}</b>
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

export function InsightsView({ tab, onTab, insights, realtime, onPeriod, onRetry }) {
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
          <div className="adm-seg adm-ins-periods" role="group" aria-label="Period">
            <span className="adm-seg-label">Period</span>
            {INSIGHTS_PERIODS.map((p) => (
              <button
                key={p.id}
                type="button"
                className="adm-btn ghost adm-seg-btn"
                aria-pressed={insights.period === p.id}
                onClick={() => onPeriod(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <PlatformFigures insights={insights} onRetry={onRetry} />
        </>
      ) : (
        <NotConnected kind={tab} />
      )}
    </>
  );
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

  return (
    <InsightsView
      tab={tab}
      onTab={setTab}
      insights={insights}
      realtime={realtime}
      onPeriod={(p) => controller.current?.select(p)}
      onRetry={() => controller.current?.retry()}
    />
  );
}

export default InsightsPage;
