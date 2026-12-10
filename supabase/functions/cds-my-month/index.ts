// cds-my-month (2026-12-10): the server behind a consumer's private My Month page
// (hub.caringcds.com/my-month/?k=<token>). Logic: _shared/office/my-month.js.
//  GET  ?k=<token>            -> the page's view: care plan tasks, chosen days, hours used this month
//  POST { k, days }           -> saves the days the consumer chose for each task
// No login: the 32-character private link is the key, made by the office in the hub (myMonthLinks).
// Never returns the DCN, address, phone or last name. Deploy with --no-verify-jwt.
import postgres from 'npm:postgres@3.4.4';
import { createMyMonth, TOKEN } from '../_shared/office/my-month.js';

const env = (k: string) => Deno.env.get(k) ?? '';
const sql = postgres(env('SUPABASE_DB_URL'), { prepare: false, max: 2, idle_timeout: 20, max_lifetime: 60 * 10 });
const db = { query: async (text: string, params: unknown[] = []) => ({ rows: await sql.unsafe(text.replace(/\$(\d+)::jsonb/g, '($$$1::text)::jsonb'), params as never[]) }) };
const mm = createMyMonth({ db });
const ORIGINS = ['https://hub.caringcds.com', 'http://localhost:8765'];

Deno.serve(async (req) => {
  const origin = req.headers.get('origin') || '';
  const cors: Record<string, string> = { 'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0],
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', Vary: 'Origin',
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  try {
    if (req.method === 'GET') {
      const k = new URL(req.url).searchParams.get('k') || '';
      if (!TOKEN.test(k)) return json({ error: 'This link is not complete. Open it again from your text.' }, 400);
      const r = await mm.get(k);
      return r.error ? json({ error: r.error }, r.status || 400) : json(r);
    }
    if (req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      if (!TOKEN.test(String(body?.k || ''))) return json({ error: 'This link is not complete.' }, 400);
      if (JSON.stringify(body).length > 20000) return json({ error: 'Too much to save.' }, 413);
      const r = await mm.save(body.k, body.days);
      return r.error ? json({ error: r.error }, r.status || 400) : json(r);
    }
    return json({ error: 'GET or POST only' }, 405);
  } catch (e) { console.error(e); return json({ error: 'Something went wrong. Try again in a minute.' }, 500); }
});
