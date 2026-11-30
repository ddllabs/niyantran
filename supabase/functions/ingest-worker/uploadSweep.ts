/**
 * F436: the sweep of abandoned uploads, run by the worker when it has no job to do.
 *
 * An upload that never completes leaves a pending_upload row in user_files and, sometimes, its object in the
 * user-files bucket. user_file_sweep_candidates (service_role only) lists rows over 24 hours old, and nothing at all
 * while the app_flags switch file_upload_sweep is off, so with the switch off the sweep is one empty read. Objects are
 * removed through the Storage API first; the rows are forgotten (user_file_sweep_forget) only when that removal
 * succeeded, so a failure leaves the rows for the next sweep and never an object without its row. A row whose upload
 * never stored an object is forgotten too: removing a missing object is not an error.
 */

export interface SweepCandidate {
  id: string;
  storage_path: string;
}

export interface UploadSweepDeps {
  /** Stale pending uploads, oldest first; empty while the switch is off. null when the function does not exist yet. */
  candidates(olderThanHours: number, limit: number): Promise<SweepCandidate[] | null>;
  /** Removes the objects; throws when the Storage API refuses. */
  removeObjects(paths: string[]): Promise<void>;
  /** Deletes the rows that are still stale pending uploads; returns how many. */
  forget(fileIds: string[]): Promise<number>;
}

export const SWEEP_MIN_AGE_HOURS = 24;
export const SWEEP_BATCH = 100;

export type SweepResult =
  | { status: 'unavailable' }
  | { status: 'nothing' }
  | { status: 'swept'; candidates: number; forgotten: number }
  | { status: 'failed'; stage: 'list' | 'remove' | 'forget'; message: string };

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** One batch of the sweep. Never rejects. */
export async function sweepAbandonedUploads(deps: UploadSweepDeps): Promise<SweepResult> {
  let rows: SweepCandidate[] | null;
  try {
    rows = await deps.candidates(SWEEP_MIN_AGE_HOURS, SWEEP_BATCH);
  } catch (e) {
    return { status: 'failed', stage: 'list', message: messageOf(e) };
  }
  if (rows === null) return { status: 'unavailable' };
  const valid = rows.filter((r) => typeof r?.id === 'string' && typeof r?.storage_path === 'string' && r.storage_path);
  if (!valid.length) return { status: 'nothing' };
  try {
    await deps.removeObjects(valid.map((r) => r.storage_path));
  } catch (e) {
    return { status: 'failed', stage: 'remove', message: messageOf(e) };
  }
  try {
    const forgotten = await deps.forget(valid.map((r) => r.id));
    return { status: 'swept', candidates: valid.length, forgotten };
  } catch (e) {
    return { status: 'failed', stage: 'forget', message: messageOf(e) };
  }
}
