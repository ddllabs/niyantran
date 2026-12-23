// F535 (DSN-4, DSN-6): on a phone a module table row is a card and its title is not a link to the source site, so a tap
// anywhere on the row opens the record; on a wider screen the title stays the source link.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({ index: 0, overrides: {}, phone: false }));
vi.mock('react', async (original) => ({ ...await original(),
  useState: (init) => { const i = hooks.index++; return [i in hooks.overrides ? hooks.overrides[i] : typeof init === 'function' ? init() : init, () => {}]; },
  useEffect: () => {}, useMemo: (fn) => fn(), useRef: (v) => ({ current: v }), useDeferredValue: (v) => v,
}));
vi.mock('../lib/supabaseClient.js', () => ({ supabase: null }));
vi.mock('../shell/backStack.js', async (original) => ({ ...await original(), phoneNow: () => hooks.phone }));
import DeskView from './DeskView.jsx';

const nodes = (tree) => { if (!tree || typeof tree !== 'object') return []; if (Array.isArray(tree)) return tree.flatMap(nodes); return [tree, ...nodes(tree.props?.children)]; };
const row = { title: 'Alpha bill on coastal regulation', source_url: 'https://example.org/articles/alpha', value: '', a: 'Alpha', b: 'Bravo', c: 'Charlie', d: 'Delta' };
const columns = ['title', 'value', 'a', 'b', 'c', 'd'].map((key) => ({ key, label: key === 'title' ? 'Title' : key.toUpperCase() }));
const render = (props = {}) => {
  hooks.index = 0;
  hooks.overrides = { 1: { key: '', dir: 'asc' }, 2: { ok: true, rows: [row, { ...row, title: 'Second', value: '7', source_url: '' }], columns, meta: {} }, 4: false };
  return nodes(DeskView({ featureName: 'Test feed', tier: 'test', selected: null, onSelect: vi.fn(), ...props }));
};
beforeEach(() => { hooks.phone = false; });

describe('a module table row on a phone (DSN-4)', () => {
  it('labels each detail cell, drops the empty one and numbers the rest so only three show', () => {
    hooks.phone = true;
    const firstRow = render().find((n) => n.type === 'tr' && n.props.onClick);
    const tds = nodes(firstRow).filter((n) => n.type === 'td');
    const byLabel = Object.fromEntries(tds.map((td) => [td.props['data-label'] ?? 'title', td.props]));
    expect(byLabel.title['data-label']).toBeUndefined();
    expect(byLabel.VALUE.className).toMatch(/\bis-empty\b/);
    expect(byLabel.VALUE['data-rank']).toBeUndefined();
    expect([byLabel.A, byLabel.B, byLabel.C, byLabel.D].map((p) => p['data-rank'])).toEqual([1, 2, 3, 4]);
  });
});

describe('the title of a row that opens the record (DSN-6)', () => {
  it('is plain text on a phone, so a tap reaches the row', () => {
    hooks.phone = true;
    const all = render();
    expect(all.filter((n) => n.type === 'a')).toEqual([]);
    expect(all.some((n) => n.props?.className === 'name-link')).toBe(true);
  });
  it('stays the source link, opening a new tab, on a wider screen', () => {
    hooks.phone = false;
    const links = render().filter((n) => n.type === 'a');
    expect(links).toHaveLength(1);
    expect(links[0].props.href).toBe(row.source_url);
    expect(links[0].props.target).toBe('_blank');
  });
});

it('hands the tapped bill to research without also selecting the row', () => {
  const onSelect = vi.fn();
  const props = { featureName: 'Bill Passage Probability Index', tier: 'national', onSelect };
  const action = node => node.props?.['aria-label'] === 'Ask AI about ' + row.title;
  expect(render(props).find(action)).toBeUndefined();
  const button = render({ ...props, billActions: true }).find(action);
  expect(button).toBeDefined();
  const opened = vi.fn();
  const win = new EventTarget();
  win.addEventListener('niy-ai-open', opened);
  vi.stubGlobal('window', win);
  try {
    const stopPropagation = vi.fn();
    button.props.onClick({ stopPropagation, currentTarget: { focus: vi.fn() } });
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
    expect(opened.mock.calls[0][0].detail).toEqual({ billCard: { row } });
  } finally { vi.unstubAllGlobals(); }
});
