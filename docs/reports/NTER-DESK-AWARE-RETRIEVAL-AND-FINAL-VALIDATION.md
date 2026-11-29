# NTER — Desk-Aware AI Retrieval & Final Release Validation Report

**Date:** 2026-11-29  
**Branch:** `feature/nter-mobile-retrieval-auth-hardening` (uncommitted working tree)  
**Status:** Living

---

## 1. Current Architecture & Identified Gap

### Architecture
- **Upload & Storage:** Both Web (`src/fileManager/fileManagerService.js`) and Mobile (`nter-mobile/src/services/live.js`) store `desk_tier` inside `user_files.artifact_meta`.
- **Chunking & Embeddings:** `supabase/functions/ingest-worker/user-file-step.ts` chunks uploaded files and commits embeddings to `public.user_file_chunks`.
- **Retrieval:** `supabase/functions/research-chat/handler.ts` extracts `privateFileIds` from `request.attachments` (`kind === 'private_file'`) and passes them to `executeSearchDocuments` (`supabase/functions/_shared/retrieval.ts`), which dispatches `match_user_files` alongside `match_documents`.

### Identified Gap
- Previously, `handler.ts` forwarded client-supplied `privateFileIds` directly to `match_user_files` without validating `user_files.artifact_meta.desk_tier` against the active `request.desk_context?.tier`, and did not automatically resolve Desk-scoped `user_files` when no explicit `private_file` attachment was sent.

---

## 2. Files Modified / Added

| File | Change |
|---|---|
| [privateFileScope.ts](file:///c:/Users/Afreen/Downloads/niyantran-main%20(2)/niyantran-main/supabase/functions/research-chat/privateFileScope.ts) | Added `filterAuthorizedPrivateFiles()` to enforce `user_id === userId` and `artifact_meta.desk_tier === deskTier` (for both explicit attachments and automatic Desk-scoped retrieval). |
| [handler.ts](file:///c:/Users/Afreen/Downloads/niyantran-main%20(2)/niyantran-main/supabase/functions/research-chat/handler.ts) | Added optional `resolvePrivateFileScope` on `ResearchChatDeps['db']` and wired it into `handleResearchChat` before `searchDocuments`. |
| [index.ts](file:///c:/Users/Afreen/Downloads/niyantran-main%20(2)/niyantran-main/supabase/functions/research-chat/index.ts) | Implemented `resolvePrivateFileScope` querying `user_files` (`id, user_id, artifact_meta`) for `user.id` and filtering via `filterAuthorizedPrivateFiles`. |
| [privateFileScope_test.ts](file:///c:/Users/Afreen/Downloads/niyantran-main%20(2)/niyantran-main/supabase/functions/research-chat/privateFileScope_test.ts) | Added 6 Deno unit tests covering Desk A retrieval, automatic Desk-scoped retrieval, cross-Desk rejection (Desk B in Desk A), cross-user rejection, invalid IDs, and missing Desk context. |

**Database changes:** None (uses existing `user_files.artifact_meta` jsonb column and existing `match_user_files` RPC + RLS).

---

## 3. Authorization & Isolation Behaviour

1. **Ownership:** `resolvePrivateFileScope` queries `user_files` with `.eq('user_id', userId)` and `filterAuthorizedPrivateFiles` double-checks `row.user_id === userId`.
2. **Desk Isolation:** When `request.desk_context?.tier` is present, only `user_files` whose `artifact_meta.desk_tier === deskTier` are authorized — both for explicit `private_file` attachments and for automatic user-document retrieval.
3. **Missing Desk Context:** Disables automatic user-document retrieval (`[]` when `requestedIds` is empty) while still enforcing ownership on explicit attachments.
4. **Public Corpus:** `searchDocuments` retains its existing `desk_tier` / `desk_feature` filtering unchanged.

---

## 4. Verification & Test Results

| Check | Command | Result | Scope |
|---|---|---|---|
| Edge Function Retrieval & Validation Tests | `deno test -A --config supabase/functions/deno.json supabase/functions/research-chat/privateFileScope_test.ts supabase/functions/research-chat/validate_test.ts` | **PASS** (27/27 tests) | Mocked/unit (`privateFileScope_test.ts`, `validate_test.ts`) |
| ESLint | `npm run lint` | **PASS** (0 errors, 0 warnings) | Repository |
| Mobile Vitest & Build | `cd nter-mobile; npx vitest run` / `npm --prefix nter-mobile run build` | **PASS** (275/275 tests, 442 modules) | `nter-mobile/` (verified prior to Edge Function-only edits) |
| Web Vitest & Build | `npx vitest run src/App.gate.test.jsx src/shell/TerminalShell.test.jsx src/fileManager/` / `npm run build` | **PASS** (155/155 tests, 2648 modules) | `src/` (verified prior to Edge Function-only edits) |
| Live Supabase Upload-to-Retrieval | Live Supabase | **BLOCKED** | No live Supabase test account credentials available in environment variables. |

---

## 5. Remaining Blockers

- **Live Supabase Integration:** End-to-end live upload-to-retrieval testing remains **BLOCKED** until a dedicated test account is provided.
- **Git Push:** Requires an account with push access to `ddllabs/niyantran`.
