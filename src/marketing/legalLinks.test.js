// F534 (LNK-4): signed in, the links inside the policy pages (hash links such as /#/terms) landed on the terminal Home.
// They now point at the clean policy paths, and a legal hash is a marketing page for a signed-in reader too.
import { describe, expect, it } from 'vitest';
import { PRIVACY_POLICY, TERMS_OF_SERVICE, REFUND_POLICY, DELIVERY_POLICY } from '../lib/legalPolicies.js';
import { isLegalHash, LEGAL_PATHS } from './legalRoutes.js';

const everyBody = (doc) => doc.sections.map((s) => s.body).join('\n');

describe('links inside the policy pages', () => {
  it.each([['Privacy', PRIVACY_POLICY], ['Terms', TERMS_OF_SERVICE], ['Refunds', REFUND_POLICY], ['Delivery', DELIVERY_POLICY]])('%s links a policy by its clean path', (_, doc) => {
    expect(doc, 'policy export').toBeTruthy();
    const links = [...everyBody(doc).matchAll(/\]\((\/[^)]*)\)/g)].map((m) => m[1]);
    const legalLinks = links.filter((href) => /^\/(?:#\/)?(terms|privacy|refunds|about|contact|delivery)\b/.test(href));
    for (const href of legalLinks) expect(href).toBe(`/${href.replace(/^\/(?:#\/)?/, '')}`);
    expect(legalLinks.some((href) => href.includes('#'))).toBe(false);
  });
});

describe('isLegalHash', () => {
  it('is true for each policy page hash and false for desks and the other marketing pages', () => {
    for (const page of Object.keys(LEGAL_PATHS)) expect(isLegalHash(`#/${page}`), page).toBe(true);
    expect(isLegalHash('#/terms')).toBe(true);
    for (const hash of ['', '#/', '#/national/Bills', '#/login', '#/pricing', '#/livetv', '#/files']) expect(isLegalHash(hash), hash).toBe(false);
  });
});
