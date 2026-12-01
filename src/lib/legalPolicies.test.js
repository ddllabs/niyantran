import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { COMPANY, PRIVACY_POLICY as DEFAULT_PRIVACY, TERMS_OF_SERVICE as DEFAULT_TERMS, REFUND_POLICY, DELIVERY_POLICY, ABOUT_PAGE, CONTACT_PAGE } from './legalPolicies.js';

const text = doc => doc.sections.map(s => `${s.title}\n${s.body}`).join('\n');
const docs = { privacy: DEFAULT_PRIVACY, terms: DEFAULT_TERMS, refunds: REFUND_POLICY, delivery: DELIVERY_POLICY, about: ABOUT_PAGE, contact: CONTACT_PAGE };

it('names the operating company, contact and grievance officer on every policy page', () => {
  for (const [name, doc] of Object.entries(docs)) {
    expect(doc.org, name).toBe(COMPANY.legalName);
    expect(doc.email, name).toBe('niyantranai@gmail.com');
    const body = text(doc);
    expect(body, name).toContain('Niyantran Consulting Pvt. Ltd.');
    expect(body, name).toContain('Tamanesh Kauri');
    expect(body, name).toContain('+91 80134 25401');
  }
});

it('lists the processors the product actually sends personal data to', () => {
  const body = text(DEFAULT_PRIVACY);
  for (const processor of ['Supabase', 'OpenRouter', 'Razorpay', 'Vercel', 'Google']) expect(body).toContain(processor);
  expect(body).toContain('Grievance Officer');
  expect(body).not.toMatch(/we collect (your )?IP address/i);
});

// F130: web search sends a query to a search provider, so the policy names it and what it receives.
it('names OpenRouter and Exa for web search, what they receive, and that it may leave India', () => {
  const body = text(DEFAULT_PRIVACY);
  expect(body).toMatch(/OpenRouter[^\n]*web search[^\n]*Exa/);
  expect(body).toMatch(/Exa[^\n]*search query/);
  expect(body).toMatch(/not your name, email address or account/);
  expect(body).toMatch(/including AI model providers, web search and hosting/);
  // F131: site icons for web sources are fetched by our server, so DuckDuckGo never sees the reader.
  expect(body).toMatch(/Exa receives the query[^\n]*site icons[^\n]*our server[^\n]*DuckDuckGo[^\n]*domain names?, not your/);
  expect(DEFAULT_PRIVACY.lastUpdated).toBe('1 December 2026');
});

// F483: Google Analytics is switched on, so the policy says what it sets and sends, and no longer claims no tracking cookies.
it('describes Google Analytics, its cookies and what it is sent', () => {
  const body = text(DEFAULT_PRIVACY);
  expect(body).not.toContain('We do not use advertising or tracking cookies.');
  expect(body).toContain("- The Terminal keeps your sign-in session and preferences (such as layout and recent views) in your browser's local storage.\n- We use Google Analytics to count visits and see, in aggregate, which pages are used. It sets cookies in your browser (such as `_ga`) and sends Google the address of the page you open, your browser and device type, and your network address, from which Google derives an approximate location. We do not send Google your name, your email address or anything you type. We do not use advertising cookies.");
  expect(body).toContain('- Google: sign-in with Google, web fonts loaded by the site, and Google Analytics for the usage measurement described above. Google may process this data outside India.');
});

// F485: page views are recorded with a page key, the sending website and campaign tags, and a 30-day first-visit reference.
it('describes the page view records, campaign tags and the first-visit reference', () => {
  const body = text(DEFAULT_PRIVACY);
  expect(body).toContain(
    '### Product usage\n- Events such as opening a page or a desk or finishing a tour, with a random session identifier and, when you are signed in, your account identifier. For each page we record which page it is, never what you type or search for. For the first page of a visit we also record the name of the website that sent you and any campaign tags in the link (such as utm_campaign), and your browser keeps the identifier of your first visit for 30 days so that a sign-up can be credited to the visit that brought you. We do not store your IP address with these events. To prevent abuse we keep a one-way, keyed hash of the network address for one hour.',
  );
  expect(body).not.toContain('opening a desk or finishing a tour');
  expect(DEFAULT_PRIVACY.lastUpdated).toBe('1 December 2026');
});

it('states the owner plans, monthly billing, no GST and Kolkata courts in the terms', () => {
  const body = text(DEFAULT_TERMS);
  for (const price of ['₹399', '₹999', '₹9,999']) expect(body).toContain(price);
  expect(body).toMatch(/monthly/i);
  expect(body).toMatch(/not registered under GST/i);
  expect(DEFAULT_TERMS.courts).toMatch(/Kolkata/);
});

it('keeps no-refund terms with the mandatory exceptions and delivery timing', () => {
  const refunds = text(REFUND_POLICY);
  expect(refunds).toMatch(/non-refundable/i);
  expect(refunds).toMatch(/duplicate/i);
  expect(refunds).toMatch(/7 working days/);
  expect(refunds).toMatch(/end of the current billing (month|period)/i);
  expect(text(DELIVERY_POLICY)).toMatch(/nothing (physical )?is shipped/i);
});

it('routes the new pages and links every policy from the footer', () => {
  const site = readFileSync(new URL('../marketing/MarketingSite.jsx', import.meta.url), 'utf8');
  const footer = site.slice(site.indexOf('<footer'), site.indexOf('</footer>'));
  for (const page of ['about', 'contact', 'refunds', 'delivery']) {
    expect(site).toContain(`page === '${page}'`);
    expect(footer).toContain(`go('${page}')`);
  }
  expect(footer).toMatch(/operated by/i);
});

it('dates the updated seller identity on all affected policies', () => {
  expect(DEFAULT_TERMS.lastUpdated).toBe('21 October 2026');
  expect(REFUND_POLICY.lastUpdated).toBe('21 October 2026');
});

// F111 owner-approved wording (spec §10.1, approved 2026-10-14).
it('states the credit value, the credit rules and how answers are charged', () => {
  const terms = text(DEFAULT_TERMS);
  expect(terms).toContain('One credit is worth ₹0.01 of AI processing.');
  expect(terms).toContain('Credits: new accounts receive 10,000 credits once, valid for 30 days.');
  expect(terms).not.toMatch(/10%|carry into the next month/);
  expect(terms).toContain('Top-up credits, when offered, are valid for 12 months.');
  expect(terms).toContain('How answers are charged: an answer that fails without giving you any text uses no credits.');
  expect(terms).toContain('the difference is taken from your next credits');
  expect(terms).not.toContain('Unused credits remain available on your account');
  const refunds = text(REFUND_POLICY);
  expect(refunds).not.toMatch(/10%|carry into the next month/);
  expect(refunds).toContain('Monthly credits expire on the dates shown in your account.');
  expect(refunds).not.toContain('Unused credits remain on your account');
});

// F161 (owner approved 2026-10-14): no automatic renewal at launch, and paid-only models are stated.
it('describes no automatic renewal or payment mandate, and says some models are paid-only', () => {
  const terms = text(DEFAULT_TERMS);
  const refunds = text(REFUND_POLICY);
  for (const t of [terms, refunds]) expect(t).not.toMatch(/automatic renewal|payment mandate|renewal charge|renewal payment/i);
  expect(terms).toContain('Plans do not renew automatically: your plan ends at the end of the paid month unless you pay again.');
  expect(terms).toContain('some AI models are available on paid plans only');
  expect(terms).not.toMatch(/Other models use credits on every plan/);
});

// F493: fact-check on phones listens through the microphone or reads the stream on the page.
it('says how fact-check hears audio on phones, that nearby sound is included, and that it is not stored', () => {
  const body = text(DEFAULT_PRIVACY);
  expect(body).toContain("- On phones, and in browsers that cannot share a tab's sound, fact-check listens through your device's microphone or reads the sound of the stream playing on the page, only while a session you started is running. That sound, which can include other sound near your device, is sent to our transcription provider to be turned into text and is not stored by us.");
  expect(DEFAULT_PRIVACY.lastUpdated).toBe('1 December 2026');
});
