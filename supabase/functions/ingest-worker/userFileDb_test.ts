import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { supabaseUserFileDb } from './index.ts';

// F434: the worker's checkpoint calls user_file_checkpoint, and falls back to the old pause (advance, still running)
// only when the database does not have the function yet (PostgREST PGRST202). Any other error is reported.
function fakeClient(replies: Record<string, { error: { code?: string; message: string } | null }>) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const client = {
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return Promise.resolve({ data: null, error: replies[name]?.error ?? null });
    },
  };
  // deno-lint-ignore no-explicit-any
  return { client: client as any, calls };
}

Deno.test('checkpoint calls user_file_checkpoint with the step and page count', async () => {
  const { client, calls } = fakeClient({});
  await supabaseUserFileDb(client).checkpoint!('7', 'w1', { step: 'ocr', status: 'running', page_count: 20 });
  assertEquals(calls, [{ name: 'user_file_checkpoint', args: { p_job_id: '7', p_worker_id: 'w1', p_step: 'ocr', p_page_count: 20 } }]);
});

Deno.test('checkpoint falls back to advance (running) when the function is missing', async () => {
  const { client, calls } = fakeClient({ user_file_checkpoint: { error: { code: 'PGRST202', message: 'Could not find the function' } } });
  await supabaseUserFileDb(client).checkpoint!('7', 'w1', { step: 'ocr', status: 'running', page_count: 20 });
  assertEquals(calls.map((c) => c.name), ['user_file_checkpoint', 'user_file_advance']);
  assertEquals(calls[1].args.p_status, 'running');
  assertEquals(calls[1].args.p_page_count, 20);
});

Deno.test('checkpoint reports any other error', async () => {
  const { client } = fakeClient({ user_file_checkpoint: { error: { code: '55P03', message: 'fenced_out' } } });
  await assertRejects(() => supabaseUserFileDb(client).checkpoint!('7', 'w1', { step: 'ocr', status: 'running' }), Error, 'fenced_out');
});
