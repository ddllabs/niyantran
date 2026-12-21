// F555: the "Now discussing" line: one line above the claims while a session runs, from the ledger's current topic.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { FactCheckPanel } from './FactCheckPanel.jsx';
import { currentTopic } from '../../lib/factcheck/session.js';

const sessionBase = {
  status: 'idle', sessionId: null, minutesBought: 0, creditsPerMinute: null, creditsHeld: null, secondsLeft: 0,
  transcript: [], claims: [], silentFor: 0, skippedPieces: 0, droppedTurns: 0, budgetReached: false, final: null, endReason: null, error: null,
};
const view = (session = {}) => ({
  flag: { available: true, creditsPerMinute: 500, recheckCredits: null, userId: 'u1' }, supported: true, ready: true,
  session: { ...sessionBase, ...session }, announcement: '', balance: 10000, rechecks: {},
});
const running = (over = {}) => view({
  status: 'running', minutesBought: 5, secondsLeft: 200, creditsHeld: 2500, creditsPerMinute: 500,
  transcript: [{ seq: 0, text: 'Good evening', startMs: 0 }],
  claims: [{ id: '1', quote: 'q', claim_en: 'Claim 1', claimant: null, reported_by: null, kind: 'claim', status: 'pending' }],
  ...over,
});
const render = (v) => renderToStaticMarkup(
  <FactCheckPanel view={v} persistent channelName="Sansad TV" playable isMuted={false} onUnmute={() => {}} onConfirm={() => {}}
    onCancel={() => {}} onStop={() => {}} onRetry={() => {}} onDismiss={() => {}} onChoose={() => {}} />,
);
const TOPIC = 'Women’s reservation bill debate in the Lok Sabha';

describe('Now discussing', () => {
  it('shows one line with the topic above the claims while running', () => {
    const html = render(running({ topic: TOPIC }));
    expect(html.match(/data-fc="now-discussing"/g)).toHaveLength(1);
    expect(html).toContain('<p class="fc-topic" data-fc="now-discussing"><span class="fc-topic-label">Now discussing:</span> <span dir="auto">Women’s reservation bill debate in the Lok Sabha</span></p>');
    // In the Claims panel: above the "Now hearing" line and the claims.
    const at = (needle) => html.indexOf(needle);
    expect(at('id="fc-panel-claims"')).toBeLessThan(at('data-fc="now-discussing"'));
    expect(at('data-fc="now-discussing"')).toBeLessThan(at('data-fc="now-hearing"'));
    expect(at('data-fc="now-hearing"')).toBeLessThan(at('Claim 1'));
    expect(at('Claim 1')).toBeLessThan(at('id="fc-panel-transcript"'));
  });

  it('shows the line in the listening state, before the first claim', () => {
    const html = render(running({ topic: TOPIC, claims: [] }));
    expect(html.match(/data-fc="now-discussing"/g)).toHaveLength(1);
    expect(html.indexOf('data-fc="live-empty"')).toBeLessThan(html.indexOf('data-fc="now-discussing"'));
    expect(html.indexOf('data-fc="now-discussing"')).toBeLessThan(html.indexOf('Good evening'));
  });

  it('shows nothing with no topic, and nothing once the session is not running', () => {
    for (const v of [running(), running({ topic: null }), running({ topic: '' }), view({ status: 'ended', topic: TOPIC, claims: [] })]) {
      expect(render(v)).not.toContain('now-discussing');
    }
  });

  it('escapes the topic: model text is never markup', () => {
    const html = render(running({ topic: '<img src=x onerror=alert(1)>' }));
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe('currentTopic', () => {
  it('reads the ledger’s current topic entry, cleaned and at most 200 characters', () => {
    expect(currentTopic({ entries: [{ name: 'Amit Shah', kind: 'person', note: 'Home Minister' }, { name: 'current topic', kind: 'topic', note: `  ${TOPIC}\n ` }] })).toBe(TOPIC);
    expect(currentTopic({ entries: [{ name: 'Current Topic', kind: 'topic', note: 'क'.repeat(500) }] })).toHaveLength(200);
  });
  it('is null without one: no ledger, another kind or name, or an empty note', () => {
    for (const ledger of [null, undefined, {}, { entries: 'x' }, { entries: [{ name: 'current topic', kind: 'person', note: 'x' }] },
      { entries: [{ name: 'topic', kind: 'topic', note: 'x' }] }, { entries: [{ name: 'current topic', kind: 'topic', note: '  ' }] }, { entries: [null] }]) {
      expect(currentTopic(ledger)).toBeNull();
    }
  });
});
