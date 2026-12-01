// F493: what a phone user sees. The notice on each route, no tab-sharing words anywhere a device without tab sharing
// can reach, the diagnostic only with ?fcmedia=1, the microphone label in the running and ended views and in
// "My sessions", and no public sharing of a microphone session.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { Choose, FactCheckPanel } from './FactCheckPanel.jsx';
import { PastSessionsView } from './PastSessions.jsx';
import { listSettledSessions } from './pastSessions.js';
import { fakePastClient } from './pastSessionsFake.js';
import {
  MIC_FIXED_TEXT, MIC_LABEL_TEXT, MIC_NOT_SHAREABLE_TEXT, MIC_STEPS_TEXT, NEEDS_COMPUTER_EXTERNAL_TEXT, NOT_OFFERED_HERE_TEXT, errorMessage,
} from './factCheckText.js';
import { STREAM_STEPS_TEXT } from './FactCheckPanel.jsx';
import { F491_VARIANTS, F491_VIEWS } from './f491Views.js';

const noop = () => {};
const base = (status, extra = {}, session = {}) => ({
  flag: { available: true, creditsPerMinute: 500, userId: 'u', sharing: null }, supported: true, ready: true, announcement: '', balance: 5000, captureFailures: 0,
  session: {
    status, sessionId: 's', minutesBought: 1, creditsPerMinute: 500, creditsHeld: 500, secondsLeft: 50,
    transcript: [], claims: [], silentFor: 0, skippedPieces: 0, droppedTurns: 0, budgetReached: false, final: null, endReason: null, error: null, ...session,
  },
  ...extra,
});
const render = (v, props = {}) => renderToStaticMarkup(
  <FactCheckPanel view={v} persistent isMuted={false} onUnmute={noop} onConfirm={noop} onCancel={noop} onStop={noop} onRetry={noop} onDismiss={noop} onChoose={noop} channelName="DD News" {...props} />,
);
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/&#x27;/g, '\'');
const strip = (s) => s.replace(/\s+/g, ' ');
const cap = (route, lastCapture = route, extra = {}) => ({ capture: { route, lastCapture, external: false, capable: true, ...extra } });
// Words of the tab-sharing route; none may reach a device without tab sharing.
const TAB = /Waiting for sharing|share this tab|This tab|tab audio|tab’s|sharing prompt|Sharing ended|Sharing was declined|Chrome’s prompt|Chrome on a computer|YouTube window’s tab/i;

describe('the start screen notice on each route', () => {
  it('microphone: the notice, before the browser prompt, and the fixed-length line', () => {
    const t = text(render(base('choosing', cap('microphone', null))));
    expect(t).toContain(strip(MIC_STEPS_TEXT));
    expect(MIC_STEPS_TEXT).toMatch(/other sound near the device, including people talking/);
    expect(MIC_STEPS_TEXT).toMatch(/not stored/);
    expect(t).toContain(MIC_FIXED_TEXT);
    expect(t).not.toMatch(TAB);
  });
  it('element: the stream line', () => {
    const t = text(render(base('choosing', cap('element', null))));
    expect(t).toContain(STREAM_STEPS_TEXT);
    expect(t).not.toContain(MIC_FIXED_TEXT);
    expect(t).not.toMatch(TAB);
  });
  it('desktop Chromium (no capture key): the tab line, as before', () => {
    const t = text(render(base('choosing')));
    expect(t).toContain('Your browser will ask to share this tab’s audio.');
    expect(t).toContain('Fact-check needs Chrome on a computer.');
  });
});

describe('no tab-sharing words anywhere a phone can reach', () => {
  const sessions = [
    ['idle', {}], ['choosing', {}], ['sharing', {}], ['starting', {}], ['running', {}], ['ending', {}],
    ['ended', { endReason: 'browser' }], ['ended', { endReason: 'user' }], ['ended', { endReason: 'no_speech' }], ['ended', { endReason: 'stream_reloaded' }],
    ...['denied', 'blocked', 'no_audio', 'unsupported', 'failed', 'cross_origin', 'no_microphone', 'mic_busy'].map((reason) => ['error', { sessionId: null, error: { source: 'capture', reason, status: 0 } }]),
    ['error', { error: { source: 'capture', reason: 'handler', status: 0 } }],
  ];
  const captures = [cap('microphone'), cap('element'), cap('microphone', null), cap('element', null), cap(null, 'none'), cap(null, null), cap(null, null, { external: true }), cap(null, null, { capable: false })];
  for (const [status, session] of sessions) {
    for (const c of captures) {
      for (const isMuted of [false, true]) {
        it(`${status} ${JSON.stringify(session.endReason ?? session.error?.reason ?? '')} route ${c.capture.route}/${c.capture.lastCapture}${c.capture.external ? ' own window' : ''}${c.capture.capable ? '' : ' incapable'}${isMuted ? ' muted' : ''}`, () => {
          const supported = c.capture.route !== null;
          const t = text(render(base(status, { ...c, supported }, session), { isMuted, external: c.capture.external }));
          // The one exception: the device that can neither share a tab nor use a microphone keeps the old line.
          const allowed = status === 'idle' && !supported && !c.capture.capable && !c.capture.external;
          if (allowed) expect(t).toContain('Fact-check is available on Chrome on a computer');
          else expect(t).not.toMatch(TAB);
        });
      }
    }
  }
  it('the idle entry says why fact-check is not offered', () => {
    expect(text(render(base('idle', { ...cap(null, null, { external: true }), supported: false })))).toContain(NEEDS_COMPUTER_EXTERNAL_TEXT);
    expect(text(render(base('idle', { ...cap(null, null), supported: false })))).toContain(NOT_OFFERED_HERE_TEXT);
    expect(text(render(base('idle', { ...cap(null, null, { capable: false }), supported: false })))).toContain('Fact-check is available on Chrome on a computer');
  });
});

describe('the diagnostic line', () => {
  const diag = { mediaDiag: { path: 'microphone', sampleRate: 48000, pieces: 2, peak: 0.3, silent: false } };
  it('absent without ?fcmedia=1 (no mediaDiag in the view)', () => {
    expect(render(base('running', cap('microphone')))).not.toContain('data-fc="media-diag"');
  });
  it('present with it', () => {
    expect(render(base('running', { ...cap('microphone'), ...diag }))).toContain('data-fc="media-diag"');
  });
});

describe('the microphone label in the panel', () => {
  it('running and ended on the microphone route', () => {
    for (const status of ['running', 'ended']) {
      const html = render(base(status, cap('microphone'), { endReason: 'user' }));
      expect(html).toContain('data-fc="mic-label"');
      expect(text(html)).toContain(MIC_LABEL_TEXT);
    }
  });
  it('with the diagnostic too, both show', () => {
    const html = render(base('running', { ...cap('microphone'), mediaDiag: { path: 'microphone', sampleRate: 48000, pieces: 0, peak: null, silent: false } }));
    expect(html).toContain('data-fc="mic-label"');
    expect(html).toContain('data-fc="media-diag"');
  });
  it('never on the element or tab route', () => {
    for (const v of [base('running', cap('element')), base('ended', cap('element'), { endReason: 'user' }), base('running'), base('ended', {}, { endReason: 'user' })]) {
      expect(render(v)).not.toContain('mic-label');
    }
  });
});

describe('public sharing of a microphone session', () => {
  const sharing = (c) => ({ ...base('choosing', c), flag: { available: true, creditsPerMinute: 500, userId: 'u', sharing: { unlockCreditsPerMinute: 100 } }, shared: { phase: 'ready', stretches: [], unlocks: {}, reports: {}, covering: null } });
  it('microphone: the sharing line is replaced by the sentence', () => {
    const t = text(render(sharing(cap('microphone', null))));
    expect(t).toContain(MIC_NOT_SHAREABLE_TEXT);
    expect(t).not.toContain('Other users of this video will be able to pay');
  });
  it('element and tab: unchanged', () => {
    for (const c of [cap('element', null), {}]) {
      const t = text(render(sharing(c)));
      expect(t).toContain('Other users of this video will be able to pay to see the transcript and verdicts of this block.');
      expect(t).not.toContain(MIC_NOT_SHAREABLE_TEXT);
    }
  });
});

describe('"My sessions": the label from capture_route', () => {
  const session = (over) => ({ id: 's1', video_id: 'v', channel_id: 'dd-news', video_kind: 'live', started_at: '2026-11-18T10:00:00Z', minutes_used: 5, credits_charged: 2500, status: 'settled', ...over });
  const past = (row, open = false) => ({
    phase: 'ready', rows: [row], hasMore: false, moreBusy: false, moreFailed: false, openId: open ? row.id : null,
    details: open ? { [row.id]: { phase: 'ready', claims: [], lines: [], linesPhase: 'ready' } } : {}, removal: null, notice: '',
    retry: noop, showMore: noop, toggle: noop, retryDetail: noop, askDelete: noop, cancelDelete: noop, confirmDelete: noop,
  });
  const view = (row, open) => renderToStaticMarkup(<PastSessionsView past={past(row, open)} channels={[{ id: 'dd-news', name: 'DD News' }]} />);
  it('row and detail of a microphone session carry the label', () => {
    const closed = view(session({ capture_route: 'microphone' }), false);
    expect(closed.match(/data-pst="mic-label"/g)).toHaveLength(1);
    const open = view(session({ capture_route: 'microphone' }), true);
    expect(open.match(/data-pst="mic-label"/g)).toHaveLength(2);
    expect(text(open)).toContain(MIC_LABEL_TEXT);
  });
  it('tab, element and old sessions (null or absent) render exactly as before', () => {
    for (const open of [false, true]) {
      const before = view(session({}), open);
      for (const capture_route of ['tab', 'element', null]) expect(view(session({ capture_route }), open)).toBe(before);
      expect(before).not.toContain('mic-label');
    }
  });
  it('the list asks for capture_route, and reads again without it when the column is not there yet', async () => {
    const client = fakePastClient((entry) => {
      const cols = entry.calls.find((c) => c[0] === 'select')[1];
      return cols.includes('capture_route') ? { data: null, error: { code: '42703', message: 'column does not exist' } } : { data: [session({})] };
    });
    const out = await listSettledSessions({ client, offset: 0 });
    expect(client.log).toHaveLength(2);
    expect(client.log[0].calls.find((c) => c[0] === 'select')[1]).toMatch(/, capture_route$/);
    expect(client.log[1].calls.find((c) => c[0] === 'select')[1]).not.toMatch(/capture_route/);
    expect(out).toMatchObject({ ok: true, rows: [session({})] });
  });
  it('a read that fails both ways is the usual failure', async () => {
    const client = fakePastClient(() => ({ data: null, error: { message: 'x' } }));
    expect(await listSettledSessions({ client, offset: 0 })).toEqual({ ok: false });
  });
  it('with the column, the rows carry it', async () => {
    const client = fakePastClient(() => ({ data: [session({ capture_route: 'microphone' })] }));
    const out = await listSettledSessions({ client, offset: 0 });
    expect(client.log).toHaveLength(1);
    expect(out.rows[0].capture_route).toBe('microphone');
  });
});

describe('desktop views are untouched', () => {
  it('every pinned view renders without any F493 marker', () => {
    for (const v of Object.values(F491_VIEWS())) {
      for (const { props } of F491_VARIANTS) {
        const html = render(v, props);
        expect(html).not.toMatch(/mic-label|media-diag/);
        expect(text(html)).not.toContain(MIC_NOT_SHAREABLE_TEXT);
      }
    }
  });
});

// F493 review fixes, panel side.
describe('review fix 1: no sound could be read', () => {
  it('the end says so, without tab words', () => {
    for (const c of [cap('microphone'), cap('element')]) {
      const t = text(render(base('ended', c, { endReason: 'no_sound' })));
      expect(t).toContain('Fact-check stopped because no sound could be read on this device.');
      expect(t).not.toMatch(TAB);
    }
  });
});

describe('review fix 2: the server could not record the route (503 capture_unrecorded)', () => {
  const e = { source: 'start', status: 503, reason: 'capture_unrecorded', message: 'server words' };
  const SAY = 'Fact-check could not start on this device. One minute may have been charged; check your credits.';
  it('says one minute may have been charged, never the server text, and offers no Try again', () => {
    expect(errorMessage(e)).toEqual({ text: SAY, retry: false });
    const html = render(base('error', cap('microphone'), { sessionId: null, error: e }));
    expect(text(html)).toContain(SAY);
    expect(text(html)).not.toContain('server words');
    expect(html).not.toContain('data-fc="retry"');
    expect(html).toContain('data-fc="dismiss"');
  });
  it('settled with an amount: says what was charged, and the panel shows the new balance; no Try again', () => {
    const settled = { ...e, settled: true, creditsCharged: 500, sessionId: 'sess-1' };
    expect(errorMessage(settled)).toEqual({ text: 'Fact-check could not start on this device. 500 credits were charged for the minute it ran.', retry: false });
    const html = render(base('error', cap('microphone'), { sessionId: null, error: settled, final: { minutes_used: 1, credits_charged: 500, balance: 4500 } }));
    const t = text(html);
    expect(t).toContain('500 credits were charged for the minute it ran.');
    expect(t).toContain('New balance 4,500 credits');
    expect(html).not.toContain('data-fc="retry"');
    expect(html).not.toContain('data-fc="orphan"'); // the session id in the answer is not a session to end
    expect(errorMessage({ ...e, settled: true, creditsCharged: 1 }).text).toContain('1 credit was charged');
  });
  it('not settled, or no finite amount: one minute may have been charged', () => {
    for (const x of [{ settled: false }, { settled: true }, { settled: true, creditsCharged: Number.NaN }]) {
      expect(errorMessage({ ...e, ...x }).text).toBe(SAY);
    }
  });
  it('without its reason a 503 is the ordinary service problem', () => {
    expect(errorMessage({ source: 'start', status: 503, reason: 'server_error' }).text).not.toContain('One minute may have been charged');
  });
});

describe('review fix 5: no sharing words on the phone routes', () => {
  const choose = (c) => text(renderToStaticMarkup(
    <Choose view={base('choosing', c)} isMuted={false} onUnmute={noop} onConfirm={noop} onCancel={noop} onShowPart={noop}
      reanalysis={{ stretchId: 'x', minutes: 5, fromS: 90, seek: 'ok', token: 1 }} />,
  ));
  it('the re-analysis intro on the microphone and stream routes', () => {
    for (const c of [cap('microphone', null), cap('element', null)]) {
      const t = choose(c);
      expect(t).toContain('Re-analyzing the block that starts at');
      expect(t).not.toMatch(/shar/i);
    }
  });
  it('desktop keeps its words', () => {
    expect(choose({})).toContain('when audio sharing begins');
  });
  it('the 409 capture_not_shareable mapping is gone (no request answers it)', () => {
    expect(errorMessage({ source: 'start', status: 409, reason: 'capture_not_shareable' }).text).not.toBe(MIC_NOT_SHAREABLE_TEXT);
  });
});
