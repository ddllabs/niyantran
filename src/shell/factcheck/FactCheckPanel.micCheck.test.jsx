// F495: the hidden microphone check on the start screen. The view carries micCheck only with the ?fcmedia=1 switch
// on the microphone route (factCheckMicCheck.controller.test.js); without it the start screen is unchanged (the F491
// pin test holds the byte-for-byte markup).
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { FactCheckPanel } from './FactCheckPanel.jsx';
import { copyMicCheck } from './MicCheck.jsx';
import { MIC_CHECK_BUTTON_TEXT, MIC_CHECK_COPIED_TEXT, MIC_CHECK_COPY_FAILED_TEXT, MIC_CHECK_OTHER_BUTTON_TEXT } from './factCheckText.js';

const noop = () => {};
const actions = { start: vi.fn(), cancel: vi.fn(), clear: vi.fn() };
const choosing = (extra = {}) => ({
  flag: { available: true, creditsPerMinute: 500, userId: 'u' }, supported: true, ready: true, announcement: '', balance: 5000,
  session: { status: 'choosing', sessionId: null, minutesBought: 0, creditsPerMinute: null, creditsHeld: null, secondsLeft: 0, transcript: [], claims: [], silentFor: 0, skippedPieces: 0, droppedTurns: 0, budgetReached: false, final: null, endReason: null, error: null },
  capture: { external: false, route: 'microphone', lastCapture: null, capable: true },
  ...extra,
});
const check = (extra = {}) => ({ phase: 'ready', mode: null, step: 0, total: 0, label: '', message: '', speaker: null, other: null, text: '', actions, ...extra });
const render = (v, props = {}) => renderToStaticMarkup(
  <FactCheckPanel view={v} persistent isMuted={false} onUnmute={noop} onConfirm={noop} onCancel={noop} onStop={noop} onRetry={noop} onDismiss={noop} onChoose={noop} {...props} />,
);
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;|&#39;/g, '\'').replace(/\s+/g, ' ');
const trial = (id, peak, extra = {}) => ({ id, label: `Trial ${id} setup`, skipped: null, error: null, peak, rms: peak / 4, settings: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, session: { before: { type: 'auto', state: 'inactive' }, during: { type: 'play-and-record', state: 'active' }, after: 'auto' }, context: null, player: null, note: '', ...extra });

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('the button', () => {
  it('is absent without the switch (no micCheck in the view)', () => {
    const html = render(choosing());
    expect(html).not.toContain('Test this device');
    expect(html).not.toContain('mic-check');
  });
  it('is on the microphone route start screen with the switch', () => {
    const html = render(choosing({ micCheck: check() }));
    expect(text(html)).toContain('Test this device’s microphone (free)');
    expect(MIC_CHECK_BUTTON_TEXT).toBe('Test this device’s microphone (free)');
    expect(html).toContain('data-fc="mic-check-start"');
    expect(html).not.toContain('data-fc="mic-check-copy"');
  });
  it('the start screen around it is unchanged: same options and Start', () => {
    const plain = render(choosing());
    const withCheck = render(choosing({ micCheck: check() }));
    const strip = (h) => h.replace(/<div class="fc-mic-check"[\s\S]*?<\/div><\/div>|<div class="fc-mic-check"[\s\S]*?<\/div>/, '');
    expect(strip(withCheck)).toBe(plain);
  });
});

describe('while it runs', () => {
  it('shows progress and Cancel, and Start is disabled', () => {
    const html = render(choosing({ micCheck: check({ phase: 'running', mode: 'speaker', step: 3, total: 6, label: 'Audio session playback, processing off' }) }));
    expect(text(html)).toContain('Trial 3 of 6… Audio session playback, processing off');
    expect(html).toContain('data-fc="mic-check-cancel"');
    expect(html).toMatch(/<button[^>]*data-fc="confirm"[^>]*disabled=""|<button[^>]*disabled=""[^>]*data-fc="confirm"/);
  });
});

describe('the result screen', () => {
  const speaker = { trials: [trial('A', 0.004), trial('B', 0.31), trial('C', 0, { skipped: 'This browser has no navigator.audioSession.' }), trial('D', 0, { peak: null, rms: null, notMeasured: 'audio context suspended' })], verdict: { best: 'B', text: 'Trial B hears the speaker (peak 0.31)' }, text: 'BLOCK' };
  it('a table with the best trial marked, the verdict, Copy and the other-device button', () => {
    const html = render(choosing({ micCheck: check({ phase: 'done', mode: 'speaker', speaker, text: 'BLOCK' }) }));
    const t = text(html);
    expect(t).toContain('Trial B hears the speaker (peak 0.31)');
    expect(t).toContain('B (best)');
    expect(t).toContain('0.310');
    expect(t).toContain('echo off · noise off · gain off');
    expect(t).toContain('play-and-record (active)');
    expect(t).toContain('Skipped: This browser has no navigator.audioSession.');
    expect(t).toContain('Not measured (audio context suspended)');
    expect(html).toContain('data-fc="mic-check-copy"');
    expect(t).toContain(MIC_CHECK_OTHER_BUTTON_TEXT);
    expect(t).toContain('BLOCK');
  });
  it('the other-device result line', () => {
    const other = { trials: [trial('A', 0.21)], verdict: { best: 'A', text: 'The microphone hears sound from another device (peak 0.21).' }, text: 'X' };
    const t = text(render(choosing({ micCheck: check({ phase: 'done', mode: 'other', other, text: 'X' }) })));
    expect(t).toContain('The microphone hears sound from another device (peak 0.21). Peak 0.210, RMS 0.0525.');
  });
});

describe('Copy results', () => {
  it('puts the block on the clipboard and the console', async () => {
    const writeText = vi.fn(async () => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    expect(await copyMicCheck('BLOCK', { navigator: { clipboard: { writeText } } })).toBe(MIC_CHECK_COPIED_TEXT);
    expect(writeText).toHaveBeenCalledWith('BLOCK');
    expect(info).toHaveBeenCalledWith('BLOCK');
  });
  it('a refused or missing clipboard says so', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    expect(await copyMicCheck('B', { navigator: {} })).toBe(MIC_CHECK_COPY_FAILED_TEXT);
    expect(await copyMicCheck('B', { navigator: { clipboard: { writeText: async () => { throw new Error('no'); } } } })).toBe(MIC_CHECK_COPY_FAILED_TEXT);
  });
});
