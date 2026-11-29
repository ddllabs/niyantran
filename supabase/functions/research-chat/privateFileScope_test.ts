import { assertEquals } from 'jsr:@std/assert';
import { filterAuthorizedPrivateFiles, type UserFileScopeRow } from './privateFileScope.ts';

const USER_A = 'user-a-uuid';
const USER_B = 'user-b-uuid';
const FILE_A_DESK_A = '11111111-1111-4111-8111-111111111111';
const FILE_A_DESK_B = '22222222-2222-4222-8222-222222222222';
const FILE_B_DESK_A = '33333333-3333-4333-8333-333333333333';
const INVALID_FILE = '99999999-9999-4999-8999-999999999999';

const SAMPLE_ROWS: UserFileScopeRow[] = [
  { id: FILE_A_DESK_A, user_id: USER_A, artifact_meta: { desk_tier: 'law' } },
  { id: FILE_A_DESK_B, user_id: USER_A, artifact_meta: { desk_tier: 'national' } },
  { id: FILE_B_DESK_A, user_id: USER_B, artifact_meta: { desk_tier: 'law' } },
];

Deno.test('User A retrieves their own document in Desk A (explicit attachment)', () => {
  const result = filterAuthorizedPrivateFiles(SAMPLE_ROWS, {
    userId: USER_A,
    requestedIds: [FILE_A_DESK_A],
    deskTier: 'law',
  });
  assertEquals(result, [FILE_A_DESK_A]);
});

Deno.test('User A retrieves their own Desk A documents automatically when no explicit attachment is sent', () => {
  const result = filterAuthorizedPrivateFiles(SAMPLE_ROWS, {
    userId: USER_A,
    requestedIds: [],
    deskTier: 'law',
  });
  assertEquals(result, [FILE_A_DESK_A]);
});

Deno.test('User A cannot retrieve their Desk B document while working in Desk A', () => {
  const result = filterAuthorizedPrivateFiles(SAMPLE_ROWS, {
    userId: USER_A,
    requestedIds: [FILE_A_DESK_B],
    deskTier: 'law',
  });
  assertEquals(result, []);
});

Deno.test('User A cannot retrieve User B document even in the same Desk', () => {
  const result = filterAuthorizedPrivateFiles(SAMPLE_ROWS, {
    userId: USER_A,
    requestedIds: [FILE_B_DESK_A],
    deskTier: 'law',
  });
  assertEquals(result, []);
});

Deno.test('Invalid attachment IDs are rejected', () => {
  const result = filterAuthorizedPrivateFiles(SAMPLE_ROWS, {
    userId: USER_A,
    requestedIds: [INVALID_FILE],
    deskTier: 'law',
  });
  assertEquals(result, []);
});

Deno.test('Missing Desk context disables automatic retrieval and still enforces ownership on explicit attachments', () => {
  assertEquals(
    filterAuthorizedPrivateFiles(SAMPLE_ROWS, {
      userId: USER_A,
      requestedIds: [],
      deskTier: undefined,
    }),
    [],
  );
  assertEquals(
    filterAuthorizedPrivateFiles(SAMPLE_ROWS, {
      userId: USER_A,
      requestedIds: [FILE_A_DESK_A, FILE_B_DESK_A],
      deskTier: undefined,
    }),
    [FILE_A_DESK_A],
  );
});
