import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import WorkSurface, { AskAboutDocument, currentDocumentState, resolveViewer } from './WorkSurface.jsx';
import { isReadableCitation, sanitizeCitation } from './CitationBubble.jsx';

const handedProps = vi.hoisted(() => []);
// The real viewer loads data in effects; this stand-in shows exactly what WorkSurface hands it.
vi.mock('./page-viewer/PageViewer.jsx', () => ({
  default: (props) => {
    handedProps.push(props);
    return <div className="viewer-probe" data-citation={JSON.stringify(props.citation)} />;
  },
}));

const PDF_PAGE = {
  id: 3, kind: 'text', chunk_id: 'c3', document_id: 'd3', title: 'The Anti-Doping Bill, 2025',
  char_from: 100, char_to: 180, text_hash: 'h3', source_kind: 'pdf_page', page_number: 4, extract_hash: 'x1',
  boxes: [
    { page: 4, x0: 0.1, y0: 0.2, x1: 0.6, y1: 0.3 },
    { page: 4, x0: 0.1, y0: 0.2, x1: 1.4, y1: 0.3 },
    { page: 4, x0: 0.5, y0: 0.2, x1: 0.1, y1: 0.3, extra: '<script>' },
  ],
  section: { heading: 'Chapter II', note: 42, evil: '<img>' },
};
const LEGACY = {
  id: 1, kind: 'text', chunk_id: 'c1', document_id: 'd1', title: 'The Delimitation Bill, 2026',
  char_from: 0, char_to: 40, text_hash: 'h', source_kind: 'document',
};
const ROW = {
  id: 2, kind: 'row', tier: 'national', feature: 'Bill Passage Probability Index', row_key: 'k', title: 'THE DELIMITATION BILL, 2026.',
  row_snapshot: { bill_name: 'THE DELIMITATION BILL, 2026.' }, snapshot_at: '2026-09-07T18:02:04.432Z',
};

const settle = () => new Promise(r => setTimeout(r, 0));

describe('resolveViewer: the single sanitising point', () => {
  it('sanitises the open source: a box past the page edge or inverted is dropped, the section cleaned', () => {
    const { source, reader } = resolveViewer({ kind: 'text', source: PDF_PAGE }, []);
    expect(reader).toBe('page');
    expect(source.boxes).toEqual([{ page: 4, x0: 0.1, y0: 0.2, x1: 0.6, y1: 0.3 }]);
    expect(source.section).toEqual({ heading: 'Chapter II' });
  });

  it('sanitises every entry of the source list the reader can open from', () => {
    const { sources } = resolveViewer({ kind: 'list' }, [PDF_PAGE, LEGACY, { kind: 'text', title: 'BAD' }]);
    expect(sources).toHaveLength(2);
    expect(sources[0].boxes).toHaveLength(1);
    expect(sources[0].section).toEqual({ heading: 'Chapter II' });
  });

  it('routes legacy text to the reader, rows to the record, and refuses an unreadable source', () => {
    expect(resolveViewer({ kind: 'text', source: LEGACY }, []).reader).toBe('text');
    expect(resolveViewer({ kind: 'row', source: ROW }, []).reader).toBe('row');
    const noPage = resolveViewer({ kind: 'text', source: { ...PDF_PAGE, page_number: undefined } }, []);
    expect(noPage).toMatchObject({ invalid: true, source: null, reader: null });
    expect(resolveViewer({ kind: 'list' }, []).reader).toBeNull();
  });
});

describe('WorkSurface branching', () => {
  it('opens a pdf_page citation in the lazy page viewer, which suspends behind a placeholder first', async () => {
    const first = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source: PDF_PAGE }} />);
    expect(first).toContain('Loading the page viewer…');
    expect(first).not.toContain('aria-label="Cited source"');
    expect(first).toContain('Ask about this document');

    await settle();
    const viewer = { kind: 'text', source: PDF_PAGE };
    const loaded = renderToStaticMarkup(<WorkSurface viewer={viewer} />);
    expect(handedProps.at(-1).revealRequest).toBe(viewer);
    const probe = /data-citation="([^"]*)"/.exec(loaded);
    expect(probe).not.toBeNull();
    const handed = JSON.parse(probe[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
    expect(handed.boxes).toEqual([{ page: 4, x0: 0.1, y0: 0.2, x1: 0.6, y1: 0.3 }]);
    expect(handed.section).toEqual({ heading: 'Chapter II' });
    expect(handed.page_number).toBe(4);
  });

  // F116: the reader's title says which version is open; an unknown role is dropped when sanitised.
  it('names the version beside the title, and drops an unknown role', () => {
    const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source: { ...LEGACY, document_role: 'as_passed_lok_sabha' } }} />);
    expect(html).toContain('<small class="ai-work-version">As passed by Lok Sabha</small>');
    expect(resolveViewer({ kind: 'text', source: { ...LEGACY, document_role: 'forged' } }).source).not.toHaveProperty('document_role');
    expect(renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source: LEGACY }} />)).not.toContain('ai-work-version');
  });

  it('keeps legacy text citations on SourceReader, unchanged', () => {
    const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source: LEGACY }} />);
    expect(html).toContain('aria-label="Cited source"');
    expect(html).not.toContain('Loading the page viewer');
    expect(html).not.toContain('viewer-probe');
  });

  it('keeps row citations on RowSource', () => {
    const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'row', source: ROW }} />);
    expect(html).toContain('as captured on 2026-09-07');
    expect(html).not.toContain('viewer-probe');
  });
});

// Revision 5 point 2: "← Back" and the close control ("Close citation") close the citation only.
describe('WorkSurface closing controls', () => {
  const closeTag = html => html.match(/<button[^>]*aria-label="Close citation"[^>]*>[^<]*<\/button>/g) || [];

  it('has "← Back" and one visible ✕ named and titled "Close citation", for every reader', () => {
    for (const viewer of [{ kind: 'text', source: LEGACY }, { kind: 'row', source: ROW }, { kind: 'list' }]) {
      const html = renderToStaticMarkup(<WorkSurface viewer={viewer} onClose={() => {}} />);
      expect(html).toContain('← Back');
      expect(html).toContain('aria-label="Back to the answer"');
      const tags = closeTag(html);
      expect(tags).toHaveLength(1);
      expect(tags[0]).toContain('title="Close citation"');
      expect(tags[0]).toContain('>✕</button>');
    }
  });

  it('the text reader no longer draws a second close control of its own', () => {
    const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source: LEGACY }} onClose={() => {}} />);
    expect(html).not.toContain('Close reader');
  });

  it('the page viewer gets onDocumentState and no close control of its own', async () => {
    renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source: PDF_PAGE }} onClose={() => {}} />);
    await settle();
    handedProps.length = 0;
    renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source: PDF_PAGE }} onClose={() => {}} />);
    expect(handedProps).toHaveLength(1);
    expect(typeof handedProps[0].onDocumentState).toBe('function');
    expect(handedProps[0].onClose).toBeUndefined();
  });
});

// Revision 5 point 4 (F45): Ask is disabled, with the reason as its tooltip, for a gone or not-live document.
describe('AskAboutDocument and the document state', () => {
  const ask = (props) => renderToStaticMarkup(<AskAboutDocument citation={LEGACY} locked={false} onAsk={() => {}} {...props} />);
  const disabled = html => /<button[^>]*disabled=""/.test(html);
  const title = html => /title="([^"]*)"/.exec(html)?.[1];

  it('is disabled with "no longer available" when the document is gone', () => {
    const html = ask({ documentState: 'gone' });
    expect(disabled(html)).toBe(true);
    expect(title(html)).toBe('This document is no longer available');
  });

  it('is disabled with "still processing" when the document is not live', () => {
    const html = ask({ documentState: 'not_live' });
    expect(disabled(html)).toBe(true);
    expect(title(html)).toBe('This document is still processing');
  });

  it('the document reason wins over a running answer', () => {
    expect(title(ask({ documentState: 'gone', locked: true }))).toBe('This document is no longer available');
  });

  it('stays enabled for ok, unknown and the soft states', () => {
    for (const documentState of [undefined, null, 'ok', 'stale', 'text_only', 'unknown_freshness', 'no_page_text']) {
      const html = ask({ documentState });
      expect(disabled(html)).toBe(false);
      expect(title(html)).toBe('Attach this document so the next questions search only it');
    }
  });

  it('keeps today\'s reason while an answer runs', () => {
    const html = ask({ locked: true });
    expect(disabled(html)).toBe(true);
    expect(title(html)).toBe('Available when the current answer has finished');
  });

  it('the reported state belongs to one source and resets when the source changes', () => {
    const record = { key: 'd3:c3', state: 'gone' };
    expect(currentDocumentState(record, 'd3:c3')).toBe('gone');
    expect(currentDocumentState(record, 'd1:c1')).toBeNull();
    expect(currentDocumentState(null, 'd3:c3')).toBeNull();
  });
});

// F130 T4b: web sources are not citations. They open their own viewer and never reach the citation paths.
describe('web sources viewer', () => {
  const PAGES = [
    { url: 'https://www.rbi.org.in/press?id=1', title: 'RBI press release', domain: 'rbi.org.in', cited: true },
    { url: 'https://pib.gov.in/x', title: 'PIB note', domain: 'pib.gov.in', cited: false },
  ];
  const WEB = { kind: 'web', pages: PAGES, messageId: 'a1' };
  const viewer = { kind: 'web', source: WEB };

  it('resolveViewer recognises kind web before the citation check: reader web, never invalid, pages kept', () => {
    const r = resolveViewer(viewer, []);
    expect(r.reader).toBe('web');
    expect(r.invalid).toBe(false);
    expect(r.source).toBeNull();
    expect(r.pages).toEqual(PAGES);
    expect(r.searches).toBeNull();
  });

  it('keeps the turn\'s search count for the list, and only a positive whole number (F193)', () => {
    expect(resolveViewer({ kind: 'web', source: { ...WEB, searches: 3 } }, []).searches).toBe(3);
    for (const searches of [0, -1, 1.5, '3', null]) expect(resolveViewer({ kind: 'web', source: { ...WEB, searches } }, []).searches).toBeNull();
    expect(renderToStaticMarkup(<WorkSurface viewer={{ kind: 'web', source: { ...WEB, searches: 2 } }} />)).toContain('2 searches · ');
  });

  it('drops malformed pages: a non-http(s) URL, a missing URL, a non-object', () => {
    const r = resolveViewer({ kind: 'web', source: { ...WEB, pages: [...PAGES, { url: 'javascript:alert(1)', title: 'x' }, { title: 'no url' }, null, { url: 'data:text/html,x', title: 'd' }] } }, []);
    expect(r.pages.map(p => p.url)).toEqual(PAGES.map(p => p.url));
    expect(r.reader).toBe('web');
    expect(r.invalid).toBe(false);
  });

  it('a web source with no usable pages is still the web viewer, with an empty list', () => {
    const r = resolveViewer({ kind: 'web', source: { kind: 'web', pages: undefined } }, []);
    expect(r).toMatchObject({ reader: 'web', invalid: false, pages: [] });
  });

  it('other viewers carry no pages', () => {
    expect(resolveViewer({ kind: 'row', source: ROW }, []).pages).toEqual([]);
    expect(resolveViewer({ kind: 'list' }, []).pages).toEqual([]);
  });

  it('renders the sources list inside the usual viewer chrome, with no Ask about this document and no citation reader', () => {
    const html = renderToStaticMarkup(<WorkSurface viewer={viewer} sources={[LEGACY]} onClose={() => {}} />);
    expect(html).toContain('Web sources searched');
    expect(html).toContain('RBI press release');
    expect(html).toContain('href="https://pib.gov.in/x"');
    expect(html).toContain('aria-label="Back to the answer"');
    // The web list is not a citation, so its close control says what it closes.
    expect(html.match(/<button[^>]*aria-label="Close web sources"[^>]*title="Close web sources"[^>]*>✕<\/button>/g)).toHaveLength(1);
    expect(html).not.toContain('Close citation');
    expect(html).not.toContain('Ask about this document');
    expect(html).not.toContain('This source is unavailable');
    expect(html).not.toContain('aria-label="Cited source"');
    expect(html).not.toContain('ai-work-sources');
    expect(html).not.toContain('This answer cites no sources yet');
  });

  it('never renders a link for a page that is not http(s), even when it reaches the viewer', () => {
    const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'web', source: { ...WEB, pages: [{ url: 'javascript:alert(1)', title: 'Click me', domain: 'evil.example' }] } }} />);
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('Click me');
  });

  it('a web source is not a citation: isReadableCitation refuses it and the citation list ignores it', () => {
    expect(isReadableCitation(WEB)).toBe(false);
    expect(resolveViewer({ kind: 'list' }, [WEB, LEGACY]).sources).toHaveLength(1);
  });
});

// ---- F332: the publisher in the evidence bar -----------------------------------------------------------------------

describe('the publisher in the evidence bar (F332)', () => {
  const RBI = 'Reserve Bank of India';
  const CSS = readFileSync(new URL('./research.css', import.meta.url), 'utf8');
  const OVERLAY_CSS = readFileSync(new URL('../shell/panel-overlay.css', import.meta.url), 'utf8');
  const REGULATORY = { ...LEGACY, desk_feature: 'Regulatory Body Watch (RBI SEBI TRAI CCI)', publisher: RBI };
  const REGULATORY_PAGE = { ...PDF_PAGE, desk_feature: 'Regulatory Body Watch (RBI SEBI TRAI CCI)', publisher: RBI };
  // The max-width: 480px block of research.css, bounded at its first closing brace on its own line.
  const MEDIA_START = CSS.indexOf('@media (max-width: 480px)');
  const MEDIA_CSS = MEDIA_START < 0 ? '' : CSS.slice(MEDIA_START, CSS.indexOf('\n}', MEDIA_START));
  const bar = html => html.slice(html.indexOf('<div class="ai-work-bar'), html.indexOf('<div class="ai-work-body">'));
  const rule = (css, selector) => {
    const found = css.match(new RegExp(`(?:^|\\})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'm'));
    return found ? found[1] : '';
  };

  it('puts the publisher on a second line under the title, for the text reader and the page viewer', () => {
    for (const source of [REGULATORY, REGULATORY_PAGE]) {
      const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source }} onClose={() => {}} />);
      expect(bar(html)).toContain(`<span class="ai-work-heading"><span class="ai-work-title">${source.title}</span><span class="ai-work-publisher">Published by ${RBI}</span></span>`);
    }
  });

  it('marks a bar that has a publisher, and only that bar, so the narrow layout can give the heading its own row', () => {
    for (const source of [REGULATORY, REGULATORY_PAGE]) {
      const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source }} onClose={() => {}} />);
      expect(html).toContain('<div class="ai-work-bar has-publisher">');
    }
    const plain = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source: LEGACY }} onClose={() => {}} />);
    expect(plain).toContain('<div class="ai-work-bar">');
    expect(plain).not.toContain('has-publisher');
  });

  const G = 'auto minmax\\(0, auto\\) minmax\\(min-content, 1fr\\) auto';
  // The two F341 container blocks, bounded at their closing brace on its own line, and the sheet without them.
  const block = query => { const at = CSS.indexOf(query); return at < 0 ? '' : CSS.slice(at, CSS.indexOf('\n}', at)); };
  const BLOCK_560 = block('@container (max-width: 560px)');
  const BLOCK_420 = block('@container (max-width: 420px)');
  const TOP_LEVEL = CSS.replace(BLOCK_560, '').replace(BLOCK_420, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const BASE_BAR = CSS.search(/^\.ai-work-bar \{/m);

  // F332 + F341: the placement rules are written once, at top level (grid-area and justify-self are inert on flex items), and
  // shared by the has-publisher bar and the narrow container blocks.
  it('F332: a bar with a publisher is a grid at every width, in the stylesheet and not in a media query; the controls share one set of placement rules', () => {
    expect(MEDIA_START).toBeGreaterThanOrEqual(0);
    expect(MEDIA_CSS).not.toContain('has-publisher');
    for (const [, selector, body] of MEDIA_CSS.matchAll(/([^{}]*\.ai-work-bar[^{}]*)\{([^{}]*)\}/g)) expect(body, selector.trim()).not.toMatch(/display|grid/);
    const bar = rule(CSS, '.ai-work-bar.has-publisher');
    expect(bar).toMatch(/display:\s*grid/);
    expect(bar).toMatch(new RegExp(`grid-template-columns:\\s*${G}\\s*;`));
    expect(rule(CSS, '.ai-work-bar > .ai-work-back')).toMatch(/grid-area:\s*1 \/ 1\s*;/);
    expect(rule(CSS, '.ai-work-bar > .ai-work-version')).toMatch(/grid-area:\s*1 \/ 2\s*;/);
    expect(rule(CSS, '.ai-work-bar > .ai-work-close')).toMatch(/grid-area:\s*1 \/ 4\s*;/);
    // Ask sits in the shrinking column, so its label wraps instead of pushing Close off row 1.
    const ask = rule(CSS, '.ai-work-bar > .ai-work-ask');
    expect(ask).toMatch(/grid-area:\s*1 \/ 3\s*;/);
    expect(ask).toMatch(/justify-self:\s*end/);
    expect(ask).not.toMatch(/nowrap/);
    // The heading (publisher present) and the bare title (none) take the full-width second row.
    expect(rule(CSS, '.ai-work-bar > .ai-work-heading, .ai-work-bar > .ai-work-title')).toMatch(/grid-area:\s*2 \/ 1 \/ 3 \/ -1\s*;/);
    // No flex wrapping and no reordering in any rule that names the bar.
    for (const [, selector, body] of CSS.matchAll(/([^{}]*\.ai-work-bar[^{}]*)\{([^{}]*)\}/g)) {
      expect(body, selector.trim()).not.toMatch(/flex-wrap/);
      expect(body, selector.trim()).not.toMatch(/(?<![-\w])order:/);
    }
    // The bar without a publisher keeps its Ask rule.
    expect(rule(CSS, '.ai-work-ask')).toMatch(/flex:\s*none/);
    expect(rule(CSS, '.ai-work-ask')).toMatch(/margin-left:\s*auto/);
  });

  it('F341: the surface is an inline-size container sized only by its parent: one position (absolute), inset 0, no width', () => {
    const surface = rule(CSS, '.ai-work-surface');
    expect(surface).toMatch(/container-type:\s*inline-size\s*;/);
    expect(surface.match(/(?<![-\w])position:/g)).toHaveLength(1);
    expect(surface).toMatch(/(?<![-\w])position:\s*absolute\s*;/);
    expect(surface).toMatch(/(?<![-\w])inset:\s*0\s*;/);
    expect(surface).not.toMatch(/(?<![-\w])width:/);
  });

  it('F341: both container blocks exist, come after the base bar rule, and name no has-publisher and no media query', () => {
    expect(BASE_BAR).toBeGreaterThanOrEqual(0);
    for (const [name, text] of [['560', BLOCK_560], ['420', BLOCK_420]]) {
      expect(text, name).not.toBe('');
      expect(CSS.indexOf(text), name).toBeGreaterThan(BASE_BAR);
      expect(text, name).not.toContain('has-publisher');
      expect(text, name).not.toContain('@media');
      expect(text, name).not.toMatch(/flex-wrap/);
      expect(text, name).not.toMatch(/(?<![-\w])order:/);
    }
  });

  it('F341: at 560px and under a bar with a version label is a two-row grid; at 420px and under every bar is', () => {
    const labelled = '.ai-work-bar:has(> .ai-work-version)';
    expect(rule(BLOCK_560, labelled)).toMatch(/display:\s*grid\s*;/);
    expect(rule(BLOCK_560, labelled)).toMatch(new RegExp(`grid-template-columns:\\s*${G}\\s*;`));
    expect(rule(BLOCK_420, '.ai-work-bar')).toMatch(/display:\s*grid\s*;/);
    expect(rule(BLOCK_420, '.ai-work-bar')).toMatch(new RegExp(`grid-template-columns:\\s*${G}\\s*;`));
    expect(BLOCK_420).not.toContain(':has(');
  });

  it('F341: contain: inline-size is on the bare title only inside the container blocks, and only where the bar is a grid', () => {
    expect(rule(BLOCK_560, '.ai-work-bar:has(> .ai-work-version) > .ai-work-title')).toMatch(/contain:\s*inline-size\s*;/);
    expect(rule(BLOCK_420, '.ai-work-bar > .ai-work-title')).toMatch(/contain:\s*inline-size\s*;/);
    // In a flex bar it would collapse the title to 0px.
    expect(TOP_LEVEL).not.toMatch(/contain:\s*inline-size/);
  });

  it('F341: the version label may wrap in a grid row', () => {
    const version = rule(CSS, '.ai-work-bar > .ai-work-version');
    expect(version).toMatch(/min-width:\s*0\s*;/);
    expect(version).toMatch(/white-space:\s*normal\s*;/);
  });

  it('F341: wide, the bar is still a single flex row', () => {
    expect(rule(CSS, '.ai-work-bar')).toMatch(/display:\s*flex/);
    expect(rule(CSS, '.ai-work-bar')).not.toMatch(/grid/);
  });

  it('leaves the controls in their DOM order: no stylesheet sets order on Back, the version label, Ask or Close', () => {
    for (const [name, css] of [['research.css', CSS], ['panel-overlay.css', OVERLAY_CSS]]) {
      for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (/\.ai-work-(back|ask|version|close)\b/.test(selector)) expect(body, `${name}: ${selector.trim()}`).not.toMatch(/(?<![-\w])order:/);
      }
    }
    expect(rule(OVERLAY_CSS, '.ai-work-close')).toMatch(/flex:\s*none/);
  });

  it('shows the publisher with no original file link, and offers no "Open file"', () => {
    const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source: REGULATORY }} onClose={() => {}} />);
    expect(html).toContain(`Published by ${RBI}`);
    expect(html).not.toContain('Open file');
    expect(REGULATORY.file_url).toBeUndefined();
  });

  it('a citation without a publisher keeps the bar it had: the title is not wrapped', () => {
    const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source: LEGACY }} onClose={() => {}} />);
    expect(bar(html)).toContain('<span class="ai-work-title">The Delimitation Bill, 2026</span>');
    expect(html).not.toContain('ai-work-heading');
    expect(html).not.toContain('ai-work-publisher');
    expect(html).not.toContain('Published by');
  });

  it('sanitizeCitation keeps a valid publisher and drops one that is not; readability never depends on it', () => {
    expect(sanitizeCitation({ ...LEGACY, publisher: RBI }).publisher).toBe(RBI);
    for (const bad of [{}, 7, '', '   ', 'x'.repeat(500), 'x'.repeat(81), 'ref:abc123-1', 'A\nB', 'A‮B', 'A​B', ['x'], null, true]) {
      const out = sanitizeCitation({ ...LEGACY, publisher: bad });
      expect(out, JSON.stringify(bad)).not.toHaveProperty('publisher');
      expect(isReadableCitation({ ...LEGACY, publisher: bad })).toBe(true);
    }
    expect(isReadableCitation({ ...LEGACY, publisher: RBI })).toBe(true);
    expect(Object.hasOwn(sanitizeCitation(LEGACY), 'publisher')).toBe(false);
    // The viewer resolves the same way: the open source and the listed sources are sanitised.
    expect(resolveViewer({ kind: 'text', source: { ...LEGACY, publisher: {} } }, []).source).not.toHaveProperty('publisher');
    expect(resolveViewer({ kind: 'list' }, [{ ...LEGACY, publisher: 'x'.repeat(500) }, { ...PDF_PAGE, publisher: RBI }]).sources.map(s => s.publisher)).toEqual([undefined, RBI]);
    const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source: { ...LEGACY, publisher: 'x'.repeat(500) } }} onClose={() => {}} />);
    expect(html).not.toContain('Published by');
    expect(html).toContain('aria-label="Cited source"');
  });

  it('the source list names the publisher on each entry that has one', () => {
    const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'list' }} sources={[REGULATORY, LEGACY]} onClose={() => {}} />);
    expect(html).toContain(`<small>Regulatory Body Watch (RBI SEBI TRAI CCI) · Published by ${RBI}</small>`);
    expect(html).toContain('<small>Document</small>');
  });

  it('a web source never shows a publisher, whatever the page carries', () => {
    const web = { kind: 'web', messageId: 'a1', pages: [{ url: 'https://www.rbi.org.in/press?id=1', title: 'RBI press release', domain: 'rbi.org.in', cited: true, publisher: RBI }] };
    const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'web', source: web }} onClose={() => {}} />);
    expect(html).toContain('RBI press release');
    expect(html).not.toContain('Published by');
    expect(html).not.toContain('ai-work-publisher');
  });

  // 375 px: the bar must leave the close control room. A real browser check is the supervisor's; here the markup and the
  // stylesheet are held to what keeps it visible: the heading is the one flexible item, truncates, and adds no fixed width.
  it('keeps the close control as the last, fixed-size item of the bar, beside a long title and a long publisher', () => {
    const long = { ...REGULATORY, title: 'Master Direction on Know Your Customer norms for all regulated entities '.repeat(6), publisher: 'x'.repeat(80) };
    const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source: long }} onClose={() => {}} />);
    const b = bar(html);
    expect(b.endsWith('✕</button></div>')).toBe(true);
    expect(b.match(/aria-label="Close citation"/g)).toHaveLength(1);
    expect(b.indexOf('ai-work-heading')).toBeLessThan(b.indexOf('ai-work-ask'));
    expect(b.indexOf('ai-work-ask')).toBeLessThan(b.indexOf('ai-work-close'));
    const heading = rule(CSS, '.ai-work-heading');
    const publisher = rule(CSS, '.ai-work-publisher');
    expect(heading).toMatch(/flex:\s*1 1 auto/);
    expect(heading).toMatch(/min-width:\s*0/);
    expect(heading).toMatch(/display:\s*grid/);
    expect(publisher).toMatch(/min-width:\s*0/);
    // The publisher is never cut off: it wraps onto as many lines as it needs.
    expect(publisher).not.toMatch(/overflow:\s*hidden/);
    expect(publisher).not.toMatch(/text-overflow/);
    expect(publisher).not.toMatch(/white-space:\s*nowrap/);
    expect(publisher).toMatch(/overflow-wrap:\s*anywhere/);
    expect(publisher).toMatch(/font-size:\s*12px/);
    // The title keeps its one-line ellipsis.
    expect(rule(CSS, '.ai-work-title')).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule(CSS, '.ai-work-title')).toMatch(/white-space:\s*nowrap/);
    for (const css of [heading, publisher, ...[...CSS.matchAll(/([^{}]*\.ai-work-bar\s*[>.:][^{}]*)\{([^{}]*)\}/g)].map(r => r[2])]) expect(css).not.toMatch(/flex:\s*none|flex-shrink:\s*0|(?<![-\w])width:\s*\d/);
    // The close control keeps its fixed 28 px box.
    expect(rule(OVERLAY_CSS, '.ai-work-close')).toMatch(/flex:\s*none/);
    expect(rule(OVERLAY_CSS, '.ai-work-close')).toMatch(/width:\s*28px/);
  });
});

describe('F457: a private file citation opens the private file viewer', () => {
  const PRIVATE = {
    id: 2, kind: 'text', chunk_id: 'c2', document_id: 'f2', file_id: 'f2', source_origin: 'private', title: 'audit.pdf',
    char_from: 0, char_to: 0, text_hash: 'h2', source_kind: 'document', page_number: 2,
  };

  it('routes it to the private reader; F552: a private pdf_page citation with a page opens in the page viewer', () => {
    expect(resolveViewer({ kind: 'text', source: PRIVATE }, []).reader).toBe('private');
    expect(resolveViewer({ kind: 'text', source: { ...PRIVATE, source_kind: 'pdf_page', char_to: 40 } }, []).reader).toBe('page');
    // A pdf_page citation without a usable page is not readable at all; it never reaches the page viewer.
    expect(resolveViewer({ kind: 'text', source: { ...PRIVATE, source_kind: 'pdf_page', page_number: 0 } }, []).reader).toBe(null);
    // Public documents keep their readers.
    expect(resolveViewer({ kind: 'text', source: LEGACY }, []).reader).toBe('text');
    expect(resolveViewer({ kind: 'text', source: PDF_PAGE }, []).reader).toBe('page');
  });

  it('renders the private viewer (lazily), not the public text reader', () => {
    const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source: PRIVATE }} />);
    expect(html).toContain('Loading the file viewer');
    expect(html).not.toContain('ai-reader-file');
  });

  it('F552: renders the page viewer (lazily) for a private page citation, not the private reader', () => {
    const html = renderToStaticMarkup(<WorkSurface viewer={{ kind: 'text', source: { ...PRIVATE, source_kind: 'pdf_page', char_to: 40 } }} />);
    // The page viewer is the module mocked as the probe above; the private reader would show its own loading line.
    expect(html).toContain('class="viewer-probe"');
    expect(html).toContain('&quot;source_origin&quot;:&quot;private&quot;');
    expect(html).not.toContain('Loading the file viewer');
  });
});
