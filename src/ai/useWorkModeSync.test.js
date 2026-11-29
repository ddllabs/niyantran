import { beforeEach, expect, it, vi } from 'vitest';

// F430: the phone header's Chat | Work switch and the panel's Work mode button are one control. A minimal hook
// harness: refs persist across renders and an effect runs when one of its dependencies changes.
const h = vi.hoisted(() => ({ refs: [], deps: [], i: 0, e: 0 }));
vi.mock('react', async (original) => ({
  ...(await original()),
  useRef: (init) => {
    const i = h.i++;
    if (!(i in h.refs)) h.refs[i] = { current: init };
    return h.refs[i];
  },
  useEffect: (fn, deps) => {
    const i = h.e++;
    const prev = h.deps[i];
    if (!prev || deps.some((d, k) => !Object.is(d, prev[k]))) {
      h.deps[i] = deps;
      fn();
    }
  },
}));
import useWorkModeSync from './useWorkModeSync.js';

const openViewer = vi.fn();
const closeViewer = vi.fn();
const onAiModeChange = vi.fn();
const useRender = (aiMode, viewerOpen) => {
  h.i = 0;
  h.e = 0;
  useWorkModeSync({ aiMode, viewerOpen, openViewer, closeViewer, onAiModeChange });
};

beforeEach(() => {
  h.refs = [];
  h.deps = [];
  vi.clearAllMocks();
});

it('does nothing on first render', () => {
  useRender('chat', false);
  expect(openViewer).not.toHaveBeenCalled();
  expect(closeViewer).not.toHaveBeenCalled();
  expect(onAiModeChange).not.toHaveBeenCalled();
});

it('the header Work tab opens the evidence viewer, and Chat closes it', () => {
  useRender('chat', false);
  useRender('work', false);
  expect(openViewer).toHaveBeenCalledTimes(1);
  useRender('work', true); // the viewer has opened
  expect(onAiModeChange).toHaveBeenCalledWith('work');
  useRender('chat', true);
  expect(closeViewer).toHaveBeenCalledTimes(1);
  useRender('chat', false);
  expect(onAiModeChange).toHaveBeenLastCalledWith('chat');
  expect(openViewer).toHaveBeenCalledTimes(1);
});

it('a viewer opened or closed in the panel is reported to the header, which does not undo it', () => {
  useRender('chat', false);
  useRender('chat', true); // Work mode button, or a citation, opened the viewer
  expect(onAiModeChange).toHaveBeenCalledWith('work');
  expect(closeViewer).not.toHaveBeenCalled();
  useRender('work', true); // the shell now holds 'work'
  expect(openViewer).not.toHaveBeenCalled();
  useRender('work', false); // the viewer's own close
  expect(onAiModeChange).toHaveBeenLastCalledWith('chat');
  expect(openViewer).not.toHaveBeenCalled();
});
