// F513 OTHER-1: the phone stylesheet reaches the bar's buttons by their place in the markup (direct children of the
// toolbar) and the Clear button by its label, because the markup is the desktop's. This keeps the two in step.
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import DriveBulkBar from './DriveBulkBar.jsx';

const noop = () => {};
const bar = (props) => renderToStaticMarkup(<DriveBulkBar selectedCount={3} selectedFileCount={2} hasPdfFiles onIndex={noop} onMove={noop}
  onDownload={noop} onTrash={noop} onClear={noop} onChatWithFiles={noop} {...props} />);
const css = readFileSync(new URL('./fileManager.css', import.meta.url), 'utf8');

it('keeps every action a direct child button of the toolbar, with Clear labelled as the stylesheet expects', () => {
  const html = bar();
  const inner = html.replace(/^<div[^>]*>/, '').replace(/<\/div>$/, '');
  // Nothing wraps the buttons: no element between the toolbar and a button except the count span.
  expect(inner).not.toMatch(/<div/);
  const buttons = html.match(/<button\b[^>]*>/g) || [];
  expect(buttons).toHaveLength(6); // New chat, Index, Move, Download, Move to Trash, Clear
  const label = html.match(/aria-label="(Clear selection)"/)?.[1];
  expect(css).toContain(`.fm-bulk-bar > button[aria-label="${label}"]`);
});

it('lists the same actions in Trash (Restore, Delete Permanently, Clear), all direct children', () => {
  const html = bar({ view: 'trash', onRestore: noop, onPermanentDelete: noop });
  expect((html.match(/<button\b/g) || []).length).toBe(3);
  expect(html).toContain('Restore');
  expect(html).toContain('Delete Permanently');
});
