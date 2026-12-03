/**
 * Feature F341: Personal File Manager Shell (Redesigned UI/UX).
 *
 * Implements reference information architecture & visual design:
 * - Header: Niyantran icon, title, description, global search field.
 * - Navigation Tabs: My Files, Organisation Files, AI Artifacts, Trash (Shared with me removed).
 * - Filter & Action Toolbar: All Types, Any Index Status, Owned by Anyone on left;
 *   Index Queue, New Folder, New Base, New Doc, Upload Here on right.
 * - Table Structure: 8 columns with normative data presentation.
 * - Responsive layouts for Desktop, Tablet, and Mobile.
 * - F541: on a phone (768 px and below) the header, tabs and toolbar are FilesPhoneBar instead (one compact header
 *   row, slim tabs, Filter with a sheet, Upload and a More menu), the page is one scroller and the breadcrumb shows
 *   only inside a folder. Above that width the desktop markup below is unchanged.
 */

import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Folder,
  FolderPlus,
  Sparkles,
  Trash2,
  Upload,
  Search,
  List,
  LayoutGrid,
  Loader2,
  X,
  Building2,
  AlertCircle,
  Filter,
  MessageSquarePlus,
} from 'lucide-react';
import './fileManager.css';
import { FM_FILES_DND } from './fileManagerService.js';
import { INDEXABLE_FILE_ACCEPT } from '../types/fileManager.ts';
import { useFileManager } from './useFileManager.js';
import StorageUsageGauge from './StorageUsageGauge.jsx';
import DriveBreadcrumbs from './DriveBreadcrumbs.jsx';
import DriveBrowser from './DriveBrowser.jsx';
import DriveBulkBar from './DriveBulkBar.jsx';
import DriveJobsDrawer from './DriveJobsDrawer.jsx';
import FilePreviewModal from './FilePreviewModal.jsx';
import IndexConfirmationModal from './IndexConfirmationModal.jsx';
import MoveItemsModal from './MoveItemsModal.jsx';
import UploadQueuePanel from './UploadQueuePanel.jsx';
import FilesPhoneBar from './FilesPhoneBar.jsx';
import useFileManagerLayout from './useFileManagerLayout.js';

// F450: what is open inside the file manager and answers Escape itself (dialogs, the jobs drawer, a row's menu).
// F541: the phone's Filter sheet and More menu too.
const OPEN_LAYER_SELECTOR = '.fm-modal-backdrop, .fm-drawer-overlay, .fm-context-menu, .fm-sheet-backdrop, .fm-more-menu';

/**
 * F450: whether an Escape keydown should take the user back out of the file manager: nothing inside is open to close
 * first, and the key was not pressed in a field (where Escape belongs to the field).
 */
export function escapeLeavesFileManager(event, root) {
  if (!event || event.key !== 'Escape' || event.defaultPrevented) return false;
  const target = event.target;
  const tag = String(target?.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return false;
  return !root?.querySelector?.(OPEN_LAYER_SELECTOR);
}

export default function FileManagerShell({ onClose } = {}) {
  const {
    view,
    currentFolder,
    pathSegments,
    viewMode,
    sort,

    // Data & User state
    folders,
    files,
    displayFolders,
    displayFiles,
    currentUser,
    quota,
    loading,
    error,
    selectedFolderIds,
    selectedFileIds,
    selectedCount,
    totalSelectedSizeBytes,
    hasSelectedPdf,
    uploadQueue,

    // Filters & Notices
    searchQuery,
    typeFilter,
    indexStatusFilter,
    ownerFilter,
    noticeMessage,

    // Modals
    isJobsOpen,
    previewFile,
    isCreateFolderOpen,
    renameTarget,
    isEmptyTrashConfirmOpen,

    // Setters
    setView,
    setViewMode,
    setSearchQuery,
    setTypeFilter,
    setIndexStatusFilter,
    setOwnerFilter,
    setSort,
    setIsJobsOpen,
    setPreviewFile,
    setIsCreateFolderOpen,
    setRenameTarget,
    setIsEmptyTrashConfirmOpen,

    // Actions
    refresh,
    clearFilters,
    navigateToFolder,
    handleSelectFolder,
    handleSelectFile,
    handleSelectAll,
    clearSelection,
    uploadFiles,
    cancelUpload,
    retryUpload,
    dismissUpload,
    clearCompletedUploads,
    handleCreateFolder,
    handleRename,
    handleSoftDelete,
    handleRestore,
    handlePermanentDelete,
    handleEmptyTrash,
    handleMove,
    handleIndex,
    handleBulkIndex,
    handleDownload,
    handleBulkDownload,
    handleChatWithFile,
    handleChatWithFiles,
  } = useFileManager();

  const fileInputRef = useRef(null);
  const shellRef = useRef(null);
  // F541: the phone layout (the same media query as fileManager.css and the shell's phone bar).
  const { phone } = useFileManagerLayout();

  // F450: Escape leaves the file manager when nothing inside it is open, as Back does. The listener is added once, at
  // mount, so it runs before the listeners a dialog or menu adds when it opens: it sees that layer still open and
  // leaves the key to it.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if (onCloseRef.current && escapeLeavesFileManager(e, shellRef.current)) onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const [isDragOver, setIsDragOver] = useState(false);
  const [folderNameInput, setFolderNameInput] = useState('');
  const [renameInput, setRenameInput] = useState('');
  const [indexConfirmTarget, setIndexConfirmTarget] = useState(null);
  const [isBulkIndexConfirmOpen, setIsBulkIndexConfirmOpen] = useState(false);
  const [isMoveModalOpen, setIsMoveModalOpen] = useState(false);

  // F431: files dragged out of the list start a chat with them. The file manager covers the chat panel, so while files
  // are dragged an "Ask AI" target shows on the right edge, where the panel sits; dropping there opens a new chat
  // scoped to them. A dragged selected file carries the whole selection.
  const [draggedFiles, setDraggedFiles] = useState(null);
  const [aiDropOver, setAiDropOver] = useState(false);
  const handleFileDragStart = (e, file) => {
    const chosen = selectedFileIds.includes(file.id) ? files.filter((f) => selectedFileIds.includes(f.id)) : [file];
    setDraggedFiles(chosen);
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData(FM_FILES_DND, JSON.stringify(chosen.map((f) => f.id)));
    e.dataTransfer.setData('text/plain', chosen.map((f) => f.name).join(', '));
  };
  const handleFileDragEnd = () => {
    setDraggedFiles(null);
    setAiDropOver(false);
  };
  const handleAiDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const chosen = draggedFiles;
    handleFileDragEnd();
    if (chosen?.length) handleChatWithFiles(chosen);
  };

  // Drag and Drop files onto workspace
  const handleDragEnter = (e) => {
    e.preventDefault();
    if (e.dataTransfer.types.includes('Files')) {
      setIsDragOver(true);
    }
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    if (e.currentTarget.contains(e.relatedTarget)) return;
    setIsDragOver(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      uploadFiles(e.dataTransfer.files);
    }
  };

  const openCreateFolderModal = () => {
    setFolderNameInput('');
    setIsCreateFolderOpen(true);
  };

  const submitCreateFolder = (e) => {
    e.preventDefault();
    if (!folderNameInput.trim()) return;
    handleCreateFolder(folderNameInput.trim());
  };

  const openRenameModal = (item, kind) => {
    setRenameTarget({ item, kind });
    setRenameInput(item.name || '');
  };

  const submitRename = (e) => {
    e.preventDefault();
    if (!renameInput.trim()) return;
    handleRename(renameInput.trim());
  };

  const hasActiveFilters =
    typeFilter !== 'all' || indexStatusFilter !== 'any' || ownerFilter !== 'anyone';

  return (
    <div
      ref={shellRef}
      className={`fm-shell${selectedCount > 0 ? ' has-selection' : ''}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Drag & Drop Visual Overlay */}
      {isDragOver && (
        <div className="fm-dropzone-active">
          <Upload size={48} style={{ color: 'var(--accent)' }} />
          <div className="fm-dropzone-title">Drop files here to upload</div>
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
            Files will be stored in {currentFolder ? `“${currentFolder.name}”` : 'My Files'}
          </div>
        </div>
      )}

      {/* Hidden File Input. F450: it offers only the types AI can read; uploadFiles checks again, as drops skip it. */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={INDEXABLE_FILE_ACCEPT}
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            uploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {phone ? (
        <FilesPhoneBar
          onClose={onClose}
          view={view}
          setView={setView}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          quota={quota}
          typeFilter={typeFilter}
          indexStatusFilter={indexStatusFilter}
          ownerFilter={ownerFilter}
          setTypeFilter={setTypeFilter}
          setIndexStatusFilter={setIndexStatusFilter}
          setOwnerFilter={setOwnerFilter}
          clearFilters={clearFilters}
          onUpload={() => fileInputRef.current?.click()}
          onNewFolder={openCreateFolderModal}
          onIndexQueue={() => setIsJobsOpen(true)}
          onEmptyTrash={() => setIsEmptyTrashConfirmOpen(true)}
          emptyTrashDisabled={folders.length === 0 && files.length === 0}
        />
      ) : (
      <>
      {/* ─── 1. Header (Left: Back, Icon, Title, Desc; Right: Global Search) ─── */}
      <header className="fm-header">
        <div className="fm-header-left">
          {/* F450: the way back, first in the bar where a back control is looked for (it was a small × on the right). */}
          {onClose && (
            <button
              type="button"
              className="fm-btn-back"
              onClick={onClose}
              title="Back to the terminal (Esc)"
              aria-label="Back to the terminal"
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Back</span>
            </button>
          )}

          <div className="fm-header-icon-box">
            <Folder size={20} className="fm-header-icon" />
          </div>
          <div className="fm-header-titles">
            <h1 className="fm-header-title">File Manager</h1>
            <p className="fm-header-desc">
              Your files, documents and AI-ready knowledge in one place.
            </p>
          </div>
        </div>

        <div className="fm-header-right">
          <div className="fm-global-search">
            <Search size={14} className="fm-search-icon" />
            <input
              type="search"
              className="fm-global-search-input"
              placeholder="Search files, folders and supported documents"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search files, folders and supported documents"
            />
            {searchQuery && (
              <button
                type="button"
                className="fm-search-clear-btn"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* ─── 2. Navigation Tabs (My Files, Organisation Files, AI Artifacts, Trash) ─ */}
      <div className="fm-tabs-bar">
        <nav className="fm-tabs-nav" aria-label="File manager navigation tabs">
          <button
            type="button"
            className={`fm-tab-btn ${view === 'all' ? 'active' : ''}`}
            onClick={() => setView('all')}
          >
            <Folder size={14} />
            <span>My Files</span>
          </button>

          <button
            type="button"
            className={`fm-tab-btn ${view === 'organisation' ? 'active' : ''}`}
            onClick={() => setView('organisation')}
          >
            <Building2 size={14} />
            <span>Organisation Files</span>
            <span className="fm-tab-tag">Enterprise</span>
          </button>

          <button
            type="button"
            className={`fm-tab-btn ${view === 'artifacts' ? 'active' : ''}`}
            onClick={() => setView('artifacts')}
          >
            <Sparkles size={14} />
            <span>AI Artifacts</span>
          </button>

          <button
            type="button"
            className={`fm-tab-btn fm-tab-trash ${view === 'trash' ? 'active' : ''}`}
            onClick={() => setView('trash')}
          >
            <Trash2 size={14} />
            <span>Trash</span>
          </button>
        </nav>

        {/* Compact Storage Quota Indicator */}
        <div className="fm-tabs-quota">
          <StorageUsageGauge quota={quota} onRetry={() => refresh(false)} compact={true} />
        </div>
      </div>
      </>
      )}

      {/* ─── Notice / Info Banner (e.g. New Base, New Doc) ───────────────────── */}
      {noticeMessage && (
        <div className="fm-notice-banner" role="status">
          <AlertCircle size={14} style={{ color: 'var(--accent)' }} />
          <span>{noticeMessage}</span>
        </div>
      )}

      {/* ─── 3. Filter and Action Toolbar (Single Horizontal Bar) ─────────────── */}
      {!phone && (
      <div className="fm-filter-action-toolbar">
        {/* Left-side filters */}
        <div className="fm-toolbar-filters">
          <div className="fm-select-wrap">
            <select
              className="fm-select"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              aria-label="Filter by file type"
            >
              <option value="all">All Types</option>
              <option value="folders">Folders</option>
              <option value="pdf">PDF Documents</option>
              <option value="spreadsheets">Spreadsheets</option>
              <option value="code">Code Files</option>
              <option value="images">Images</option>
            </select>
          </div>

          <div className="fm-select-wrap">
            <select
              className="fm-select"
              value={indexStatusFilter}
              onChange={(e) => setIndexStatusFilter(e.target.value)}
              aria-label="Filter by index status"
            >
              <option value="any">Any Index Status</option>
              <option value="indexed">Searchable</option>
              <option value="indexing">Processing</option>
              <option value="queued">Queued</option>
              <option value="not_indexed">Not Searchable</option>
              <option value="failed">Failed</option>
            </select>
          </div>

          <div className="fm-select-wrap">
            <select
              className="fm-select"
              value={ownerFilter}
              onChange={(e) => setOwnerFilter(e.target.value)}
              aria-label="Filter by owner"
            >
              <option value="anyone">Owned by Anyone</option>
              <option value="me">Owned by Me</option>
            </select>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              className="fm-btn fm-btn-ghost fm-btn-reset-filters"
              onClick={clearFilters}
              title="Reset all active filters"
            >
              <Filter size={12} />
              <span>Reset</span>
            </button>
          )}
        </div>

        {/* Right-side actions */}
        <div className="fm-toolbar-actions-group">
          {/* Index Queue Action */}
          <button
            type="button"
            className="fm-btn fm-btn-toolbar"
            onClick={() => setIsJobsOpen(true)}
            title="View AI background indexing queue"
          >
            <Sparkles size={14} />
            <span>Index Queue</span>
          </button>

          {view !== 'trash' ? (
            <>
              {/* New Folder Action */}
              <button
                type="button"
                className="fm-btn fm-btn-toolbar"
                onClick={openCreateFolderModal}
                title="Create a new folder"
              >
                <FolderPlus size={14} />
                <span>New Folder</span>
              </button>

              {/* Upload Here Action (Primary Accent) */}
              <button
                type="button"
                className="fm-btn fm-btn-primary fm-btn-upload-here"
                onClick={() => fileInputRef.current?.click()}
                title="Upload files from device (up to 50 MB each)"
              >
                <Upload size={14} />
                <span>Upload Here</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className="fm-btn fm-btn-danger"
              onClick={() => setIsEmptyTrashConfirmOpen(true)}
              disabled={folders.length === 0 && files.length === 0}
              title="Permanently erase all items in Trash"
            >
              <Trash2 size={14} />
              <span>Empty Trash</span>
            </button>
          )}

          {/* View Mode Toggle (List / Grid) */}
          <div className="fm-view-toggle">
            <button
              type="button"
              className={`fm-view-btn ${viewMode === 'list' ? 'active' : ''}`}
              onClick={() => setViewMode('list')}
              title="List view"
              aria-label="Switch to list view"
            >
              <List size={13} />
            </button>
            <button
              type="button"
              className={`fm-view-btn ${viewMode === 'grid' ? 'active' : ''}`}
              onClick={() => setViewMode('grid')}
              title="Grid view"
              aria-label="Switch to grid view"
            >
              <LayoutGrid size={13} />
            </button>
          </div>
        </div>
      </div>
      )}

      {/* ─── Breadcrumb Navigation Rail ───────────────────────────────────────── */}
      {/* F541: on a phone only inside a folder; at the top level the tab already names the place. */}
      {(!phone || pathSegments.length > 0 || currentFolder) && (
      <DriveBreadcrumbs
        currentFolder={currentFolder}
        pathSegments={pathSegments}
        onNavigate={navigateToFolder}
        onDropOnFolder={(_e, targetFolderId) => {
          if (selectedFileIds.length > 0 || selectedFolderIds.length > 0) {
            handleMove(targetFolderId);
          }
        }}
      />
      )}

      {/* ─── 4. Main Table / Browser Content ──────────────────────────────────── */}
      <main className="fm-main-content">
        {loading && (
          <div className="fm-loading-indicator">
            <Loader2 size={12} className="animate-spin" />
            <span>Updating...</span>
          </div>
        )}

        {error && (
          <div className="storage-gauge-warning" style={{ marginBottom: 16 }}>
            {error}
          </div>
        )}

        <DriveBrowser
          folders={displayFolders}
          files={displayFiles}
          selectedFolderIds={selectedFolderIds}
          selectedFileIds={selectedFileIds}
          viewMode={viewMode}
          view={view}
          searchQuery={searchQuery}
          sort={sort}
          quota={quota}
          loading={loading}
          currentUser={currentUser}
          hasActiveFilters={hasActiveFilters}
          onClearFilters={clearFilters}
          onSortChange={(field) =>
            setSort((prev) => ({
              field,
              direction: prev.field === field && prev.direction === 'asc' ? 'desc' : 'asc',
            }))
          }
          onSelectFolder={handleSelectFolder}
          onSelectFile={handleSelectFile}
          onSelectAll={handleSelectAll}
          onOpenFolder={(f) => navigateToFolder(f.id)}
          onPreviewFile={(f) => setPreviewFile(f)}
          onDownloadFile={handleDownload}
          onIndexFile={(f) => setIndexConfirmTarget(f)}
          onChatWithFile={handleChatWithFile}
          onFileDragStart={handleFileDragStart}
          onFileDragEnd={handleFileDragEnd}
          onRenameItem={openRenameModal}
          onTrashItem={(item, kind) => handleSoftDelete([item.id], kind)}
          onRestoreItem={(item, kind) => handleRestore([item.id], kind)}
          onPermanentDeleteItem={(item, kind) => handlePermanentDelete([item.id], kind)}
          onUploadClick={() => fileInputRef.current?.click()}
          onMoveItem={(item, kind) => {
            // F513: Move from an item's own menu (touch). The Move dialog moves the selection, so the selection
            // becomes this item alone. (The two selection setters and the dialog's state are batched.)
            clearSelection();
            if (kind === 'folder') handleSelectFolder(item.id, false, true);
            else handleSelectFile(item.id, false, true);
            setIsMoveModalOpen(true);
          }}
        />
      </main>

      {/* F431: while files are dragged, the target that starts a chat with them, where the AI panel sits. */}
      {draggedFiles?.length ? (
        <div
          className={`fm-ai-drop${aiDropOver ? ' over' : ''}`}
          role="region"
          aria-label="Drop to ask AI about these files"
          data-testid="fm-ai-drop"
          onDragEnter={(e) => { e.preventDefault(); setAiDropOver(true); }}
          onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setAiDropOver(false); }}
          onDrop={handleAiDrop}
        >
          <MessageSquarePlus size={22} aria-hidden="true" />
          <strong>Drop to ask AI</strong>
          <span>
            A new chat about {draggedFiles.length === 1 ? draggedFiles[0].name : `${draggedFiles.length} files`}
          </span>
        </div>
      ) : null}

      {/* ─── Floating Multi-Selection Action Bar ─────────────────────────────── */}
      <DriveBulkBar
        selectedCount={selectedCount}
        totalSizeBytes={totalSelectedSizeBytes}
        view={view}
        hasPdfFiles={hasSelectedPdf}
        selectedFileCount={selectedFileIds.length}
        onChatWithFiles={() => handleChatWithFiles(files.filter((f) => selectedFileIds.includes(f.id)))}
        onIndex={() => setIsBulkIndexConfirmOpen(true)}
        onMove={() => setIsMoveModalOpen(true)}
        onDownload={handleBulkDownload}
        onTrash={() => {
          if (selectedFileIds.length > 0) handleSoftDelete(selectedFileIds, 'file');
          if (selectedFolderIds.length > 0) handleSoftDelete(selectedFolderIds, 'folder');
        }}
        onRestore={() => {
          if (selectedFileIds.length > 0) handleRestore(selectedFileIds, 'file');
          if (selectedFolderIds.length > 0) handleRestore(selectedFolderIds, 'folder');
        }}
        onPermanentDelete={() => {
          if (selectedFileIds.length > 0) handlePermanentDelete(selectedFileIds, 'file');
          if (selectedFolderIds.length > 0) handlePermanentDelete(selectedFolderIds, 'folder');
        }}
        onClear={clearSelection}
      />

      {/* ─── Floating / Docked Upload Queue Panel ────────────────────────────── */}
      <UploadQueuePanel
        queue={uploadQueue}
        onCancel={cancelUpload}
        onRetry={retryUpload}
        onDismiss={dismissUpload}
        onClearCompleted={clearCompletedUploads}
      />

      {/* ─── Jobs Drawer ─────────────────────────────────────────────────────── */}
      <DriveJobsDrawer
        isOpen={isJobsOpen}
        onClose={() => setIsJobsOpen(false)}
        onJobUpdated={() => refresh(true)}
      />

      {/* ─── Preview Modal ───────────────────────────────────────────────────── */}
      <FilePreviewModal
        file={previewFile}
        isOpen={!!previewFile}
        onClose={() => setPreviewFile(null)}
        onDownload={handleDownload}
        onChatWithFile={handleChatWithFile}
      />

      {/* ─── AI Indexing Confirmation Modal (Single File) ────────────────────── */}
      <IndexConfirmationModal
        file={indexConfirmTarget}
        isOpen={!!indexConfirmTarget}
        onClose={() => setIndexConfirmTarget(null)}
        onConfirm={() => {
          if (indexConfirmTarget) {
            handleIndex(indexConfirmTarget);
          }
        }}
      />

      {/* ─── AI Indexing Confirmation Modal (Batch) ──────────────────────────── */}
      <IndexConfirmationModal
        isBatch
        batchFiles={files.filter((f) => selectedFileIds.includes(f.id) && f.mime_type === 'application/pdf')}
        isOpen={isBulkIndexConfirmOpen}
        onClose={() => setIsBulkIndexConfirmOpen(false)}
        onConfirm={handleBulkIndex}
      />

      {/* ─── Move Items Modal ────────────────────────────────────────────────── */}
      <MoveItemsModal
        isOpen={isMoveModalOpen}
        onClose={() => setIsMoveModalOpen(false)}
        folders={folders}
        selectedFolderIds={selectedFolderIds}
        selectedFileIds={selectedFileIds}
        onConfirmMove={handleMove}
      />

      {/* ─── Create Folder Modal ─────────────────────────────────────────────── */}
      {isCreateFolderOpen && (
        <div className="fm-modal-backdrop" onClick={() => setIsCreateFolderOpen(false)}>
          <div className="fm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="fm-modal-title">New Folder</div>
            <form onSubmit={submitCreateFolder}>
              <input
                type="text"
                className="fm-input"
                placeholder="Folder name"
                autoFocus
                value={folderNameInput}
                onChange={(e) => setFolderNameInput(e.target.value)}
              />
              <div className="fm-modal-actions">
                <button
                  type="button"
                  className="fm-btn"
                  onClick={() => setIsCreateFolderOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="fm-btn fm-btn-primary"
                  disabled={!folderNameInput.trim()}
                >
                  Create
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─── Rename Modal ────────────────────────────────────────────────────── */}
      {renameTarget && (
        <div className="fm-modal-backdrop" onClick={() => setRenameTarget(null)}>
          <div className="fm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="fm-modal-title">Rename {renameTarget.kind}</div>
            <form onSubmit={submitRename}>
              <input
                type="text"
                className="fm-input"
                placeholder="New name"
                autoFocus
                value={renameInput}
                onChange={(e) => setRenameInput(e.target.value)}
              />
              <div className="fm-modal-actions">
                <button
                  type="button"
                  className="fm-btn"
                  onClick={() => setRenameTarget(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="fm-btn fm-btn-primary"
                  disabled={!renameInput.trim()}
                >
                  Save
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─── Empty Trash Confirmation Modal ──────────────────────────────────── */}
      {isEmptyTrashConfirmOpen && (
        <div className="fm-modal-backdrop" onClick={() => setIsEmptyTrashConfirmOpen(false)}>
          <div className="fm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="fm-modal-title" style={{ color: '#dc2626' }}>
              Empty Trash?
            </div>
            <p style={{ fontSize: 13, color: 'var(--muted)', margin: '8px 0 16px' }}>
              All items currently in Trash will be permanently deleted. This action cannot be
              undone.
            </p>
            <div className="fm-modal-actions">
              <button
                type="button"
                className="fm-btn"
                onClick={() => setIsEmptyTrashConfirmOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="fm-btn fm-btn-danger"
                onClick={() => {
                  handleEmptyTrash();
                  setIsEmptyTrashConfirmOpen(false);
                }}
              >
                Empty Trash Permanently
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
