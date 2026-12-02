// F534 (LNK-21): mailto: and tel: links in the policy pages carried target="_blank", leaving an empty tab behind.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RichText } from './LegalDocPage.jsx';

const html = (text) => renderToStaticMarkup(<RichText text={text} />);

describe('policy text links', () => {
  it('opens mailto and tel links in the same tab', () => {
    expect(html('[Write to us](mailto:a@example.com)')).toBe('<a href="mailto:a@example.com">Write to us</a>');
    expect(html('[Call](tel:+911234567890)')).toBe('<a href="tel:+911234567890">Call</a>');
  });
  it('keeps site links in the same tab and other sites in a new tab', () => {
    expect(html('[Terms](/terms)')).toBe('<a href="/terms">Terms</a>');
    expect(html('[Gazette](https://example.gov.in/x)')).toContain('target="_blank"');
  });
});
