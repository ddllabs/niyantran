import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// F514 OTHER-4 and OTHER-14 (sign-in side): where the error sits, what a rate limit says, the email field's
// keyboard hints. Hook-driven like the other page tests here: state is kept by position.
const fake = vi.hoisted(() => ({ states: [], cursor: 0, refs: [], refCursor: 0, effects: [], signIn: vi.fn() }));
vi.mock('react', async original => ({ ...(await original()),
  useState: initial => { const i = fake.cursor++; if (!(i in fake.states)) fake.states[i] = typeof initial === 'function' ? initial() : initial;
    return [fake.states[i], value => { fake.states[i] = typeof value === 'function' ? value(fake.states[i]) : value; }]; },
  useRef: initial => { const i = fake.refCursor++; return fake.refs[i] ||= { current: initial ?? null }; },
  useEffect: effect => { fake.effects.push(effect); } }));
vi.mock('../lib/supabaseClient.js', () => ({ supabase: { auth: { signInWithPassword: (...a) => fake.signIn(...a) } } }));
vi.mock('../lib/userStore.js', () => ({
  localIdentityIsCurrent: vi.fn(), identityRefusalMessage: m => m, resumeLocalIdentityAfterSignIn: vi.fn(), subscribeLocalIdentity: () => () => {},
  verifiedLocalIdentity: vi.fn(), setSessionUser: vi.fn(), userFromSupabase: vi.fn(), userTypeOf: () => ({ startTab: 'home' }),
}));
vi.mock('../lib/personas.js', () => ({ applyPersonaForUser: vi.fn() }));
vi.mock('../lib/userPrefsSync.js', () => ({ hydrateUserPrefs: vi.fn() }));
vi.mock('../lib/loadTerminal.js', () => ({ prefetchTerminal: vi.fn() }));
vi.mock('./DataGlobe.jsx', () => ({ default: () => null }));
vi.mock('./GoogleSignInButton.jsx', () => ({ default: () => null }));
vi.mock('../lib/siteHead.js', () => ({ trackGaEvent: vi.fn() }));
import LoginPage from './LoginPage.jsx';

const text = node => (node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : [node.props?.children].flat(Infinity).map(text).join(''));
function find(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  for (const child of [node.props?.children].flat(Infinity)) { const hit = find(child, predicate); if (hit) return hit; }
  return null;
}
function render(props = {}) { fake.cursor = 0; fake.refCursor = 0; fake.effects = []; return LoginPage({ onSuccess: vi.fn(), onSignup: vi.fn(), onForgotPassword: vi.fn(), ...props }); }
async function submitWith(error) {
  fake.signIn.mockResolvedValue({ error });
  await find(render(), n => n.type === 'form').props.onSubmit({ preventDefault() {}, target: { user: 'user@example.invalid', pass: 'synthetic-password' } });
  return render();
}
beforeEach(() => {
  vi.clearAllMocks(); fake.states = []; fake.refs = []; fake.effects = [];
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal('location', { href: '', hash: '' });
  vi.stubGlobal('FormData', class { constructor(target) { this.target = target; } get(key) { return this.target[key]; } });
});
afterEach(() => vi.unstubAllGlobals());

it('embeds the existing sign-in form and records the handoff when authentication starts', async () => {
  const onAuthStart = vi.fn();
  const tree = render({ embedded: true, onAuthStart });
  expect(find(tree, n => n.props?.className === 'mkt-login-video')).toBeNull();
  expect(onAuthStart).not.toHaveBeenCalled();
  fake.signIn.mockResolvedValue({ error: { message: 'Invalid login credentials' } });
  await find(tree, n => n.type === 'form').props.onSubmit({
    preventDefault() {}, target: { user: 'user@example.invalid', pass: 'synthetic-password' },
  });
  expect(onAuthStart).toHaveBeenCalledBefore(fake.signIn);
});

describe('sign-in error (F514 OTHER-4)', () => {
  it('sits directly under the submit button, above the Google button', () => {
    const form = find(render(), n => n.type === 'form');
    const children = [form.props.children].flat(Infinity).filter(c => c && typeof c === 'object');
    const submit = children.findIndex(c => c.type === 'button' && c.props.type === 'submit');
    const alert = children.findIndex(c => c.props?.role === 'alert');
    const google = children.findIndex(c => String(c.props?.className || '').includes('mkt-google-block'));
    expect(submit).toBeGreaterThan(-1);
    expect(alert).toBe(submit + 1);
    expect(google).toBeGreaterThan(alert);
  });
  it('is scrolled into view when it appears', async () => {
    const tree = await submitWith({ status: 400, message: 'Invalid login credentials' });
    expect(text(find(tree, n => n.props?.role === 'alert'))).toContain('Check your email and password');
    const scrollIntoView = vi.fn();
    fake.refs.forEach(r => { if (r.current === null) r.current = { scrollIntoView }; });
    fake.effects.forEach(effect => effect());
    expect(scrollIntoView).toHaveBeenCalled();
  });
  it.each([
    [{ status: 429, message: 'x' }],
    [{ code: 'over_request_rate_limit', message: 'Request rate limit reached' }],
    [{ code: 'over_email_send_rate_limit', message: 'Email rate limit exceeded' }],
  ])('a rate limit gets its own message (%j)', async error => {
    const message = text(find(await submitWith(error), n => n.props?.role === 'alert'));
    expect(message).toMatch(/too many/i);
    expect(message).not.toMatch(/Check your email and password/);
  });
  it('keeps the wrong-password and unconfirmed messages', async () => {
    expect(text(find(await submitWith({ status: 400, code: 'invalid_credentials', message: 'Invalid login credentials' }), n => n.props?.role === 'alert')))
      .toBe('Sign-in failed. Check your email and password.');
    fake.states = [];
    expect(text(find(await submitWith({ status: 400, message: 'Email not confirmed' }), n => n.props?.role === 'alert'))).toContain('confirm your email address');
  });
});

describe('email field (F514 OTHER-4)', () => {
  const field = () => find(render(), n => n.type === 'input' && n.props.name === 'user');
  it('asks for the email keyboard, with no capitalisation, correction or spell check', () => {
    const input = field();
    expect(input.props.inputMode).toBe('email');
    expect(input.props.autoCapitalize).toBe('none');
    expect(input.props.autoCorrect).toBe('off');
    expect(input.props.spellCheck).toBe(false);
    expect(input.props.autoComplete).toBe('username');
  });
  it('is labelled Email, not User ID', () => {
    const label = find(render(), n => n.type === 'label' && find(n, c => c.type === 'input' && c.props.name === 'user'));
    expect(text(find(label, n => n.type === 'span'))).toBe('Email');
  });
  // F532 (DSN-2): the Forgot password button sat inside the Password <label>, so the label named the button, the
  // input had no label, and a tap on the word Password opened Forgot password.
  it('labels the password field Password, with no other control inside its label', () => {
    const tree = render();
    const input = find(tree, n => n.type === 'input' && n.props.name === 'pass');
    const byFor = input.props.id ? find(tree, n => n.type === 'label' && n.props.htmlFor === input.props.id) : null;
    const label = byFor || find(tree, n => n.type === 'label' && find(n, c => c === input));
    expect(label).toBeTruthy();
    expect(find(label, n => n.type === 'button')).toBeFalsy();
    expect(text(label).trim()).toBe('Password');
  });
});

describe('unconfirmed-email link (F514 OTHER-14)', () => {
  it('does not send every address to Gmail', async () => {
    fake.signIn.mockResolvedValue({ error: { status: 400, message: 'Email not confirmed' } });
    fake.states = []; render(); fake.states[2] = 'someone@company.example';
    const tree = await submitWith({ status: 400, message: 'Email not confirmed' });
    expect(find(tree, n => n.type === 'a' && /mail\.google\.com/.test(String(n.props.href)))).toBeNull();
  });
});
