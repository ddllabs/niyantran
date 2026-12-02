// F535 (LNK-16): with a sector card expanded on a phone, Back collapses the card instead of leaving the desk.
// The frame registers the expanded card with the Back stack (src/shell/backStack.js); Back then calls the card's close.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ index: 0, overrides: {}, setters: {}, phone: true, back: [] }));
vi.mock('react', async (original) => ({ ...await original(),
  useState: (init) => {
    const i = h.index++;
    h.setters[i] ??= vi.fn();
    return [i in h.overrides ? h.overrides[i] : typeof init === 'function' ? init() : init, h.setters[i]];
  },
  useEffect: () => {}, useRef: (v) => ({ current: v }), useId: () => 'id',
}));
vi.mock('../../ai/usePhoneLayout.js', () => ({ default: () => h.phone }));
vi.mock('../../shell/backStack.js', async (original) => ({ ...await original(), useBackClose: (open, onBack) => h.back.push({ open, onBack }) }));
vi.mock('./useDeskLandingMotion.js', () => ({ default: () => ({ ref: { current: null }, paused: false, reduced: false, toggle: () => {} }), exploreDeskSectors: () => {} }));
import DeskLandingFrame from './DeskLandingFrame.jsx';
import { GLOBAL_PRESENTATION } from './globalPresentation.js';

const frame = (overrides = {}) => {
  h.index = 0; h.setters = {}; h.back = []; h.overrides = overrides;
  DeskLandingFrame({ presentation: GLOBAL_PRESENTATION, summaries: {}, onFeature: () => {} });
  return h.back.at(-1);
};
beforeEach(() => { h.phone = true; });

describe('Back with a sector card expanded (LNK-16)', () => {
  it('holds a Back entry while a card is expanded on a phone, and Back collapses that card', () => {
    const group = GLOBAL_PRESENTATION.groups[0].id;
    const reg = frame({ 0: group }); // state 0 is the selected sector
    expect(reg).toMatchObject({ open: true });
    reg.onBack();
    expect(h.setters[0]).toHaveBeenCalledWith(null);
  });
  it('holds nothing while no card is expanded', () => {
    expect(frame({ 0: null }).open).toBe(false);
  });
  it('holds nothing on a wider screen, where Back keeps its normal job', () => {
    h.phone = false;
    expect(frame({ 0: GLOBAL_PRESENTATION.groups[0].id }).open).toBe(false);
  });
});
