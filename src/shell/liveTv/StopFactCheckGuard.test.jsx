// F512: Back during a running fact-check on a phone asks first (StopFactCheckGuard.jsx), against the history model in
// fakeHistory.js. Without the guard a Back leaves Live TV (and the page closing ends the session as 'modal_close'); with
// it Back opens "Stop fact-check?", Stop runs the page's own stop handler and then leaves, Keep going holds the entry again.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from '../hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const { useStopFactCheckGuard, StopFactCheckDialog } = await import('./StopFactCheckGuard.jsx');
const { createBackStack } = await import('../backStack.js');
const { historySetup } = await import('../fakeHistory.js');

function Page(props) {
  const g = useStopFactCheckGuard(props);
  return { asking: g.asking, stop: g.stop, keepGoing: g.keepGoing };
}

describe('the running-session guard', () => {
  let t;
  let onStop;
  let leave;
  const render = (armed) => harness.render(Page, { armed, onStop, leave, stack: t.stack });
  beforeEach(() => {
    harness.reset(); harness.refFactory = null;
    t = historySetup(createBackStack);
    onStop = vi.fn();
    leave = vi.fn(() => t.win.history.back());
  });

  it('holds one entry while armed, so Back stays on the page and asks', () => {
    render(true);
    expect(t.win.entries).toHaveLength(2);
    t.win.history.back(); t.tick();
    expect(t.win.unloaded).toBe(false);
    expect(t.win.routerPops).toBe(0);
    expect(render(true).asking).toBe(true);
    expect(onStop).not.toHaveBeenCalled();
  });

  it('Live TV as the first history entry: Back does not unload the page while armed', () => {
    render(true);
    t.win.history.back(); t.tick();
    expect(t.win.unloaded).toBe(false);
  });

  it('Stop calls the stop handler once and then leaves as Back would have', () => {
    render(true);
    t.win.history.back(); t.tick();
    const out = render(true);
    out.stop();
    const after = render(true); // the session is still winding down: no new entry is pushed
    expect(after.asking).toBe(false);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(leave).toHaveBeenCalledTimes(1);
    t.tick();
    expect(t.win.unloaded).toBe(true); // first entry: Back after Stop leaves the page, as the user asked
    expect(t.win.entries).toHaveLength(2);
  });

  it('Keep going closes the question and arms the guard again', () => {
    render(true);
    t.win.history.back(); t.tick();
    render(true).keepGoing();
    expect(render(true).asking).toBe(false);
    expect(t.win.index).toBe(1);
    t.win.history.back(); t.tick();
    expect(render(true).asking).toBe(true);
    expect(onStop).not.toHaveBeenCalled();
  });

  it('a session that ends by itself gives the entry back', () => {
    render(true);
    render(false);
    t.tick();
    expect(t.win.index).toBe(0);
    expect(t.win.unloaded).toBe(false);
  });

  it('pushes nothing when not armed (desktop, or no running session)', () => {
    render(false);
    expect(t.win.entries).toHaveLength(1);
  });
});

describe('the question', () => {
  const all = (out) => [...elements(out)];
  const text = (n) => (n == null || typeof n === 'boolean' ? '' : Array.isArray(n) ? n.map(text).join('') : typeof n === 'object' ? text(n.props?.children) : String(n));
  beforeEach(() => { harness.reset(); harness.refFactory = null; });

  it('is an alertdialog named "Stop fact-check?" with Keep going and Stop', () => {
    const onStop = vi.fn();
    const onKeepGoing = vi.fn();
    const out = harness.render(StopFactCheckDialog, { onStop, onKeepGoing });
    const dialog = all(out).find((e) => e.props?.role === 'alertdialog');
    expect(dialog.props['aria-modal']).toBe('true');
    const title = all(out).find((e) => e.props?.id === dialog.props['aria-labelledby']);
    expect(text(title)).toBe('Stop fact-check?');
    const buttons = all(out).filter((e) => e.type === 'button');
    expect(buttons.map((b) => text(b))).toEqual(['Keep going', 'Stop']);
    buttons[1].props.onClick();
    expect(onStop).toHaveBeenCalledTimes(1);
    buttons[0].props.onClick();
    expect(onKeepGoing).toHaveBeenCalledTimes(1);
  });

  it('Escape keeps going and goes no further', () => {
    const onKeepGoing = vi.fn();
    const out = harness.render(StopFactCheckDialog, { onStop() {}, onKeepGoing });
    const dialog = all(out).find((e) => e.props?.role === 'alertdialog');
    const e = { key: 'Escape', stopPropagation: vi.fn(), preventDefault: vi.fn() };
    dialog.props.onKeyDown(e);
    expect(onKeepGoing).toHaveBeenCalledTimes(1);
    expect(e.stopPropagation).toHaveBeenCalled();
  });

  it('moves focus to Keep going when it opens', () => {
    const focus = vi.fn();
    harness.refFactory = () => ({ focus, ownerDocument: { activeElement: null, body: {} } });
    harness.render(StopFactCheckDialog, { onStop() {}, onKeepGoing() {} });
    expect(focus).toHaveBeenCalled();
  });
});
