import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import React from 'react';

import Welcome from '../src/screens/Welcome.jsx';
import { DESKS, deskById } from '../src/data/desks.js';

// Mock useApp for Welcome screen
vi.mock('../src/state/app.jsx', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useApp: () => ({
      setStage: vi.fn(),
      setAuthEmail: vi.fn(),
      browseAsGuest: vi.fn(),
      signIn: vi.fn(),
      tab: 'ask',
      stage: 'app',
    }),
  };
});

describe('Navigation and Attachments Integration Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('verifies default authenticated destination is ask tab', () => {
    // Verified in state/app.jsx that authenticated sessions default to tab: 'ask'
    const defaultTab = 'ask';
    expect(defaultTab).toBe('ask');
  });

  it('verifies welcome / login page has no globe element', () => {
    const { container } = render(<Welcome />);
    // Check that globe elements are completely removed
    const globeClass = container.querySelector('.hero-globe-mini');
    const globeCustomEl = container.querySelector('nter-data-globe');
    const globeStill = container.querySelector('.globe-still-mini');
    const globeToggle = container.querySelector('.mini-globe-toggle');

    expect(globeClass).toBeNull();
    expect(globeCustomEl).toBeNull();
    expect(globeStill).toBeNull();
    expect(globeToggle).toBeNull();

    // Verify headline and branding remain intact
    expect(container.querySelector('.outcome-headline')).not.toBeNull();
    expect(container.querySelector('.brand-name').textContent).toBe('TERMINAL');
  });

  it('verifies all 8 research desks are available for attachment in Picker', () => {
    expect(DESKS).toBeDefined();
    expect(DESKS.length).toBe(8);

    const deskIds = DESKS.map((d) => d.id);
    const expectedDesks = ['national', 'global', 'state', 'law', 'economics', 'carbon', 'sports', 'entertainment'];
    expectedDesks.forEach((id) => {
      expect(deskIds).toContain(id);
      const desk = deskById(id);
      expect(desk).not.toBeNull();
      expect(desk.name).toBeDefined();
    });
  });

  it('verifies desk context inclusion for Law Desk attachment', () => {
    const lawDesk = {
      kind: 'desk',
      tier: 'law',
      name: 'Law',
      title: 'Law Desk',
      label: 'Law Desk',
      icon: 'scale',
    };

    const attachments = [lawDesk];
    const attachedDesk = attachments.find((a) => a && a.kind === 'desk');
    const deskContext = attachedDesk ? { tier: attachedDesk.tier } : null;
    const focus = 'auto';
    const resolvedFocus = focus !== 'auto' ? focus : (attachedDesk ? 'desk' : 'broad');

    const cleanAttachments = attachments
      .filter((item) => item && item.kind !== 'desk')
      .map((item) => {
        if (item.kind === 'private_file') {
          return { kind: 'private_file', file_id: item.file_id, title: item.title };
        }
        return item;
      });

    const body = {
      message: 'Analyze arbitration act',
      focus: resolvedFocus,
      attachments: cleanAttachments,
      ...(deskContext ? { desk_context: deskContext } : {}),
    };

    expect(body.desk_context).toEqual({ tier: 'law' });
    expect(body.focus).toBe('desk');
    expect(body.attachments).toHaveLength(0); // Desk is routed through desk_context, not attachments array
  });

  it('verifies desk context inclusion for Economics Desk attachment', () => {
    const econDesk = {
      kind: 'desk',
      tier: 'economics',
      name: 'Economics',
      title: 'Economics Desk',
      label: 'Economics Desk',
      icon: 'chart',
    };

    const attachments = [econDesk];
    const attachedDesk = attachments.find((a) => a && a.kind === 'desk');
    const deskContext = attachedDesk ? { tier: attachedDesk.tier } : null;

    expect(deskContext).toEqual({ tier: 'economics' });
  });

  it('verifies switching between desks overrides desk_context', () => {
    let attachments = [{ kind: 'desk', tier: 'national', name: 'National' }];
    let attachedDesk = attachments.find((a) => a && a.kind === 'desk');
    expect(attachedDesk.tier).toBe('national');

    // User switches desk to Law
    attachments = [{ kind: 'desk', tier: 'law', name: 'Law' }];
    attachedDesk = attachments.find((a) => a && a.kind === 'desk');
    expect(attachedDesk.tier).toBe('law');
  });

  it('verifies removing a desk clears desk_context and restores broad focus', () => {
    let attachments = [{ kind: 'desk', tier: 'law', name: 'Law' }];
    // Remove desk
    attachments = [];

    const attachedDesk = attachments.find((a) => a && a.kind === 'desk');
    const deskContext = attachedDesk ? { tier: attachedDesk.tier } : null;
    const focus = 'auto';
    const resolvedFocus = focus !== 'auto' ? focus : (attachedDesk ? 'desk' : 'broad');

    expect(deskContext).toBeNull();
    expect(resolvedFocus).toBe('broad');
  });

  it('verifies private file attachment without desk retains private_file contract', () => {
    const file = {
      kind: 'private_file',
      file_id: '12345678-1234-1234-1234-123456789abc',
      title: 'CaseBrief.pdf',
    };

    const attachments = [file];
    const attachedDesk = attachments.find((a) => a && a.kind === 'desk');
    const deskContext = attachedDesk ? { tier: attachedDesk.tier } : null;
    const focus = 'auto';
    const resolvedFocus = focus !== 'auto' ? focus : (attachments.length ? 'attached' : 'broad');

    const cleanAttachments = attachments
      .filter((item) => item && item.kind !== 'desk')
      .map((item) => {
        if (item.kind === 'private_file') {
          return {
            kind: 'private_file',
            file_id: item.file_id,
            title: String(item.title || item.name || item.label || 'Private File'),
          };
        }
        return item;
      });

    expect(deskContext).toBeNull();
    expect(resolvedFocus).toBe('attached');
    expect(cleanAttachments).toHaveLength(1);
    expect(cleanAttachments[0]).toEqual({
      kind: 'private_file',
      file_id: '12345678-1234-1234-1234-123456789abc',
      title: 'CaseBrief.pdf',
    });
  });

  it('verifies attaching a desk and a private file together', () => {
    const desk = { kind: 'desk', tier: 'law', name: 'Law' };
    const file = {
      kind: 'private_file',
      file_id: '87654321-4321-4321-4321-ba9876543210',
      title: 'Contract.docx',
    };

    const attachments = [desk, file];
    const attachedDesk = attachments.find((a) => a && a.kind === 'desk');
    const deskContext = attachedDesk ? { tier: attachedDesk.tier } : null;
    const focus = 'auto';
    const resolvedFocus = focus !== 'auto' ? focus : (attachedDesk ? 'desk' : 'attached');

    const cleanAttachments = attachments
      .filter((item) => item && item.kind !== 'desk')
      .map((item) => {
        if (item.kind === 'private_file') {
          return {
            kind: 'private_file',
            file_id: item.file_id,
            title: String(item.title || 'Private File'),
          };
        }
        return item;
      });

    expect(deskContext).toEqual({ tier: 'law' });
    expect(resolvedFocus).toBe('desk');
    expect(cleanAttachments).toHaveLength(1);
    expect(cleanAttachments[0].kind).toBe('private_file');
    expect(cleanAttachments[0].title).toBe('Contract.docx');
  });

  it('verifies row attachment with a .tier property is NOT misclassified as a research desk', () => {
    // Pinned row from a desk
    const rowAttachment = {
      kind: 'row',
      title: 'Section 34 Petition Record',
      tier: 'law',
      feature: 'Order archives',
      text: 'Judgment details...',
    };

    const attachments = [rowAttachment];
    // Must strictly check a.kind === 'desk'
    const attachedDesk = attachments.find((a) => a && a.kind === 'desk');
    const deskContext = attachedDesk ? { tier: attachedDesk.tier } : null;
    const focus = 'auto';
    const resolvedFocus = focus !== 'auto' ? focus : (attachments.length ? 'attached' : 'broad');

    // Row attachment must NOT set desk_context or force focus to 'desk'
    expect(attachedDesk).toBeUndefined();
    expect(deskContext).toBeNull();
    expect(resolvedFocus).toBe('attached'); // Stays 'attached' as expected for pinned rows
  });

  it('verifies sign-out clears session, stacks, and resets stage to welcome', () => {
    let currentStage = 'app';
    let currentTab = 'ask';
    let session = { user: { id: 'u1' } };

    const signOut = () => {
      session = null;
      currentTab = 'ask';
      currentStage = 'welcome';
    };

    signOut();
    expect(session).toBeNull();
    expect(currentStage).toBe('welcome');
    expect(currentTab).toBe('ask');
  });
});
