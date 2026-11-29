// F450 follow-ups, rendered without effects (server markup) and read from the stylesheet:
// - the file manager's file input accepts only the types AI can read, built from INDEXABLE_EXTENSIONS;
// - the server's `unsupported_file_type:` refusal (SQLSTATE 22023) reads as that rule, not as "too large";
// - the phone preview header lets the file name take the free width and moves the buttons to their own row;
// - the indexing pop-up's notice and cost blocks take the site's status tokens, not fixed amber/green/red;
// - the picker's spinner has a rule that turns it, with the reduced-motion stop.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { INDEXABLE_EXTENSIONS, INDEXABLE_MIME_TYPES } from '../types/fileManager.ts';

vi.mock('./useFileManager.js', () => ({
  useFileManager: () => ({
    view: 'all', currentFolder: null, pathSegments: [], viewMode: 'list', sort: { field: 'name', direction: 'asc' },
    folders: [], files: [], displayFolders: [], displayFiles: [], currentUser: null, quota: null, loading: false,
    error: null, selectedFolderIds: [], selectedFileIds: [], selectedCount: 0, totalSelectedSizeBytes: 0,
    hasSelectedPdf: false, uploadQueue: [], searchQuery: '', typeFilter: 'all', indexStatusFilter: 'any',
    ownerFilter: 'anyone', noticeMessage: null, isJobsOpen: false, previewFile: null, isCreateFolderOpen: false,
    renameTarget: null, isEmptyTrashConfirmOpen: false,
  }),
}));

const { default: FileManagerShell } = await import('./FileManagerShell.jsx');
const { default: FilePreviewModal } = await import('./FilePreviewModal.jsx');
const { default: IndexConfirmationModal } = await import('./IndexConfirmationModal.jsx');
const service = await import('./fileManagerService.js');

const css = readFileSync(new URL('./fileManager.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const squash = (s) => s.replace(/\s+/g, ' ');
/** The body of the first rule whose selector list is exactly `selector`, inside `scope` (the whole sheet by default). */
const ruleBody = (selector, scope = css) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = scope.match(new RegExp(`(?:^|[}\\s])${esc}\\s*\\{([^}]*)\\}`));
  return m ? squash(m[1]) : null;
};
/** The text of every `@media (max-width: 768px)` block, joined. */
const phoneCss = (() => {
  const out = [];
  const re = /@media \(max-width: 768px\)\s*\{/g;
  while (re.exec(css)) {
    let depth = 1;
    let i = re.lastIndex;
    for (; i < css.length && depth > 0; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
    }
    out.push(css.slice(re.lastIndex, i - 1));
  }
  return out.join('\n');
})();

describe('upload takes only files AI can read', () => {
  it('the file input accepts every indexable extension (with its dot) and MIME type, and nothing else', () => {
    const html = renderToStaticMarkup(<FileManagerShell onClose={() => {}} />);
    const input = html.match(/<input[^>]*type="file"[^>]*>/)?.[0];
    expect(input).toBeTruthy();
    const accept = input.match(/accept="([^"]*)"/)?.[1];
    expect(accept, 'the file input has an accept list').toBeTruthy();
    const entries = accept.split(',');
    for (const ext of INDEXABLE_EXTENSIONS) expect(entries).toContain(`.${ext}`);
    for (const mime of INDEXABLE_MIME_TYPES) expect(entries).toContain(mime);
    expect(entries).toHaveLength(INDEXABLE_EXTENSIONS.length + INDEXABLE_MIME_TYPES.length);
  });

  it('the message names the files left out and every type that is taken', () => {
    const msg = service.unsupportedUploadMessage(['photo.jpg', 'notes.pages']);
    expect(msg).toBe(
      '2 files were not uploaded: photo.jpg, notes.pages. The file manager takes files AI can read: PDF, Word (.docx), '
      + 'Excel (.xlsx, .xls, .xlsm), CSV, text (.txt) and Markdown (.md).',
    );
    expect(service.unsupportedUploadMessage(['photo.jpg'])).toMatch(/^1 file was not uploaded: photo\.jpg\. /);
    expect(service.unsupportedUploadMessage(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toMatch(
      /^7 files were not uploaded: a, b, c, d, e and 2 more\. /,
    );
    // Every extension the indexing worker reads is named, so the wording cannot fall behind the constant.
    for (const ext of INDEXABLE_EXTENSIONS) expect(msg.toLowerCase()).toContain(ext);
  });

  it("maps the server's unsupported_file_type refusal (22023) to the same rule, not to the 50 MB message", () => {
    const err = { code: '22023', message: 'unsupported_file_type: photo.jpg' };
    const out = service.normalizeFileManagerError(err);
    expect(out).toBe(
      'This file was not uploaded. The file manager takes files AI can read: PDF, Word (.docx), '
      + 'Excel (.xlsx, .xls, .xlsm), CSV, text (.txt) and Markdown (.md).',
    );
    // The other 22023 refusal keeps its own message.
    expect(service.normalizeFileManagerError({ code: '22023', message: 'file_too_large' })).toBe(
      'This file exceeds the 50 MB upload limit.',
    );
  });
});

describe('phone preview header', () => {
  const file = { id: 'f1', name: 'Parliamentary-Standing-Committee-Report-2026.pdf', mime_type: 'application/pdf', size_bytes: 123456 };
  const html = renderToStaticMarkup(
    <FilePreviewModal file={file} isOpen onClose={() => {}} onDownload={() => {}} onChatWithFile={() => {}} />,
  );

  it('marks the header, the name group and the buttons with classes the sheet styles', () => {
    expect(html).toMatch(/class="fm-modal-head fm-preview-head"/);
    expect(html).toMatch(/class="fm-preview-head-name"/);
    expect(html).toMatch(/class="fm-preview-head-actions"/);
    expect(html).toMatch(/class="fm-preview-head-size"/);
  });

  it('desktop: the name group grows and shrinks, the buttons keep their width', () => {
    expect(ruleBody('.fm-preview-head-name')).toMatch(/flex: 1 1 0(%|px)?;/);
    expect(ruleBody('.fm-preview-head-name')).toMatch(/min-width: 0;/);
    expect(ruleBody('.fm-preview-head-actions')).toMatch(/flex-shrink: 0;/);
  });

  it('phone: the header wraps, the name takes the first row beside the close button, the rest go below', () => {
    expect(ruleBody('.fm-preview-head', phoneCss)).toMatch(/flex-wrap: wrap;/);
    expect(ruleBody('.fm-preview-head-actions', phoneCss)).toMatch(/display: contents;/);
    expect(ruleBody('.fm-preview-head-name', phoneCss)).toMatch(/flex: 1 1 calc\(100% - \d+px\);/);
    expect(ruleBody('.fm-preview-head-close', phoneCss)).toMatch(/order: 1;/);
    expect(ruleBody('.fm-preview-head-btn', phoneCss)).toMatch(/order: 2;/);
  });
});

describe('indexing pop-up colours', () => {
  const file = { id: 'f1', name: 'report.pdf', mime_type: 'application/pdf', size_bytes: 120000, page_count: 3 };
  // The notice shows only while the indexing switch is off, so the switch is turned off for this render, whatever its
  // default is, and put back.
  const before = service.IS_INDEXING_BILLING_DEPLOYED;
  service.setIndexingBillingDeployedForTesting(false);
  const html = renderToStaticMarkup(<IndexConfirmationModal file={file} isOpen onClose={() => {}} onConfirm={() => {}} />);
  service.setIndexingBillingDeployedForTesting(before);

  it('draws the notice and the cost block with classes, and no fixed colour is left inline', () => {
    expect(html).toMatch(/class="fm-index-notice"/);
    expect(html).toMatch(/class="fm-index-cost is-ok"/);
    // A token's own fallback (`var(--line, #e4ddd4)`) is allowed; a bare hex or rgba() colour is not.
    const styles = [...html.matchAll(/style="([^"]*)"/g)].map((m) => m[1].replace(/var\([^)]*\)/g, 'var()'));
    for (const s of styles) {
      expect(s).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(s).not.toMatch(/rgba?\(/i);
    }
  });

  it('the sheet colours them from the site tokens', () => {
    expect(ruleBody('.fm-index-notice')).toMatch(/background: var\(--warn-bg\b/);
    expect(ruleBody('.fm-index-notice')).toMatch(/color: var\(--warn\b/);
    expect(ruleBody('.fm-index-cost.is-ok')).toMatch(/var\(--live\b/);
    expect(ruleBody('.fm-index-cost.is-short')).toMatch(/var\(--crit\b|var\(--sb-alert-red\b/);
    expect(ruleBody('.fm-index-short-text')).toMatch(/var\(--fg\b/);
    for (const sel of ['.fm-index-notice', '.fm-index-cost.is-ok', '.fm-index-cost.is-short', '.fm-index-short-text']) {
      expect(ruleBody(sel), sel).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    }
  });
});

describe('picker spinner', () => {
  it('turns with the site spin keyframes and stops when reduced motion is asked for', () => {
    expect(css).toMatch(/\.fm-spin\s*[,{][^}]*animation: spin /);
    const reduced = css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\}\s*\}/)?.[1] || '';
    expect(reduced).toMatch(/\.fm-spin\b[^{]*\{\s*animation: none;/);
  });
});
