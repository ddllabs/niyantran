// F457 follow-up: the chat's File Manager picker marked only PDFs "Searchable"; an indexed .docx read "File", so a
// reader could not tell it was ready. Every type the worker indexes (F453) now shows its indexing state.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { elements, harness } from '../shell/hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
vi.mock('../lib/supabaseClient.js', () => ({ supabase: {} }));
const FILES = [
  { id: 'a', name: 'report.docx', mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size_bytes: 9000, index_status: 'indexed' },
  { id: 'b', name: 'scan.pdf', mime_type: 'application/pdf', size_bytes: 9000, index_status: 'not_indexed' },
  { id: 'c', name: 'budget.xlsx', mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size_bytes: 9000, index_status: 'indexed' },
  { id: 'd', name: 'page.html', mime_type: 'text/html', size_bytes: 9000, index_status: 'not_indexed' },
];
vi.mock('../fileManager/fileManagerService.js', async (importOriginal) => ({
  ...(await importOriginal()),
  listFilesAndFolders: vi.fn(async () => ({ folders: [], files: FILES })),
}));

const { default: FileManagerPickerModal } = await import('./FileManagerPickerModal.jsx');
const text = (node) => [...elements(node)].flatMap((e) => [].concat(e.props?.children ?? [])).filter((c) => typeof c === 'string').join(' ');

beforeEach(() => harness.reset());
afterEach(() => harness.unmount());

describe('FileManagerPickerModal badges', () => {
  it('shows Searchable for every indexed type and File only for a type AI cannot read', async () => {
    const props = { isOpen: true, onClose: () => {}, onSelectFiles: () => {} };
    harness.render(FileManagerPickerModal, props);
    await new Promise((r) => setTimeout(r, 0));
    const tree = harness.render(FileManagerPickerModal, props);
    const badges = [...elements(tree)].filter((e) => String(e.props?.className || '').startsWith('fm-pill')).map((e) => text(e).trim());
    expect(badges).toEqual(['Searchable', 'Not searchable', 'Searchable', 'File']);
  });
});
