// unopened-email-reminder: tells #apps-notifications when an email sent to a city (automatically or by a person), or the
// monthly report to the county, could NOT be received, or a city email could not be sent and no later try worked. Within
// about 10 minutes (70 for one that could not be sent), each email once, with what happened and what to do. Else silent.
//
// Trello 5EG5sSSG, Fred 2026-12-28: "if an email for the city was sent (like automatically or by a person) and that email
// didn't arrived, meaning like there was an error that couldn't be received by the county then we send a notification
// about it". Never opened or not opened, never a client email. The function, its timer and its run records keep their
// old name (it listed unopened emails until that day): the health email looks for the run record.
// Format: docs/reference/slack-notifications.md (header first, plain words, no em dash, [TEST] never tags).
//
// AUTH: verify_jwt=true (pinned in config.toml) PLUS an in-handler service_role gate. pg_cron `unopened-email-reminder`
// calls public.fn_request_unopened_email_reminder() every 10 minutes; that function calls this one only when the list is
// not empty, and once a day at 11:12 AM Eastern so the health check (reminder_not_run, 26 hours) finds a run.
// The list is public.fn_city_emails_not_received(p_as_of). Posts on the shared bot (SLACK_BOT_TOKEN, "UnclogMe Apps"),
// shown as "DERM Tracker".
// RUN RECORD: one public.sync_log row per run that is not a dry run: posted / nothing to report ('success'), or 'error'.
// 🛑 details.not_received of a posted run is what stops the list from giving the same email again: keep it.
// A [TEST] run logs as 'unopened_email_reminder_test', so it uses up nothing.
// Body: { dry_run?: boolean, test?: boolean, as_of?: ISO string }. dry_run returns the message without posting; test
// posts it with "[TEST]" and no tag; for those two only, sample: Email[] shows made-up emails instead of the real list. Check: node scripts/checks/unopened_email_reminder.mjs (against stubs).

import { slackHeader, slackIdentity, slackSections } from "../_shared/slack-notify.ts";
import { isSecretKeyCaller } from "../_shared/service-caller.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CHANNEL = Deno.env.get("UNOPENED_EMAIL_REMINDER_CHANNEL_ID") ?? "C0BJYHQKZM1"; // #apps-notifications
const ADMIN = "https://admin.unclogme.app";
const DERM = "https://derm.unclogme.app";
const MAX_LINES = 40;
const SOURCE = "unopened_email_reminder";
const TAG = "<@U0AL9JZ4V7C>"; // Diego (Fred, 2026-10-20: the card names Diego)

type Email = {
  target: "city" | "county"; source_table: string; send_id: number;
  client_code: string | null; client_name: string | null; city: string | null;
  visit_id: number | null; visit_date: string | null; app: "admin_review" | "derm_tracker"; kind: string;
  via: string | null; sent_by_name: string | null; sent_at: string; delivery_status: string;
  to_count: number; delivered_count: number; refused_count: number;
  problem: "bounced" | "failed" | "suppressed" | "not_sent" | null; reason: string | null;
};
type Outcome = { code: number; reply: Record<string, unknown>; log: Record<string, unknown> };

const json = (p: unknown, status = 200) =>
  new Response(JSON.stringify(p), { status, headers: { "Content-Type": "application/json" } });

function bearerRole(req: Request): string | null {
  if (isSecretKeyCaller(req)) return "service_role"; // a secret key (2026-10-23, legacy-keys plan)
  try {
    const tok = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    return JSON.parse(atob(tok.split(".")[1] ?? ""))?.role ?? null;
  } catch { return null; }
}

const sentDay = (iso: string) => new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric",
}).format(new Date(iso));
const visitDay = (d: string) =>
  new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
// Client names and sender names can carry &, < or >, which Slack reads as formatting.
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function who(e: Email): string {
  const name = `${(e.client_code ?? "").trim()} ${(e.client_name ?? "").trim()}`.trim() || (e.target === "county" ? "Monthly report to the county" : "client not recorded");
  if (!e.visit_id) return esc(name);
  const url = e.app === "admin_review" ? `${ADMIN}/review/${e.visit_id}` : `${DERM}/visits/${e.visit_id}`;
  return `<${url}|${esc(name)}>`;
}
function sent(e: Email): string {
  const verb = e.problem === "not_sent" ? "tried" : "sent";
  if (e.via === "automatic") return `${verb} automatically ${sentDay(e.sent_at)}`;
  return `${verb} ${sentDay(e.sent_at)}${e.sent_by_name ? ` by ${esc(e.sent_by_name)}` : ", sender not recorded"}`;
}
function what(e: Email): string {
  if (e.target === "county") return "";
  return e.visit_date ? `${e.kind}, visit ${visitDay(e.visit_date)}` : e.kind;
}
// Every error Resend documents (resend.com/docs/dashboard/emails/email-bounces, events bounced / failed / suppressed) and
// the usual mail server codes, in plain words: what happened, and what to do. Tested against type + subType + message,
// first match wins. "NoEmail" is left out on purpose: it means the refusal named no address, not that there is none.
const REASONS: [RegExp, string, (who: string) => string][] = [
  [/suppress/i, "an earlier email to this address failed, so our emails to it are stopped",
    (w) => `Check the address with the ${w}, then ask Fred to turn it back on.`],
  [/mailbox ?full|over ?quota|\b[45]\.2\.2\b/i, "the inbox is full", (w) => `Call the ${w} and tell them, then send it again.`],
  [/message ?too ?large|too (large|big)|size limit|\b5\.3\.4\b/i, "the email is too big for their inbox",
    (w) => w === "city" ? "Send it again without the photos." : "Ask Fred to make it smaller."],
  [/attachment/i, "their email system does not accept the file we attached", (w) => `Call the ${w} and ask how they want to get it.`],
  [/content ?rejected|spam|blocked|black ?list|block ?list|policy|\b5\.7\.\d+\b/i, "their email system blocked us",
    (w) => `Call the ${w} and ask them to allow emails from unclogme.com, then send it again.`],
  [/(does not|doesn't) exist|unknown (user|recipient)|user unknown|no such|invalid.{0,12}(recipient|address)|(domain|host).{0,12}not found|\b5\.1\.\d+\b/i,
    "the email address does not exist", (w) => w === "city"
      ? "Ask the city for the right address, correct it on the property in the Client App, then send it again."
      : "Ask the county for the right address and tell Fred."],
];

function why(e: Email): [string, string] {
  const text = e.reason ?? "";
  if (e.problem !== "not_sent") {
    const known = REASONS.find(([re]) => re.test(text));
    if (known) return [known[1], known[2](e.target)];
  }
  if (e.problem === "not_sent" || e.problem === "failed")
    return ["it never left, the problem is on our side", "Send it again. If it fails again, tell Fred."];
  if (/transient|undetermined/i.test(text))
    return ["their email system had a problem", `Send it again. If it fails again, call the ${e.target}.`];
  return ["their email system refused it and did not say why", `Check the address with the ${e.target}, then send it again.`];
}

const headline = (list: Email[]): string => {
  const places = [...new Set(list.map((e) => `the ${e.target}`))].sort().join(" or ");
  return `${plural(list.length, "email", "emails")} did not reach ${places}`;
};

const buildSummary = (list: Email[], test = false): string =>
  `📭 ${test ? "[TEST] " : ""}DERM Tracker: ${headline(list)}`;

function buildMessage(list: Email[], test = false): string {
  const out = [`⚠️ ${test ? "[TEST] " : `${TAG} `}*${headline(list)}*`];
  for (const e of list.slice(0, MAX_LINES)) {
    const [happened, todo] = why(e);
    const some = e.delivery_status === "partly_bounced" ? `${e.refused_count} of ${e.to_count} inboxes did not get it, ` : "";
    out.push("", `• ${[who(e), e.city ? esc(e.city) : "", what(e), sent(e)].filter(Boolean).join(" · ")}`,
      `*What happened:* ${some}${happened}.`, `*What to do:* ${todo}`);
  }
  if (list.length > MAX_LINES) out.push("", `…and ${list.length - MAX_LINES} more in the apps.`);
  return out.join("\n");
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
        error_details: ok ? null : { message: `The Slack alert for city emails that were not received did not post: ${details.reason} (${details.error})` },
        details,
      }),
    });
    if (r.ok) return null;
    const e = `HTTP ${r.status} ${(await r.text()).slice(0, 200)}`;
    console.error(`[unopened-email-reminder] sync_log insert failed: ${e}`);
    return e;
  } catch (e) {
    console.error(`[unopened-email-reminder] sync_log insert failed: ${e}`);
    return String(e);
  }
}

async function run(dryRun: boolean, test: boolean, asOf: Date, sample: Email[] | null): Promise<Outcome> {
  const fail = (code: number, reason: string, error: string, more: Record<string, unknown> = {}): Outcome =>
    ({ code, reply: { posted: false, error }, log: { posted: false, reason, error, ...more } });

  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/fn_city_emails_not_received`, {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json",
      "x-app-source": "unopened-email-reminder",
    },
    body: JSON.stringify({ p_as_of: asOf.toISOString() }),
  });
  if (!r.ok) return fail(500, "the list could not be read", `list: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  const res = (await r.json()) as { emails?: Email[] };
  if (!res || !Array.isArray(res.emails)) return fail(500, "the list could not be read", "list: unexpected shape");
  const list = sample ?? res.emails;
  // every listed email is recorded, not only the 40 the post shows
  // fn_city_emails_not_received reads not_received of a posted run, so each email is posted once
  const listed = { not_received: list.map((e) => `${e.source_table}:${e.send_id}`) };
  if (!list.length) {
    return { code: 200, reply: { posted: false, reason: "nothing to report" }, log: { posted: false, reason: "nothing to report", ...listed } };
  }

  const message = buildMessage(list, test);
  const text = `${buildSummary(list, test)}\n\n${message}`;
  if (dryRun) return { code: 200, reply: { posted: false, dry_run: true, channel: CHANNEL, text, message }, log: {} };

  const token = Deno.env.get("SLACK_BOT_TOKEN") ?? null;
  if (!token) return fail(500, "no Slack token", "SLACK_BOT_TOKEN is not set", listed);
  const as = await slackIdentity(token, "DERM Tracker", "derm-tracker");
  const blocks = [
    slackHeader("📭 Email not received"),
    ...slackSections(message),
    { type: "context", elements: [{ type: "mrkdwn", text: `🔗 <${ADMIN}|Open Admin Review> · <${DERM}|Open DERM Tracker>` }] },
  ];
  const post = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ channel: CHANNEL, text, blocks, unfurl_links: false, unfurl_media: false, ...as }),
  });
  const out = await post.json().catch(() => ({}));
  if (!out.ok) return fail(502, "Slack refused the post", `slack: ${out.error ?? post.status}`, listed);
  return {
    code: 200,
    reply: { posted: true, not_received: list.length, channel: CHANNEL, as_app: "username" in as, ts: out.ts },
    log: { posted: true, reason: "posted", slack_ts: out.ts ?? null, ...listed },
  };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (bearerRole(req) !== "service_role") return json({ error: "service_role only" }, 403);
  const body = (await req.json().catch(() => null)) ?? {};
  const dryRun = body.dry_run === true;
  const test = body.test === true;
  const asOf = typeof body.as_of === "string" && !Number.isNaN(Date.parse(body.as_of)) ? new Date(body.as_of) : new Date();
  const startedAt = new Date().toISOString();

  let o: Outcome;
  try {
    o = await run(dryRun, test, asOf, (dryRun || test) && Array.isArray(body.sample) ? body.sample : null);
  } catch (e) {
    // a network error, a reply that is not JSON or a malformed item: still a run, so it still gets its row
    o = { code: 500, reply: { posted: false, error: String(e) },
          log: { posted: false, reason: "the reminder stopped with an error", error: String(e) } };
  }
  if (dryRun) return json(o.reply, o.code);
  const log = () => logRun(test ? `${SOURCE}_test` : SOURCE, startedAt, o.code < 400, { ...o.log, test });
  const sync_log_error = (await log()) && (await log()); // tried twice: without this record a posted email comes again
  return json({ ...o.reply, sync_log_error }, o.code);
});
