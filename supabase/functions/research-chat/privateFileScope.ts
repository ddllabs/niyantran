export interface UserFileScopeRow {
  id: string;
  user_id?: string | null;
  artifact_meta?: { desk_tier?: unknown } | null;
}

/**
 * Filters persisted user_files rows to those owned by `userId` and matching
 * `deskTier` when a Desk context is active.
 *
 * - If `deskTier` is provided: only rows owned by `userId` whose
 *   `artifact_meta.desk_tier === deskTier` are authorized.
 * - If `deskTier` is absent: automatic retrieval is disabled (`requestedIds`
 *   empty -> `[]`), and explicit attachments are authorized only if owned by
 *   `userId`.
 */
export function filterAuthorizedPrivateFiles(
  rows: readonly UserFileScopeRow[],
  options: { userId: string; requestedIds: readonly string[]; deskTier?: string },
): string[] {
  const { userId, requestedIds, deskTier } = options;
  if (!userId) return [];
  if (!deskTier && requestedIds.length === 0) return [];

  const requestedSet = requestedIds.length > 0
    ? new Set(requestedIds.map((id) => id.toLowerCase()))
    : null;

  const authorized: string[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (!row?.id || row.user_id !== userId) continue;
    const normalizedId = row.id.toLowerCase();
    if (requestedSet && !requestedSet.has(normalizedId)) continue;
    if (deskTier) {
      const rowDesk = row.artifact_meta && typeof row.artifact_meta === 'object'
        ? row.artifact_meta.desk_tier
        : undefined;
      if (rowDesk !== deskTier) continue;
    }
    if (!seen.has(normalizedId)) {
      seen.add(normalizedId);
      authorized.push(row.id);
    }
  }
  return authorized;
}
