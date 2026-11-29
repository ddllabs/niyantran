// F437 follow-up: the picker's loading spinner used Tailwind's `animate-spin`, which no stylesheet defines, so it
// stood still. It takes `fm-spin`, which fileManager.css turns with the site's `spin` keyframes (the rule itself is
// checked in src/fileManager/fileManagerFollowups.test.jsx). Real state and effects, no network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { elements, harness } from '../shell/hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/supabaseClient.js', () => ({ supabase: {} }));
vi.mock('../fileManager/fileManagerService.js', async (importOriginal) => ({
  ...(await importOriginal()),
  // Never answers, so the picker stays on its loading state.
  listFilesAndFolders: vi.fn(() => new Promise(() => {})),
}));

const { default: FileManagerPickerModal } = await import('./FileManagerPickerModal.jsx');

beforeEach(() => harness.reset());
afterEach(() => harness.unmount());

describe('FileManagerPickerModal spinner', () => {
  it('marks its loading spinner with the class the file manager sheet turns', () => {
    const tree = harness.render(FileManagerPickerModal, { isOpen: true, onClose: () => {}, onSelectFiles: () => {} });
    const loading = [...elements(tree)].find((e) => e.props?.className === 'fm-empty-state');
    expect(loading).toBeTruthy();
    const spinner = [...elements(loading.props.children)].find((e) => typeof e.type !== 'string');
    const classes = String(spinner?.props?.className || '').split(' ');
    expect(classes).toContain('fm-spin');
    expect(classes).not.toContain('animate-spin');
  });
});
