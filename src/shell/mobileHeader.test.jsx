import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import MobileHeader from './MobileHeader.jsx';

const find = (node, test) => {
  if (!node || typeof node !== 'object') return null;
  if (test(node)) return node;
  for (const child of [node.props?.children].flat(Infinity)) { const hit = find(child, test); if (hit) return hit; }
  return null;
};

describe('MobileHeader', () => {
  it('outside the AI chat: the site logo without a duplicate desk menu', () => {
    const html = renderToStaticMarkup(<MobileHeader lang="en" />);
    expect(html).toContain('<header class="nter-mobile-header" role="banner" aria-label="Mobile Header"');
    expect(html).not.toContain('class="nter-mob-hamburger"');
    expect(html).not.toContain('aria-label="Open navigation menu"');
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

  it('returns to the source instead of opening the drawer for contextual chat', () => {
    const onAiBack = vi.fn();
    const onOpenNav = vi.fn();
    const props = { aiOpen: true, aiBackLabel: 'Back to passage', onAiBack, onOpenNav };
    const header = MobileHeader(props);
    const back = find(header, (n) => n.type === 'button' && n.props['aria-label'] === 'Back to passage');
    expect(back).not.toBeNull();
    back.props.onClick();
    expect(onAiBack).toHaveBeenCalledOnce();
    expect(onOpenNav).not.toHaveBeenCalled();
    expect(renderToStaticMarkup(header)).not.toContain('Open navigation menu');
    expect(renderToStaticMarkup(<MobileHeader {...props} aiOpen={false} />)).not.toContain('Back to passage');
  });

  it('supports Hindi labels', () => {
    const html = renderToStaticMarkup(<MobileHeader aiOpen lang="hi" />);
    expect(html).toContain('aria-label="मोबाइल हेडर"');
    expect(html).toContain('aria-label="नेविगेशन मेनू खोलें"');
  });

  // F479: Live TV was only in the hidden desktop top bar, so phones could not reach it.
  it('shows a Live TV button that calls onLiveTv, and marks it while Live TV is open (F479)', () => {
    const onLiveTv = vi.fn();
    const tree = MobileHeader({ onLiveTv, lang: 'en' });
    find(tree, (n) => n.type === 'button' && n.props['aria-label'] === 'Live TV').props.onClick();
    expect(onLiveTv).toHaveBeenCalledOnce();
    const closed = renderToStaticMarkup(<MobileHeader onLiveTv={onLiveTv} lang="en" />);
    expect(closed).toContain('aria-label="Live TV"');
    expect(closed).toContain('class="nter-mob-livetv"');
    expect(closed).not.toContain('aria-current');
    const open = renderToStaticMarkup(<MobileHeader onLiveTv={onLiveTv} liveTvOpen lang="en" />);
    expect(open).toContain('aria-current="page"');
    expect(renderToStaticMarkup(<MobileHeader onLiveTv={onLiveTv} lang="hi" />)).toContain('aria-label="लाइव टीवी"');
  });

  it('has no Live TV button while the AI chat is open (F479)', () => {
    expect(renderToStaticMarkup(<MobileHeader aiOpen onLiveTv={() => {}} lang="en" />)).not.toContain('nter-mob-livetv');
  });
});
