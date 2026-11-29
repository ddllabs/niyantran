# Chat with file-manager files (F431)

> **Status: Living (2026-11-29).** Approved by the developer on 2026-11-29 (decisions 4 and 6 in
> `docs/plans/2026-11-29-file-manager-indexing-chat-and-ai-panel.md`). Builds on F433.

## Current state (read in the repository on 2026-11-29)

- **Ask AI attaches one file.** A file's Ask AI action adds it to the current chat; the chat's paperclip can pick
  several.
- **There is no "new chat with these files", and files cannot be dragged.**
- **The file manager covers the chat.** It opens as a full-screen overlay (`TerminalShell.jsx`, `z-index: 9999`), so
  no chat is visible to drop onto.
- **The AI reads a private file only through its indexed chunks** (`match_user_files`). An attached file that is not
  indexed is seen by name alone, and nothing says so.

## Outcome

- **New chat with selected.** The file manager's selection bar shows "New chat with selected" when files are selected,
  outside Trash. It opens the AI panel on a new chat with those files attached and focus on Attached only. No desk row
  joins them.
- **Drag to ask AI.** File rows and cards (not in Trash) can be dragged. While they are dragged, a "Drop to ask AI"
  target shows on the right edge, where the AI panel sits. Dropping opens the same new chat. A dragged selected file
  carries the whole selection.
- **Readiness in the tray.** Each attached private file's index state is read (`fetchFileReadiness`).
  - A file that is not indexed says "Not readable yet — the AI sees only its name until it is indexed", with
    "Index for AI (about N credits)".
  - N is enqueue's estimate (`indexEstimateCredits`): 40 per page, at least one page.
  - Pressing it calls `user_file_enqueue_indexing`. Its refusal is shown; while indexing is switched off the refusal
    says so.
  - A file being indexed says so, without the button.
- **Readiness in the chat.** The chat says plainly when it cannot read attached private files.

## Acceptance evidence

- `src/ai/AttachmentTray.readiness.test.jsx`:
  - the unindexed note and button with credits;
  - the indexing note;
  - nothing for indexed or unknown files;
  - Hindi;
  - the estimate against enqueue's formula.
- `src/fileManager/DriveBulkBar.chat.test.jsx`: the button shows for selected files only, not in Trash.
- `src/ai/AiPanel.phone.test.jsx`: `seedPrivateFiles` maps one or several files.
- The tests fail against F433's code, except the four that check what must not appear.
- `npm test`, `npm run lint` and `npm run build` pass.

## Exclusions

- **Not exercised in a browser:** the drag and drop and the seed's new chat. The cloud session cannot sign in, and
  the file manager needs a signed-in user. Check on the pull request's Vercel preview.
- **Reading small files directly** without indexing is deferred (decision 4).
