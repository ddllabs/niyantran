# The file manager inside the site's frame: header, way back, dialogs (F450)

> **Status: Living (2026-11-29).** From the developer's report: "I couldn't find a way back to the main page because it
> doesn't share a common header style." Audit and fixes by a task agent; the supervisor added the return to the
> desk and the header tabs (the first exclusion the agent left). Not yet merged. A second task agent then fixed three of
> the leftovers (the phone preview header, the picker spinner, the indexing pop-up's colours) and added the upload-type
> rule below (website half).

## Current state (audited in a local dev server against the live project, read-only, 1440x900 and iPhone 13)

- `src/shell/TerminalShell.jsx` drew the file manager inside `.files-workbench-overlay` with an inline
  `position: fixed; inset: 0; z-index: 9999`. It covered the whole window: the site header on desktop, and on phones
  the app header (`MobileHeader`) and the bottom bar (`MobileBottomNav`). The only way back was a small × at the
  right end of the file manager's own header. Escape did nothing.
- Every other full page in the shell (Live TV, F359; the credits page, F184) takes the grid's `work` area under the
  site header, with the desk kept mounted underneath.
- `src/fileManager/fileManager.css` had no rule for `.fm-modal`, `.fm-modal-actions` or `.fm-input`. The indexing
  pop-up (`IndexConfirmationModal`), Move, New Folder, Rename and Empty Trash use them, so their text and buttons sat
  on the blurred page with no panel; Cancel and the main button touched.
- The upload queue (`UploadQueuePanel`) uses class names the sheet does not style (`fm-queue-btn-icon`,
  `fm-queue-btn-action`, `fm-queue-item-content`, the `fm-queue-progress-*` names and others): its buttons drew as bare
  browser buttons and the progress bar did not draw. Its head used `--panel-head`, which is no site token, so it stayed
  near-white in the dark theme.
- Primary buttons darkened on hover to a fixed `#012580`, not the site's `--accent-hover`; in the dark theme that is
  navy on a light-blue button. The spinners use Tailwind's `animate-spin`, which no stylesheet defines, so they never
  turned. The drop zone's tint was 8 % opaque, so the file list ran through "Drop files here".
- The indexing pop-up's "Top Up" link pointed at `#/billing`, which no route reads (the billing page is
  `#/account/billing`).

## Outcome

- The file manager is a page in the shell's work area under the site header (desktop) and between the phone header
  and bottom bar (phones). The header's desk tabs, search, Live TV and the Files button, and the phone's Home, Desks
  and Files, all stay in reach. The desk underneath stays mounted, hidden (`.terminal:has(> .files-workbench-overlay)
  > .workspace`), as for Live TV.
- A labelled **Back** button, styled as the site header's own buttons, sits first in the file manager's header and
  calls the same `onClose` the × did. Escape does the same when no dialog, drawer or row menu is open and the key was
  not pressed in a field.
- The file manager's dialogs and the jobs drawer sit above the site header and the phone bars (z-index 1100/1090). The
  upload queue sits above the phone bottom bar. When the phone's AI button opens the chat, the file manager steps
  aside and is back when the chat is dismissed.
- `.fm-modal` is a panel with the site tokens (`--panel`, `--line`, `--radius-md`, `--shadow-lg`), like
  `.fm-modal-box` and the plan picker; its actions have a gap; `.fm-input` matches the site's fields.
- The upload queue's rules name the classes its markup uses; its head uses `--bg`. Primary hovers use
  `--accent-hover`. Spinners inside the file manager turn with the site's `spin` keyframes, and stay
  still when reduced motion is asked for. The drop zone is near-opaque. "Top Up" opens `#/account/billing`.
- Back (and the header's Files button, pressed again) returns to the desk the file manager was opened from: the
  `#/files` address is no longer read as a desk address, so the desk underneath keeps its place, and closing writes that
  desk's address. While the file manager is open no desk tab shows as current, as on Live TV.
- No button changes what it does to data. Indexing, move, rename and delete are untouched; upload changes only as the
  upload-type rule below says.
- On a phone the preview's header gives the file name the first row beside the close button, ended with an ellipsis;
  Ask AI and Download share the row below. The desktop header is one row, as before.
- The AI panel's file picker (`src/ai/FileManagerPickerModal.jsx`) marks its spinner `fm-spin`, which
  `fileManager.css` turns with the same `spin` keyframes and stops under reduced motion.
- The indexing pop-up's notice, cost and short-of-credit blocks take the site's status tokens: the notice the warning
  pair (`--warn-bg`, `--warn`) the site's banners use; the cost block `--live` when the balance covers it; red from
  `--sb-alert-red` mixed toward `--fg` for text (`--crit` is red only in the light theme; in the dark one it is a dark
  background). Its "temporarily unavailable" notice, its wording and the `IS_INDEXING_BILLING_DEPLOYED` switch are
  unchanged.

## Upload-type rule (website half)

The developer's decision: "If something can't be indexed, OCR'd, and embedded, there is no point in allowing the
upload." The file manager takes only the types the indexing worker reads, `INDEXABLE_EXTENSIONS` in
`src/types/fileManager.ts`: PDF, Word (.docx), Excel (.xlsx, .xls, .xlsm), CSV, text (.txt) and Markdown (.md).

- The file input offers only those types (`accept` = the extensions with their dots plus `INDEXABLE_MIME_TYPES`,
  `INDEXABLE_FILE_ACCEPT`).
- `uploadFiles` in `useFileManager.js`, which the file input and drag-and-drop both call, checks each file's extension
  (case-insensitive, `isIndexableMimeType('', name)`) before `prepareUpload`. Files of other types are not uploaded and
  one notice names them and the types taken, e.g. "2 files were not uploaded: photo.jpg, notes.pages. The file manager
  takes files AI can read: PDF, Word (.docx), Excel (.xlsx, .xls, .xlsm), CSV, text (.txt) and Markdown (.md)." (the
  first five names, then a count). Supported files in the same batch still upload. The file manager has no Hindi
  variant, so the notice is English like its other messages.
- `normalizeFileManagerError` maps the server's refusal (SQLSTATE 22023, message starting `unsupported_file_type:`) to
  "This file was not uploaded." and the same sentence; it is checked before the 22023 "too large" mapping.
- Files of other types already stored (an .html, an image) stay listed, previewable and downloadable.
- The server half (`user_file_prepare_upload` refusing other names) is in the supervisor's change, not this one.
- The AI panel's own paperclip (chat attachments, `src/ai/AiPanel.jsx`) is a separate path and is unchanged.

## Acceptance evidence

- `src/fileManager/FileManagerShell.back.test.jsx`: Back renders first in the header and calls `onClose`; Escape
  closes only with nothing open and outside fields; the listener is removed on unmount.
- `src/fileManager/fileManagerCss.consistency.test.js`: the page's grid placement and hidden workspace, the
  dialog/drawer z-index above 900, the phone queue offset and AI rule, the `.fm-modal` panel, a rule for every queue
  class the markup uses, no `--panel-head`, `--accent-hover` on primary hovers, the spinner rule.
- `src/shell/TerminalShell.filesPage.test.jsx`: the page element carries no inline window-covering style; Back from a
  file manager opened on the Law desk returns to the Law desk's address; no desk tab is current while it is open. The
  last two fail with the earlier `TerminalShell.jsx` (Back went to `#/`, the tab stayed `law`).
- Each of these failed against the previous sources (22 failing cases), and passes now. `npm test`, `npm run lint`
  and `npm run build` pass.
- `src/fileManager/fileManagerFollowups.test.jsx`: the file input's `accept` list is exactly the indexable extensions
  and MIME types; the notice text and that it names every extension; the `unsupported_file_type` mapping (and that
  `file_too_large` keeps its message); the preview header's classes and its desktop and phone rules; the indexing
  pop-up's blocks carry classes with no inline hex or rgba colour, and the sheet colours them from the tokens; the
  `.fm-spin` rule and its reduced-motion stop.
- `src/fileManager/fileManagerFollowups.hooks.test.jsx` (real hook state, stubbed service, no network): a batch of
  photo.jpg, Report.PDF, notes.pages and budget.xlsx calls `prepareUpload` for Report.PDF and budget.xlsx only and shows
  one notice naming the other two; page.html reported as `text/plain` is refused by its extension; an all-supported
  batch shows no notice; the short-of-credit block takes `is-short` and its text class.
- `src/ai/FileManagerPickerModal.spinner.test.jsx`: the picker's loading spinner is `fm-spin`, not `animate-spin`.
- Of these 14 cases, 13 failed against the branch before the follow-up (the all-supported case is a guard that passed
  before too). Screenshots from a local harness with stubbed data (no account): the phone preview's file name was 28 px
  wide before and 219 px after; the desktop name is 456 px in both. The indexing pop-up in light and dark, with enough
  and with too few credits, at 1440x900 and iPhone 13, scale 2.
- Screenshots before and after (desktop 1440x900 and iPhone 13, scale 2): the page, the empty state, the drop zone,
  the indexing pop-up (light and dark), the jobs drawer, the preview, and the upload queue in a local harness with
  stubbed items (the account was not written to).

## Exclusions

- The file manager's own header (icon, title, search) and its tabs are kept; this is not a redesign.
- The indexing pop-up's "temporarily unavailable" notice (its wording and when it shows) is left as it is: the
  `IS_INDEXING_BILLING_DEPLOYED` switch belongs to the indexing-billing change on another branch. Only its colours
  changed.
- The PDF preview area rendered blank in the local run; not part of this change (recorded under F450 in the tracker).
