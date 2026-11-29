# File manager: indexing holds and charges, chatting with files, and the AI Research empty screen

> **Status: Living (2026-11-29).** A plan for the developer's review, written before any building. Items: F415 part 1
> (widened), F430 (the AI Research empty screen) and F431 (chatting with file-manager files). Open questions are at the
> end; nothing here is approved until they are answered.

## What was read (on `main` at `3cd409e6`, 2026-11-29; reading, not execution)

### How indexing is charged today

- **The hold.** `user_file_enqueue_indexing` reserves an estimate when a file is queued: 40 credits (₹0.40) per
  estimated page, at least one page. Reserved credits cannot be spent elsewhere, for example on chat, while the job is
  pending. The hold expires 30 minutes after queueing; nothing extends it.
- **The charge.** When the job ends, `user_file_settle_credits` charges the job's actual cost, converted from US dollars
  at `credit_settings` (no markup), and releases the hold. The unused part of the estimate goes back to the user.
- **How the worker works out the actual cost** (`supabase/functions/ingest-worker/user-file-step.ts`):
  - OCR: pages processed × US$4 per 1,000 pages, a price fixed in `ingest-worker/mistral.ts`. Mistral is called
    directly, not through OpenRouter.
  - Embeddings: prompt tokens × US$0.00000002, a price fixed in `_shared/embed.ts`. OpenRouter's response is read
    for its token count only; any cost it reports is not used.
- **Why the hold lapses.** A job can wait in the queue longer than 30 minutes (2 jobs run at once in all, 1 per user),
  or run longer than 30 minutes over several steps. Once the hold expires its credits are free to spend, yet the job
  is still charged in full, so the user can go into debt.
- **The worker's lease.** `user_file_claim` leases a job for 300 seconds; each `user_file_advance` renews it. The worker
  does not renew it during one long step, so a step over 5 minutes lets the lease lapse, and `user_file_claim` hands
  the job to a second worker as a new attempt.
- **`user_file_claim` checks neither the billing flag nor a hold.** Since F429 only the definer functions create jobs,
  and they always hold, so this is defence in depth; but switching the flag off does not stop queued jobs.

### The indexing route

| Step | What the code does | Compared with the developer's description |
|---|---|---|
| Parsing | PDFs go to OCR. DOCX, TXT, CSV and XLSX are parsed in the worker (`_shared/documentExtractor.ts`, `_shared/spreadsheetExtractor.ts`) with no OCR. Other types are refused as unsupported. | Matches for PDFs; office files skip OCR. |
| OCR | Mistral OCR, page by page, with checkpoints. | Matches. |
| Chunking | PDFs: the corpus chunker (`_shared/chunking.ts`), target 1,000 characters, overlap 200. Office files: their own extractor, target 1,000. | **1,000 characters, not 1,200.** The public corpus uses the same 1,000 / 200. |
| Embedding | `openai/text-embedding-3-small` through OpenRouter, 1,536 dimensions, stored with pgvector in `public.user_file_chunks`, a private table separate from the corpus. | Matches. |

### Files in a chat today

- A file's **Ask AI** action (`src/fileManager/DriveBrowser.jsx`, the preview modals) adds that one file to the current
  chat and switches focus to Attached only.
- The chat's paperclip can pick several files from the file manager (`handleAttachFromFM` in `src/ai/AiPanel.jsx`).
- File-manager rows cannot be dragged onto the chat, and there is no "new chat with these files".
- **The agent reads a private file only through its indexed chunks** (`match_user_files` via `_shared/retrieval.ts`).
  Attached but not indexed, the model sees the file's title and nothing else. Indexing is off on NTER (0 chunks), so
  today no attached private file can be read.

### The AI Research empty screen

The change came from the contributor's commit `d90f045b` ("finalize phase 2 platform integration", 2026-11-20), which
reached `main` with the file-manager branch in PR #250 (`7842dd37`, 2026-11-28). Its styles
(`src/ai/mobileChatJourney.css`) are not limited to phones, so desktop shows them too. Before it, a new chat showed the
drop zone, "Chat is empty. Attach a row or file, then press Send." and the suggestion pills.

What it added, and what each element does:

- **PERSONALISED pill:** fixed text, shown to everyone.
- **π mark:** a new glyph. The empty chat had no mark before.
- **"Ask the live record." and "…searches Law → Order archives first.":** the same text for every user, whatever
  their role or desk.
- **FIND AUTHORITY / TRACK MATTER cards:** two fixed lawyer prompts.
- **FOCUS THIS CHAT · LAW · ORDER ARCHIVES:** both pills only set focus to the desk and show a notice; neither scopes
  to Law or to Order archives. The bar sits between the suggestions and the chat box.
- **"CONCEPT · SAMPLE WORKSPACE":** a caption from the design storyboard, shown in production under the chat box and
  in the phone model picker.
- **Placeholder:** "Ask across your focused feed and archives…" instead of the earlier text.
- **Work mode:** now opens a new document-drafting editor (`src/ai/DocumentDraftingSurface.jsx`) instead of the
  evidence viewer.
- **Header:** a "← Desk" back button whenever the panel can close.
- **Phone model picker:** a bottom sheet, limited to screens under 768 px.

## Proposed work, in order

1. **F430: restore the AI Research empty screen.**
   - Return the empty chat, focus bar, footer, placeholder and Work mode to their state before `d90f045b`, on
     desktop at least.
   - Remove the sample caption and the decorative focus pills everywhere, because they claim behaviour that does not
     exist.
   - Keep the phone model sheet, unless the developer decides otherwise.
   - Acceptance: screenshots of the panel before PR #250, now and after the fix at 1440, 1024 and 390 px, plus a
     test that the empty chat shows none of the removed elements.
   - Small, frontend only, independent of the rest.

2. **F415 part 1: a hold that lasts as long as its job, and charges from reported cost.**
   - **Hold.** The hold lives while its job is queued or running, and ends only when the job is settled, cancelled
     or abandoned.
     - Each lease renewal sets the hold's expiry to the lease expiry plus a short margin. The margin is a grace
       period after the worker's last check-in, so a dead worker does not lock credits forever. It is not a time
       limit on the hold.
     - A queued job's hold does not lapse while it waits.
   - **Claim checks.** `user_file_claim` hands out a job only while the billing flag is on and the job holds a live
     reservation; otherwise it leaves the job alone. Switching the flag off stops new jobs at once. A started job
     finishes and is billed, as decided under F413.
   - **Heartbeat.** The worker renews its lease during long steps, about once a minute.
   - **Charge from reported cost.** The embedding charge uses the cost OpenRouter reports for each call. The fixed
     price stays as a fallback for a response without one, and is logged when used. OCR stays priced per page:
     Mistral reports pages processed, not cost.
   - Acceptance:
     - a SQL fixture fails on today's functions and passes on the fix: a lapsed hold, claim with the flag off, a
       queued job past 30 minutes;
     - Deno tests for the heartbeat and the reported-cost path;
     - `ingest-worker` redeployed. That deploy is the developer's Mac agent's, because it cannot be done from the
       cloud session.

3. **F431: chat with file-manager files.**
   - Drag one or more file rows from the file manager onto the chat. The files attach and focus becomes Attached
     only, as Ask AI does today.
   - "New chat with these files" from a multi-file selection.
   - How the agent reads an attached file depends on question 4 below.
   - Acceptance: frontend tests for drag, multi-select and new chat; then the staged indexing test asks about two
     attached files and checks the answer cites both.

4. **The staged indexing test** (F419's decision; the flag stays off until it passes).
   - With the test account, index a long PDF and an office file.
   - Check the stored chunks, the charge against OpenRouter's reported cost, and an attached-file question with
     citations.
   - Then the flag is turned on, which is its own decision.

Unchanged, at the developer's direction (2026-11-29): file storage counts against each user's own quota (there is no
team or organization workspace yet), and the quota is measured as it is. F414's remaining item, the storage policy that
lets a signed-in user upload into their own folder without a matching database row, stays open.

## Developer decisions, 2026-11-29

These answer the questions below, all as recommended.

1. **Hold.** It lasts the life of the job: queued, running, until settled or cancelled.
   - It expires only 10 minutes after the worker's last check-in.
   - `user_file_claim` starts a job only while the billing flag is on and its hold is live.
   - A lapsed hold is re-reserved if the user's balance covers it; otherwise the job fails with nothing charged.
   - The worker checks in about once a minute during long steps.
2. **Charging.**
   - Embeddings: the cost OpenRouter reports, with the fixed price as a logged fallback.
   - OCR: Mistral's per-page price.
   - Indexing is charged at cost. A margin is decided after the staged test.
3. **Chunking.** 1,000 characters with 200 overlap, the same as the corpus.
4. **Reading attached files.** An unindexed attached file's chip says it is not readable yet and offers Index for AI
   with its estimated credits. Until indexed, the chat says plainly that it cannot read it. Direct reading of small
   files is deferred.
5. **The empty screen.**
   - Restored on phones and desktop: the drop zone, the empty-chat line and the suggestion pills.
   - The current site logo (`/brand/logo-128.webp`) sits above the empty-chat line, because the developer recalls it
     there. The code's history shows no logo in the empty chat before PR #250.
   - Removed: the sample caption, the focus pills, the PERSONALISED pill, the fixed role line and the lawyer cards.
   - Work mode opens the evidence viewer again. The drafting editor is unhooked, kept in the code, and tracked
     separately.
   - The phone model picker stays. "← Desk" shows on phones only.
6. **Chatting with files.** Dragging file rows onto the chat, and "New chat with selected files", both through the
   existing attach path.
7. **Order.** The screen restore, then F415 part 1, then F431, then the staged indexing test, then the decision to
   turn indexing on.

## Open questions for the developer

1. **Hold:** should the hold last for the whole life of the job, with only a short grace period after a dead worker,
   rather than the fixed 30 minutes?
2. **Charging:** should embeddings use OpenRouter's reported cost and OCR stay at Mistral's per-page price? Is
   indexing charged at cost, as today, or with a margin?
3. **Chunking:** keep 1,000 characters with 200 overlap, the same as the public corpus, or move private files to
   1,200? Changing it for private files alone makes them chunk differently from the corpus.
4. **Reading attached files:** indexed chunks are the only way the agent reads a private file. Which of these?
   - offer indexing, with its cost shown, when a file is attached;
   - add a direct read: put a small file's extracted text into the prompt, with no indexing and no embedding;
   - require "Index for AI" before attaching.
5. **The empty screen:**
   - On phones too, or desktop only?
   - Should Work mode go back to the evidence viewer, with the drafting editor removed or kept for later?
   - Which logo do you remember on the empty chat? Before PR #250 the empty chat had no mark; was it somewhere else,
     such as the panel header?
