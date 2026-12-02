// F519 (NAV-1): a user who already has a persona can leave the chooser (Close, Escape); first-time onboarding
// (no onCancel) cannot.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../lib/supabaseClient.js', () => ({ supabase: { rpc: vi.fn() } }));
import PersonaChooser, { holdChooserFocus } from './PersonaChooser.jsx';

// A minimal document: keydown listeners, an active element and focusable stand-ins.
const fakeDoc = (opener) => {
  const listeners = {};
  const doc = {
    activeElement: opener,
    addEventListener: (type, fn) => { listeners[type] = fn; },
    removeEventListener: (type, fn) => { if (listeners[type] === fn) delete listeners[type]; },
    listeners,
  };
  return doc;
};
const focusable = (doc, extra = {}) => {
  const el = { isConnected: true, focus: vi.fn(() => { doc.activeElement = el; }), ...extra };
  return el;
};

describe('PersonaChooser close control', () => {
  it('has a labelled Close button when it can be cancelled', () => {
    const html = renderToStaticMarkup(<PersonaChooser onCancel={() => {}} onDone={() => {}} />);
    expect(html).toMatch(/<button[^>]*class="persona-close"[^>]*aria-label="Close persona chooser"/);
    expect(html).toContain('aria-modal="true"');
  });

  it('has no Close button during first-time onboarding', () => {
    const html = renderToStaticMarkup(<PersonaChooser onDone={() => {}} />);
    expect(html).not.toContain('persona-close');
    expect(html).toContain('aria-modal="true"');
  });
});

describe('holdChooserFocus', () => {
  it('moves focus into the chooser, closes on Escape and returns focus to the opener', () => {
    const doc = fakeDoc(null);
    const opener = focusable(doc);
    doc.activeElement = opener;
    const root = focusable(doc, { ownerDocument: doc });
    const onEscape = vi.fn();
    const stop = holdChooserFocus(root, { onEscape });
    expect(root.focus).toHaveBeenCalled();
    const preventDefault = vi.fn();
    doc.listeners.keydown({ key: 'Escape', preventDefault });
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalled();
    doc.listeners.keydown({ key: 'a', preventDefault: vi.fn() });
    expect(onEscape).toHaveBeenCalledTimes(1);
    stop();
    expect(doc.listeners.keydown).toBeUndefined();
    expect(opener.focus).toHaveBeenCalled();
  });

  it('ignores Escape when it cannot be cancelled (first-time onboarding)', () => {
    const doc = fakeDoc(null);
    const root = focusable(doc, { ownerDocument: doc });
    holdChooserFocus(root, {});
    expect(() => doc.listeners.keydown?.({ key: 'Escape', preventDefault: vi.fn() })).not.toThrow();
  });

  it('does not send focus to an opener that has left the page', () => {
    const doc = fakeDoc(null);
    const opener = focusable(doc, { isConnected: false });
    doc.activeElement = opener;
    const root = focusable(doc, { ownerDocument: doc });
    holdChooserFocus(root, { onEscape: vi.fn() })();
    expect(opener.focus).not.toHaveBeenCalled();
  });
});
