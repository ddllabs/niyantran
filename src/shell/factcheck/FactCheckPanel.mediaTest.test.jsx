// F491: the stream-audio test's diagnostic line. It shows only while a session runs with an element capture, which
// the controller reports only with the hidden switch on.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { Choose, FactCheckPanel } from './FactCheckPanel.jsx';

const noop = () => {};
const view = (status, extra = {}) => ({
  flag: { available: true, creditsPerMinute: 500, userId: 'u' }, supported: true, ready: true, announcement: '', balance: 5000,
  session: {
    status, sessionId: 's', minutesBought: 1, creditsPerMinute: 500, creditsHeld: 500, secondsLeft: 50,
    transcript: [], claims: [], silentFor: 0, skippedPieces: 0, droppedTurns: 0, budgetReached: false, final: null, endReason: null, error: null,
  },
  ...extra,
});
const render = (v) => renderToStaticMarkup(
  <FactCheckPanel view={v} persistent isMuted={false} onUnmute={noop} onConfirm={noop} onCancel={noop} onStop={noop} onRetry={noop} onDismiss={noop} onChoose={noop} />,
);
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const diag = (d) => ({ mediaDiag: { path: 'captureStream', sampleRate: 16000, pieces: 4, peak: 0.4567, silent: false, ...d } });

describe('the F491 diagnostic line', () => {
  it('is absent without the switch (no mediaDiag in the view)', () => {
    const html = render(view('running'));
    expect(html).not.toContain('data-fc="media-diag"');
    expect(text(html)).not.toMatch(/Audio test|captureStream|mediaElementSource|last peak/);
  });
  it('shows the path, the rate, the pieces and the last peak while running', () => {
    const html = render(view('running', diag()));
    expect(html).toContain('data-fc="media-diag"');
    expect(text(html)).toContain('Audio test: captureStream · 16000 Hz · 4 pieces captured · last peak 0.46');
  });
  it('shows a dash before the first piece', () => {
    expect(text(render(view('running', diag({ path: 'mediaElementSource', sampleRate: 48000, pieces: 0, peak: null }))))).toContain('Audio test: mediaElementSource · 48000 Hz · 0 pieces captured · last peak –');
  });
  it('says so when no audio reaches the checker', () => {
    const t = text(render(view('running', diag({ pieces: 3, peak: 0, silent: true }))));
    expect(t).toContain('No audio is reaching the checker (silent)');
    expect(t).toContain('last peak 0.00');
  });
  it('is not shown once the session is over', () => {
    expect(render(view('ended', diag()))).not.toContain('data-fc="media-diag"');
  });
});

const ended = (endReason, extra = {}) => {
  const v = view('ended', extra);
  v.session = { ...v.session, endReason };
  return v;
};
const failed = (error, extra = {}) => {
  const v = view('error', extra);
  v.session = { ...v.session, sessionId: null, error };
  return v;
};
const TAB_ADVICE = /Chrome on a computer|this tab|tab’s|tab audio|share/i;

describe('F491 wording on the stream route', () => {
  it('a session ended because the stream was reloaded says so', () => {
    expect(text(render(ended('stream_reloaded', { capture: { external: false, route: 'element', lastCapture: 'element' } })))).toContain('The stream was reloaded, so fact-check stopped. Start again to continue.');
  });
  for (const reason of ['unsupported', 'blocked', 'failed', 'no_audio', 'cross_origin']) {
    it(`a ${reason} failure of an element capture gives no tab-sharing advice`, () => {
      const t = text(render(failed({ source: 'capture', reason, status: 0 }, { capture: { external: false, route: 'element', lastCapture: 'element' } })));
      expect(t).not.toMatch(TAB_ADVICE);
      expect(t).toContain('Nothing was charged.');
      expect(t).toMatch(/stream/);
    });
  }
  it('a processing failure mid-session on the stream route says the time used was charged, without tab advice', () => {
    const t = text(render(failed({ source: 'capture', reason: 'handler', status: 0 }, { capture: { external: false, route: 'element', lastCapture: 'element' } })));
    expect(t).not.toMatch(TAB_ADVICE);
    expect(t).toContain('charged only for the time used');
  });
  it('a tab-sharing failure keeps today\'s wording', () => {
    const t = text(render(failed({ source: 'capture', reason: 'blocked', status: 0 })));
    expect(t).toContain('Your browser did not allow tab sharing.');
  });
  const choose = (v) => text(renderToStaticMarkup(<Choose view={{ ...v, balance: 5000 }} isMuted={false} onUnmute={noop} onConfirm={noop} onCancel={noop} covered={null} onShowPart={noop} sharing={false} />));
  it('the start screen on the stream route says where the audio comes from and that the screen must stay on', () => {
    const t = choose(view('choosing', { capture: { external: false, route: 'element', lastCapture: null } }));
    expect(t).toContain('Audio is read from the stream on this page. Keep the screen on until the session ends.');
    expect(t).not.toMatch(TAB_ADVICE);
  });
  it('the start screen without the switch is unchanged', () => {
    const t = choose(view('choosing'));
    expect(t).toContain('Your browser will ask to share this tab’s audio.');
    expect(t).toContain('Fact-check needs Chrome on a computer.');
  });
});
