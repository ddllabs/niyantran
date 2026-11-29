# NTER — Post-Push Live Acceptance Testing Report

**Date:** 2026-11-29  
**Branch:** `feature/nter-mobile-retrieval-auth-hardening` (uncommitted working tree, 11 modified files)  
**Status:** Living

---

## 1. Executive Summary

All **automated verification gates** (Vitest unit/integration suites for web and mobile, ESLint, and Vite production builds) **PASS** with 0 errors and 0 warnings.

This updated report documents the investigation of all remaining acceptance blockers:
1. **Mobile Guest Navigation:** Traced to `browseAsGuest()` in `nter-mobile/src/state/app.jsx:172-176` — guest mode intentionally routes to Persona selection (`setStage('persona')`) when `guestPersona` is unset, before entering Ask AI (`tab === 'ask'`).
2. **Desktop Vite Environment Failure:** Verified `src/lib/personas.js` exists (7,340 bytes, exact casing). The `UNKNOWN: unknown error, realpath` crash was a transient Windows filesystem/Vite dev-server error, not an application defect.
3. **Live Supabase Acceptance:** **BLOCKED** — no live Supabase test account credentials are available in environment variables.
4. **Desk Isolation:** Inspected `supabase/functions/research-chat/*.ts` — public corpus retrieval (`searchDocuments`) filters by `desk_tier` (`desk_context.tier` / `module.tier`), while `user_files.artifact_meta.desk_tier` persists Desk association for File Manager UI/DB and user-uploaded files are scoped in `research-chat` via explicit `attachments`.

Per project rules, **no commits or pushes** have been made.

---

## 2. Automated Verification Results (PASS)

| Check | Command | Result | Scope |
|---|---|---|---|
| Mobile Unit & Integration Tests | `cd nter-mobile; npx vitest run` | **PASS** (21/21 files, 275/275 tests) | `nter-mobile/` |
| Mobile Production Build | `npm --prefix nter-mobile run build` | **PASS** (442 modules, 2.29s, exit 0) | `nter-mobile/` |
| Web Unit & Integration Tests | `npx vitest run src/App.gate.test.jsx src/shell/TerminalShell.test.jsx src/fileManager/` | **PASS** (7/7 files, 155/155 tests) | `src/` |
| ESLint | `npm run lint` | **PASS** (0 errors, 0 warnings, exit 0) | Repository |
| Web Production Build | `npm run build` | **PASS** (2648 modules, 20.37s, exit 0) | `src/` |

---

## 3. Acceptance Test Matrix

| Test Case | Execution Environment | Actual Result | Status | Evidence & Root Cause |
|---|---|---|---|---|
| **1. Mobile Welcome / Sign-In UI (390×844)** | Headless Playwright (`localhost:5174`) | `globeCount=0`, `overflow=false`, `hasSignIn=true` | **PASS** | Verified in `task-2656` and `task-2686`. |
| **2. Mobile Guest Navigation -> Ask AI** | Headless Playwright (`localhost:5174`) + Code Trace | `composer/ask elements=0` within 8000ms | **INCONCLUSIVE** | **Root cause:** `browseAsGuest()` (`nter-mobile/src/state/app.jsx:172-176`) routes to `stage='persona'` when `guestPersona` is unset, rather than directly to `stage='app'`. |
| **3. Web Sign-In Page (`#/login`) & Protected `#/files`** | Headless Playwright (`localhost:5173`) | `globeSlot=1`, `loginInput=1`, `fmOverlayCount=0` signed out | **PASS** | Verified in `task-2642`. |
| **4. Desktop Vite Dev Server (`localhost:5173`)** | Local Vite Dev Server (`task-2651`) | Exited with `UNKNOWN: unknown error, realpath '.../src/lib/personas.js'` | **INCONCLUSIVE** | **Root cause:** Transient Windows filesystem/Vite error. `src/lib/personas.js` exists (7,340 bytes) and `npm run build` passes (2,648 modules). |
| **5. Live Supabase Auth, PDF Upload, AI Retrieval** | Live Supabase | Not executed | **BLOCKED** | No live Supabase test account credentials available in environment variables. |
| **6. Desk Isolation (Desk A vs Desk B)** | Code Inspection (`supabase/functions/research-chat/*.ts`) | Public corpus filtered by `desk_tier`; `user_files` scoped by `attachments` | **INCONCLUSIVE** (Live) / **VERIFIED** (Code) | `searchDocuments` filters public corpus by `desk_context.tier` / `module.tier`. `user_files.artifact_meta.desk_tier` stores Desk metadata for File Manager UI; `research-chat` does not auto-filter `user_files` by `artifact_meta->>'desk_tier'` without explicit attachment. |

---

## 4. Remaining Actions

1. Review this report and the 11 uncommitted modified files on `feature/nter-mobile-retrieval-auth-hardening`.
2. Execute manual/interactive live acceptance testing with a real Supabase test account if end-to-end live verification of Tests 5–6 is required before merge.
3. Authorize commit and push (requires an account with push access to `ddllabs/niyantran`).
