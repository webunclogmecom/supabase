// warranty-end-reminder: every day at 11 AM Eastern, tells #apps-notifications which Warranty of Drainage jobs end within
// 30 days, so the office extends them before Jobber stops asking for their invoices (Trello #290; Yan, 2026-12-17: "we need a
// alert on slack when they expire"; Fred, 2026-12-21: "Apps notification and 30 days in advance", "Every day for 30 days",
// "Diego, FYI Serena", "S1, K2 and all defaults"; plan Supabase/docs/specs/2026-12-21-290-warranty-end-alert-plan.md).
//
// 🛑 It reads THE rule, public.fn_warranty_billing_items_for (#274, migration 2026-12-21_1900), never a query of its own: every
// item there carries end_on, days_left and reminder_off. Listed: an item of a job with 0 to 30 days left that is not taken out
// (client.warranty_reminder_off). A job leaves the post by itself when its end date moves later, or when it is taken out with the
// switch in the job dialog or the "Not renewing" button of this post.
//
// AUTH: verify_jwt=true (config.toml) PLUS an in-handler service_role gate. Invoked by public.fn_request_warranty_end_reminder()
// from pg_cron `warranty-end-reminder` (15:08 and 16:08 UTC; the wrapper lets through only the run that is 11 AM in New York).
// Every run writes ONE public.sync_log row (source warranty_end_reminder, warranty_end_reminder_test for a test); a dry run and a
// caller that is not service_role write none. Posts on the ONE shared notification bot (SLACK_BOT_TOKEN) as "Client App".
// Body: { dry_run?: boolean, test?: boolean }. test reads only the test client 112-YA and posts "[TEST]" with no tag; dry_run
// returns the message and posts nothing.
import { slackIdentity } from "../_shared/slack-notify.ts";
import { isSecretKeyCaller } from "../_shared/service-caller.ts";
import { listed, warrantyEndMessage, type WarrantyItem } from "./message.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CHANNEL = Deno.env.get("WARRANTY_END_CHANNEL_ID") ?? "C0BJYHQKZM1"; // #apps-notifications
const SOURCE = "warranty_end_reminder";

type Outcome = { code: number; reply: Record<string, unknown>; log: Record<string, unknown> };

const json = (p: unknown, status = 200) =>
  new Response(JSON.stringify(p), { status, headers: { "Content-Type": "application/json" } });

function bearerRole(req: Request): string | null {
  if (isSecretKeyCaller(req)) return "service_role";
  try {
    const tok = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    return JSON.parse(atob(tok.split(".")[1] ?? ""))?.role ?? null;
  } catch { return null; }
}

async function logRun(source: string, startedAt: string, ok: boolean, details: Record<string, unknown>): Promise<string | null> {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/sync_log`, {
      method: "POST",
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({
        sync_source: source, started_at: startedAt, finished_at: new Date().toISOString(),
        duration_seconds: (Date.now() - Date.parse(startedAt)) / 1000,
        status: ok ? "success" : "error", rows_errored: ok ? 0 : 1,
        error_details: ok ? null : { message: `The warranty Slack reminder did not post: ${details.reason} (${details.error})` },
        details,
      }),
    });
    if (r.ok) return null;
    const e = `HTTP ${r.status} ${(await r.text()).slice(0, 200)}`;
    console.error(`[warranty-end-reminder] sync_log insert failed: ${e}`);
    return e;
  } catch (e) {
    console.error(`[warranty-end-reminder] sync_log insert failed: ${e}`);
    return String(e);
  }
}

async function run(dryRun: boolean, test: boolean, token: string | null): Promise<Outcome> {
  const fail = (code: number, reason: string, error: string, more: Record<string, unknown> = {}): Outcome =>
    ({ code, reply: { posted: false, error }, log: { posted: false, reason, error, ...more } });
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/fn_warranty_billing_items_for`, {
    method: "POST",
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json", "x-app-source": "warranty-end-reminder" },
    body: JSON.stringify({ p_test: test }),
  });
  if (!r.ok) return fail(500, "the list could not be read", `rule: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  const res = await r.json() as { scanned?: number; items?: WarrantyItem[] };
  if (!res || !Array.isArray(res.items)) return fail(500, "the list could not be read", "rule: no items list");
  const jobs = listed(res.items);
  const facts = { scanned: res.scanned ?? null, jobs: jobs.map((j) => `${j.client_code} #${j.job_number} ${j.days_left}d`) };
  if (!jobs.length) return { code: 200, reply: { posted: false, reason: "nothing to post", ...facts }, log: { posted: false, reason: "nothing to post", ...facts } };

  const msg = warrantyEndMessage(jobs, { test });
  if (dryRun) return { code: 200, reply: { posted: false, dry_run: true, channel: CHANNEL, ...msg, ...facts }, log: {} };
  if (!token) return fail(500, "no Slack token", "SLACK_BOT_TOKEN is not set", facts);
  const as = await slackIdentity(token, "Client App", "client-app");
  const post = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ channel: CHANNEL, ...msg, unfurl_links: false, unfurl_media: false, ...as }),
  });
  const out = await post.json().catch(() => ({}));
  if (!out.ok) return fail(502, "Slack refused the post", `slack: ${out.error ?? post.status}`, facts);
  return { code: 200, reply: { posted: true, count: jobs.length, channel: CHANNEL, ts: out.ts },
           log: { posted: true, reason: "posted", slack_ts: out.ts ?? null, slack_channel: CHANNEL, ...facts } };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (bearerRole(req) !== "service_role") return json({ error: "service_role only" }, 403);
  const body = (await req.json().catch(() => null)) ?? {};
  const dryRun = body.dry_run === true;
  const test = body.test === true;
  const token = Deno.env.get("SLACK_BOT_TOKEN") ?? null;
  const startedAt = new Date().toISOString();
  let o: Outcome;
  try {
    o = await run(dryRun, test, token);
  } catch (e) {
    o = { code: 500, reply: { posted: false, error: String(e) }, log: { posted: false, reason: "the reminder stopped with an error", error: String(e) } };
  }
  if (dryRun) return json(o.reply, o.code);
  const sync_log_error = await logRun(test ? `${SOURCE}_test` : SOURCE, startedAt, o.code < 400, { ...o.log, test });
  return json({ ...o.reply, sync_log_error }, o.code);
});
