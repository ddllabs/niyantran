// F536: the start screen of the tab-sharing route (a computer) says that Chrome shows a "Sharing this tab" bar while
// fact-check listens and that its Stop sharing button ends the session. The microphone and stream routes (phones) never
// say it: a phone shares no tab.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { Choose, SHARING_BAR_TEXT } from './FactCheckPanel.jsx';

const noop = () => {};
const view = (extra = {}) => ({
  flag: { available: true, creditsPerMinute: 500, userId: 'u', sharing: null }, supported: true, ready: true, announcement: '', balance: 5000, captureFailures: 0,
  session: { status: 'choosing', transcript: [], claims: [], silentFor: 0, final: null, endReason: null, error: null }, ...extra,
});
const render = (v, props = {}) => renderToStaticMarkup(<Choose view={v} isMuted={false} onUnmute={noop} onConfirm={noop} onCancel={noop} {...props} />);
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/&#x27;/g, '\'');
const cap = (route, extra = {}) => ({ capture: { route, lastCapture: route, external: false, capable: true, ...extra } });

describe('the "Sharing this tab" line', () => {
  it('is short, plain, and names the bar and its Stop sharing button', () => {
    expect(SHARING_BAR_TEXT.length).toBeLessThan(120);
    expect(SHARING_BAR_TEXT).toMatch(/“Sharing this tab” bar/);
    expect(SHARING_BAR_TEXT).toMatch(/Stop sharing/);
    expect(SHARING_BAR_TEXT).toMatch(/ends the session/);
  });
  it('is on the tab-sharing route, right after the line about the browser asking to share', () => {
    const t = text(render(view()));
    expect(t).toContain('Your browser will ask to share this tab’s audio. While it listens, Chrome shows a “Sharing this tab” bar. Its Stop sharing button ends the session.');
  });
  it('is on the external-window variant of the tab-sharing route too', () => {
    const t = text(render(view(), { external: true }));
    expect(t).toContain('Choose the YouTube window’s tab');
    expect(t).toContain(SHARING_BAR_TEXT);
  });
  it('is not on the microphone route', () => {
    expect(text(render(view(cap('microphone'))))).not.toMatch(/Sharing this tab|Stop sharing/);
  });
  it('is not on the stream route', () => {
    expect(text(render(view(cap('element'))))).not.toMatch(/Sharing this tab|Stop sharing/);
  });
});
