import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ states: [], cursor: 0, refs: [], refCursor: 0, signUp: vi.fn(), refresh: vi.fn() }));
vi.mock('react', async original => ({ ...(await original()), useState: initial => {
  const index = fake.cursor++;
  if (!(index in fake.states)) fake.states[index] = typeof initial === 'function' ? initial() : initial;
  return [fake.states[index], value => { fake.states[index] = typeof value === 'function' ? value(fake.states[index]) : value; }];
}, useMemo: fn => fn(), useRef: initial => { const index = fake.refCursor++; return fake.refs[index] ||= { current: initial ?? null }; }, useEffect: () => {} }));
vi.mock('../lib/supabaseClient.js', () => ({ supabase: { auth: { signUp: (...args) => fake.signUp(...args) } } }));
vi.mock('../lib/entitlementStore.js', () => ({ refreshEntitlement: (...args) => fake.refresh(...args), serverEntitlement: () => null }));
vi.mock('../lib/userStore.js', () => ({ setSessionUser: vi.fn(), PENDING_PERSONA_KEY: 'persona', userTypeOf: () => ({ id: 'policy', startTab: 'national' }) }));
vi.mock('../lib/personas.js', () => ({ PERSONAS: [{ id: 'policy', label: 'Policy', blurb: 'Policy', tone: 'blue', img: '' }], applyPersonaForUser: vi.fn() }));
vi.mock('../lib/userPrefsSync.js', () => ({ hydrateUserPrefs: vi.fn(async () => ({ ok: true })) }));
vi.mock('../lib/productAnalytics.js', () => ({ trackProductEvent: vi.fn() }));
vi.mock('./GoogleSignInButton.jsx', () => ({ default: () => null }));
const ga = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock('../lib/siteHead.js', () => ({ trackGaEvent: (...args) => ga.track(...args) }));
import SignupPage from './SignupPage.jsx';
import { setSessionUser } from '../lib/userStore.js';

function find(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  for (const child of [node.props?.children].flat(Infinity)) { const match = find(child, predicate); if (match) return match; }
  return null;
}
function render(success, props = {}) { fake.cursor = 0; fake.refCursor = 0; return SignupPage({ onSuccess: success, onLogin: vi.fn(), ...props }); }
async function signup(success, props) {
  let tree = render(success, props);
  find(tree, node => node.props?.role === 'radio').props.onClick();
  tree = render(success, props);
  await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {}, target: { name: 'Test User', user: 'test@example.invalid', pass: 'test-password', pass2: 'test-password' } });
  return render(success, props);
}
beforeEach(() => {
  vi.clearAllMocks(); fake.states = []; fake.cursor = 0; fake.refs = []; fake.refCursor = 0;
  fake.refresh.mockResolvedValue(null);
  fake.signUp.mockResolvedValue({ data: { session: { user: { id: 'u1' } } }, error: null });
  vi.stubGlobal('location', { hash: '#/signup?plan=enterprise' });
  vi.stubGlobal('sessionStorage', { setItem: vi.fn(), getItem: () => null, removeItem: vi.fn() });
  vi.stubGlobal('localStorage', { getItem: () => null });
  vi.stubGlobal('FormData', class { constructor(target) { this.target = target; } get(key) { return this.target[key]; } });
});
afterEach(() => vi.unstubAllGlobals());

it('keeps signup and the email verification step inside the embedded form', async () => {
  const onAuthStart = vi.fn();
  const success = vi.fn();
  const props = { embedded: true, onAuthStart };
  const form = render(success, props);
  expect(find(form, n => n.props?.className === 'mkt-signup-context')).toBeNull();
  expect(onAuthStart).not.toHaveBeenCalled();
  fake.signUp.mockResolvedValue({ data: { session: null }, error: null });
  const verification = await signup(success, props);
  expect(onAuthStart).toHaveBeenCalledBefore(fake.signUp);
  expect(find(verification, n => n.type === 'h3').props.children).toBe('Check your email');
  expect(success).not.toHaveBeenCalled();
});

describe('free signup', () => {
  it.each(['#/signup', '#/signup?plan=enterprise', '#/signup/pro'])('enters directly with free metadata from %s', async hash => {
    location.hash = hash;
    const success = vi.fn(); const tree = await signup(success);
    expect(fake.signUp.mock.calls[0][0].options.data.plan).toBe('free');
    expect(success).toHaveBeenCalledOnce();
    expect(setSessionUser).toHaveBeenCalledWith(expect.objectContaining({ id: 'u1', personaId: 'policy' }));
    expect(find(tree, node => node.props?.className === 'mkt-signup-plan-step')).toBeNull();
  });
  it('sends one sign_up (email) per successful submit, with no personal data', async () => {
    await signup(vi.fn());
    expect(ga.track).toHaveBeenCalledExactlyOnceWith('sign_up', { method: 'email' });
  });
  it('sends sign_up (email) also when Auth asks for email verification', async () => {
    fake.signUp.mockResolvedValue({ data: { session: null }, error: null });
    await signup(vi.fn());
    expect(ga.track).toHaveBeenCalledExactlyOnceWith('sign_up', { method: 'email' });
  });
  it('does not wait for subscription metadata before entering', async () => {
    fake.refresh.mockImplementation(() => new Promise(() => {}));
    const success = vi.fn(); await signup(success);
    expect(success).toHaveBeenCalledOnce();
  });
  it('keeps email verification when Auth returns no session', async () => {
    fake.signUp.mockResolvedValue({ data: { session: null }, error: null });
    const success = vi.fn(); const tree = await signup(success);
    expect(find(tree, node => node.type === 'h1').props.children).toBe('VERIFY YOUR EMAIL');
    expect(success).not.toHaveBeenCalled();
    expect(setSessionUser).not.toHaveBeenCalled();
  });
  it('does not publish a session when signup fails', async () => {
    fake.signUp.mockResolvedValue({ data: {}, error: { message: 'Registration refused' } });
    const success = vi.fn(); await signup(success);
    expect(success).not.toHaveBeenCalled(); expect(setSessionUser).not.toHaveBeenCalled();
    expect(ga.track).not.toHaveBeenCalled();
  });
});

// F141 (owner 2026-10-14): the globe shows data labels now; the persona is chosen in the form only.
it('keeps the persona choice in the form, with the hero video beside it (and after the form on phones)', () => {
  fake.states = []; const tree = render(vi.fn());
  expect(find(tree, node => node.props?.onPersona)).toBeNull();
  expect(find(tree, node => node.props?.role === 'radiogroup').props['aria-label']).toBe('Working as');
  // 2026-12-03 (client): the Live TV video replaced the globe; one copy beside the form, one after it for phones.
  expect(find(tree, node => node.props?.className === 'mkt-signup-video')).not.toBeNull();
  expect(find(tree, node => node.props?.className === 'mkt-signup-video-below')).not.toBeNull();
});

it('tells new users which Terms and Privacy Policy they accept, without a pre-ticked box', () => {
  fake.states = []; const tree = render(vi.fn());
  const notice = find(tree, node => node.props?.className === 'mkt-signup-legal');
  const links = [notice.props.children].flat(Infinity).filter(n => n?.type === 'a').map(a => a.props.href);
  expect(links).toEqual(['#/terms', '#/privacy']);
  expect(find(tree, node => node.props?.type === 'checkbox' && node.props?.defaultChecked)).toBeNull();
});

// F514 OTHER-14: the verify-email page did not know the provider and said Gmail for every address.
describe('verify-email page (F514 OTHER-14)', () => {
  const text = node => (node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : [node.props?.children].flat(Infinity).map(text).join(''));
  async function verifyPageFor(email) {
    fake.states = []; fake.refs = [];
    fake.signUp.mockResolvedValue({ data: { session: null }, error: null });
    let tree = render(vi.fn());
    find(tree, node => node.props?.role === 'radio').props.onClick();
    tree = render(vi.fn());
    await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {}, target: { name: 'Test User', user: email, pass: 'test-password', pass2: 'test-password' } });
    return render(vi.fn());
  }
  it('stays generic for an address whose provider is unknown', async () => {
    const tree = await verifyPageFor('someone@company.example');
    expect(text(tree)).not.toMatch(/gmail/i);
    expect(find(tree, node => node.type === 'a' && /mail\.google\.com/.test(String(node.props?.href)))).toBeNull();
  });
  it('names the provider only for an address that really is on it', async () => {
    const tree = await verifyPageFor('someone@gmail.com');
    const link = find(tree, node => node.type === 'a' && /mail\.google\.com/.test(String(node.props?.href)));
    expect(text(link)).toMatch(/Open Gmail/);
    const other = await verifyPageFor('someone@outlook.com');
    expect(text(other)).not.toMatch(/gmail/i);
    expect(text(find(other, node => node.type === 'a' && /outlook/.test(String(node.props?.href))))).toMatch(/Open Outlook/);
  });
});

// F514 OTHER-3: a persona error was shown far below the cards with no scroll and no focus.
describe('persona error (F514 OTHER-3)', () => {
  const text = node => (node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : [node.props?.children].flat(Infinity).map(text).join(''));
  it('scrolls to and focuses the persona choices and announces the error beside them', async () => {
    const radio = { focus: vi.fn() };
    const group = { scrollIntoView: vi.fn(), querySelector: vi.fn(() => radio) };
    let tree = render(vi.fn());
    fake.refs[1].current = group; // the second ref in the page is the persona group
    await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {}, target: { name: 'Test User', user: 'test@example.invalid', pass: 'test-password', pass2: 'test-password' } });
    expect(fake.signUp).not.toHaveBeenCalled();
    expect(group.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(radio.focus).toHaveBeenCalledTimes(1);
    tree = render(vi.fn());
    const alert = find(tree, node => node.props?.id === 'signup-persona-error');
    expect(alert.props.role).toBe('alert');
    expect(text(alert)).toBe('Choose who you are working as.');
    const radiogroup = find(tree, node => node.props?.role === 'radiogroup');
    expect(radiogroup.props['aria-invalid']).toBe(true);
    expect(radiogroup.props['aria-describedby']).toBe('signup-persona-error');
  });
  it('clears the persona error once a persona is chosen', async () => {
    let tree = render(vi.fn());
    await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {}, target: { name: 'T', user: 'a@example.invalid', pass: 'x', pass2: 'x' } });
    tree = render(vi.fn());
    find(tree, node => node.props?.role === 'radio').props.onClick();
    tree = render(vi.fn());
    expect(text(find(tree, node => node.props?.id === 'signup-persona-error'))).toBe('');
    expect(find(tree, node => node.props?.role === 'radiogroup').props['aria-invalid']).toBe(false);
  });
});
