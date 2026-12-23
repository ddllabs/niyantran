import { afterEach, expect, it, vi } from 'vitest';
import { elements, harness } from './hookHarness.js';

vi.mock('react', async actual => ({ ...await actual(), ...harness.patch() }));
const { default: DeskCatalogueSearch } = await import('./DeskCatalogueSearch.jsx');

afterEach(() => {
  harness.unmount();
  harness.refFactory = null;
  vi.unstubAllGlobals();
});

it.each([false, true])('keeps Documents and restores its scroll and focus unless the desk changed (%s)', changed => {
  const win = new EventTarget();
  win.location = { hash: '#/home' };
  win.matchMedia = () => ({ matches: true });
  vi.stubGlobal('window', win);
  const doc = new EventTarget();
  doc.getElementById = () => null;
  vi.stubGlobal('document', doc);
  const dialog = { showModal: vi.fn(), close: vi.fn(), querySelector: () => null, scrollTop: 340 };
  const refs = [{ focus: vi.fn() }, dialog, { focus: vi.fn() }];
  harness.reset();
  harness.refFactory = () => refs.shift() ?? null;
  const search = { focus: vi.fn() };
  const phoneSearchRef = { current: search };
  const render = aiOpen => [...elements(harness.render(DeskCatalogueSearch, {
    recordTabs: [{ id: 'national' }], identity: 'reader', canAsk: true, aiOpen, phoneSearchRef,
  }))];
  render(false).find(node => node.props.className === 'catalogue-open').props.onClick();
  render(false).find(node => node.props.children === 'Documents').props.onClick();
  const documents = render(false).find(node => node.props.collections);
  const opened = vi.fn();
  win.addEventListener('niy-ai-open', opened);
  const button = { focus: vi.fn() };
  const result = { title: 'Water Bill', document_id: '58feec61-3eac-4705-b060-25d477aec089', chunk_id: 'span', excerpt: 'unverified' };
  documents.props.onAskBill(result, button);
  expect(opened).toHaveBeenCalledOnce();
  expect(opened.mock.calls[0][0].detail.billCard).toMatchObject({ document_id: result.document_id, chunk_id: 'span' });
  expect(opened.mock.calls[0][0].detail.billCard).not.toHaveProperty('excerpt');
  expect(dialog.close).toHaveBeenCalledOnce();
  expect(render(true).find(node => node.props.collections).type).toBe(documents.type);
  dialog.scrollTop = 0;
  if (changed) win.location.hash = '#/another';
  const returned = render(false);
  if (changed) {
    expect(dialog.showModal).toHaveBeenCalledOnce();
    expect(returned.some(node => node.type === 'dialog')).toBe(false);
  } else {
    expect(dialog.showModal).toHaveBeenCalledTimes(2);
    expect(button.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(dialog.scrollTop).toBe(340);
    returned.find(node => node.props['aria-label'] === 'Close search').props.onClick();
    render(false);
    expect(search.focus).toHaveBeenCalled();
  }
});
