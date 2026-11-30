import { assertEquals } from 'jsr:@std/assert@1';
import { SWEEP_BATCH, SWEEP_MIN_AGE_HOURS, sweepAbandonedUploads, type UploadSweepDeps } from './uploadSweep.ts';

function fake(over: Partial<UploadSweepDeps> = {}) {
  const calls: string[] = [];
  const deps: UploadSweepDeps = {
    candidates: async (hours, limit) => {
      calls.push(`list ${hours} ${limit}`);
      return [{ id: 'f1', storage_path: 'u/f1/a.pdf' }, { id: 'f2', storage_path: 'u/f2/b.pdf' }];
    },
    removeObjects: async (paths) => { calls.push(`remove ${paths.join(',')}`); },
    forget: async (ids) => { calls.push(`forget ${ids.join(',')}`); return ids.length; },
    ...over,
  };
  return { deps, calls };
}

Deno.test('F436 sweep: removes the objects, then forgets their rows', async () => {
  const { deps, calls } = fake();
  assertEquals(await sweepAbandonedUploads(deps), { status: 'swept', candidates: 2, forgotten: 2 });
  assertEquals(calls, [`list ${SWEEP_MIN_AGE_HOURS} ${SWEEP_BATCH}`, 'remove u/f1/a.pdf,u/f2/b.pdf', 'forget f1,f2']);
});

Deno.test('F436 sweep: with the switch off (no candidates) nothing is removed', async () => {
  const { deps, calls } = fake({ candidates: async () => [] });
  assertEquals(await sweepAbandonedUploads(deps), { status: 'nothing' });
  assertEquals(calls, []);
});

Deno.test('F436 sweep: a failed removal forgets no row, so no object is left without its row', async () => {
  const { deps, calls } = fake({ removeObjects: async () => { throw new Error('storage 500'); } });
  assertEquals(await sweepAbandonedUploads(deps), { status: 'failed', stage: 'remove', message: 'storage 500' });
  assertEquals(calls.some((c) => c.startsWith('forget')), false);
});

Deno.test('F436 sweep: before the migration (function missing) it does nothing', async () => {
  const { deps, calls } = fake({ candidates: async () => null });
  assertEquals(await sweepAbandonedUploads(deps), { status: 'unavailable' });
  assertEquals(calls, []);
});

Deno.test('F436 sweep: a failed list or forget is reported, never thrown', async () => {
  const listFails = fake({ candidates: async () => { throw new Error('db down'); } });
  assertEquals(await sweepAbandonedUploads(listFails.deps), { status: 'failed', stage: 'list', message: 'db down' });
  const forgetFails = fake({ forget: async () => { throw new Error('rpc 500'); } });
  assertEquals(await sweepAbandonedUploads(forgetFails.deps), { status: 'failed', stage: 'forget', message: 'rpc 500' });
});
