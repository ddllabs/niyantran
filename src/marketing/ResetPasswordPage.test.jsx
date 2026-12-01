import { beforeEach, expect, it, vi } from 'vitest';

// F514 OTHER-7: the new-password fields did not say they are new passwords (password managers then offer the
// old one), and Show and Hide were about 28 by 15 px.
const fake = vi.hoisted(() => ({ states: [], cursor: 0 }));
vi.mock('react', async original => ({ ...(await original()),
  useState: initial => { const i = fake.cursor++; if (!(i in fake.states)) fake.states[i] = initial;
    return [fake.states[i], value => { fake.states[i] = typeof value === 'function' ? value(fake.states[i]) : value; }]; },
  useRef: () => ({ current: null }), useEffect: () => {} }));
vi.mock('../lib/supabaseClient.js', () => ({ supabase: { auth: {} } }));
import ResetPasswordPage from './ResetPasswordPage.jsx';

function all(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (predicate(node)) out.push(node);
  for (const child of [node.props?.children].flat(Infinity)) all(child, predicate, out);
  return out;
}
const text = node => (node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : [node.props?.children].flat(Infinity).map(text).join(''));
// states: password, confirm, showPassword, showConfirm, pending, error, success, validating, sessionActive
function form() { fake.cursor = 0; fake.states = ['', '', false, false, false, '', false, false, true]; return ResetPasswordPage({ onLogin: vi.fn() }); }
beforeEach(() => { fake.states = []; });

it('marks both fields as new passwords', () => {
  const inputs = all(form(), n => n.type === 'input');
  expect(inputs.map(i => i.props.name)).toEqual(['newPassword', 'confirmPassword']);
  for (const input of inputs) expect(input.props.autoComplete).toBe('new-password');
});
it('gives Show and Hide a 44 px tap area and a name that says what they show', () => {
  const toggles = all(form(), n => n.type === 'button' && ['Show', 'Hide'].includes(text(n)));
  expect(toggles).toHaveLength(2);
  for (const toggle of toggles) {
    expect(toggle.props.style.minWidth).toBeGreaterThanOrEqual(44);
    expect(toggle.props.style.minHeight).toBeGreaterThanOrEqual(44);
    expect(toggle.props['aria-label']).toMatch(/password/i);
    expect(toggle.props['aria-pressed']).toBe(false);
  }
});
