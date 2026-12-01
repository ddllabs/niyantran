// F496: the guidance on the phone routes. The no-speech warning on the microphone route says what to check instead of
// "Is the video muted or paused?"; the 30-second stop says the device could not hear the video and what was charged;
// iPhone gets one more line in the microphone notice. Desktop wording is unchanged.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { FactCheckPanel } from './FactCheckPanel.jsx';
import { NO_SOUND_YET_TEXT, IOS_UNMUTE_TEXT, MIC_GUIDANCE_TEXT, MIC_STEPS_TEXT, NOT_HEARD_TEXT, notHeardText, silenceNoticeText } from './factCheckText.js';

const noop = () => {};
const base = (status, extra = {}, session = {}) => ({
  flag: { available: true, creditsPerMinute: 500, userId: 'u', sharing: null }, supported: true, ready: true, announcement: '', balance: 5000, captureFailures: 0,
  session: {
    status, sessionId: 's', minutesBought: 5, creditsPerMinute: 500, creditsHeld: 2500, secondsLeft: 250,
    transcript: [], claims: [], silentFor: 0, skippedPieces: 0, droppedTurns: 0, budgetReached: false, final: null, endReason: null, error: null, ...session,
  },
  ...extra,
});
const render = (v) => renderToStaticMarkup(
  <FactCheckPanel view={v} persistent isMuted={false} onUnmute={noop} onConfirm={noop} onCancel={noop} onStop={noop} onRetry={noop} onDismiss={noop} onChoose={noop} channelName="DD News" />,
);
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/&#x27;/g, '\'');
const cap = (route, lastCapture = route, platform = 'android', audible = true) => ({ capture: { route, lastCapture, external: false, capable: true, platform, audible } });
const OLD_QUESTION = 'Is the video muted or paused?';
const GUIDANCE = 'Turn the volume up, disconnect headphones or Bluetooth, and check the video is not muted inside the player. The channel can also be playing on another screen near this device.';

describe('the no-speech warning', () => {
  const quiet = { silentFor: 31000 };
  it('the guidance text is exactly the agreed sentence', () => {
    expect(MIC_GUIDANCE_TEXT).toBe(GUIDANCE);
    expect(IOS_UNMUTE_TEXT).toBe('On iPhone, unmute the video inside the player first.');
  });
  it('microphone route: the guidance replaces the question', () => {
    const t = text(render(base('running', cap('microphone'), quiet)));
    expect(t).toContain('No speech heard for 30 seconds. The session ends by itself if this goes on for 90 seconds, and the time is still charged.');
    expect(t).toContain(GUIDANCE);
    expect(t).not.toContain(OLD_QUESTION);
  });
  it('stream route: unchanged', () => {
    const t = text(render(base('running', cap('element'), quiet)));
    expect(t).toContain(OLD_QUESTION);
    expect(t).not.toContain(GUIDANCE);
  });
  it('desktop (no capture key): unchanged', () => {
    const t = text(render(base('running', {}, quiet)));
    expect(t).toContain(silenceNoticeText(30000, 90000));
    expect(silenceNoticeText(30000, 90000)).toMatch(/Is the video muted or paused\?$/);
    expect(t).not.toContain(GUIDANCE);
  });
});

describe('the 30-second stop', () => {
  it('microphone: what happened, the charge from the stop answer, and the guidance', () => {
    const t = text(render(base('ended', cap('microphone'), { endReason: 'not_heard', final: { minutes_used: 1, credits_charged: 500, balance: 4500 } })));
    expect(t).toContain(`Fact-check stopped because this device could not hear the video. You were charged for one minute. ${GUIDANCE}`);
  });
  it('the charge is the minutes the stop answer gives, never a made-up figure', () => {
    expect(notHeardText({ minutes_used: 2 }, { microphone: true })).toBe(`${NOT_HEARD_TEXT} You were charged for 2 minutes. ${GUIDANCE}`);
    expect(notHeardText(null, { microphone: true })).toBe(`${NOT_HEARD_TEXT} ${GUIDANCE}`);
    expect(notHeardText({ credits_charged: 500 }, { microphone: false })).toBe(NOT_HEARD_TEXT);
  });
  it('stream route: no microphone guidance', () => {
    const t = text(render(base('ended', cap('element'), { endReason: 'not_heard', final: { minutes_used: 1, credits_charged: 500 } })));
    expect(t).toContain('Fact-check stopped because this device could not hear the video. You were charged for one minute.');
    expect(t).not.toContain(GUIDANCE);
  });
});

describe('the microphone notice on the start screen', () => {
  it('iPhone: one more line', () => {
    const t = text(render(base('choosing', cap('microphone', null, 'ios'))));
    expect(t).toContain(MIC_STEPS_TEXT.replace(/\s+/g, ' '));
    expect(t).toContain('On iPhone, unmute the video inside the player first.');
  });
  it('Android and other devices: no iPhone line', () => {
    for (const platform of ['android', 'desktop']) {
      expect(text(render(base('choosing', cap('microphone', null, platform))))).not.toContain('On iPhone');
    }
  });
  it('iPhone on the stream route: no iPhone line (it is part of the microphone notice)', () => {
    expect(text(render(base('choosing', cap('element', null, 'ios'))))).not.toContain('On iPhone');
  });
});

describe('F496 review: before anything audible, the notice tells the 30-second rule, not the 90-second one', () => {
  const NOW = 'No sound heard yet. The session stops by itself after 30 seconds without sound, and one minute is charged.';
  it('the text is exactly the agreed one', () => { expect(NO_SOUND_YET_TEXT).toBe(NOW); });
  it('microphone route, nothing audible yet: the 30-second notice and the guidance, never the 90-second wording', () => {
    for (const silentFor of [10000, 31000]) {
      const t = text(render(base('running', cap('microphone', 'microphone', 'ios', false), { silentFor })));
      expect(t).toContain(`${NOW} ${GUIDANCE}`);
      expect(t).not.toContain('90 seconds');
    }
  });
  it('stream route, nothing audible yet: the 30-second notice without the microphone guidance', () => {
    const t = text(render(base('running', cap('element', 'element', 'android', false), { silentFor: 12000 })));
    expect(t).toContain(NOW);
    expect(t).not.toContain(GUIDANCE);
    expect(t).not.toContain('90 seconds');
  });
  it('not before two silent pieces (10 s)', () => {
    const t = text(render(base('running', cap('microphone', 'microphone', 'android', false), { silentFor: 5000 })));
    expect(t).not.toContain(NOW);
  });
  it('once something audible was captured: the 90-second wording', () => {
    const t = text(render(base('running', cap('microphone', 'microphone', 'android', true), { silentFor: 31000 })));
    expect(t).not.toContain(NOW);
    expect(t).toContain('if this goes on for 90 seconds');
  });
  it('desktop (no capture key): never the 30-second notice', () => {
    const t = text(render(base('running', {}, { silentFor: 31000 })));
    expect(t).not.toContain(NOW);
    expect(t).toContain(silenceNoticeText(30000, 90000));
  });
});
