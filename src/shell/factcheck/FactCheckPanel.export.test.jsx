// Review 8: the ended panel's Export names the session's day (not the day of pressing it) and its title.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from '../hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
const { PanelBody } = await import('./FactCheckPanel.jsx');
const { DownloadMenu } = await import('./ClaimExport.jsx');

const noop = () => {};
const claim = (id, checkedAt) => ({ id, claim_en: `Claim ${id}`, kind: 'claim', status: 'checked', verdict: 'supported', reason: 'r', sources: [], checked_at: checkedAt });
const view = (session = {}) => ({
  flag: { available: true, creditsPerMinute: 500, recheckCredits: null, userId: 'u' }, supported: true, ready: true, announcement: '', balance: 1000, rechecks: {},
  session: {
    status: 'ended', endReason: 'time', minutesBought: 5, secondsLeft: 0, creditsHeld: 2500, creditsPerMinute: 500, transcript: [],
    claims: [claim('1', '2026-11-18T12:30:00Z'), claim('2', '2026-11-18T12:10:00Z')], silentFor: 0, skippedPieces: 0, droppedTurns: 0, budgetReached: false,
    final: { minutes_used: 3 }, error: null, ...session,
  },
});
const props = (v, extra = {}) => ({ view: v, isMuted: false, onUnmute: noop, onConfirm: noop, onCancel: noop, onStop: noop, onRetry: noop, onDismiss: noop, channelName: 'DD News', ...extra });
const exportBuild = (out) => [...elements(out)].find((e) => e.type === DownloadMenu).props.buildText();

beforeEach(() => { harness.reset(); });

describe('the ended panel Export', () => {
  it('is dated with the day of the session (its earliest check), not the day it is pressed', () => {
    const { name, text } = exportBuild(harness.render(PanelBody, props(view())));
    expect(name).toBe('fact-check-DD-News-2026-11-18.txt');
    expect(text).toContain('Date: 2026-11-18');
    expect(text).toContain('Minutes used: 3');
    expect(text.indexOf('1. Claim 1')).toBeLessThan(text.indexOf('2. Claim 2')); // session order
  });
  it('uses the start the session reports when it reports one', () => {
    const { name } = exportBuild(harness.render(PanelBody, props(view({ startedAt: Date.parse('2026-11-17T12:00:00Z') }))));
    expect(name).toBe('fact-check-DD-News-2026-11-17.txt');
  });
  it('falls back to the day of the export when nothing says when the session was', () => {
    const v = view({ claims: [claim('1', null)] });
    const { text } = exportBuild(harness.render(PanelBody, props(v)));
    const today = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    expect(text).toContain(`Date: ${today}`);
  });
  it('uses the video title when the page gives one', () => {
    const { name } = exportBuild(harness.render(PanelBody, props(view(), { videoTitle: 'Budget debate' })));
    expect(name).toBe('fact-check-Budget-debate-2026-11-18.txt');
  });
});

describe('the ended panel Download PDF link', () => {
  const pdfBuild = (out) => [...elements(out)].find((e) => e.type === DownloadMenu).props.buildPdf(true);
  it('is the session\'s own video, not whatever is playing now', () => {
    const out = harness.render(PanelBody, props(view({ videoId: 'abcdefghijk' }), { videoLink: 'https://www.youtube.com/watch?v=otherVideo1' }));
    expect(pdfBuild(out).link).toBe('https://www.youtube.com/watch?v=abcdefghijk');
  });
  it('is empty when the session does not know its video, even if another video is playing', () => {
    const out = harness.render(PanelBody, props(view(), { videoLink: 'https://www.youtube.com/watch?v=otherVideo1' }));
    expect(pdfBuild(out).link).toBe('');
  });
  it('refuses a video id that is not a plain id', () => {
    expect(pdfBuild(harness.render(PanelBody, props(view({ videoId: 'x"><script>' })))).link).toBe('');
  });
});

it('keeps guest downloads and sign-in available without offering to dismiss the preview', () => {
  const out = harness.render(PanelBody, {
    view: { session: { ...view().session, final: null } },
    preview: { endedActions: <button type="button">Sign in</button> },
    channelName: 'Sansad TV 1',
  });
  const panel = [...elements(out)];
  expect(panel.some(element => element.type === DownloadMenu)).toBe(true);
  expect(panel.some(element => element.props.children === 'Sign in')).toBe(true);
  expect(panel.some(element => element.props['data-fc'] === 'dismiss')).toBe(false);
});

it('exports a guest transcript as PDF and text even when no claims were extracted', () => {
  const lines = [{ seq: 0, startMs: 0, text: 'The Chair called the meeting to order.' }];
  const out = harness.render(PanelBody, props(view({ claims: [], transcript: lines }), { preview: {} }));
  const download = [...elements(out)].find((element) => element.type === DownloadMenu);
  expect(download.props).toMatchObject({ withClaims: false, withTranscript: true });
  expect(download.props.buildPdf(true)).toMatchObject({ lines, items: [], includeTranscript: true });
  expect(download.props.buildText().text).toContain(lines[0].text);
});
