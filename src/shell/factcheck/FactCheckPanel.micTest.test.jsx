// F492: the panel's wording for the microphone route of the hidden capture test. The controller reports the route
// (view.mediaTest) only with the switch on, so without it every screen is today's.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { FactCheckPanel } from './FactCheckPanel.jsx';
import { MIC_ENDED_TEXT, MIC_EXTERNAL_TEXT, MIC_FIXED_TEXT, MIC_SILENT_TEXT, MIC_STEPS_TEXT, MIC_WAITING_TEXT, NO_SPEECH_TEXT, microphoneErrorMessage } from './factCheckText.js';

const noop = () => {};
const view = (status, extra = {}, session = {}) => ({
  flag: { available: true, creditsPerMinute: 500, userId: 'u' }, supported: true, ready: true, announcement: '', balance: 5000,
  session: {
    status, sessionId: 's', minutesBought: 1, creditsPerMinute: 500, creditsHeld: 500, secondsLeft: 50,
    transcript: [], claims: [], silentFor: 0, skippedPieces: 0, droppedTurns: 0, budgetReached: false, final: null, endReason: null, error: null,
    ...session,
  },
  ...extra,
});
const render = (v) => renderToStaticMarkup(
  <FactCheckPanel view={v} persistent isMuted={false} onUnmute={noop} onConfirm={noop} onCancel={noop} onStop={noop} onRetry={noop} onDismiss={noop} onChoose={noop} />,
);
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const MIC = { mediaTest: { route: 'microphone', lastCapture: 'microphone' } };
const strip = (s) => s.replace(/\s+/g, ' ').replace(/ ?<\/?[^>]*> ?/g, ' ');

describe('microphone route: the start screen', () => {
  it('says the microphone instruction instead of the tab-sharing steps', () => {
    const t = text(render(view('choosing', { mediaTest: { route: 'microphone', lastCapture: null } })));
    expect(t).toContain(strip(MIC_STEPS_TEXT));
    expect(t).not.toMatch(/share this tab|Chrome on a computer/);
  });
  it('without the switch the start screen is today\'s', () => {
    const t = text(render(view('choosing')));
    expect(t).not.toContain('microphone');
    expect(t).toContain('Your browser will ask to share this tab’s audio.');
    expect(t).toContain('Fact-check needs Chrome on a computer.');
  });
  it('the wording of the instruction', () => {
    expect(MIC_STEPS_TEXT).toBe('Fact-check will listen through this device’s microphone. Turn the volume up, do not use headphones, keep the screen on, and keep the room quiet.');
  });
});

describe('microphone route: waiting for the prompt', () => {
  it('speaks of the microphone prompt', () => {
    const t = text(render(view('sharing', { mediaTest: { route: 'element', lastCapture: 'microphone' } })));
    expect(t).toContain(MIC_WAITING_TEXT);
    expect(t).not.toMatch(/This tab|sharing prompt/);
  });
  it('without the switch it is today\'s', () => {
    expect(text(render(view('sharing')))).toContain('Waiting for your browser’s sharing prompt.');
  });
});

describe('microphone route: the diagnostic line', () => {
  const diag = (d) => ({ ...MIC, mediaDiag: { path: 'microphone', sampleRate: 48000, pieces: 2, peak: 0.123, silent: false, ...d } });
  it('reads microphone with the measured rate and peak', () => {
    expect(text(render(view('running', diag())))).toContain('Audio test: microphone · 48000 Hz · 2 pieces captured · last peak 0.12');
  });
  it('the silent message is worded for the microphone', () => {
    const t = text(render(view('running', diag({ pieces: 3, peak: 0, silent: true }))));
    expect(t).toContain(MIC_SILENT_TEXT);
    expect(t).not.toContain('No audio is reaching the checker');
    expect(MIC_SILENT_TEXT).toBe('No sound is reaching the microphone. Turn the volume up and check headphones are not connected.');
  });
});

describe('microphone route: errors and the end', () => {
  const failure = (reason) => text(render(view('error', MIC, { sessionId: null, error: { source: 'capture', reason, status: 0 } })));
  for (const reason of ['denied', 'blocked', 'no_microphone', 'mic_busy', 'unsupported', 'failed', 'handler']) {
    it(`${reason}: its own wording, never tab sharing`, () => {
      const t = failure(reason);
      expect(t).toContain(strip(microphoneErrorMessage({ reason }).text));
      expect(t).not.toMatch(/\btab\b|shar(e|ing)|Chrome on a computer/i);
    });
  }
  it('each failure has distinct wording', () => {
    const texts = ['denied', 'blocked', 'no_microphone', 'mic_busy', 'unsupported', 'failed'].map((r) => microphoneErrorMessage({ reason: r }).text);
    expect(new Set(texts).size).toBe(texts.length);
    expect(microphoneErrorMessage({ reason: 'denied' }).text).toMatch(/not allowed/);
    expect(microphoneErrorMessage({ reason: 'no_microphone' }).text).toMatch(/No microphone was found/);
    expect(microphoneErrorMessage({ reason: 'mic_busy' }).text).toMatch(/in use by another app or a call/);
    expect(microphoneErrorMessage({ reason: 'unsupported' }).text).toMatch(/cannot use the microphone/);
  });
  it('a failure twice in a row stops offering Try again', () => {
    expect(microphoneErrorMessage({ reason: 'failed' }, 2).retry).toBe(false);
    expect(microphoneErrorMessage({ reason: 'failed' }, 1).retry).toBe(true);
  });
  it('the microphone track ending is worded for the microphone, not sharing', () => {
    const t = text(render(view('ended', MIC, { endReason: 'browser' })));
    expect(t).toContain(MIC_ENDED_TEXT);
    expect(t).not.toContain('Sharing ended in the browser.');
  });
  it('without the switch the same end is today\'s wording', () => {
    expect(text(render(view('ended', {}, { endReason: 'browser' })))).toContain('Sharing ended in the browser.');
  });
});

// ---- F492 review fixes ----
const renderWith = (v, props = {}) => renderToStaticMarkup(
  <FactCheckPanel view={v} persistent isMuted={false} onUnmute={noop} onConfirm={noop} onCancel={noop} onStop={noop} onRetry={noop} onDismiss={noop} onChoose={noop} {...props} />,
);

describe('F492 review: fixed lengths only on the microphone route', () => {
  it('the picker offers no "Until I stop" and says why in one line', () => {
    const html = render(view('choosing', { mediaTest: { route: 'microphone', lastCapture: null } }));
    expect(html).not.toContain('data-open-ended');
    expect(text(html)).toContain(MIC_FIXED_TEXT);
    expect(html).toContain('data-minutes="1"');
  });
  it('other routes keep "Until I stop"', () => {
    expect(render(view('choosing', { mediaTest: { route: 'element', lastCapture: null } }))).toContain('data-open-ended');
    expect(render(view('choosing'))).toContain('data-open-ended');
  });
});

describe('F492 review: waiting wording follows the capture taken, not the live route', () => {
  it('a tab capture under way keeps the tab wording even if the live route reads microphone', () => {
    const t = text(render(view('sharing', { mediaTest: { route: 'microphone', lastCapture: 'display' } })));
    expect(t).toContain('Waiting for your browser’s sharing prompt.');
    expect(t).not.toContain(MIC_WAITING_TEXT);
  });
});

describe('F492 review: the diagnostic shows the applied settings', () => {
  const d = (settings) => ({ ...MIC, mediaDiag: { path: 'microphone', sampleRate: 48000, pieces: 1, peak: 0.2, silent: false, settings } });
  it('all off as asked', () => {
    expect(text(render(view('running', d({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: 48000 })))))
      .toContain('last peak 0.20 · echo off · noise off · gain off · mic 48000 Hz');
  });
  it('shows on plainly where the browser ignored the request, and ? where it did not say', () => {
    expect(text(render(view('running', d({ echoCancellation: true, noiseSuppression: undefined, autoGainControl: false }))))).toContain('echo on · noise ? · gain off');
  });
  it('the element line has no settings part', () => {
    expect(text(render(view('running', { mediaDiag: { path: 'captureStream', sampleRate: 16000, pieces: 1, peak: 0.2, silent: false } })))).not.toContain('echo');
  });
});

describe('F492 review: endings', () => {
  it('no speech for 90 seconds', () => {
    expect(NO_SPEECH_TEXT).toBe('Fact-check stopped because no speech was heard for 90 seconds.');
    expect(text(render(view('ended', MIC, { endReason: 'no_speech' })))).toContain(NO_SPEECH_TEXT);
  });
  it('the interruption wording covers a muted or interrupted microphone', () => {
    expect(MIC_ENDED_TEXT).toMatch(/interrupted/);
  });
});

describe('F492 review: a channel playing in its own window, microphone route', () => {
  it('speaks of the microphone needing the video on this page, never of tab sharing', () => {
    const t = text(renderWith(view('choosing', { mediaTest: { route: 'microphone', lastCapture: null } }), { external: true }));
    expect(t).toContain(MIC_EXTERNAL_TEXT);
    expect(MIC_EXTERNAL_TEXT).toMatch(/needs the video playing on this page/);
    expect(t).not.toMatch(/share|Also share tab audio|YouTube window’s tab/);
  });
});
