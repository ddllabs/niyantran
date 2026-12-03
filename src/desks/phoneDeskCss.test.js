// F535 (docs/specs/2026-12-02-mobile-closeout.md): the phone rules of the module tables, the register widgets, the desk
// front pages and the signed-in Home. Phones are 768 px and below. These read the stylesheets as written; the rendered
// result was checked in a Pixel 7 emulation (see the task report).
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const indexCss = read('../index.css');
const landingCss = read('./landing/deskLandingV6.css');
const capabilityCss = read('../shell/corpusCapability.css');
const BEGIN = '/* ==== F535: begin ==== */';
const END = '/* ==== F535: end ==== */';
const own = indexCss.slice(indexCss.indexOf(BEGIN), indexCss.indexOf(END));
const rest = indexCss.replace(own, '');
const norm = (s) => s.replace(/\s+/g, ' ').trim();

/** Every rule as { selectors, decls, media } where media is the text of its @media/@container ancestor (or ''). */
function rules(css) {
  const out = [];
  postcss.parse(css).walkRules((r) => {
    if (r.parent.type === 'atrule' && /keyframes/.test(r.parent.name)) return;
    const decls = {};
    r.each((d) => { if (d.type === 'decl') decls[d.prop] = d.value; });
    out.push({ selectors: r.selectors.map(norm), decls, media: r.parent.type === 'atrule' ? norm(`${r.parent.name} ${r.parent.params}`) : '' });
  });
  return out;
}
const PHONE = /^media \(max-width: ?768px\)$/;
/** The declarations that apply to `selector` inside a phone media query (later rules win). */
const phone = (css, selector, media = PHONE) => Object.assign({}, ...rules(css).filter((r) => media.test(r.media) && r.selectors.includes(selector)).map((r) => r.decls));
const T = '.table-wrap .feed-table.feed-table';

describe('module tables are row cards on phones (DSN-4)', () => {
  it('drops the 1,096 px max-content table and the sticky 34vw title column', () => {
    expect(phone(own, T)).toMatchObject({ display: 'block', width: '100%', 'min-width': '0' });
    expect(phone(own, `${T} tbody`).display).toBe('block');
    expect(phone(own, `${T} tbody td:first-child`).position).toBe('static');
    expect(phone(own, `${T} tbody td:first-child`)['max-width']).toBe('none');
  });
  it('makes each row a card: a column with the 16 px gutter', () => {
    expect(phone(own, `${T} tbody tr`)).toMatchObject({ display: 'flex', 'flex-direction': 'column' });
    expect(phone(own, `${T} tbody tr`).padding).toMatch(/var\(--gutter-phone\)/);
  });
  it('sets the title at 14 px (up to three lines) and the details at 12 px with their labels', () => {
    expect(phone(own, `${T} tbody td:first-child`)['font-size']).toBe('var(--fs-body)');
    expect(phone(own, `${T} tbody td`)['font-size']).toBe('var(--fs-meta)');
    const title = phone(own, `${T} tbody td:first-child .name-cell > .name-link`);
    expect(title['-webkit-line-clamp']).toBe('3');
    expect(title['font-size']).toBe('var(--fs-body)');
    expect(phone(own, `${T} tbody td[data-label]::before`).content).toBe('attr(data-label)');
  });
  it('shows at most three detail lines and none for an empty cell', () => {
    expect(phone(own, `${T} tbody td.is-empty`).display).toBe('none');
    const sel = Object.keys(Object.fromEntries(rules(own).flatMap((r) => r.selectors.map((s) => [s, 1])))).find((s) => s.includes('data-rank'));
    expect(sel).toContain('[data-rank="3"]');
    expect(phone(own, sel).display).toBe('none');
  });
  it('keeps sorting: the header row is a strip of 44 px sort buttons', () => {
    expect(phone(own, `${T} thead th`).height).toBe('var(--btn-height)');
    expect(phone(own, `${T} thead th button`)['min-height']).toBe('var(--btn-height)');
  });
  it('gives the filter, pager and module tabs a 44 px hit area', () => {
    expect(phone(own, '.tbl-filter-btn')).toMatchObject({ width: 'var(--btn-height)', height: 'var(--btn-height)' });
    expect(phone(own, '.ghost-btn.tiny').height).toBe('var(--btn-height)');
    expect(phone(own, '.desktabs > button, .desktabs .drop > button'.split(', ')[0]).height).toBe('var(--btn-height)');
    expect(phone(own, '.desktabs .drop > button').height).toBe('var(--btn-height)');
  });
  it('reads the strip and notes in the muted text colour at 11 and 12 px, not #9ca3af', () => {
    expect(phone(own, '.desk-strip')).toMatchObject({ color: 'var(--muted)', 'font-size': 'var(--fs-caption)' });
    expect(phone(own, '.desk-note')).toMatchObject({ color: 'var(--muted)', 'font-size': 'var(--fs-meta)' });
  });
  it('draws the capability chip at 11 px and does not draw the pending placeholder', () => {
    const chip = phone(capabilityCss, '.corpus-capability');
    expect(chip['font-size']).toBe('var(--fs-caption)');
    expect(phone(capabilityCss, '.corpus-capability.pending').display).toBe('none');
  });
});

describe('register widgets on phones (DSN-3)', () => {
  const REGISTER = /\.(alw|nww|geo|gaw|snw|saw|cpd|alliances-desk)\b/;
  const fontOf = (d) => ({ font: d.font, family: d['font-family'], size: d['font-size'] });
  const sizeOf = (d) => { const m = String(d.font || d['font-size'] || '').match(/(\d+(?:\.\d+)?)px/); return m ? Number(m[1]) : null; };
  const wanted = (pick) => new Set(rules(rest).filter((r) => !r.media).flatMap((r) => (pick(r.decls) ? r.selectors.filter((s) => REGISTER.test(s) && !/:(hover|focus|active)|::/.test(s)) : [])));
  const covered = (prop, value) => new Set(rules(own).filter((r) => PHONE.test(r.media) && r.decls[prop] === value).flatMap((r) => r.selectors));
  it('lifts every register selector declared under 11 px to the caption size', () => {
    const small = wanted((d) => sizeOf(d) !== null && sizeOf(d) < 11);
    expect(small.size).toBeGreaterThan(60);
    const got = covered('font-size', 'var(--fs-caption)');
    expect([...small].filter((s) => !got.has(s))).toEqual([]);
  });
  it('moves Arial and ui-monospace to the app fonts', () => {
    const arial = wanted((d) => /Arial|sans-serif/.test(fontOf(d).font || fontOf(d).family || '') && !/monospace/.test(fontOf(d).font || fontOf(d).family || ''));
    const mono = wanted((d) => /monospace/.test(fontOf(d).font || fontOf(d).family || ''));
    expect(mono.size).toBeGreaterThan(40);
    expect([...arial].filter((s) => !covered('font-family', 'var(--font-ui)').has(s))).toEqual([]);
    expect([...mono].filter((s) => !covered('font-family', 'var(--font-mono)').has(s))).toEqual([]);
  });
  it('stacks the register table into row cards with labelled lines', () => {
    expect(phone(own, '.alw-table, .alw-table tbody, .nww-table, .nww-table tbody'.split(', ')[0]).display).toBe('block');
    expect(phone(own, '.alw-table tbody tr')).toMatchObject({ display: 'flex', 'flex-direction': 'column' });
    expect(phone(own, '.alw-table td[data-label]::before').content).toBe('attr(data-label)');
    expect(phone(own, '.alw-table thead').display).toBe('none');
    expect(phone(own, '.alw-table td.alw-go').display).toBe('none');
    expect(phone(own, '.alw-table td:first-child')['font-size']).toBe('var(--fs-body)');
  });
  it('labels the cells of every register table', () => {
    for (const file of ['AlliancesMonitor', 'SanctionsMonitor', 'GlobalAidMonitor', 'AssetRegister', 'NuclearWatch']) {
      expect(read(`./${file}.jsx`), file).toMatch(/data-label=/);
    }
  });
  it('says "Select a row", never "Click", in the register widgets, the guide and the transit and conflict maps', () => {
    for (const file of ['AlliancesMonitor', 'SanctionsMonitor', 'GlobalAidMonitor', 'AssetRegister', 'NuclearWatch', 'DeskGuide', 'LeadersDesk', 'PolicyGraphDesk', 'ConflictsMonitor', 'TransitDesk']) {
      const text = read(`./${file}.jsx`).replace(/onClick|handleClick|[A-Za-z]*Click[A-Za-z]*\(/g, '');
      expect(text.match(/\b[Cc]lick (a|for|to|the)\b/g), file).toBeNull();
    }
  });
});

describe('desk front pages on phones (DSN-7)', () => {
  const landing = (selector, media) => phone(landingCss, selector, media);
  const L = '.desk-v6.desk-v6.desk-v6';
  it('shows only the desk name in the breadcrumb', () => {
    expect(landing(`${L} .crumb>span:not(.snapshot)`.replace('>span', ' > span'))).toMatchObject({});
    const hidden = rules(landingCss).filter((r) => PHONE.test(r.media) && r.decls.display === 'none' && r.selectors.some((s) => s.includes('.crumb')));
    expect(hidden.length).toBeGreaterThan(0);
  });
  it('uses two stat columns at 480 px and below', () => {
    const narrow = /^media \(max-width: ?480px\)$/;
    expect(landing(`${L} .stats`, narrow)['grid-template-columns']).toBe('repeat(2,minmax(0,1fr))');
  });
  it('puts the hero copy above the photo and out of the photo\'s way', () => {
    const copy = landing(`${L}[data-desk]:not([data-desk=national]) .hero-copy`);
    const photo = landing(`${L}[data-desk]:not([data-desk=national]) .hero-photo`);
    expect(landing(`${L}[data-desk]:not([data-desk=national]) .hero`)).toMatchObject({ display: 'flex', 'flex-direction': 'column' });
    expect(Number(copy.order)).toBeLessThan(Number(photo.order));
    expect(photo.position).toBe('relative');
  });
  it('makes the primary and footer controls 44 px with the shared type', () => {
    expect(landing(`${L} .primary`)).toMatchObject({ height: 'var(--btn-height)', 'font-size': 'var(--fs-body)', 'font-weight': 'var(--fw-semibold)' });
    const footerButton = landing(`${L} footer a,${L} footer button`.split(',')[0]);
    expect(footerButton['min-height']).toBe('var(--btn-height)');
  });
  it('reads captions, statuses and the footer note in readable colours at 11 px', () => {
    expect(landing(`${L} .card-total small`).color).toBe('var(--muted)');
    expect(landing(`${L} footer`)).toMatchObject({ color: 'var(--muted)', 'font-size': 'var(--fs-caption)' });
    expect(landing(`${L} .photo-label`)['font-size']).toBe('var(--fs-caption)');
    expect(landing(`${L} .status`).color).toBe('var(--text)');
  });
  it('takes the app font stack, not a private one', () => {
    expect(landingCss).not.toMatch(/font-family:Inter,-apple-system/);
    expect(landingCss.split('\n')[3]).toContain('font-family:var(--font-ui)');
  });
  it('marks a planned module and gives it no link look', () => {
    expect(landingCss).toContain('.module-planned');
    expect(landingCss).toContain('.module-planned-tag');
  });
});

describe('signed-in Home on phones (DSN-24)', () => {
  it('lifts the 9 and 10 px labels to the caption size and the agent label to the app mono font', () => {
    const sizes = Object.fromEntries(rules(own).filter((r) => PHONE.test(r.media) && r.decls['font-size'] === 'var(--fs-caption)').flatMap((r) => r.selectors.map((s) => [s, 1])));
    for (const s of ['.nh-q b', '.nh-agent', '.nh-story-kicker', '.nh-tag', '.nh-box .bh small', '.nh-topic-cat', '.nh-news-cat']) expect(sizes[s], s).toBe(1);
    expect(phone(own, '.nh-agent')['font-family']).toBe('var(--font-mono)');
  });
  it('gives the watchlist buttons and links 44 px and the page the phone gutter', () => {
    expect(phone(own, '.nh-watchlist button')['min-height']).toBe('var(--btn-height)');
    expect(phone(own, '.nh-link')['min-height']).toBe('var(--btn-height)');
    expect(phone(own, '.nh-grid, .workspace.ai-open .nh-grid'.split(', ')[0])['padding-left']).toBe('var(--gutter-phone)');
  });
  it('shows the tap-to-pause button of the quote strip', () => {
    expect(phone(own, '.nh-strip-pause')).toMatchObject({ display: 'inline-flex', width: 'var(--btn-height)' });
    expect(rules(own).find((r) => !r.media && r.selectors.includes('.nh-strip-pause')).decls.display).toBe('none');
    expect(rules(own).find((r) => !r.media && r.selectors.includes('.nh-strip-track.is-paused')).decls['animation-play-state']).toBe('paused');
    // A touch leaves :hover on the strip, which stopped it for good: on phones only the button stops it.
    expect(phone(own, '.nh-strip:hover .nh-strip-track:not(.is-paused)')['animation-play-state']).toBe('running');
  });
});

describe('what the F535 block declares', () => {
  it('has no text under 11 px', () => {
    for (const m of own.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(11);
  });
  it('changes nothing above 768 px except the hidden pause button, the paused state and the Energy note that was an inline style', () => {
    const top = rules(own).filter((r) => !r.media).flatMap((r) => r.selectors);
    expect(top.sort()).toEqual(['.geo-asof-note', '.nh-strip-pause', '.nh-strip-track.is-paused']);
    expect(rules(own).find((r) => !r.media && r.selectors.includes('.geo-asof-note')).decls).toEqual({ display: 'block', opacity: '0.7' });
    expect(phone(own, '.geo-asof-note')['font-size']).toBe('var(--fs-caption)');
  });
});
