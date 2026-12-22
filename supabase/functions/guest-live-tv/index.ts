import { serviceClient } from '../_shared/supabase.ts';
import { postgrestStore } from '../factcheck/store.ts';
import { handleGuestLiveTv } from './handler.ts';

const runtime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;

const handle = (req: Request) =>
  handleGuestLiveTv(req, {
    edgeKey: Deno.env.get('F556_GUEST_EDGE_KEY') ?? '',
    apiKey: Deno.env.get('F556_OPENROUTER_API_KEY') ?? '',
    store: postgrestStore(serviceClient, 'guest_live_tv'),
    fetch,
    waitUntil: runtime ? (promise) => runtime.waitUntil(promise) : undefined,
    access: async (browser, operation, session) => {
      const { data, error } = await serviceClient().rpc('guest_live_tv_work', {
        p_browser_id: browser,
        p_operation: operation,
        p_session_id: session ?? null,
      });
      if (error || typeof data?.status !== 'string') throw new Error('Guest trial unavailable');
      return data;
    },
    saveLine: async (line) => {
      const { error } = await serviceClient().from('guest_live_tv_lines').insert(line);
      if (error && error.code !== '23505') throw new Error('Guest transcript unavailable');
    },
    logModelCall: async (row) => {
      const { error } = await serviceClient().from('model_call_logs')
        .insert({ ...row, caller: 'guest_live_tv', user_id: null });
      if (error) throw new Error('Guest model log unavailable');
    },
  });

if (import.meta.main) Deno.serve(handle);
