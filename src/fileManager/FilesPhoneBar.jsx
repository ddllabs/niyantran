/**
 * F541: the File Manager's controls on a phone (768 px and below; FileManagerShell renders the desktop header, tabs and
 * toolbar above that width, unchanged).
 *
 * Three slim rows that scroll away with the list (fileManager.css, the F541 block):
 * - the header: Back (an icon with a name), the title "Files", Search (opens the field in place of the title) and More;
 * - the tabs (My files, Organisation with its Enterprise tag, AI artifacts, Trash), one row that scrolls sideways;
 * - the controls: Filter (with the number of active filters; the three choices are in a bottom sheet), the storage as
 *   one short line with a thin bar, and Upload, the one primary button (Empty trash in Trash).
 * New folder and Index queue are in the More menu. Android Back and Escape close the sheet and the menu
 * (docs/design.md, "The Back stack on phones").
 */

import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Search,
  X,
  MoreVertical,
  SlidersHorizontal,
  Upload,
  FolderPlus,
  Sparkles,
  Trash2,
  Check,
} from 'lucide-react';
import { formatBytes } from './fileManagerService.js';
import { phoneNow, useBackClose } from '../shell/backStack.js';

/** The three filters, with the values useFileManager reads (the desktop selects use the same values). */
export const FILTER_GROUPS = [
  {
    key: 'type',
    label: 'Type',
    initial: 'all',
    options: [
      ['all', 'All types'],
      ['folders', 'Folders'],
      ['pdf', 'PDF documents'],
      ['spreadsheets', 'Spreadsheets'],
      ['code', 'Code files'],
      ['images', 'Images'],
    ],
  },
  {
    key: 'index',
    label: 'Index status',
    initial: 'any',
    options: [
      ['any', 'Any status'],
      ['indexed', 'Searchable'],
      ['indexing', 'Processing'],
      ['queued', 'Queued'],
      ['not_indexed', 'Not searchable'],
      ['failed', 'Failed'],
    ],
  },
  {
    key: 'owner',
    label: 'Owner',
    initial: 'anyone',
    options: [
      ['anyone', 'Anyone'],
      ['me', 'Me'],
    ],
  },
];

export const PHONE_TABS = [
  ['all', 'My files'],
  ['organisation', 'Organisation'],
  ['artifacts', 'AI artifacts'],
  ['trash', 'Trash'],
];

/** How many of the three filters differ from their default. */
export function activeFilterCount({ typeFilter = 'all', indexStatusFilter = 'any', ownerFilter = 'anyone' } = {}) {
  return [typeFilter !== 'all', indexStatusFilter !== 'any', ownerFilter !== 'anyone'].filter(Boolean).length;
}

/** The storage as one short line ("120 KB of 500 MB") and its share used, from the quota useFileManager loads. */
export function storageSummary(quota) {
  if (quota?.unavailable) return { text: 'Storage unavailable', percent: 0, variant: 'unavailable' };
  const used = quota?.used_bytes || 0;
  const total = quota?.quota_bytes || 524_288_000;
  const percent = Math.min(100, Math.round((used / total) * 100));
  const variant = percent >= 95 ? 'danger' : percent >= 80 ? 'warning' : 'normal';
  return { text: `${formatBytes(used)} of ${formatBytes(total)}`, percent, variant };
}

/** Escape closes an open layer. The shell's own Escape listener (added at mount, so it runs first) sees the layer
 * open and leaves the key to it. */
function useEscapeClose(open, close) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    const onKeyDown = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault?.();
      closeRef.current?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);
}

/**
 * @param {{
 *   onClose?: () => void,
 *   view: string,
 *   setView: (view: string) => void,
 *   searchQuery: string,
 *   setSearchQuery: (q: string) => void,
 *   quota?: any,
 *   typeFilter: string, indexStatusFilter: string, ownerFilter: string,
 *   setTypeFilter: (v: string) => void, setIndexStatusFilter: (v: string) => void, setOwnerFilter: (v: string) => void,
 *   clearFilters: () => void,
 *   onUpload: () => void,
 *   onNewFolder: () => void,
 *   onIndexQueue: () => void,
 *   onEmptyTrash: () => void,
 *   emptyTrashDisabled?: boolean,
 * }} props
 */
export default function FilesPhoneBar({
  onClose,
  view,
  setView,
  searchQuery,
  setSearchQuery,
  quota,
  typeFilter,
  indexStatusFilter,
  ownerFilter,
  setTypeFilter,
  setIndexStatusFilter,
  setOwnerFilter,
  clearFilters,
  onUpload,
  onNewFolder,
  onIndexQueue,
  onEmptyTrash,
  emptyTrashDisabled = false,
}) {
  const [searchOpen, setSearchOpen] = useState(Boolean(searchQuery));
  const [filterOpen, setFilterOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const filterBtnRef = useRef(null);
  const moreBtnRef = useRef(null);
  const sheetRef = useRef(null);

  const closeFilter = () => {
    setFilterOpen(false);
    filterBtnRef.current?.focus?.();
  };
  const closeMore = () => {
    setMoreOpen(false);
    moreBtnRef.current?.focus?.();
  };
  // Android Back closes the sheet or the menu instead of leaving Files; Escape does too.
  useBackClose(filterOpen && phoneNow(), closeFilter);
  useBackClose(moreOpen && phoneNow(), closeMore);
  useEscapeClose(filterOpen, closeFilter);
  useEscapeClose(moreOpen, closeMore);

  useEffect(() => {
    if (filterOpen) sheetRef.current?.focus?.();
  }, [filterOpen]);

  const closeSearch = () => {
    setSearchQuery('');
    setSearchOpen(false);
  };

  const values = { type: typeFilter, index: indexStatusFilter, owner: ownerFilter };
  const setters = { type: setTypeFilter, index: setIndexStatusFilter, owner: setOwnerFilter };
  const filterCount = activeFilterCount({ typeFilter, indexStatusFilter, ownerFilter });
  const storage = storageSummary(quota);
  const isTrash = view === 'trash';

  const runFromMenu = (action) => () => {
    setMoreOpen(false);
    action?.();
  };

  return (
    <div className="fm-phone-bar">
      {/* Row 1: Back, the title (or the search field in its place), Search and More. */}
      <header className={`fm-phone-head${searchOpen ? ' is-searching' : ''}`}>
        {searchOpen ? (
          <>
            <button
              type="button"
              className="ui-btn ui-btn--icon fm-phone-icon-btn"
              onClick={closeSearch}
              aria-label="Close search"
              title="Close search"
            >
              <ArrowLeft size={20} aria-hidden="true" />
            </button>
            <div className="fm-phone-search">
              <Search size={16} className="fm-search-icon" aria-hidden="true" />
              <input
                type="search"
                className="fm-phone-search-input"
                placeholder="Search files and folders"
                aria-label="Search files, folders and supported documents"
                value={searchQuery}
                autoFocus
                enterKeyHint="search"
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    closeSearch();
                  }
                }}
              />
              {searchQuery ? (
                <button
                  type="button"
                  className="ui-btn ui-btn--icon fm-phone-icon-btn fm-phone-search-clear"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  title="Clear search"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </>
        ) : (
          <>
            {onClose ? (
              <button
                type="button"
                className="ui-btn ui-btn--icon fm-phone-icon-btn fm-phone-back"
                onClick={onClose}
                aria-label="Back to the terminal"
                title="Back to the terminal"
              >
                <ArrowLeft size={20} aria-hidden="true" />
              </button>
            ) : null}
            <h1 className="fm-phone-title">Files</h1>
            <button
              type="button"
              className="ui-btn ui-btn--icon fm-phone-icon-btn fm-phone-search-btn"
              onClick={() => setSearchOpen(true)}
              aria-label="Search files"
              title="Search files"
            >
              <Search size={20} aria-hidden="true" />
            </button>
          </>
        )}
        <div className="fm-phone-more-wrap">
          <button
            ref={moreBtnRef}
            type="button"
            className="ui-btn ui-btn--icon fm-phone-icon-btn fm-phone-more-btn"
            onClick={() => setMoreOpen((open) => !open)}
            aria-label="More actions"
            title="More actions"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
          >
            <MoreVertical size={20} aria-hidden="true" />
          </button>
          {moreOpen ? (
            <>
              <div className="fm-more-scrim" aria-hidden="true" onClick={() => setMoreOpen(false)} />
              <div className="fm-more-menu" role="menu" aria-label="More actions">
                {!isTrash ? (
                  <button type="button" role="menuitem" className="fm-more-item" onClick={runFromMenu(onNewFolder)}>
                    <FolderPlus size={18} aria-hidden="true" />
                    <span>New folder</span>
                  </button>
                ) : null}
                <button type="button" role="menuitem" className="fm-more-item" onClick={runFromMenu(onIndexQueue)}>
                  <Sparkles size={18} aria-hidden="true" />
                  <span>Index queue</span>
                </button>
              </div>
            </>
          ) : null}
        </div>
      </header>

      {/* Row 2: the tabs, one slim row. */}
      <nav className="fm-phone-tabs" aria-label="File manager navigation tabs">
        {PHONE_TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={`fm-phone-tab${view === id ? ' active' : ''}`}
            aria-current={view === id ? 'page' : undefined}
            onClick={() => setView(id)}
          >
            <span>{label}</span>
            {id === 'organisation' ? <span className="fm-tab-tag">Enterprise</span> : null}
          </button>
        ))}
      </nav>

      {/* Row 3: Filter, the storage line, and the one primary action. */}
      <div className="fm-phone-controls">
        <button
          ref={filterBtnRef}
          type="button"
          className={`ui-btn ui-btn--secondary fm-phone-filter-btn${filterCount ? ' is-active' : ''}`}
          onClick={() => setFilterOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={filterOpen}
          aria-label={filterCount ? `Filter, ${filterCount} active` : 'Filter'}
        >
          <SlidersHorizontal size={16} aria-hidden="true" />
          <span>Filter</span>
          {filterCount ? <span className="fm-phone-filter-count" aria-hidden="true">{filterCount}</span> : null}
        </button>

        <div className="fm-phone-storage" title="Storage used">
          <span className="fm-phone-storage-text">{storage.text}</span>
          <span
            className="fm-phone-storage-bar"
            role="progressbar"
            aria-valuenow={storage.percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={storage.variant === 'unavailable' ? 'Storage usage unavailable' : `${storage.percent}% storage used`}
          >
            <span className={`fm-phone-storage-fill ${storage.variant}`} style={{ width: `${storage.percent}%` }} />
          </span>
        </div>

        {isTrash ? (
          <button
            type="button"
            className="ui-btn ui-btn--danger fm-phone-primary"
            onClick={onEmptyTrash}
            disabled={emptyTrashDisabled}
          >
            <Trash2 size={16} aria-hidden="true" />
            <span>Empty trash</span>
          </button>
        ) : (
          <button
            type="button"
            className="ui-btn ui-btn--primary fm-phone-primary fm-phone-upload"
            onClick={onUpload}
            title="Upload files from device (up to 50 MB each)"
          >
            <Upload size={16} aria-hidden="true" />
            <span>Upload</span>
          </button>
        )}
      </div>

      {/* The Filter sheet. */}
      {filterOpen ? (
        <div className="fm-sheet-backdrop" onClick={closeFilter}>
          <div
            ref={sheetRef}
            className="fm-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="files-filter-sheet-title"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="fm-sheet-head">
              <h2 id="files-filter-sheet-title" className="fm-sheet-title">Filter</h2>
              <button
                type="button"
                className="ui-btn ui-btn--icon fm-phone-icon-btn fm-sheet-close"
                onClick={closeFilter}
                aria-label="Close filters"
                title="Close"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="fm-sheet-body">
              {FILTER_GROUPS.map((group) => (
                <div key={group.key} className="fm-sheet-group" role="radiogroup" aria-label={group.label}>
                  <div className="fm-sheet-group-label" aria-hidden="true">{group.label}</div>
                  <div className="fm-sheet-chips">
                    {group.options.map(([value, label]) => {
                      const checked = values[group.key] === value;
                      return (
                        <button
                          key={value}
                          type="button"
                          role="radio"
                          aria-checked={checked}
                          className="ui-btn ui-btn--chip fm-sheet-chip"
                          onClick={() => setters[group.key](value)}
                        >
                          {checked ? <Check size={14} aria-hidden="true" /> : null}
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            <div className="fm-sheet-actions">
              <button type="button" className="ui-btn ui-btn--text" onClick={clearFilters} disabled={!filterCount}>
                Reset
              </button>
              <button type="button" className="ui-btn ui-btn--primary" onClick={closeFilter}>
                Done
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
