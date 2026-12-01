// F514 (OTHER-14): the verify-email and sign-in screens offered "Open Gmail" for every address. A mail
// shortcut is shown only for an address on a provider we know; any other address gets generic wording.
const PROVIDERS = [
  { name: 'Gmail', href: 'https://mail.google.com', domains: ['gmail.com', 'googlemail.com'] },
  { name: 'Outlook', href: 'https://outlook.live.com/mail', domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'] },
  { name: 'Yahoo Mail', href: 'https://mail.yahoo.com', domains: ['yahoo.com', 'yahoo.in', 'yahoo.co.in', 'ymail.com'] },
  { name: 'iCloud Mail', href: 'https://www.icloud.com/mail', domains: ['icloud.com', 'me.com'] },
  { name: 'Proton Mail', href: 'https://mail.proton.me', domains: ['proton.me', 'protonmail.com'] },
];

/** The mail provider for an email address, or null when it is not one we know. */
export function mailProviderFor(email) {
  const domain = String(email || '').trim().toLowerCase().split('@').pop();
  if (!domain || domain === String(email || '').trim().toLowerCase()) return null;
  return PROVIDERS.find((p) => p.domains.includes(domain)) || null;
}
