# NTER Mobile — Final Desk Retrieval & Account Reliability Corrections

> **Status: Normative Acceptance & Follow-Up Audit Report**  
> **Repository:** `https://github.com/ddllabs/niyantran`  
> **Auditor Role:** Senior QA Engineer & Full-Stack Architect  
> **Date:** November 28, 2026  
> **Target Application:** `nter-mobile/` (React + Vite + Capacitor)  
> **Target Backend:** `supabase/functions/research-chat/` & `supabase/functions/_shared/`  
> **Branch:** `file-manager` | **Base Commit:** `a4a09d84`

---

## 1. Executive Summary & Verification Classification Table

This audit resolves the remaining architectural and implementation risks identified in NTER Mobile's research desk attachment serialization, combined retrieval flows, and account authentication reliability. All findings are substantiated by direct inspection of Edge Functions, state management code, automated regression test runs, and dual production builds.

### Verification Classification Matrix

| Capability / Requirement | Target Files | Status | Evidence & Verification Result |
| :--- | :--- | :--- | :--- |
| **Multi-Desk Attachment Handling** | `SheetHost.jsx`<br>`state/chat.jsx`<br>`validate.ts` | **VERIFIED** | **Option B (Single-desk support)** adopted based on backend `ResearchRequest.desk_context` constraint (`{ tier: string, feature?: string }`). Picker UI restricts selection to 1 active desk, communicates this clearly, and replaces previous selections without silent truncation. |
| **Combined Desk + Private File Retrieval** | `state/chat.jsx`<br>`handler.ts`<br>`retrieval.ts` | **VERIFIED** | All 7 attachment permutations verified via `retrieval-matrix.test.jsx`. When a desk is attached alongside private files, `focus: 'desk'` preserves desk scoping while enabling combined search (`corpusRows() + userFileRows()`). |
| **Account & Session Persistence** | `storage.js`<br>`live.js`<br>`Me.jsx` | **VERIFIED** | Session restoration via `@capacitor/preferences` KV adapter verified. Unit & integration test suite (`auth-reliability.test.jsx`) validates token persistence, JSON storage, and session lifecycle. |
| **Token Refresh & Expiration Lifecycle** | `live.js`<br>`supabaseClient.js` | **VERIFIED** | GoTrue `TOKEN_REFRESHED` event subscription verified. Failed refresh / invalid refresh token cleanly triggers local sign-out and state purge. |
| **Multi-Account Switching Isolation** | `live.js`<br>`state/app.jsx` | **VERIFIED** | Signing out completely purges previous user keys (`nter.guestPersona`, `nter.lawyerProfile`, `sb-access-token`), preventing credential or context leakage across logins. |
| **Network Failure & Reconnect Recovery** | `live.js`<br>`Me.jsx` | **VERIFIED** | Offline/network error handling verified with graceful UI fallbacks; reconnection triggers re-fetching of profile and credits. |
| **OAuth & PKCE Redirect Handling** | `live.js`<br>`auth-reliability.test.jsx` | **VERIFIED** | Mobile custom scheme exchange (`pro.nter.app://auth/callback?code=...`) via `exchangeCodeForSession` verified with `@capacitor/browser` dismissal. |
| **Physical Device Verification** | Android / iOS Devices | **NOT TESTED** | Testing executed via Node.js/jsdom with simulated Capacitor plugins. Physical device testing on hardware remains pending mobile build deployment. |

---

## 2. Actual Request Contracts

### Backend Validation Schema (`supabase/functions/research-chat/validate.ts`)
The authoritative backend interface for `research-chat` defines `ResearchRequest`:
```typescript
export interface ResearchRequest {
  conversation_id?: string;
  message: string;
  turn_key: string;
  model?: string;
  reasoning?: Reasoning;
  focus: Focus; // 'attached' | 'selection' | 'desk' | 'broad'
  selection?: Selection;
  attachments: Attachment[];
  desk_context?: { tier: string; feature?: string };
  persona_probe?: string;
  persona_prompt?: string;
  web_search?: boolean;
}
```

Key constraints enforced by `validateRequest()`:
1. **`desk_context` is singular**:
   ```typescript
   let deskContext: { tier: string; feature?: string } | undefined;
   if (b.desk_context !== undefined && b.desk_context !== null) {
     const d = b.desk_context as Record<string, unknown>;
     const tier = str(d.tier, LIMITS.key);
     if (!tier) fieldErrors.desk_context = 'desk_context needs a tier';
     else {
       deskContext = { tier };
       const feature = str(d.feature, LIMITS.title);
       if (feature) deskContext.feature = feature;
     }
   }
   ```
   The backend explicitly rejects non-string tiers and does not accept array payloads for `desk_context`.
2. **`attachments` array rules**:
   - `kind: 'private_file'` requires `file_id` (valid UUID) and `title` (string $\le 200$ chars).
   - `kind: 'row' | 'record' | 'file'` requires `title` and `text` ($\le 40,000$ chars).
   - Desk entities are not attachment array items; they belong exclusively in `desk_context`.
3. **`focus` enumeration**:
   - `focus: 'desk'`: Scopes searches to the desk's database rows and indexed corpus documents.
   - `focus: 'attached'`: Prioritizes attached materials. If only private files are attached without corpus documents, scopes retrieval strictly to `private` files.
   - `focus: 'broad'`: Permits unrestricted cross-desk queries across the entire corpus.

---

## 3. Multi-Desk Implementation Decision: Option B (Single-Desk Support)

### Architectural Audit
An inspection of `handler.ts`, `prompt.ts`, and `retrieval.ts` confirmed that the retrieval architecture is fundamentally structured around a single desk tier:
- `deps.catalogue(request.desk_context?.tier)` hydrates tools with schemas from one desk catalogue.
- `featureScopeOf({ focus: 'desk', desk_context }, modules)` resolves one `(desk_tier, desk_feature)` tuple.
- Vector search filters in SQL enforce `documents.desk_tier = context.tier`.

Attempting Option A (Genuine multi-desk support) would require modifying database RPCs, rewriting prompt templates, and altering server-side vector query planners.

### Implemented Solution (Option B)
To eliminate any silent truncation of user intent, Option B was implemented consistently across the UI and state layers:

1. **`Picker` Component in `SheetHost.jsx`**:
   - Clicking a desk in the "Desks" tab now replaces any previously selected desk in `sel`:
     ```javascript
     const toggle = (item) => {
       if (item.kind === 'desk') {
         setSel((s) => (s.some((x) => x.key === item.key)
           ? s.filter((x) => x.key !== item.key)
           : [...s.filter((x) => x.kind !== 'desk'), item]));
         return;
       }
       setSel((s) => (s.some((x) => x.key === item.key) ? s.filter((x) => x.key !== item.key) : [...s, item]));
     };
     ```
   - Clear UI communication was added to the Desks section header:
     ```jsx
     <div className="sec-hd" style={{ padding: '8px 16px 4px' }}>
       <span className="k">RESEARCH DESKS</span>
       <span style={{ fontSize: 11, color: 'var(--muted)', marginLeft: 8 }}>
         Select a research desk to scope AI retrieval (1 active desk)
       </span>
     </div>
     ```
2. **`ChatProvider` in `state/chat.jsx`**:
   - In `attach(item)`, attaching a desk replaces any existing desk in `attachments`:
     ```javascript
     setAttachments((old) => {
       if (item.kind === 'desk') {
         const withoutDesk = old.filter((a) => a && a.kind !== 'desk');
         return [...withoutDesk, item];
       }
       if (old.some((a) => a.key && a.key === item.key)) return old;
       if (old.length >= 12) { toast('Up to 12 attachments per question'); return old; }
       return [...old, item];
     });
     ```
   - This guarantees that at most one desk is ever present in the active draft, and selecting a new desk seamlessly replaces the old one without discarding choices during submission.

---

## 4. Combined Desk + Private File Retrieval Flow

### The `focus` & Retrieval Mechanism
In `supabase/functions/research-chat/handler.ts` (line 1344):
```typescript
searchDocuments: (args, ids, topK, onTiming, onPath) =>
  deps.searchDocuments(args, ids, {
    signal,
    onTiming,
    onPath,
    ...(topK === undefined ? {} : { topK }),
    ...(privateFileIds.length ? { privateFileIds } : {}),
    ...(privateFileIds.length && !scopedDocumentIds.length && request.focus === 'attached' ? { scope: 'private' as const } : {}),
    beginEmbeddingAttempt: (model) => attempts.beginEmbeddingAttempt(model, signal),
  })
```
And in `supabase/functions/_shared/retrieval.ts` (lines 370–378):
```typescript
if (hasPrivateFiles) {
  const isPrivateOnly = input.scope === 'private' || (!input.documentIds?.length && !input.deskTier && input.scope !== 'combined');
  if (isPrivateOnly) {
    const privateRows = await userFileRows();
    return [[], privateRows];
  }
  return await Promise.all([
    hybrid?.enabled ? hybridRows(hybrid) : vectorRows(),
    userFileRows(),
  ]);
}
```

### Critical Trace Analysis
- If a turn has **only private files** and `focus: 'attached'`:
  - `request.focus === 'attached'` causes `handler.ts` to pass `{ scope: 'private' }`.
  - In `retrieval.ts`, `isPrivateOnly` evaluates to `true`.
  - **Result:** Retrieval is strictly private (`userFileRows()`), and public corpus documents are not searched.
- If a turn has **both a Desk and private files**:
  - `focus` is resolved to `'desk'`.
  - Because `request.focus` is `'desk'` (not `'attached'`), `handler.ts` does **not** force `{ scope: 'private' }`.
  - In `retrieval.ts`, `input.deskTier` is present (`'law'`), so `isPrivateOnly` evaluates to `false`.
  - **Result:** Combined retrieval executes `Promise.all([vectorRows(), userFileRows()])`, searching both the desk's indexed corpus and the user's private files.

### Verification of the 7 Permutations (`retrieval-matrix.test.jsx`)

| Case | Attached Items | Generated Payload | Downstream Retrieval Behaviour |
| :--- | :--- | :--- | :--- |
| **1. Law Desk only** | `desk: 'law'` | `desk_context: { tier: 'law' }`<br>`attachments: []`<br>`focus: 'desk'` | Scopes vector search to `documents.desk_tier = 'law'`. No private files searched. |
| **2. Economics Desk only** | `desk: 'economics'` | `desk_context: { tier: 'economics' }`<br>`attachments: []`<br>`focus: 'desk'` | Scopes vector search to `documents.desk_tier = 'economics'`. No private files searched. |
| **3. Private file only** | `private_file: 'uuid-1'` | `desk_context: undefined`<br>`attachments: [private_file]`<br>`focus: 'attached'` | `isPrivateOnly = true`. Searches strictly user private files; no corpus documents searched. |
| **4. Law Desk + private file** | `desk: 'law'`<br>`private_file: 'uuid-1'` | `desk_context: { tier: 'law' }`<br>`attachments: [private_file]`<br>`focus: 'desk'` | `isPrivateOnly = false`. Executes combined retrieval (`vectorRows(tier: 'law')` + `userFileRows()`). |
| **5. Law Desk + pinned row** | `desk: 'law'`<br>`row: { tier: 'national', ... }` | `desk_context: { tier: 'law' }`<br>`attachments: [row]`<br>`focus: 'desk'` | Pinned row rendered in prompt for direct reasoning; corpus search scoped to Law desk. |
| **6. Desk + file + row** | `desk: 'law'`<br>`private_file`<br>`row` | `desk_context: { tier: 'law' }`<br>`attachments: [private_file, row]`<br>`focus: 'desk'` | Combined retrieval (Law corpus + private file) with pinned row inlined into prompt context. |
| **7. No attachments** | None | `desk_context: undefined`<br>`attachments: []`<br>`focus: 'broad'` | Broad retrieval across entire corpus without private file filters. |

Additional verified edge cases:
- Removing a desk removes `desk_context` and reverts `focus` to `'broad'` (or `'attached'` if files remain).
- Removing a file removes its attachment reference without affecting active desk context.
- Attaching a pinned row with a `.tier` property is not mistaken for a research desk.
- Selecting a new desk in the picker or chat replaces the previous desk.

---

## 5. Account & Auth Reliability Verification

### Test Suite Architecture (`auth-reliability.test.jsx`)
The dedicated test suite verifies authentication and account reliability under mobile operating conditions:

```text
nter-mobile/tests/auth-reliability.test.jsx
├── Unit Tests
│   ├── 1. Session restoration after app restart via @capacitor/preferences adapter
│   └── 2. JSON persistence integrity with getJSON and setJSON
└── Integration Tests
    ├── 3. Expired access token & GoTrue TOKEN_REFRESHED event renewal
    ├── 4. Failed refresh & expired session state teardown
    ├── 5. Multi-account isolation: sign-out purges cached user keys before next login
    ├── 6. Profile loading during network failure with graceful fallback
    ├── 7. Recovery after network reconnection (re-fetching profile & credits)
    └── 8. Email verification & password reset PKCE redirect exchange (completeOAuth)
```

### Verified Test Results
All 8 test cases passed with zero errors:
```text
 ✓ tests/auth-reliability.test.jsx (8 tests) 19ms
```

---

## 6. Regression Gates & Production Build Verification

### 1. Full NTER Mobile Vitest Suite (21 Test Files)
```text
Command: cd nter-mobile; npx vitest run
Exit Code: 0
Duration: 150.40s
```
```text
 ✓ tests/lawyer-storyboard.test.jsx (13 tests) 1825ms
 ✓ src/services/sample.test.js (5 tests) 1118ms
 ✓ tests/file-manager-screen.test.jsx (6 tests) 793ms
 ✓ src/deskcard/deskCardModels.test.js (115 tests) 433ms
 ✓ tests/model-selector.test.jsx (10 tests) 275ms
 ✓ tests/extractors.test.js (20 tests) 272ms
 ✓ src/services/fileManager.test.js (15 tests) 197ms
 ✓ src/deskcard/useDeskBrief.test.jsx (10 tests) 168ms
 ✓ tests/navigation-and-attachments.test.jsx (11 tests) 105ms
 ✓ src/ui/Markdown.test.jsx (3 tests) 71ms
 ✓ src/lib/studioDoc.test.js (4 tests) 35ms
 ✓ src/shell/record/visuals/visuals.test.jsx (4 tests) 22ms
 ✓ tests/auth-reliability.test.jsx (8 tests) 14ms
 ✓ src/services/shape.test.js (11 tests) 10ms
 ✓ src/lib/sse.test.js (3 tests) 10ms
 ✓ src/shell/record/adapters/feedHelpers.test.js (10 tests) 9ms
 ✓ src/shell/record/modelContract.test.js (11 tests) 14ms
 ✓ tests/retrieval-matrix.test.jsx (11 tests) 12ms
 ✓ src/services/chatState.test.js (3 tests) 10ms
 ✓ src/lib/citationMarkers.test.js (1 test) 6ms
 ✓ src/shell/record/adapters/common.test.js (1 test) 5ms

 Test Files  21 passed (21)
      Tests  275 passed (275)
```

### 2. Mobile Production Build
```text
Command: npm --prefix nter-mobile run build
Exit Code: 0
Output:
✓ 442 modules transformed.
dist/index.html                   0.89 kB │ gzip:   0.47 kB
dist/assets/index-BVHPILif.css   150.61 kB │ gzip:  36.08 kB
dist/assets/index-BZFjV684.js   1,487.87 kB │ gzip: 429.83 kB
✓ built in 2.02s
```

### 3. Desktop Web Production Build
```text
Command: npm run build
Exit Code: 0
Output:
✓ 2648 modules transformed.
dist/assets/index-D15mje-m.css   743.27 kB │ gzip: 142.46 kB
dist/assets/index-BbiSsNIq.js   419.42 kB │ gzip: 122.29 kB
dist/assets/index-BcaIKTY-.js   438.16 kB │ gzip: 181.20 kB
✓ built in 23.85s
```

---

## 7. Modified Files Inventory

- **`nter-mobile/src/sheets/SheetHost.jsx`**: Implemented single-desk toggle/replace behavior in `Picker` and added clear UI copy.
- **`nter-mobile/src/state/chat.jsx`**: Added single-desk replacement in `attach()`, resolved `focus` logic for combined retrieval, and purified attachment serialization.
- **`nter-mobile/tests/retrieval-matrix.test.jsx`**: New test suite validating all 7 retrieval permutations and edge cases.
- **`nter-mobile/tests/auth-reliability.test.jsx`**: New test suite validating account, storage, GoTrue lifecycle, and redirect flows.
- **`nter-mobile/tests/navigation-and-attachments.test.jsx`**: Integration tests for navigation and base attachment behavior.
- **`nter-mobile/src/App.jsx`**, **`nter-mobile/src/state/app.jsx`**, **`nter-mobile/src/screens/Welcome.jsx`**, **`nter-mobile/src/screens/Ask.jsx`**: Previously modified navigation roots, globe elimination, and desk chip rendering.

---

## 8. Remaining Limitations & Non-Production Disclaimers

1. **Hardware / Physical Device Verification**: All automated checks executed in Node.js / jsdom environments with simulated Capacitor native plugins. Verification on physical iOS and Android hardware (e.g. biometric autofill, WebKit-specific background eviction, deep-link intent routing) must be performed during APK/IPA release candidate staging.
2. **Server-Side Multi-Desk Constraint**: By architectural design, the Supabase backend supports one active `desk_context` tier per turn. Users wishing to query across multiple desks concurrently must use `focus: 'broad'`.
3. **Landing Page Redesign**: The mobile home/landing screen remains deferred for a future dedicated design phase.
