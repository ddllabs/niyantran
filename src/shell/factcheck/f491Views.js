// F491: ordinary panel views (no hidden-test keys) whose markup is pinned to what the panel rendered before F491.
import { PIN_VIEWS } from './pinViews.js';

const pin = PIN_VIEWS();
const withSession = (v, session, extra = {}) => ({ ...v, ...extra, session: { ...v.session, ...session } });
const idle = withSession(pin.choosing, { status: 'idle' });
export const F491_VIEWS = () => ({
  'idle-desktop': idle,
  'idle-unsupported': { ...idle, supported: false },
  'choosing-unsupported': { ...pin.choosing, supported: false },
  choosing: pin.choosing,
  sharing: withSession(pin.choosing, { status: 'sharing' }),
  starting: withSession(pin.choosing, { status: 'starting' }),
  running: pin.running,
  ending: withSession(pin.running, { status: 'ending' }),
  ended: pin.ended,
  'error-capture-blocked': withSession(pin.choosing, { status: 'error', error: { source: 'capture', reason: 'blocked', status: 0 } }),
  'error-capture-denied': withSession(pin.choosing, { status: 'error', error: { source: 'capture', reason: 'denied', status: 0 } }),
  'error-capture-handler': withSession(pin.running, { status: 'error', sessionId: 's', error: { source: 'capture', reason: 'handler', status: 0 } }),
  'error-insufficient': withSession(pin.choosing, { status: 'error', error: { source: 'start', reason: 'insufficient', status: 402, needed: 1000, available: 200 } }),
});
// Each view is rendered both ways: in the page's side panel and in the modal, muted and not.
export const F491_VARIANTS = [
  { key: 'modal', props: { isMuted: false } },
  { key: 'modal-muted', props: { isMuted: true } },
  { key: 'panel', props: { isMuted: false, persistent: true, channelName: 'Sansad TV 2 · Rajya Sabha' } },
];
