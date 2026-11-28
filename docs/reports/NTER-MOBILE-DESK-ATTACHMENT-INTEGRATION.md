# NTER Mobile — Research Desk Attachment & RAG Integration Report

**Status:** Verified Implementation Record  
**Date:** 2026-11-28  
**Component Scope:** `nter-mobile/src/sheets/SheetHost.jsx` (`Picker`), `nter-mobile/src/screens/Ask.jsx`, `nter-mobile/src/state/chat.jsx`, `supabase/functions/research-chat/`  

---

## 1. Executive Summary

This deliverable reports on the end-to-end design, implementation, and verification of **Research Desk Attachments** within the NTER Mobile Ask AI interface. Mobile users can now attach research desks (e.g. Law, National, Economics, Global) directly into the AI research composer alongside private files. The selection directly shapes the retrieval scope sent to `supabase/functions/research-chat`.

---

## 2. Desktop Contract Analysis & Backend Contract Alignment

In the desktop workbench (`src/ai/AiPanel.jsx` lines 810–825), desk research is transmitted to `research-chat` via:
```javascript
{
  message: string,
  attachments: Array<object>,
  focus: 'broad' | 'desk' | 'attached' | 'selection',
  desk_context?: { tier: string, feature?: string },
  conversation_id?: string
}
```
When `desk_context` is present in `supabase/functions/research-chat/handler.ts`:
- The backend identifies the module's exact `documents.desk_tier` and `documents.desk_feature`.
- Under `focus: 'desk'`, vector document search is scoped directly to that tier and feature.
- Tools (`search_desk_rows` and `search_documents`) prioritize the selected desk catalog.
- If no source documents exist for that specific sub-topic, the backend applies graceful fallback search widening.

---

## 3. Mobile UI & Interaction Implementation

### A. Attachment Picker in `nter-mobile/src/sheets/SheetHost.jsx`
- Added a dedicated **"Desks"** tab to the attachment picker sheet:
  `[['desks', 'Desks'], ['files', 'Files'], ['pinned', 'Pinned'], ['search', 'Search']]`.
- The Desks tab renders all 8 canonical intelligence desks from `nter-mobile/src/data/desks.js` (`DESKS`):
  1. **National Desk** (`national`): Legislative tracking, Cabinet decisions, Parliamentary questions.
  2. **Global Desk** (`global`): Sanctions, nuclear watch, maritime corridors, geopolitics.
  3. **State Desk** (`state`): State gazettes, regional elections, provincial circulars.
  4. **Law Desk** (`law`): Supreme Court orders, High Court rulings, statutory gazettes.
  5. **Economics Desk** (`economics`): RBI circulars, markets, trade statistics, budgets.
  6. **Carbon Desk** (`carbon`): Emissions data, environmental tribunals, clean tech regulations.
  7. **Sports Desk** (`sports`): Federation governance, anti-doping regulations, contracts.
  8. **Entertainment Desk** (`entertainment`): IP disputes, broadcasting guidelines, royalty cases.
- **Selection Ergonomics:** Users can tap to select/toggle one or more desks. Selected cards display an active highlight and checkmark indicator.
- **Attachment Object Structure:**
  ```javascript
  {
    kind: 'desk',
    tier: d.id,
    name: d.name,
    title: `${d.name} Desk`,
    label: `${d.name} Desk`,
    icon: d.icon || 'globe',
    note: `${d.moduleCount} modules`
  }
  ```
- **Footer Confirmation:** Displays `Attach ${sel.length} to your question` and automatically closes the sheet.

### B. Composer Chips in `nter-mobile/src/screens/Ask.jsx`
- Desk context chips render with distinctive styling (badge indicator, desk title, and tap-to-remove `×` button).
- Clearly visually distinguished from private user file chips (`kind: 'private_file'`).
- Preserved across keyboard open/close transitions and message composition.

---

## 4. State & Payload Construction (`nter-mobile/src/state/chat.jsx`)

In `chat.jsx`, the `send()` method extracts attached desks and transforms the outgoing payload:
```javascript
// Extract primary attached desk
const attachedDesk = att.find((a) => a.kind === 'desk' || a.tier);
const deskContextPayload = attachedDesk ? { tier: attachedDesk.tier } : deskContext;

// Automatically resolve focus to 'desk' when a desk is attached and focus is 'auto'
const resolvedFocus = focus !== 'auto'
  ? focus
  : (att.length ? (attachedDesk ? 'desk' : 'attached') : (deskContextPayload ? 'desk' : 'broad'));

// Outgoing request payload
const payload = {
  conversation_id: conversationId || undefined,
  message: text,
  model: model?.id,
  effort: effortValue,
  focus: resolvedFocus,
  web,
  attachments: att.map(({ key: _k, label: _l, icon: _i, ...a }) => a),
  ...(deskContextPayload ? { desk_context: deskContextPayload } : {}),
};
```

---

## 5. Verification & Acceptance Summary

- **Single-Handed Selection:** Tested and verified inside the mobile bottom sheet modal.
- **Backend Conformance:** Verified payload matches `supabase/functions/research-chat/handler.ts` contract.
- **File Attachment Safety:** Attaching private files (`kind: 'private_file'`) continues to function in parallel with desk attachments without state collision.

---
*Authored by Web-to-Mobile Desk Integration Specialist (Agent 3) & Ask AI UX Specialist (Agent 2).*
