import { describe, expect, it, vi } from 'vitest';
import {
  PRIVATE_FILES_BUCKET, citedPage, downloadPrivateFile, isPdfFile, isPrivateCitation, loadPrivateSource, pageRangeLabel,
  privateFileId,
} from './privateFileReader.js';

// F457: a private file's citation, as research-chat sends it since F455.
const CITATION = {
  id: 1, kind: 'text', chunk_id: 'chunk-1', document_id: 'file-1', file_id: 'file-1', source_origin: 'private',
  title: 'staged-test-long-120p.pdf', char_from: 0, char_to: 0, text_hash: 'h', source_kind: 'document', page_number: 54,
};

/** A Supabase-shaped client whose reads answer from `tables` and record the columns asked for. */
function fakeClient(tables, { signed = { data: { signedUrl: 'https://signed.example/f.pdf' }, error: null } } = {}) {
  const asked = [];
  const client = {
    asked,
    from(table) {
      let columns = '';
      const query = {
        select(cols) { columns = cols; return query; },
        eq() { return query; },
        async maybeSingle() {
          asked.push({ table, columns });
          const answer = tables[table];
          return typeof answer === 'function' ? answer(columns) : (answer ?? { data: null, error: null });
        },
      };
      return query;
    },
    storage: { from: vi.fn(() => ({ createSignedUrl: vi.fn(async () => signed) })) },
  };
  return client;
}

const FILE = { id: 'file-1', name: 'staged-test-long-120p.pdf', mime_type: 'application/pdf', size_bytes: 98_000, deleted_at: null };
const CHUNK = { content: 'Section 54. Intake flow at gate 3 was 812 litres per minute.', page_start: 54, page_end: 54 };

describe('F457: which citations are private', () => {
  it('a citation with source_origin private, or a file_id, is private', () => {
    expect(isPrivateCitation(CITATION)).toBe(true);
    expect(isPrivateCitation({ ...CITATION, source_origin: undefined })).toBe(true);
    expect(isPrivateCitation({ ...CITATION, file_id: undefined })).toBe(true);
  });

  it('a public document citation and a desk row are not', () => {
    expect(isPrivateCitation({ ...CITATION, source_origin: undefined, file_id: undefined })).toBe(false);
    expect(isPrivateCitation({ ...CITATION, file_id: '  ', source_origin: undefined })).toBe(false);
    expect(isPrivateCitation({ kind: 'row', file_id: 'x' })).toBe(false);
    expect(isPrivateCitation(null)).toBe(false);
  });

  it('the file is the citation file_id, else its document_id', () => {
    expect(privateFileId(CITATION)).toBe('file-1');
    expect(privateFileId({ ...CITATION, file_id: undefined, document_id: 'file-2' })).toBe('file-2');
    expect(privateFileId({})).toBe(null);
  });
});

describe('F457: the page the viewer opens on', () => {
  it('is the citation page, else the chunk first page, else 1, never past the last page', () => {
    expect(citedPage(CITATION, CHUNK)).toBe(54);
    expect(citedPage({ ...CITATION, page_number: undefined }, { page_start: 7 })).toBe(7);
    expect(citedPage({}, null)).toBe(1);
    expect(citedPage(CITATION, CHUNK, 20)).toBe(20);
    expect(citedPage({ page_number: 0 }, { page_start: -1 })).toBe(1);
  });

  it('labels one page or a range', () => {
    expect(pageRangeLabel(CHUNK, CITATION)).toBe('p. 54');
    expect(pageRangeLabel({ page_start: 3, page_end: 4 })).toBe('pp. 3–4');
    expect(pageRangeLabel(null, { page_number: 9 })).toBe('p. 9');
    expect(pageRangeLabel(null, {})).toBe('');
  });

  it('a PDF is known by its MIME type or its name', () => {
    expect(isPdfFile(FILE)).toBe(true);
    expect(isPdfFile({ name: 'scan.PDF' })).toBe(true);
    expect(isPdfFile({ name: 'notes.docx', mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })).toBe(false);
    expect(isPdfFile(null)).toBe(false);
  });
});

describe('F457: reading the file and the cited chunk', () => {
  it('reads the file row and the chunk, asking user_file_chunks only for columns it has', async () => {
    const client = fakeClient({
      user_files: { data: FILE, error: null },
      // The real table has no char_from or char_to (F451); asking for them fails the whole read with a 400.
      user_file_chunks: (cols) => (/char_from|char_to/.test(cols) ? { data: null, error: { code: '42703' } } : { data: CHUNK, error: null }),
    });
    const result = await loadPrivateSource(CITATION, client);
    expect(result).toEqual({ state: 'ok', file: FILE, chunk: CHUNK });
    expect(client.asked.find(a => a.table === 'user_file_chunks').columns).toBe('content, page_start, page_end');
  });

  it('a missing or trashed file is gone; a failed read is unavailable', async () => {
    expect(await loadPrivateSource(CITATION, fakeClient({ user_files: { data: null, error: null } }))).toEqual({ state: 'gone' });
    expect(await loadPrivateSource(CITATION, fakeClient({ user_files: { data: { ...FILE, deleted_at: '2026-11-29' }, error: null } })))
      .toEqual({ state: 'gone' });
    expect(await loadPrivateSource(CITATION, fakeClient({ user_files: { data: null, error: { code: '500' } } }))).toEqual({ state: 'unavailable' });
    expect(await loadPrivateSource({}, fakeClient({}))).toEqual({ state: 'unavailable' });
  });

  it('a chunk that cannot be read leaves the file readable with no passage', async () => {
    const client = fakeClient({ user_files: { data: FILE, error: null }, user_file_chunks: { data: null, error: { code: '500' } } });
    expect(await loadPrivateSource(CITATION, client)).toEqual({ state: 'ok', file: FILE, chunk: null });
  });

  it('downloads the stored file once through a signed URL from the user-files bucket', async () => {
    const client = fakeClient({ user_files: { data: { storage_path: 'u1/file-1/a.pdf', deleted_at: null }, error: null } });
    const fetchImpl = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer }));
    const bytes = await downloadPrivateFile(client, 'file-1', fetchImpl);
    expect([...bytes]).toEqual([37, 80, 68, 70]);
    expect(client.storage.from).toHaveBeenCalledWith(PRIVATE_FILES_BUCKET);
    expect(fetchImpl).toHaveBeenCalledWith('https://signed.example/f.pdf');
  });

  it('refuses a trashed file, a failed signature or a failed download', async () => {
    const fetchOk = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) });
    await expect(downloadPrivateFile(fakeClient({ user_files: { data: { storage_path: 'p', deleted_at: 'x' }, error: null } }), 'f', fetchOk))
      .rejects.toThrow('private_file_unavailable');
    await expect(downloadPrivateFile(fakeClient({ user_files: { data: { storage_path: 'p' }, error: null } },
      { signed: { data: null, error: { message: 'no' } } }), 'f', fetchOk)).rejects.toThrow('private_file_unavailable');
    await expect(downloadPrivateFile(fakeClient({ user_files: { data: { storage_path: 'p' }, error: null } }), 'f',
      async () => ({ ok: false }))).rejects.toThrow('private_file_unavailable');
  });
});
