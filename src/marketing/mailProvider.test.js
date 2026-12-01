import { expect, it } from 'vitest';
import { mailProviderFor } from './mailProvider.js';

it('knows the common providers by the address domain, case-insensitively', () => {
  expect(mailProviderFor('a@gmail.com')).toMatchObject({ name: 'Gmail', href: 'https://mail.google.com' });
  expect(mailProviderFor(' A@GMAIL.COM ')?.name).toBe('Gmail');
  expect(mailProviderFor('a@outlook.com')?.name).toBe('Outlook');
  expect(mailProviderFor('a@hotmail.com')?.name).toBe('Outlook');
  expect(mailProviderFor('a@yahoo.co.in')?.name).toBe('Yahoo Mail');
});
it('says nothing for an unknown provider, a lookalike domain or a malformed address', () => {
  expect(mailProviderFor('a@company.example')).toBeNull();
  expect(mailProviderFor('a@notgmail.com')).toBeNull();
  expect(mailProviderFor('a@gmail.com.evil.example')).toBeNull();
  expect(mailProviderFor('gmail.com')).toBeNull();
  expect(mailProviderFor('')).toBeNull();
  expect(mailProviderFor(undefined)).toBeNull();
});
