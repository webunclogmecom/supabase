// portal-ask: the Ask window of the Ops Portal (Fred, 2026-12-22: "i want a chat box, in the ops portal, that can help with simple
// questioning", then "P2, W2, and all recommended"). Plan: vault Building Apps/Ops Portal/docs/specs/2026-12-22-ask-window-build-plan.md
//
// POST {q, conversation, client_id, about} as a signed-in person. Answers one JSON line at a time:
//   {step: "Reading the visits"} ... then {answer, clients, sources, id}, or {error: "a plain sentence"}.
// A refusal before it starts (no access, 100 questions today, the month's limit) is a normal JSON reply with {message}.
//
// 🛑 Every lookup runs with the PERSON's own sign-in (ops.ask_*, which checks them), never the server key. The server key does one
//    thing: ops.ask_finish writes the answer and its cost, which the person must not be able to write.
// 🛑 Its links open the Ops Portal and nothing else (Fred, 2026-12-22, voice note): the AI names a place of PLACES, linksOf() writes the address.
// 🛑 It reads only. The key is its own, PORTAL_ASK_ANTHROPIC_KEY (work account, $30 a month), never the apps' ANTHROPIC_API_KEY.

import { answer, AskError, codesIn, factsFor, framed, guideWanted, withGuide, type Answer, type Client, type Facts, type Tally } from "./ask-core.ts";

const URL_ = Deno.env.get("SUPABASE_URL") ?? "", ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "", SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const KEY = Deno.env.get("PORTAL_ASK_ANTHROPIC_KEY") ?? "";
const OOPS = "I couldn't get an answer just now. Try again in a minute.";

const cors = (req: Request) => ({
  "Access-Control-Allow-Origin": req.headers.get("origin") ?? "*",
  "Access-Control-Allow-Headers": req.headers.get("access-control-request-headers") ?? "authorization, x-client-info, apikey, content-type, x-app-source",
  "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Max-Age": "86400", Vary: "Origin, Access-Control-Request-Headers",
});
const json = (req: Request, body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json" } });

class Refused extends Error { constructor(public status: number, message: string) { super(message); } }
async function rpc<T>(name: string, args: Record<string, unknown>, token: string, apikey: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(`${URL_}/rest/v1/rpc/${name}`, { method: "POST", signal, body: JSON.stringify(args),
    headers: { apikey, Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Content-Profile": "ops", "X-App-Source": "ops-portal" } });
  if (r.ok) return (r.status === 204 ? null : await r.json()) as T;
  const e = await r.json().catch(() => ({})) as { code?: string; message?: string };
  throw new Refused(e.code === "42501" ? 403 : e.code === "54000" ? 429 : e.code === "22023" ? 400 : 502, e.message ?? `HTTP ${r.status}`);
}
const without = (args: Record<string, unknown>) => Object.fromEntries(Object.entries(args).filter(([, v]) => v !== null && v !== "").map(([k, v]) => [`p_${k}`, v]));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors(req) });
  if (req.method !== "POST") return json(req, { message: "Only questions are taken here." }, 405);
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const body = await req.json().catch(() => null) as { q?: unknown; conversation?: unknown; client_id?: unknown; about?: unknown } | null;
  if (!body || typeof body.q !== "string" || !/^[0-9a-f-]{36}$/i.test(String(body.conversation))) return json(req, { message: "Type a question first." }, 400);
  if (!KEY) { console.error("portal-ask: PORTAL_ASK_ANTHROPIC_KEY is not set"); return json(req, { message: OOPS }, 503); }

  let start: { id: number; page: Client | null; earlier: { question: string; answer: Answer; clients: Client[] | null }[] };
  try {
    start = await rpc("ask_start", { p_question: body.q, p_conversation: body.conversation, p_client_id: Number.isInteger(body.client_id) ? body.client_id : null, p_about: body.about !== false }, token, ANON);
  } catch (e) {
    const known = e instanceof Refused && e.status !== 502;
    if (!known) console.error(`portal-ask start: ${(e as Error).message}`);
    return json(req, { message: known ? e.message : OOPS }, known ? e.status : 503);
  }

  // Pressing Stop closes the window's side only: this platform never tells us the person left (tried with cancel() and req.signal,
  // 2026-12-22), so a stopped question finishes unseen and counts its cent or two.
  const t0 = Date.now(), signal = AbortSignal.timeout(60_000), tally: Tally = { cost: 0, lookups: 0, sources: [] };
  const finish = (state: string, a: Answer | null, clients: Client[], error: string | null) =>
    rpc("ask_finish", { p_id: start.id, p_state: state, p_answer: a, p_sources: tally.sources, p_clients: clients, p_lookups: tally.lookups, p_seconds: (Date.now() - t0) / 1000, p_cost: tally.cost, p_error: error }, SERVICE, SERVICE)
      .catch((e) => console.error(`portal-ask finish ${start.id}: ${(e as Error).message}`));

  const work = async (say: (line: unknown) => void) => {
    try {
      const a = await answer({ key: KEY, question: framed(body.q as string, new Date(), start.page, body.about !== false, start.earlier), earlier: start.earlier, tally, signal,
        look: (name, args) => rpc(`ask_${name}`, without(args), token, ANON, signal), step: (step) => say({ step }) });
      const codes = codesIn(a), clients = codes.length ? await rpc<Client[]>("ask_codes", { p_codes: codes }, token, ANON).catch(() => []) : [];
      const need = factsFor([...guideWanted(a), ...(a.links ?? [])]), facts = need ? await rpc<Facts>("ask_link_facts", need, token, ANON).catch(() => null) : null;
      const out = withGuide(a, facts); // our addresses, and for a named guide our own steps
      await finish("answered", out, clients, null);
      say({ answer: out, clients, sources: tally.sources, id: start.id });
    } catch (e) {
      console.error(`portal-ask ${start.id}: ${(e as Error).message}`);
      await finish("failed", null, [], (e as Error).message);
      say({ error: e instanceof AskError ? e.plain : OOPS });
    }
  };
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    start(c) {
      let open = true;
      const say = (line: unknown) => { if (open) try { c.enqueue(enc.encode(JSON.stringify(line) + "\n")); } catch { open = false; } };
      const done = work(say).finally(() => { if (open) try { c.close(); } catch { /* the person left */ } });
      // deno-lint-ignore no-explicit-any
      (globalThis as any).EdgeRuntime?.waitUntil?.(done);
    },
  });
  return new Response(stream, { headers: { ...cors(req), "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
});
