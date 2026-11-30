// F366 slice B: the panel header's status line and the block line, from figures the view already carries.
import { describe, expect, it } from 'vitest';
import { blockLine, meterLine, statusLine } from './panelStatus.js';

const s = (over = {}) => ({ status: 'running', minutesBought: 5, secondsLeft: 200, creditsHeld: 2500, transcript: [], claims: [], final: null, ...over });

describe('statusLine', () => {
  it('names only states the session already has', () => {
    expect(statusLine(s({ status: 'idle' }))).toMatchObject({ text: 'Off', tone: 'off' });
    expect(statusLine(s({ status: 'choosing' }))).toMatchObject({ text: 'Choose a length', tone: 'off' });
    expect(statusLine(s({ status: 'sharing' }))).toMatchObject({ text: 'Waiting for sharing', tone: 'wait' });
    expect(statusLine(s({ status: 'starting' }))).toMatchObject({ text: 'Starting…', tone: 'wait' });
    expect(statusLine(s({ status: 'ending' }))).toMatchObject({ text: 'Finishing…', tone: 'wait' });
    expect(statusLine(s({ status: 'ended' }))).toMatchObject({ text: 'Ended', tone: 'off' });
    expect(statusLine(s({ status: 'error' }))).toMatchObject({ text: 'Stopped by an error', tone: 'bad' });
  });
  it('listens until there is something to check, then shows the time used', () => {
    expect(statusLine(s())).toMatchObject({ text: 'Listening…', tone: 'on' });
    expect(statusLine(s({ transcript: [{ seq: 1, text: 'x' }] }))).toMatchObject({ text: 'Checking · 1:40 elapsed', tone: 'on' });
    expect(statusLine(s({ claims: [{ id: 'c' }] })).text).toBe('Checking · 1:40 elapsed');
  });
});

describe('blockLine', () => {
  it('is null where the view has no block', () => {
    expect(blockLine(s({ status: 'idle', minutesBought: 0 }))).toBeNull();
    expect(blockLine(s({ status: 'choosing', minutesBought: 0 }))).toBeNull();
    expect(blockLine(s({ minutesBought: 0 }))).toBeNull();
  });
  it('shows time used of minutes bought while running', () => {
    expect(blockLine(s())).toEqual({ text: '1:40 of 5 minutes used', fraction: 100 / 300, low: false });
    expect(blockLine(s()).text).not.toMatch(/credit|held/); // the rate line already says what is held
  });
  it('says one minute left at one minute or less', () => {
    expect(blockLine(s({ secondsLeft: 60 }))).toMatchObject({ text: 'Less than a minute left in this block', low: true });
    expect(blockLine(s({ secondsLeft: 12 })).low).toBe(true);
    expect(blockLine(s({ secondsLeft: 61 })).low).toBe(false);
  });
  it('F424: a one-minute block is low only for its last 30 seconds, and says so in seconds', () => {
    expect(blockLine(s({ minutesBought: 1, secondsLeft: 60 })).low).toBe(false);
    expect(blockLine(s({ minutesBought: 1, secondsLeft: 31 })).low).toBe(false);
    expect(blockLine(s({ minutesBought: 1, secondsLeft: 30 }))).toMatchObject({ text: 'Less than 30 seconds left in this block', low: true });
    expect(blockLine(s({ minutesBought: 2, secondsLeft: 60 }))).toMatchObject({ text: 'Less than a minute left in this block', low: true });
  });
  it('uses the single minute word for a one-minute block', () => {
    expect(blockLine(s({ minutesBought: 1, secondsLeft: 100 })).text).toContain('of 1 minute used');
  });
  it('after the end reports the minutes used the server returned, when it did', () => {
    expect(blockLine(s({ status: 'ended', secondsLeft: 0, final: { minutes_used: 3 } }))).toEqual({ text: '3 of 5 minutes used', fraction: 0.6, low: false });
    expect(blockLine(s({ status: 'ended', secondsLeft: 0, final: null }))).toBeNull();
  });
  it('never exceeds a full bar', () => {
    expect(blockLine(s({ secondsLeft: -5 })).fraction).toBe(1);
  });
});

// F427 T2: the price line leaves the scrolling body (Stop's title, the Summary tab); it is built here.
describe('rateLine', () => {
  it('is the rate and, when the server said it, what is held', async () => {
    const { rateLine } = await import('./panelStatus.js');
    expect(rateLine(s({ creditsPerMinute: 500, creditsHeld: 2500 }))).toBe('500 credits a minute · 2,500 credits held');
    expect(rateLine(s({ creditsPerMinute: 500, creditsHeld: null }))).toBe('500 credits a minute');
  });
  it('is null before the server has priced the session, and while choosing, sharing or starting', async () => {
    const { rateLine } = await import('./panelStatus.js');
    expect(rateLine(s({ creditsPerMinute: null }))).toBeNull();
    for (const status of ['choosing', 'sharing', 'starting']) expect(rateLine(s({ status, creditsPerMinute: 500 }))).toBeNull();
    expect(rateLine(s({ status: 'ended', creditsPerMinute: 500, creditsHeld: 2500 }))).toBe('500 credits a minute · 2,500 credits held');
  });
});

// F480: an open-ended session shows a meter, not a countdown or a block bar.
describe('meterLine (F480)', () => {
  const open = (over = {}) => s({ openEnded: true, creditsPerMinute: 500, minutesBought: 15, secondsLeft: 15 * 60, ...over });
  it('is null for a fixed session and where nothing runs', () => {
    expect(meterLine(s())).toBeNull();
    expect(meterLine(open({ status: 'choosing' }))).toBeNull();
    expect(meterLine(open({ status: 'ended' }))).toBeNull();
  });
  it('counts whole minutes used, as the server charges: max(1, ceil(seconds / 60))', () => {
    const at = (elapsed) => meterLine(open({ secondsLeft: 15 * 60 - elapsed }));
    expect(at(0)).toBe('1 min · 500 credits');
    expect(at(59)).toBe('1 min · 500 credits');
    expect(at(60)).toBe('1 min · 500 credits'); // ceil(60 / 60) = 1: exactly one minute is one minute charged
    expect(at(61)).toBe('2 min · 1,000 credits');
    expect(at(120)).toBe('2 min · 1,000 credits');
    expect(at(11 * 60 + 30)).toBe('12 min · 6,000 credits');
    expect(at(14 * 60 + 59)).toBe('15 min · 7,500 credits');
  });
  it('follows an extension (more minutes bought, more seconds left)', () => {
    expect(meterLine(open({ minutesBought: 20, secondsLeft: 20 * 60 - 12 * 60 }))).toBe('12 min · 6,000 credits');
  });
  it('shows the minutes alone while the price is unknown, and stays within the minutes bought', () => {
    expect(meterLine(open({ creditsPerMinute: null, secondsLeft: 0 }))).toBe('15 min');
    expect(meterLine(open({ status: 'ending', secondsLeft: 0 }))).toBe('15 min · 7,500 credits');
  });
});

describe('blockLine for an open-ended session (F480)', () => {
  it('draws no block bar: the block rolls on', () => {
    expect(blockLine(s({ openEnded: true }))).toBeNull();
    expect(blockLine(s({ openEnded: true, status: 'ended', final: { minutes_used: 12 } }))).toBeNull();
  });
});
