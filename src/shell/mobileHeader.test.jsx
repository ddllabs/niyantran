import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import MobileHeader from './MobileHeader.jsx';

describe('MobileHeader', () => {
  it('outside the AI chat: the menu button and the site logo, and no Chat | Work switch (F433)', () => {
    const html = renderToStaticMarkup(<MobileHeader lang="en" />);
    expect(html).toContain('<header class="nter-mobile-header" role="banner" aria-label="Mobile Header"');
    expect(html).toContain('class="nter-mob-hamburger"');
    expect(html).toContain('aria-label="Open navigation menu"');
    expect(html).toContain('class="nter-mob-brand-mark"');
    expect(html).toContain('src="/brand/logo-128.webp"');
    // The AI slot is present but hidden until the chat opens.
    expect(html).toMatch(/class="nter-mob-ai-slot"[^>]*hidden=""/);
    for (const gone of ['nter-mob-segmented', 'role="tablist"', 'nter-mob-tab-chat', 'nter-mob-tab-work', 'nter-mob-doc-icon']) {
      expect(html).not.toContain(gone);
    }
  });

  it('with the AI chat open, the bar hands its space to the chat controls (F433)', () => {
    const html = renderToStaticMarkup(<MobileHeader aiOpen lang="en" />);
    expect(html).toContain('class="nter-mobile-header is-ai"');
    expect(html).toContain('class="nter-mob-hamburger"');
    expect(html).toMatch(/class="nter-mob-ai-slot" data-testid="mob-ai-slot"/);
    expect(html).not.toMatch(/class="nter-mob-ai-slot"[^>]*hidden/);
    expect(html).not.toContain('class="nter-mob-brand-mark"');
  });

  it('supports Hindi labels', () => {
    const html = renderToStaticMarkup(<MobileHeader lang="hi" />);
    expect(html).toContain('aria-label="मोबाइल हेडर"');
    expect(html).toContain('aria-label="नेविगेशन मेनू खोलें"');
  });
});
