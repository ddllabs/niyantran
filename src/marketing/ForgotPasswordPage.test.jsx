import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// F514 OTHER-7: after one send there was no way to send again, to change the address, or to see the cooldown.
const fake = vi.hoisted(() => ({ states: [], cursor: 0, reset: vi.fn() }));
vi.mock('react', async original => ({ ...(await original()),
  useState: initial => { const i = fake.cursor++; if (!(i in fake.states)) fake.states[i] = initial;
    return [fake.states[i], value => { fake.states[i] = typeof value === 'function' ? value(fake.states[i]) : value; }]; },
  useRef: () => ({ current: null }), useEffect: () => {} }));
vi.mock('../lib/supabaseClient.js', () => ({ supabase: { auth: { resetPasswordForEmail: (...a) => fake.reset(...a) } } }));
import ForgotPasswordPage from './ForgotPasswordPage.jsx';

const text = node => (node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : [node.props?.children].flat(Infinity).map(text).join(''));
function all(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (predicate(node)) out.push(node);
  for (const child of [node.props?.children].flat(Infinity)) all(child, predicate, out);
  return out;
}
const SENT = 'If an account exists for this email address, a password reset link has been sent.';
// states: email, pending, error, successNotice, cooldown
function render(states) { fake.states = states; fake.cursor = 0; return ForgotPasswordPage({ onLogin: vi.fn() }); }
const buttons = (tree, label) => all(tree, n => n.type === 'button' && text(n).startsWith(label));
beforeEach(() => { fake.reset.mockReset(); fake.reset.mockResolvedValue({ error: null }); vi.stubGlobal('window', { location: { origin: 'https://app.example.test' } }); });
afterEach(() => vi.unstubAllGlobals());

it('shows the cooldown on a disabled Send again after one send', () => {
  const tree = render(['a@example.test', false, '', SENT, 42]);
  const again = buttons(tree, 'Send again');
  expect(again).toHaveLength(1);
  expect(again[0].props.disabled).toBe(true);
  expect(text(again[0])).toContain('42');
});
it('sends again to the same address once the cooldown has ended', async () => {
  const tree = render(['a@example.test', false, '', SENT, 0]);
  const again = buttons(tree, 'Send again')[0];
  expect(again.props.disabled).toBeFalsy();
  await again.props.onClick({ preventDefault() {} });
  expect(fake.reset).toHaveBeenCalledTimes(1);
  expect(fake.reset.mock.calls[0][0]).toBe('a@example.test');
});
it('Use a different email returns to the form with the address cleared', () => {
  const tree = render(['a@example.test', false, '', SENT, 42]);
  buttons(tree, 'Use a different email')[0].props.onClick();
  expect(fake.states[3]).toBe('');
  expect(fake.states[0]).toBe('');
  const form = render(fake.states);
  expect(all(form, n => n.type === 'input' && n.props.name === 'email')).toHaveLength(1);
});
it('keeps the buttons at least 44 px tall', () => {
  const tree = render(['a@example.test', false, '', SENT, 0]);
  for (const label of ['Send again', 'Use a different email', '← Back to sign in']) expect(buttons(tree, label)[0].props.style.minHeight).toBeGreaterThanOrEqual(44);
});
