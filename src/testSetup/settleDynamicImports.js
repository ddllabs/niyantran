// Runs in every test file (vitest.config.js setupFiles). All test files share one process (singleFork), and the
// module cache is shared between them. Source code starts some imports without awaiting them (TerminalShell's
// warmLiveTv, App.jsx's early loadTerminal). One still running when its file ends finishes under the next file,
// after the first file's mocks are gone: it evaluates real modules against real React and leaves them in the
// cache, and the next file's mocked-React harness then meets real React ("Invalid hook call"). Each file waits
// for its own imports before it ends.
import { afterAll, vi } from 'vitest';

afterAll(async () => {
  await vi.dynamicImportSettled();
});
