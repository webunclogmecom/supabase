// admin-review-reminder: once a day at 11 AM Eastern, tells #apps-notifications which completed visits still need a
// city email and how many have photos not sorted in Admin Review.
//
// Serena (Slack, 2026-10-07): Diego forgot "send city email" for Hallandale and Surfside; remind when photos are not
// sorted, or sorted but the city email was not sent. Fred: "send the notifications like we usually do at slack, and
// then later on i can make Viktor to read those notifications and act depending on them"; from a mockup he picked
// ONE post a day at 11 AM ET, the city list covering every visit since the city email went live (2026-09-15).
//
// AUTH: verify_jwt=true (pinned in config.toml) PLUS an in-handler service_role gate. Invoked by
// public.fn_request_admin_review_reminder() from pg_cron `admin-review-reminder` (15:00 and 16:00 UTC; the wrapper
// lets through only the run that is 11 AM in New York).
// Reads public.fn_admin_review_pending(). Posts on the ONE shared notification bot (SLACK_BOT_TOKEN, "UnclogMe Apps"),
// shown as "Admin Review" with its icon, in the format of docs/reference/slack-notifications.md.
// RUN RECORD (audit 2026-10-12, migration 2026-10-12_1310): the wrapper keeps the 11 AM New York gate and calls this
// function once a day whether or not anything is waiting; this function decides, and posts nothing when nothing is
// waiting. Every run writes ONE public.sync_log row: posted (status 'success', reason 'posted'), nothing to post
// ('success', 'nothing is waiting') or error ('error': the list could not be read, no Slack token, Slack refused the
// post, or the function threw). The run is wrapped, so a thrown error still writes its row, and a failed sync_log insert
// never fails the post (it is logged and returned as `sync_log_error`). Real runs use sync_source
// 'admin_review_reminder'; [TEST] runs use 'admin_review_reminder_test'. When the vault key is missing the wrapper
// writes the 'error' row itself (the function is never called). A dry run, a caller that is not service_role and a
// method other than POST write no row.
// Body: { dry_run?: boolean, test?: boolean }  dry_run returns the message without posting; test posts it with
// "[TEST]". Check: node scripts/checks/admin_review_reminder.mjs (runs this file against stubs).

import { slackHeader, slackIdentity, slackSections } from "../_shared/slack-notify.ts";
import { isSecretKeyCaller } from "../_shared/service-caller.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CHANNEL = Deno.env.get("ADMIN_REVIEW_REMINDER_CHANNEL_ID") ?? "C0BJYHQKZM1"; // #apps-notifications
// The OLD host, where Diego, Serena and Yannick work (2026-12-14, Trello #283: every review saved in the 21 days before came from
// it; Fred: "Old address", until the move to the Ops Portal ends). The portal path would be https://ops.unclogme.app/review/visit/<id>.
const ADMIN = "https://admin.unclogme.app";
const MAX_LINES = 40;
const SOURCE = "admin_review_reminder";
const LATE_DAYS = 3; // a visit that could be sent this many days ago or more gets the warning sign (Fred, #283)

type CityVisit = {
  visit_id: number; client_code: string | null; client_name: string | null; city: string | null; area?: string | null;
  visit_date: string; driver: string | null; photos_total: number; photos_sorted: number;
  could_go_at?: string | null; // when its manifest was in and its photos sorted (fn_admin_review_pending, 2026-12-14_1945)
};
type Pending = { city: CityVisit[]; photos: { count: number; last_7_days: number; oldest: string | null } };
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

const day = (d: string) =>
  new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
// Client and driver names can carry &, < or >, which Slack reads as formatting.
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// Fred, 2026-10-12 (voice note): tag Diego and Serena; "shorten it": list ONLY the visits whose photos are sorted and
// whose city email is not sent, Hallandale Beach and Surfside together "and just call it Broward"; drop the summary
// line (the photos line at the bottom already says it). Visits with photos not sorted (or none) stay out of the list:
// the photos line counts them. No @-mention on a [TEST] post (it would ping them).
// Fred, 2026-10-22 (Trello mR4Oy8X7): the header drops "photos sorted" (every listed visit is sorted anyway):
// "Broward: city email not sent yet (N):". The phone line (buildSummary) keeps its wording (Fred, 2026-10-23).
// 2026-10-29 (Diego asked why Surfside sat under "Broward", then to keep Surfside with its own label; Fred's shape):
// one count line "N city emails not sent yet:", then one heading per AREA from the database
// (public.fn_admin_review_pending: "Broward" for every Broward client, else the city, e.g. Surfside), in the
// database's order (Broward first). The visits under a heading keep the date order.
// 2026-12-14 (Trello #283, Yan in the huddle of Dec 10: "you say Diego do that and FYI Serena"; Fred picked S1 with S3's
// warning sign, "without tagging Yan"): @Diego alone leads, with what to do; "FYI @Serena" closes the list; each line says
// how long ago the visit was; a visit that could be sent LATE_DAYS ago or more starts with the warning sign and says when.
const DIEGO = "<@U0AL9JZ4V7C>", SERENA = "<@U0BKM57UPSS>";
const sorted = (v: CityVisit) => v.photos_total > 0 && v.photos_sorted >= v.photos_total;
const areaOf = (v: CityVisit) => (v.area ?? v.city ?? "").trim() || "No city";
// Eastern calendar days: the post's day against a visit date (YYYY-MM-DD) or an instant
const etDate = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const daysFrom = (ymd: string, today: string) =>
  Math.round((Date.parse(today + "T12:00:00Z") - Date.parse(ymd + "T12:00:00Z")) / 86400000);
const ago = (n: number) => (n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`);

// `text` = this line, then the whole message: Viktor reads only `text`. The first line is the phone notification.
function buildSummary(ready: number, photos: number, test = false): string {
  const parts = [];
  if (ready) parts.push(`${plural(ready, "visit", "visits")} with photos sorted still ${ready === 1 ? "needs" : "need"} a city email`);
  if (photos) parts.push(`${plural(photos, "visit has", "visits have")} photos not sorted`);
  return `📸 ${test ? "[TEST] " : ""}Admin Review: ${parts.join(", ")}`;
}

function buildMessage(ready: CityVisit[], p: Pending, test = false): string {
  const lead = test ? "[TEST] " : `${DIEGO} `;
  const fyi = test ? [] : ["", `FYI ${SERENA}`]; // never a tag on a [TEST] post
  const today = etDate(new Date());
  const out: string[] = [];
  if (ready.length) {
    out.push(`🏙 ${lead}*${plural(ready.length, "city email", "city emails")} not sent yet.* Open each one and press Send email to City:`);
    // the areas in the database's order (p.city), each with its ready visits in date order
    const areas = [...new Set(p.city.map(areaOf))].filter((a) => ready.some((v) => areaOf(v) === a));
    let shown = 0;
    for (const area of areas) {
      if (shown >= MAX_LINES) break;
      out.push(`${shown ? "\n" : ""}*${esc(area)}:*`);
      for (const v of ready.filter((x) => areaOf(x) === area)) {
        if (shown >= MAX_LINES) break;
        const who = `${(v.client_code ?? "").trim()} ${(v.client_name ?? "").trim()}`.trim();
        // no could_go_at (an older list) = no date: never the sign
        const waited = v.could_go_at ? daysFrom(etDate(new Date(v.could_go_at)), today) : null;
        const late = waited !== null && waited >= LATE_DAYS;
        out.push(`${late ? "⚠️" : "•"} <${ADMIN}/review/${v.visit_id}|${esc(who)}> · ${day(v.visit_date)}, ${ago(daysFrom(v.visit_date, today))}` +
          ` · ${esc(v.driver ?? "driver not recorded")}` + (late ? ` · *could go ${waited} days ago*` : ""));
        shown++;
      }
    }
    if (ready.length > shown) out.push(`…and ${ready.length - shown} more in <${ADMIN}|Admin Review>.`);
    out.push(...fyi);
  }
  if (p.photos.count) {
    if (out.length) out.push("");
    out.push(`🖼 ${out.length ? "" : lead}*Photos not sorted: ${plural(p.photos.count, "visit", "visits")}* · ${p.photos.last_7_days} from the last 7 days` +
      (p.photos.oldest ? ` · oldest ${day(p.photos.oldest)}` : ""));
    if (!ready.length) out.push(...fyi);
  }
  return out.join("\n");
}

// The run record: ONE public.sync_log row per run. Returns null, or why the row could not be written (never throws).
async function logRun(source: string, startedAt: string, ok: boolean, details: Record<string, unknown>): Promise<string | null> {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/sync_log`, {
      method: "POST",
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({
        sync_source: source, started_at: startedAt, finished_at: new Date().toISOString(),
        duration_seconds: (Date.now() - Date.parse(startedAt)) / 1000,
        status: ok ? "success" : "error", rows_errored: ok ? 0 : 1,
        error_details: ok ? null : { message: `The Admin Review Slack reminder did not post: ${details.reason} (${details.error})` },
        details,
      }),
    });
    if (r.ok) return null;
    const e = `HTTP ${r.status} ${(await r.text()).slice(0, 200)}`;
    console.error(`[admin-review-reminder] sync_log insert failed: ${e}`);
    return e;
  } catch (e) {
    console.error(`[admin-review-reminder] sync_log insert failed: ${e}`);
    return String(e);
  }
}

async function run(dryRun: boolean, test: boolean): Promise<Outcome> {
  const fail = (code: number, reason: string, error: string, more: Record<string, unknown> = {}): Outcome =>
    ({ code, reply: { posted: false, error }, log: { posted: false, reason, error, ...more } });

  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/fn_admin_review_pending`, {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json",
      "x-app-source": "admin-review-reminder",
    },
    body: "{}",
  });
  if (!r.ok) return fail(500, "the list could not be read", `pending: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  const p = (await r.json()) as Pending;
  if (!p || !Array.isArray(p.city) || typeof p.photos?.count !== "number") return fail(500, "the list could not be read", "pending: unexpected shape");
  const ready = p.city.filter(sorted).sort((a, b) => a.visit_date.localeCompare(b.visit_date) || (a.client_code ?? "").localeCompare(b.client_code ?? ""));
  // every waiting visit is recorded, not only the 40 the post shows
  const listed = { visit_ids: ready.map((v) => v.visit_id), counts: { city: ready.length, photos: p.photos.count } };
  if (!ready.length && !p.photos.count) {
    return { code: 200, reply: { posted: false, reason: "nothing is waiting" }, log: { posted: false, reason: "nothing is waiting", ...listed } };
  }

  const message = buildMessage(ready, p, test);
  // `text` carries the WHOLE list after the summary line: Viktor (Fred, 2026-10-07: he reads these posts and reminds
  // Diego) sees only `text`, never the blocks. The first line is still what a phone notification shows.
  const text = `${buildSummary(ready.length, p.photos.count, test)}\n\n${message}`;
  if (dryRun) return { code: 200, reply: { posted: false, dry_run: true, channel: CHANNEL, text, message }, log: {} };

  const token = Deno.env.get("SLACK_BOT_TOKEN") ?? null;
  if (!token) return fail(500, "no Slack token", "SLACK_BOT_TOKEN is not set", listed);
  const as = await slackIdentity(token, "Admin Review", "admin-review");
  const blocks = [
    slackHeader("📸 Photos and city emails"),
    ...slackSections(message),
    { type: "context", elements: [{ type: "mrkdwn", text: `🔗 <${ADMIN}|Open Admin Review>` }] },
  ];
  const res = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ channel: CHANNEL, text, blocks, unfurl_links: false, unfurl_media: false, ...as }),
  });
  const out = await res.json().catch(() => ({}));
  if (!out.ok) return fail(502, "Slack refused the post", `slack: ${out.error ?? res.status}`, listed);
  return {
    code: 200,
    reply: { posted: true, city: ready.length, photos: p.photos.count, channel: CHANNEL, as_app: "username" in as, ts: out.ts },
    log: { posted: true, reason: "posted", slack_ts: out.ts ?? null, ...listed },
  };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (bearerRole(req) !== "service_role") return json({ error: "service_role only" }, 403);
  const body = (await req.json().catch(() => null)) ?? {};
  const dryRun = body.dry_run === true;
  const test = body.test === true;
  const startedAt = new Date().toISOString();

  let o: Outcome;
  try {
    o = await run(dryRun, test);
  } catch (e) {
    // a network error, a reply that is not JSON or a malformed item: still a run, so it still gets its row
    o = { code: 500, reply: { posted: false, error: String(e) },
          log: { posted: false, reason: "the reminder stopped with an error", error: String(e) } };
  }
  if (dryRun) return json(o.reply, o.code);
  const sync_log_error = await logRun(test ? `${SOURCE}_test` : SOURCE, startedAt, o.code < 400, { ...o.log, test });
  return json({ ...o.reply, sync_log_error }, o.code);
});
