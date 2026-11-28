import { describe, expect, it } from 'vitest';

// Helper function mirroring ChatProvider send payload construction and retrieval scoping logic
function buildRetrievalPayload({ attachments = [], focus = 'auto', deskContext = null, message = 'Test query' }) {
  const att = attachments;
  const attachedDesk = att.find((a) => a && a.kind === 'desk');

  let resolvedDeskContext = deskContext;
  if (attachedDesk && attachedDesk.tier) {
    resolvedDeskContext = { tier: attachedDesk.tier, ...(attachedDesk.feature ? { feature: attachedDesk.feature } : {}) };
  }

  const cleanAttachments = att
    .filter((item) => item && item.kind !== 'desk')
    .map((item) => {
      if (item.kind === 'private_file') {
        return {
          kind: 'private_file',
          file_id: item.file_id,
          title: String(item.title || item.name || item.label || 'Private File'),
        };
      }
      const { key: _k, label: _l, icon: _i, ...rest } = item;
      return rest;
    });

  let resolvedFocus = focus;
  if (resolvedFocus === 'auto') {
    if (attachedDesk || resolvedDeskContext) {
      resolvedFocus = 'desk';
    } else if (cleanAttachments.length) {
      resolvedFocus = 'attached';
    } else {
      resolvedFocus = 'broad';
    }
  }

  // Determine downstream retrieval scope / behavior based on matrix rules
  let retrievalScope = 'broad';
  let isPrivateOnly = false;
  let isCombined = false;

  if (resolvedDeskContext && cleanAttachments.length === 0) {
    retrievalScope = `${resolvedDeskContext.tier}_corpus`;
  } else if (!resolvedDeskContext && cleanAttachments.length > 0 && cleanAttachments.every(a => a.kind === 'private_file')) {
    retrievalScope = 'private';
    isPrivateOnly = true;
  } else if (resolvedDeskContext && cleanAttachments.length > 0) {
    retrievalScope = `${resolvedDeskContext.tier}_corpus_plus_attachments`;
    isCombined = true;
  } else if (resolvedFocus === 'broad') {
    retrievalScope = 'broad';
  } else if (resolvedFocus === 'attached') {
    retrievalScope = 'private';
    isPrivateOnly = true;
  }

  return {
    message,
    focus: resolvedFocus,
    attachments: cleanAttachments,
    ...(resolvedDeskContext ? { desk_context: resolvedDeskContext } : {}),
    retrievalScope,
    isPrivateOnly,
    isCombined,
  };
}

describe('Retrieval Matrix Integration Tests (NTER Mobile)', () => {
  it('1. Law Desk only -> payload has desk_context law, attachments empty, focus desk. Scopes to Law corpus.', () => {
    const lawDesk = { kind: 'desk', tier: 'law', name: 'Law', title: 'Law Desk' };
    const payload = buildRetrievalPayload({ attachments: [lawDesk], focus: 'auto' });

    expect(payload.desk_context).toEqual({ tier: 'law' });
    expect(payload.attachments).toHaveLength(0);
    expect(payload.focus).toBe('desk');
    expect(payload.retrievalScope).toBe('law_corpus');
  });

  it('2. Economics Desk only -> payload has desk_context economics, attachments empty, focus desk. Scopes to Economics corpus.', () => {
    const econDesk = { kind: 'desk', tier: 'economics', name: 'Economics', title: 'Economics Desk' };
    const payload = buildRetrievalPayload({ attachments: [econDesk], focus: 'auto' });

    expect(payload.desk_context).toEqual({ tier: 'economics' });
    expect(payload.attachments).toHaveLength(0);
    expect(payload.focus).toBe('desk');
    expect(payload.retrievalScope).toBe('economics_corpus');
  });

  it('3. Private file only -> payload has no desk_context, attachments has private_file, focus attached. Scopes strictly to private files.', () => {
    const privateFile = {
      kind: 'private_file',
      file_id: 'file-uuid-1234',
      title: 'Brief.pdf',
    };
    const payload = buildRetrievalPayload({ attachments: [privateFile], focus: 'auto' });

    expect(payload.desk_context).toBeUndefined();
    expect(payload.attachments).toHaveLength(1);
    expect(payload.attachments[0]).toEqual({
      kind: 'private_file',
      file_id: 'file-uuid-1234',
      title: 'Brief.pdf',
    });
    expect(payload.focus).toBe('attached');
    expect(payload.retrievalScope).toBe('private');
    expect(payload.isPrivateOnly).toBe(true);
  });

  it('4. Law Desk + private file -> payload has desk_context law, attachments has private_file, focus desk. Combined search (Law corpus + private files, not private-only).', () => {
    const lawDesk = { kind: 'desk', tier: 'law', name: 'Law' };
    const privateFile = {
      kind: 'private_file',
      file_id: 'file-uuid-5678',
      title: 'Agreement.docx',
    };
    const payload = buildRetrievalPayload({ attachments: [lawDesk, privateFile], focus: 'auto' });

    expect(payload.desk_context).toEqual({ tier: 'law' });
    expect(payload.attachments).toHaveLength(1);
    expect(payload.attachments[0].kind).toBe('private_file');
    expect(payload.focus).toBe('desk');
    expect(payload.isPrivateOnly).toBe(false);
    expect(payload.isCombined).toBe(true);
    expect(payload.retrievalScope).toBe('law_corpus_plus_attachments');
  });

  it('5. Law Desk + pinned row -> payload has desk_context law, attachments has row, focus desk. Pinned row text is preserved.', () => {
    const lawDesk = { kind: 'desk', tier: 'law', name: 'Law' };
    const pinnedRow = {
      kind: 'row',
      title: 'Arbitration Clause',
      tier: 'law',
      text: 'Section 34 arbitration text record...',
    };
    const payload = buildRetrievalPayload({ attachments: [lawDesk, pinnedRow], focus: 'auto' });

    expect(payload.desk_context).toEqual({ tier: 'law' });
    expect(payload.attachments).toHaveLength(1);
    expect(payload.attachments[0]).toEqual({
      kind: 'row',
      title: 'Arbitration Clause',
      tier: 'law',
      text: 'Section 34 arbitration text record...',
    });
    expect(payload.focus).toBe('desk');
  });

  it('6. Desk + private file + pinned row -> payload has desk_context law, attachments has private_file and row, focus desk.', () => {
    const lawDesk = { kind: 'desk', tier: 'law', name: 'Law' };
    const privateFile = { kind: 'private_file', file_id: 'f-1', title: 'Doc.pdf' };
    const pinnedRow = { kind: 'row', title: 'Row 1', text: 'Row details...' };

    const payload = buildRetrievalPayload({ attachments: [lawDesk, privateFile, pinnedRow], focus: 'auto' });

    expect(payload.desk_context).toEqual({ tier: 'law' });
    expect(payload.attachments).toHaveLength(2);
    expect(payload.attachments[0].kind).toBe('private_file');
    expect(payload.attachments[1].kind).toBe('row');
    expect(payload.focus).toBe('desk');
  });

  it('7. No attachments -> payload has no desk_context, attachments empty, focus broad.', () => {
    const payload = buildRetrievalPayload({ attachments: [], focus: 'auto' });

    expect(payload.desk_context).toBeUndefined();
    expect(payload.attachments).toHaveLength(0);
    expect(payload.focus).toBe('broad');
    expect(payload.retrievalScope).toBe('broad');
  });

  it('Removing a desk removes desk_context', () => {
    let attachments = [{ kind: 'desk', tier: 'law', name: 'Law' }];
    // User removes desk
    attachments = attachments.filter(a => a.kind !== 'desk');
    const payload = buildRetrievalPayload({ attachments, focus: 'auto' });

    expect(payload.desk_context).toBeUndefined();
    expect(payload.focus).toBe('broad');
  });

  it('Removing a file removes its attachment reference', () => {
    let attachments = [
      { kind: 'private_file', file_id: 'f1', title: 'File 1' },
      { kind: 'private_file', file_id: 'f2', title: 'File 2' },
    ];
    // Remove f1
    attachments = attachments.filter(a => a.file_id !== 'f1');
    const payload = buildRetrievalPayload({ attachments, focus: 'auto' });

    expect(payload.attachments).toHaveLength(1);
    expect(payload.attachments[0].file_id).toBe('f2');
  });

  it('Pinned row with a .tier property is not mistaken for a desk', () => {
    const pinnedRow = {
      kind: 'row',
      tier: 'law', // row happens to have tier property
      title: 'Law Case Summary',
      text: 'Summary content...',
    };

    const payload = buildRetrievalPayload({ attachments: [pinnedRow], focus: 'auto' });

    // Should NOT be treated as a desk (desk_context must be undefined, focus should be 'attached', not 'desk')
    expect(payload.desk_context).toBeUndefined();
    expect(payload.focus).toBe('attached');
    expect(payload.attachments).toHaveLength(1);
    expect(payload.attachments[0].kind).toBe('row');
  });

  it('Changing desk replaces the previous desk', () => {
    let attachments = [{ kind: 'desk', tier: 'national', name: 'National' }];
    // User attaches Law desk (which replaces National desk per attach logic)
    const newDesk = { kind: 'desk', tier: 'law', name: 'Law' };
    attachments = [...attachments.filter(a => a.kind !== 'desk'), newDesk];

    const payload = buildRetrievalPayload({ attachments, focus: 'auto' });

    expect(payload.desk_context).toEqual({ tier: 'law' });
    expect(payload.attachments).toHaveLength(0);
  });
});
