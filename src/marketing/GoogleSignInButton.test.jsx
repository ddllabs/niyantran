import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// F514 OTHER-8: after the Google redirect, Back restores the page from the back/forward cache with the button
// still busy and disabled. A persisted pageshow brings it back; the listener is removed on unmount.
const fake = vi.hoisted(() => ({ states: [], cursor: 0, effects: [], oauth: vi.fn() }));
vi.mock('react', async original => ({ ...(await original()),
  useState: initial => { const i = fake.cursor++; if (!(i in fake.states)) fake.states[i] = initial;
    return [fake.states[i], value => { fake.states[i] = value; }]; },
  useEffect: effect => { fake.effects.push(effect); } }));
vi.mock('../lib/supabaseClient.js', () => ({ supabase: { auth: { signInWithOAuth: (...a) => fake.oauth(...a) } } }));
vi.mock('../lib/siteHead.js', () => ({ markGoogleAuthStart: vi.fn() }));
import GoogleSignInButton from './GoogleSignInButton.jsx';

function render() { fake.cursor = 0; fake.effects = []; return GoogleSignInButton({}); }
const button = tree => tree.props.children.props.children ? tree.props.children : tree.props.children;
const pageshow = persisted => Object.assign(new Event('pageshow'), { persisted });
let win;
beforeEach(() => {
  fake.states = []; fake.oauth.mockReset(); fake.oauth.mockReturnValue(new Promise(() => {})); // the redirect never returns here
  win = Object.assign(new EventTarget(), { location: { origin: 'https://app.example.test' } });
  vi.stubGlobal('window', win);
});
afterEach(() => vi.unstubAllGlobals());

it('is usable again when the page comes back from the back/forward cache', () => {
  let tree = render(); const stop = fake.effects.at(-1)();
  button(tree).props.onClick();
  tree = render(); expect(button(tree).props.disabled).toBe(true);
  win.dispatchEvent(pageshow(false));
  tree = render(); expect(button(tree).props.disabled).toBe(true); // an ordinary load is not a restore
  win.dispatchEvent(pageshow(true));
  tree = render(); expect(button(tree).props.disabled).toBe(false);
  expect(button(tree).props['aria-label']).toBe('Sign in with Google');
  stop?.();
});
it('removes its listener when it unmounts', () => {
  let tree = render(); const stop = fake.effects.at(-1)();
  button(tree).props.onClick();
  expect(typeof stop).toBe('function');
  stop();
  win.dispatchEvent(pageshow(true));
  tree = render(); expect(button(tree).props.disabled).toBe(true);
});
