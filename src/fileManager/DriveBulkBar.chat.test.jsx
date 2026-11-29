// F431: the bulk bar starts a new chat scoped to the selected files; not in Trash, and not for folders alone.
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import DriveBulkBar from './DriveBulkBar.jsx';

const noop = () => {};
const bar = (props) => renderToStaticMarkup(<DriveBulkBar selectedCount={2} onIndex={noop} onMove={noop} onDownload={noop}
  onTrash={noop} onClear={noop} onChatWithFiles={noop} {...props} />);

it('shows "New chat with selected" when files are selected', () => {
  expect(bar({ selectedFileCount: 2 })).toContain('New chat with selected');
});

it('hides it for folders alone, in Trash, and without a handler', () => {
  expect(bar({ selectedFileCount: 0 })).not.toContain('New chat with selected');
  expect(bar({ selectedFileCount: 2, view: 'trash', onRestore: noop, onPermanentDelete: noop })).not.toContain('New chat with selected');
  expect(bar({ selectedFileCount: 2, onChatWithFiles: undefined })).not.toContain('New chat with selected');
});
