import { describe, expect, it } from 'vitest';
import { createDocumentFileClient, DOCUMENT_FILE_FAILED } from './documentFile.js';

const DOC = '6f1c2a54-8a3e-4c2f-9d55-0b6f6f2f5a10';
const BASE = 'http://127.0.0.1:54321/';

// A 3-part split: pages 1-10, 11-25, 26-30.
const PARTS = [
  { part_index: 0, page_offset: 0, page_count: 10, byte_size: 1000 },
  { part_index: 1, page_offset: 10, page_count: 15, byte_size: 2000 },
  { part_index: 2, page_offset: 25, page_count: 5, byte_size: 500 },
];

/** A fake document-file function: signs the part holding the page, numbering each signature. */
function fakeFunction({ expiresIn = 300 } = {}) {
  const calls = [];
  const request = async body => {
    calls.push(body);
    const part = PARTS.find(p => p.page_offset < body.page && body.page <= p.page_offset + p.page_count);
    if (!part) return { ok: false, code: 'bad_page', error: 'Page out of range.' };
    return {
      ok: true,
      signed_path: `object/sign/corpus/files/${String(part.part_index).repeat(64)}.pdf?token=t${calls.length}`,
      ...part,
      expires_in: expiresIn,
    };
  };
  return { request, calls };
}

function clock(start = 1_000_000) {
  const c = { t: start, now: () => c.t };
  return c;
}

async function failure(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('createDocumentFileClient.partFor', () => {
  it('asks document-file for the page and builds the absolute storage URL', async () => {
    const { request, calls } = fakeFunction();
    const client = createDocumentFileClient({ request, baseUrl: BASE, now: clock().now });
    const part = await client.partFor(DOC, 12);
    expect(calls).toEqual([{ document_id: DOC, page: 12 }]);
    expect(part).toEqual({
      url: `http://127.0.0.1:54321/storage/v1/object/sign/corpus/files/${'1'.repeat(64)}.pdf?token=t1`,
      partIndex: 1,
      pageOffset: 10,
      pageCount: 15,
      byteSize: 2000,
    });
  });

  it('reuses a cached part for any page inside it, without a request', async () => {
    const { request, calls } = fakeFunction();
    const client = createDocumentFileClient({ request, baseUrl: BASE, now: clock().now });
    const first = await client.partFor(DOC, 11);
    expect(await client.partFor(DOC, 25)).toEqual(first);
    expect(await client.partFor(DOC, 18)).toEqual(first);
    expect(calls).toHaveLength(1);
  });

  it('requests again for a page in another part, at both sides of the boundary', async () => {
    const { request, calls } = fakeFunction();
    const client = createDocumentFileClient({ request, baseUrl: BASE, now: clock().now });
    expect((await client.partFor(DOC, 10)).partIndex).toBe(0);
    expect((await client.partFor(DOC, 11)).partIndex).toBe(1);
    expect((await client.partFor(DOC, 26)).partIndex).toBe(2);
    expect(calls.map(c => c.page)).toEqual([10, 11, 26]);
  });

  it('keeps separate caches per document', async () => {
    const { request, calls } = fakeFunction();
    const client = createDocumentFileClient({ request, baseUrl: BASE, now: clock().now });
    await client.partFor(DOC, 3);
    await client.partFor('another-document', 3);
    expect(calls).toHaveLength(2);
  });

  it('reuses the signature until 30 seconds before it expires, then signs again', async () => {
    const { request, calls } = fakeFunction({ expiresIn: 300 });
    const c = clock();
    const client = createDocumentFileClient({ request, baseUrl: BASE, now: c.now });
    await client.partFor(DOC, 3);
    c.t += 269_999;
    expect((await client.partFor(DOC, 3)).url).toMatch(/token=t1$/);
    c.t += 1;
    expect((await client.partFor(DOC, 3)).url).toMatch(/token=t2$/);
    expect(calls).toHaveLength(2);
  });

  it('does not cache a signature that expires within 30 seconds', async () => {
    const { request, calls } = fakeFunction({ expiresIn: 20 });
    const client = createDocumentFileClient({ request, baseUrl: BASE, now: clock().now });
    await client.partFor(DOC, 3);
    await client.partFor(DOC, 3);
    expect(calls).toHaveLength(2);
  });

  it('invalidate drops one part so the next call signs anew', async () => {
    const { request, calls } = fakeFunction();
    const client = createDocumentFileClient({ request, baseUrl: BASE, now: clock().now });
    await client.partFor(DOC, 3);
    await client.partFor(DOC, 12);
    client.invalidate(DOC, 0);
    expect((await client.partFor(DOC, 3)).url).toMatch(/token=t3$/);
    expect((await client.partFor(DOC, 12)).url).toMatch(/token=t2$/);
    expect(calls).toHaveLength(3);
  });

  it('shares one request between concurrent calls for the same page', async () => {
    const { request, calls } = fakeFunction();
    const client = createDocumentFileClient({ request, baseUrl: BASE, now: clock().now });
    const [a, b] = await Promise.all([client.partFor(DOC, 5), client.partFor(DOC, 5)]);
    expect(a).toEqual(b);
    expect(calls).toHaveLength(1);
  });

  it('accepts a base URL without a trailing slash and a signed path with a leading one', async () => {
    const request = async () => ({ ok: true, signed_path: `/object/sign/corpus/files/${'d'.repeat(64)}.pdf?token=a`, ...PARTS[0], expires_in: 300 });
    const client = createDocumentFileClient({ request, baseUrl: 'https://abc.supabase.co', now: clock().now });
    expect((await client.partFor(DOC, 1)).url).toBe(`https://abc.supabase.co/storage/v1/object/sign/corpus/files/${'d'.repeat(64)}.pdf?token=a`);
  });
});

// F45 (local run 2026-10-01, finding 2): rapid paging inside a part whose signature had expired asked
// document-file once per page. With the part layout from document_files, requests are per part.
describe('createDocumentFileClient.partFor with a part layout', () => {
  /** A request that stays pending until the test releases it, counting calls. */
  function heldFunction() {
    const { request, calls } = fakeFunction();
    const held = [];
    const hold = body => new Promise((resolve) => { held.push(() => resolve(request(body))); });
    // calls(): requests still pending; signed: every request answered so far.
    return { request: hold, calls: () => held.length, release: () => held.splice(0).forEach(go => go()), signed: calls };
  }

  it('three rapid calls for three pages of one part make ONE request', async () => {
    const fn = heldFunction();
    const client = createDocumentFileClient({ request: fn.request, baseUrl: BASE, now: clock().now });
    const pending = [11, 12, 13].map(page => client.partFor(DOC, page, { parts: PARTS }));
    expect(fn.calls()).toBe(1);
    fn.release();
    const [a, b, c] = await Promise.all(pending);
    expect(a.partIndex).toBe(1);
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  it('pages in different parts make separate requests, one per part', async () => {
    const fn = heldFunction();
    const client = createDocumentFileClient({ request: fn.request, baseUrl: BASE, now: clock().now });
    const pending = [3, 4, 12, 13, 27].map(page => client.partFor(DOC, page, { parts: PARTS }));
    expect(fn.calls()).toBe(3);
    fn.release();
    expect((await Promise.all(pending)).map(p => p.partIndex)).toEqual([0, 0, 1, 1, 2]);
  });

  it('keeps per-part requests apart per document', async () => {
    const fn = heldFunction();
    const client = createDocumentFileClient({ request: fn.request, baseUrl: BASE, now: clock().now });
    const pending = [client.partFor(DOC, 3, { parts: PARTS }), client.partFor('another-document', 4, { parts: PARTS })];
    expect(fn.calls()).toBe(2);
    fn.release();
    await Promise.all(pending);
  });

  it('signs a part again once its signature is within 30 seconds of expiry, once for rapid pages', async () => {
    const fn = heldFunction();
    const c = clock();
    const client = createDocumentFileClient({ request: fn.request, baseUrl: BASE, now: c.now });
    const first = client.partFor(DOC, 11, { parts: PARTS });
    fn.release();
    await first;
    c.t += 269_999;
    expect((await client.partFor(DOC, 20, { parts: PARTS })).url).toMatch(/token=t1$/);
    expect(fn.signed).toHaveLength(1);
    c.t += 1;
    const again = [14, 15, 16].map(page => client.partFor(DOC, page, { parts: PARTS }));
    expect(fn.calls()).toBe(1);
    fn.release();
    for (const part of await Promise.all(again)) expect(part.url).toMatch(/token=t2$/);
    expect(fn.signed).toHaveLength(2);
  });

  it('invalidate drops one part; the next rapid pages in it sign once, the other part stays cached', async () => {
    const fn = heldFunction();
    const client = createDocumentFileClient({ request: fn.request, baseUrl: BASE, now: clock().now });
    const warm = [client.partFor(DOC, 3, { parts: PARTS }), client.partFor(DOC, 12, { parts: PARTS })];
    fn.release();
    await Promise.all(warm);
    client.invalidate(DOC, 1);
    const again = [12, 13].map(page => client.partFor(DOC, page, { parts: PARTS }));
    expect(fn.calls()).toBe(1);
    fn.release();
    for (const part of await Promise.all(again)) expect(part.url).toMatch(/token=t3$/);
    expect((await client.partFor(DOC, 4, { parts: PARTS })).url).toMatch(/token=t1$/);
    expect(fn.signed).toHaveLength(3);
  });

  it('a page the layout does not place, or a malformed layout, falls back to per-page requests', async () => {
    for (const parts of [[], null, 'parts', [{ part_index: 'x', page_offset: 0, page_count: 30 }], [{ ...PARTS[0], page_count: 0 }]]) {
      const fn = heldFunction();
      const client = createDocumentFileClient({ request: fn.request, baseUrl: BASE, now: clock().now });
      const pending = [2, 3].map(page => client.partFor(DOC, page, { parts }));
      expect(fn.calls(), JSON.stringify(parts)).toBe(2);
      fn.release();
      await Promise.all(pending);
    }
  });

  it('a stale layout never hands a page a part that does not hold it', async () => {
    // The layout claims pages 1-30 are one part; the server's real parts are split.
    const stale = [{ part_index: 0, page_offset: 0, page_count: 30, byte_size: 9000 }];
    const fn = heldFunction();
    const client = createDocumentFileClient({ request: fn.request, baseUrl: BASE, now: clock().now });
    const pending = [3, 12].map(page => client.partFor(DOC, page, { parts: stale }));
    fn.release();
    await new Promise(r => setTimeout(r, 0));
    fn.release();
    const [a, b] = await Promise.all(pending);
    expect(a.partIndex).toBe(0);
    expect(b.partIndex).toBe(1);
  });

  it('without a layout, rapid calls for different pages still request per page (unchanged)', async () => {
    const fn = heldFunction();
    const client = createDocumentFileClient({ request: fn.request, baseUrl: BASE, now: clock().now });
    const pending = [11, 12, 13].map(page => client.partFor(DOC, page));
    expect(fn.calls()).toBe(3);
    fn.release();
    await Promise.all(pending);
  });

  it('a failed per-part request is not shared with the next call', async () => {
    let n = 0;
    const request = async (body) => {
      n += 1;
      if (n === 1) throw new Error('offline');
      return fakeFunction().request(body);
    };
    const client = createDocumentFileClient({ request, baseUrl: BASE, now: clock().now });
    expect((await failure(client.partFor(DOC, 12, { parts: PARTS }))).code).toBe('unavailable');
    expect((await client.partFor(DOC, 13, { parts: PARTS })).partIndex).toBe(1);
  });
});

describe('createDocumentFileClient refusals', () => {
  it('rejects a refusal with its code and a fixed message, never the server text', async () => {
    for (const code of ['bad_request', 'unauthorized', 'not_found', 'bad_page', 'unavailable']) {
      const request = async () => ({ ok: false, code, error: 'server says https://evil.test/?token=x' });
      const client = createDocumentFileClient({ request, baseUrl: BASE, now: clock().now });
      const error = await failure(client.partFor(DOC, 1));
      expect(error.code).toBe(code);
      expect(error.message).toBe(DOCUMENT_FILE_FAILED);
    }
  });

  it('maps an unknown refusal code to bad_response', async () => {
    const request = async () => ({ ok: false, code: '<img src=x>', error: 'x' });
    const client = createDocumentFileClient({ request, baseUrl: BASE, now: clock().now });
    expect((await failure(client.partFor(DOC, 1))).code).toBe('bad_response');
  });

  it('maps a thrown request to unavailable, without its text', async () => {
    const request = async () => { throw new TypeError('Failed to fetch http://127.0.0.1:54321/functions/v1/document-file'); };
    const client = createDocumentFileClient({ request, baseUrl: BASE, now: clock().now });
    const error = await failure(client.partFor(DOC, 1));
    expect(error.code).toBe('unavailable');
    expect(error.message).toBe(DOCUMENT_FILE_FAILED);
    expect(error.cause).toBeUndefined();
  });

  it('rejects a malformed success as bad_response and caches nothing', async () => {
    const bad = [
      null,
      { ok: true, ...PARTS[0], expires_in: 300 },
      { ok: true, signed_path: '', ...PARTS[0], expires_in: 300 },
      { ok: true, signed_path: `object/sign/corpus/files/${'e'.repeat(64)}.pdf?token=a`, ...PARTS[0], byte_size: 0, expires_in: 300 },
      { ok: true, signed_path: `object/sign/corpus/files/${'e'.repeat(64)}.pdf?token=a`, ...PARTS[0], page_count: 0, expires_in: 300 },
      { ok: true, signed_path: `object/sign/corpus/files/${'e'.repeat(64)}.pdf?token=a`, ...PARTS[0], expires_in: 'soon' },
      // A part that does not hold the requested page.
      { ok: true, signed_path: `object/sign/corpus/files/${'e'.repeat(64)}.pdf?token=a`, ...PARTS[1], expires_in: 300 },
    ];
    for (const body of bad) {
      let calls = 0;
      const request = async () => { calls += 1; return body; };
      const client = createDocumentFileClient({ request, baseUrl: BASE, now: clock().now });
      expect((await failure(client.partFor(DOC, 3))).code).toBe('bad_response');
      await failure(client.partFor(DOC, 3));
      expect(calls).toBe(2);
    }
  });

  it('refuses a malformed document id or page without a request', async () => {
    const { request, calls } = fakeFunction();
    const client = createDocumentFileClient({ request, baseUrl: BASE, now: clock().now });
    for (const [id, page] of [['', 1], [null, 1], [DOC, 0], [DOC, 1.5], [DOC, '2']]) {
      expect((await failure(client.partFor(id, page))).code).toBe('bad_request');
    }
    expect(calls).toHaveLength(0);
  });

  it('a failed request is not shared with the next call', async () => {
    let n = 0;
    const request = async () => {
      n += 1;
      if (n === 1) throw new Error('offline');
      return { ok: true, signed_path: `object/sign/corpus/files/${'e'.repeat(64)}.pdf?token=a`, ...PARTS[0], expires_in: 300 };
    };
    const client = createDocumentFileClient({ request, baseUrl: BASE, now: clock().now });
    await failure(client.partFor(DOC, 1));
    expect((await client.partFor(DOC, 1)).partIndex).toBe(0);
  });
});

// Security review L2 (2026-10-01): a tampered signed_path could climb out of /storage/v1 on the
// project origin. Only the shape the function produces is accepted.
describe('createDocumentFileClient signed_path shape', () => {
  const SHA = 'a'.repeat(64);
  const shaped = (signed_path) => async () => ({ ok: true, signed_path, ...PARTS[0], expires_in: 300 });
  it('refuses any signed_path that is not object/sign/corpus/files/<sha256>.pdf with a token', async () => {
    for (const bad of [
      '../../rest/v1/user_profiles?select=*',
      '..\\..\\auth/v1/user',
      `object/sign/corpus/../../../rest/v1/x?token=a`,
      `object/sign/corpus/files/../../../../auth/v1/user?token=a`,
      `object/sign/avatars/files/${SHA}.pdf?token=a`,
      `object/sign/corpus/files/${SHA}.pdf`,
      `object/sign/corpus/staging/${SHA}.pdf?token=a`,
    ]) {
      const client = createDocumentFileClient({ request: shaped(bad), baseUrl: BASE });
      expect((await failure(client.partFor(DOC, 1))).code, bad).toBe('bad_response');
    }
  });
  it('accepts the shape the function produces, on the client\'s own origin', async () => {
    const client = createDocumentFileClient({ request: shaped(`object/sign/corpus/files/${SHA}.pdf?token=abc.def`), baseUrl: BASE });
    const part = await client.partFor(DOC, 1);
    expect(part.url).toBe(`http://127.0.0.1:54321/storage/v1/object/sign/corpus/files/${SHA}.pdf?token=abc.def`);
  });
});

// F552: the reader's own PDF, signed as the one part of a private file.
describe('createDocumentFileClient with privateFiles', () => {
  const FILE = '0b6f6f2f-5a10-4c2f-9d55-6f1c2a548a3e';
  const USER = '11111111-2222-4333-8444-555555555555';
  const reply = (signed_path, over = {}) => async () => ({
    ok: true, signed_path, part_index: 0, page_offset: 0, page_count: 12, byte_size: 4096, expires_in: 60, ...over,
  });

  it('asks for the file by file_id as private, and accepts a user-files signature under a user folder', async () => {
    const calls = [];
    const ok = reply(`object/sign/user-files/${USER}/folder/Budget%20note.pdf?token=abc`);
    const client = createDocumentFileClient({ request: async (b) => { calls.push(b); return ok(); }, baseUrl: BASE, now: clock().now, privateFiles: true });
    const part = await client.partFor(FILE, 7);
    expect(calls).toEqual([{ file_id: FILE, source_origin: 'private', page: 7 }]);
    expect(part).toEqual({
      url: `http://127.0.0.1:54321/storage/v1/object/sign/user-files/${USER}/folder/Budget%20note.pdf?token=abc`,
      partIndex: 0, pageOffset: 0, pageCount: 12, byteSize: 4096,
    });
    // The one part answers every page without another request, while the signature lasts.
    await client.partFor(FILE, 12);
    expect(calls).toHaveLength(1);
  });

  it('refuses a corpus path, another bucket, dot segments or no token for a private file', async () => {
    for (const bad of [
      `object/sign/corpus/files/${'a'.repeat(64)}.pdf?token=t`,
      `object/sign/user-files/not-a-uuid/x.pdf?token=t`,
      `object/sign/user-files/${USER}/../${'0'.repeat(8)}-0000-4000-8000-000000000000/x.pdf?token=t`,
      `object/sign/user-files/${USER}/%2e%2e/%2e%2e/corpus/x.pdf?token=t`,
      `object/sign/user-files/${USER}/x.pdf`,
      `object/sign/user-files/${USER}/x\\..\\y.pdf?token=t`,
    ]) {
      const client = createDocumentFileClient({ request: reply(bad), baseUrl: BASE, now: clock().now, privateFiles: true });
      const error = await failure(client.partFor(FILE, 1));
      expect([bad, error.message, error.code]).toEqual([bad, DOCUMENT_FILE_FAILED, 'bad_response']);
    }
  });

  it('a library client still refuses a user-files signature', async () => {
    const client = createDocumentFileClient({ request: reply(`object/sign/user-files/${USER}/x.pdf?token=t`), baseUrl: BASE, now: clock().now });
    expect((await failure(client.partFor(DOC, 1))).code).toBe('bad_response');
  });
});
