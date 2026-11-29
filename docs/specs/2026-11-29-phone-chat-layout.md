# The AI chat on phones: one top bar, controls in the chat box, sources as a sheet (F433)

> **Status: Living (2026-11-29).** Approved by the developer on 2026-11-29, from the mockup "NTER phone chat: current vs
> proposed" (four phone screens). Builds on F430.

## Current state (read in the repository, and in a local preview at 390 px)

Under 768 px, while the AI chat is open, the app shows:
- the app header (`src/shell/MobileHeader.jsx`): the menu, a Chat | Work switch and the site logo;
- the chat's Focus and Work mode row;
- the drop zone ("Drag a row from the table"), the chat, and the chat box.

The side panel's tab bar and the bottom nav are hidden (`src/shell/mobileNav.css`). The chat's own header actions (new
chat, history, how it works, export) are portalled into that hidden tab bar. On a phone, therefore:
- a new chat cannot be started;
- history cannot be opened;
- the chat cannot be closed except from the menu.

## Problem

There are two rows of controls before the chat, and two controls for one thing (Chat | Work and Work mode). The
drop zone serves a gesture phones do not have. New chat, history and close are missing.

## Outcome (phones only; desktop unchanged)

### App header

While the chat is open, the app header becomes the chat's top bar:
- the menu;
- the model picker in the middle, which opens the existing bottom sheet;
- new chat;
- More, which opens a menu with:
  - Chat history;
  - How AI research works;
  - Export (shown disabled, as on desktop);
  - Close chat.

Outside the chat the header shows the menu and the logo. The Chat | Work switch is retired, and with it
`useWorkModeSync` and the shell's `aiMode` state.

### Chat

- The Focus and Work mode row and the drop zone are not shown.
- Focus joins the chat box, after the attach button (shown as +), and its menu opens upward.
- Suggestions stay one horizontal, scrollable row.
- An answer's sources open from the answer's source list. The viewer is a sheet over the dimmed chat (80% of the
  height) instead of a full screen, and its "← Back" closes it.

### Unchanged

- The bottom nav stays hidden while the chat is open; Close chat replaces it as the way out.
- The phone model sheet.
- Every desktop layout.

## Acceptance evidence

- **`src/ai/AiPanel.phone.test.jsx`:**
  - On a phone, the top bar holds the model, new chat and More.
  - The header actions are not rendered.
  - History exists once.
  - Focus sits in the chat box.
  - The model is not repeated there.
  - On desktop, all of these are as before.
  - The phone test fails against F430's panel; the desktop test passes on both.
- **`src/shell/mobileHeader.test.jsx`:** there is no switch, and the AI slot is hidden until the chat opens. It fails
  against F430's header.
- **Screenshots at 390 px:** the empty chat, More, history, the Focus menu, the model sheet and the sources sheet,
  plus 1440 px desktop. No horizontal overflow and no page errors.
- `npm test`, `npm run lint` and `npm run build` pass.

## Scope

`src/ai/AiPanel.jsx`, `src/ai/usePhoneLayout.js`, `src/ai/mobileChatJourney.css`, `src/shell/MobileHeader.jsx`,
`src/shell/TerminalShell.jsx`, `src/shell/SidePanel.jsx`, `src/shell/mobileNav.css`, `src/shell/panel-overlay.css`, their
tests, this spec and the tracker. `src/ai/useWorkModeSync.js` and its test are removed.

## Exclusions

- The signed-in app at phone width was not checked: the cloud session cannot sign in. Check on the pull request's
  Vercel preview.
- A per-answer "Sources · N" button, as drawn in the mockup, is not added. The answer's existing source list opens
  the sheet.
