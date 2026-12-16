// ============================================================================
// site-file-link-to-jobber: puts each live Site file's link into the Instructions of every open job of its location in Jobber
// ----------------------------------------------------------------------------
// Trello #286. Serena, 2026-12-16: "Could you please confirm that the linl will be automatically added to Jobber? Or should I
// copy it?" Fred, voice note the same day: "Once an intake form has been approved and it's live, it needs to have the link for
// that intake form that was approved, you know, like the, the view of the, of the driver, um, to be in the notes of the jobs, in
// all the jobs of that property. If we don't have it, build it." And: "it doesn't matter who approve it".
//
// WHAT: a location is live once one of its pages is approved (public.property_pages.approved_at). Its link is
// https://planner.unclogme.app/driver#code=<public.property_page_links.public_id>, the same the Page Builder shows. Every job of
// that location that is not archived or destroyed (service agreements, cleanings, service calls) must carry it in its
// Instructions in Jobber (our copy: public.jobs.notes). The line is "Site file: <link>" at the end; an older link of the
// location (before "Get a new link") or one pasted by hand is replaced in place; one already there is left as it is
// (_shared/site-file-link.ts, its test beside it).
//
// HOW, per job our copy says lacks the link: read the job fresh from Jobber, write the new Instructions (jobEdit), read them
// back. A read-back that is not what was sent is undone (the old text written back) and reported. Only after a verified write
// does our copy take the text read back from Jobber (Jobber's write app never echoes through the webhooks). A busy Jobber is
// tried again on the next run. Runs every 10 minutes from pg_cron (public.fn_request_jobber_sync('site-file-links')), so a page
// approved now, a new link, a job made later and a line deleted by hand all converge; each run writes one public.sync_log row
// (sync_source 'site-file-link-jobber'). A write that failed or was undone posts once a day per job in #apps-notifications.
// Our copy is filled only by our own job saves: no sync brings a job's Instructions in from Jobber. So once an hour (?full=1)
// every open job of a live location is read from Jobber in batches of 50: Jobber's text becomes our copy, and a link deleted or
// changed in Jobber is put back. The 10-minute run looks only where our copy lacks the link (a new approval, a new link, a new job).
// ?property_id=N works on one location (tests on 112-YA); ?dry=1 only says what it would do.
//
// Deployed WITH verify_jwt=true (config.toml). The server key only: isSecretKeyCaller first, as the access rules ask.
// ============================================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isSecretKeyCaller } from "../_shared/service-caller.ts";
import { slackHeader, slackIdentity, slackSections } from "../_shared/slack-notify.ts";
import { sameText, siteFileUrl, withSiteFileLink } from "../_shared/site-file-link.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GQL_VERSION = "2026-04-16";
const MAX_WRITES = 25; // per run: the rest wait 10 minutes, well under Jobber's request limit
const SOURCE = "site-file-link-jobber";
const CHANNEL = Deno.env.get("SITE_FILE_LINK_CHANNEL_ID") ?? "C0BJYHQKZM1"; // #apps-notifications
const db = createClient(SUPABASE_URL, SERVICE_KEY, { global: { headers: { "x-app-source": SOURCE } } });

// ---- Jobber WRITE token (jobber_write row + refresh), as save-client-job --------------------------------------------------
async function getJobberToken(): Promise<string> {
  const { data, error } = await db.from("webhook_tokens")
    .select("access_token,refresh_token,client_id,client_secret,expires_at")
    .eq("source_system", "jobber_write").single();
  if (error || !data) throw new Error("no jobber_write token row");
  if (new Date(data.expires_at).getTime() > Date.now() + 120_000) return data.access_token;
  const body = `grant_type=refresh_token&refresh_token=${encodeURIComponent(data.refresh_token)}` +
    `&client_id=${encodeURIComponent(data.client_id)}&client_secret=${encodeURIComponent(data.client_secret)}`;
  const r = await fetch("https://api.getjobber.com/api/oauth/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  if (!r.ok) throw new Error(`token refresh failed ${r.status}`);
  const t = await r.json();
  const exp = JSON.parse(atob(t.access_token.split(".")[1])).exp * 1000;
  await db.from("webhook_tokens").update({
    access_token: t.access_token, refresh_token: t.refresh_token || data.refresh_token, expires_at: new Date(exp).toISOString(),
  }).eq("source_system", "jobber_write");
  return t.access_token;
}

type Gql = { ok: true; data: any } | { ok: false; kind: "busy" | "unreachable" | "no_answer" | "rejected"; detail: string };
async function gql(token: string, query: string, variables?: unknown, retry = 0): Promise<Gql> {
  let r: Response;
  try {
    r = await fetch("https://api.getjobber.com/api/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-JOBBER-GRAPHQL-VERSION": GQL_VERSION },
      body: JSON.stringify({ query, variables }),
    });
  } catch (e) {
    return { ok: false, kind: "unreachable", detail: e instanceof Error ? e.message : String(e) };
  }
  let j: any = {};
  try { j = await r.json(); } catch { j = {}; }
  const throttled = r.status === 429 ||
    (Array.isArray(j.errors) && j.errors.some((e: any) => e?.extensions?.code === "THROTTLED" || /throttl/i.test(e?.message || "")));
  if (throttled) {
    if (retry < 5) { await new Promise((res) => setTimeout(res, 400 * Math.pow(2, retry))); return gql(token, query, variables, retry + 1); }
    return { ok: false, kind: "busy", detail: "throttled after 5 retries" };
  }
  if (r.status >= 500) return { ok: false, kind: "no_answer", detail: `HTTP ${r.status}` };
  if (Array.isArray(j.errors) && j.errors.length) return { ok: false, kind: "rejected", detail: j.errors.map((e: any) => e.message).join("; ").slice(0, 300) };
  // an HTML "waiting room" answers 200 with no data: try later, never "not found"
  if (!j.data) return { ok: false, kind: "busy", detail: "no data in Jobber's answer" };
  return { ok: true, data: j.data };
}

const Q_JOB = `query($id: EncodedId!) { job(id: $id) { id jobNumber jobStatus instructions } }`;
const Q_JOBS = `query($ids: [EncodedId!]) { jobs(first: 50, filter: { ids: $ids }) { nodes { id jobStatus instructions } } }`;
const M_EDIT = `mutation($jobId: EncodedId!, $input: JobEditInput!) {
  jobEdit(jobId: $jobId, input: $input) { job { id instructions } userErrors { message path } } }`;

type Need = { job_id: number; job_number: string | null; property_id: number; gid: string; url: string; code: string; notes: string | null };
type Outcome = { job: number; number: string | null; client: string; result: string; detail?: string };

/** Every open job of a live location whose Instructions (our copy) lack the location's current link. */
async function needs(propertyId: number | null, full: boolean, dry: boolean): Promise<{ list: Need[]; live: number; jobs: number; refreshed: number }> {
  let pq = db.from("property_pages").select("property_id").not("approved_at", "is", null);
  if (propertyId) pq = pq.eq("property_id", propertyId);
  const { data: pages, error: e1 } = await pq;
  if (e1) throw new Error("pages: " + e1.message);
  const pids = [...new Set((pages ?? []).map((p: any) => Number(p.property_id)))];
  if (!pids.length) return { list: [], live: 0, jobs: 0, refreshed: 0 };
  const { data: links, error: e2 } = await db.from("property_page_links").select("property_id,public_id").in("property_id", pids);
  if (e2) throw new Error("links: " + e2.message);
  const url = new Map((links ?? []).filter((l: any) => l.public_id).map((l: any) => [Number(l.property_id), siteFileUrl(l.public_id)]));
  const { data: props, error: e3 } = await db.from("properties").select("id,client_id,clients(client_code)").in("id", pids).is("deleted_at", null);
  if (e3) throw new Error("properties: " + e3.message);
  const code = new Map((props ?? []).map((p: any) => [Number(p.id), p.clients?.client_code ?? "?"]));
  const { data: jobs, error: e4 } = await db.from("jobs").select("id,job_number,property_id,notes,job_status")
    .in("property_id", [...url.keys()].filter((id) => code.has(id))).not("job_status", "in", "(archived,destroyed)");
  if (e4) throw new Error("jobs: " + e4.message);
  let refreshed = 0;
  const lacks = (j: any) => !(j.notes ?? "").includes(url.get(Number(j.property_id))!);
  const look = full ? (jobs ?? []) : (jobs ?? []).filter(lacks);
  if (!look.length) return { list: [], live: url.size, jobs: jobs?.length ?? 0, refreshed };
  const { data: gids, error: e5 } = await db.from("entity_source_links").select("entity_id,source_id")
    .eq("entity_type", "job").eq("source_system", "jobber").in("entity_id", look.map((j: any) => j.id));
  if (e5) throw new Error("job links: " + e5.message);
  const gid = new Map((gids ?? []).map((g: any) => [Number(g.entity_id), g.source_id as string]));
  if (full) {
    // Jobber is the truth for Instructions: read them all, our copy follows
    const token = await getJobberToken();
    const byGid = new Map(look.filter((j: any) => gid.has(Number(j.id))).map((j: any) => [gid.get(Number(j.id))!, j]));
    const ids = [...byGid.keys()];
    for (let i = 0; i < ids.length; i += 50) {
      const r = await gql(token, Q_JOBS, { ids: ids.slice(i, i + 50) });
      if (!r.ok) throw new Error(`Jobber jobs read: ${r.kind} ${r.detail}`);
      for (const node of r.data.jobs?.nodes ?? []) {
        const j = byGid.get(node.id);
        if (!j || sameText(j.notes, node.instructions)) continue;
        if (!dry) await db.from("jobs").update({ notes: node.instructions ?? null }).eq("id", j.id);
        j.notes = node.instructions ?? null;
        refreshed++;
      }
    }
  }
  const missing = look.filter(lacks);
  return {
    live: url.size, jobs: jobs?.length ?? 0, refreshed,
    list: missing.filter((j: any) => gid.has(Number(j.id))).map((j: any) => ({
      job_id: Number(j.id), job_number: j.job_number, property_id: Number(j.property_id), gid: gid.get(Number(j.id))!,
      url: url.get(Number(j.property_id))!, code: code.get(Number(j.property_id))!, notes: j.notes,
    })),
  };
}

async function putLink(token: string, n: Need, dry: boolean): Promise<Outcome> {
  const base = { job: n.job_id, number: n.job_number, client: n.code };
  const cur = await gql(token, Q_JOB, { id: n.gid });
  if (!cur.ok) return { ...base, result: "retry", detail: `read: ${cur.kind} ${cur.detail}` };
  const job = cur.data.job;
  if (!job) return { ...base, result: "skipped", detail: "Jobber did not return the job" };
  if (/archived|destroyed/i.test(job.jobStatus ?? "")) return { ...base, result: "skipped", detail: `closed in Jobber (${job.jobStatus})` };
  const before: string = job.instructions ?? "";
  const next = withSiteFileLink(before, n.url);
  if (sameText(next, before)) {
    // already in Jobber (pasted by hand, or our copy was behind): our copy takes Jobber's text
    if (!dry) await db.from("jobs").update({ notes: before }).eq("id", n.job_id);
    return { ...base, result: "already in Jobber" };
  }
  if (dry) return { ...base, result: "would write" };
  const w = await gql(token, M_EDIT, { jobId: n.gid, input: { instructions: next } });
  const ue = w.ok ? w.data.jobEdit?.userErrors : null;
  // the answer is lost or refused: read again, it may have landed anyway
  const after = await gql(token, Q_JOB, { id: n.gid });
  if (!after.ok) return { ...base, result: "failed", detail: `wrote (${w.ok ? "answered" : w.kind}), could not read it back: ${after.kind}` };
  const got: string = after.data.job?.instructions ?? "";
  if (sameText(got, next)) {
    await db.from("jobs").update({ notes: got }).eq("id", n.job_id);
    return { ...base, result: "written" };
  }
  if (sameText(got, before)) return { ...base, result: "failed", detail: `Jobber kept the old Instructions: ${w.ok ? (ue?.map((e: any) => e.message).join("; ") || "no error given") : w.detail}` };
  // something else landed: put the old text back, then say so
  const undo = await gql(token, M_EDIT, { jobId: n.gid, input: { instructions: before } });
  const check = await gql(token, Q_JOB, { id: n.gid });
  const restored = check.ok && sameText(check.data.job?.instructions, before);
  return { ...base, result: restored ? "undone" : "failed", detail: restored ? "Jobber read back other text; the old Instructions are back" : `Jobber read back other text and the undo ${undo.ok ? "did not read back" : "failed"}: check the job in Jobber` };
}

async function tellSlack(bad: Outcome[]) {
  // once a day per job: the same failure every 10 minutes would bury the channel
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const { data: earlier } = await db.from("sync_log").select("details").eq("sync_source", SOURCE).gte("started_at", since).eq("status", "attention");
  const told = new Set((earlier ?? []).flatMap((r: any) => (r.details?.told ?? []) as number[]));
  const fresh = bad.filter((b) => !told.has(b.job));
  const token = Deno.env.get("SLACK_BOT_TOKEN");
  if (!fresh.length || !token) return [] as number[];
  const lines = fresh.map((b) => `• ${b.client} job #${b.number ?? b.job}: ${b.result === "undone" ? "Jobber changed other text, so it was put back" : "Jobber did not take it"}`).join("\n");
  const message = `📍 *Site file link*: it could not be put into ${fresh.length === 1 ? "this job" : "these jobs"} in Jobber. Paste it by hand: open the location's page, press Copy, and add it to the job's Instructions.\n${lines}`;
  const as = await slackIdentity(token, "Picture Planner", "picture-planner");
  const res = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ channel: CHANNEL, text: "Site file link not put into Jobber", blocks: [slackHeader("📍 Site file link"), ...slackSections(message)], unfurl_links: false, unfurl_media: false, ...as }),
  });
  const out = await res.json().catch(() => ({}));
  return out.ok ? fresh.map((b) => b.job) : [];
}

Deno.serve(async (req) => {
  try {
    const tok = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const role = isSecretKeyCaller(req) ? "service_role" : JSON.parse(atob(tok.split(".")[1] || "")).role;
    if (role !== "service_role") return new Response("forbidden", { status: 403 });
  } catch {
    return new Response("forbidden", { status: 403 });
  }
  const u = new URL(req.url);
  const propertyId = Number(u.searchParams.get("property_id")) || null, dry = u.searchParams.get("dry") === "1", full = u.searchParams.get("full") === "1";
  const started = new Date();
  const outcomes: Outcome[] = [];
  let live = 0, jobs = 0, refreshed = 0, error: string | null = null, told: number[] = [];
  try {
    const n = await needs(propertyId, full, dry);
    live = n.live; jobs = n.jobs; refreshed = n.refreshed;
    if (n.list.length) {
      const token = await getJobberToken();
      for (const need of n.list.slice(0, MAX_WRITES)) outcomes.push(await putLink(token, need, dry));
    }
    const bad = outcomes.filter((o) => o.result === "failed" || o.result === "undone");
    if (bad.length && !dry) told = await tellSlack(bad);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const written = outcomes.filter((o) => o.result === "written").length;
  const bad = outcomes.filter((o) => o.result === "failed" || o.result === "undone").length;
  const status = error ? "error" : bad ? "attention" : "success";
  const summary = { live_locations: live, open_jobs: jobs, copies_refreshed_from_jobber: refreshed, looked_at: outcomes.length, written, full, dry, property_id: propertyId, outcomes, told };
  if (!dry) {
    await db.from("sync_log").insert({
      sync_source: SOURCE, started_at: started.toISOString(), finished_at: new Date().toISOString(), rows_updated: written, rows_errored: bad,
      status, details: summary, error_details: error ? { message: error } : null, duration_seconds: (Date.now() - started.getTime()) / 1000,
    });
  }
  return new Response(JSON.stringify({ status, error, ...summary }), { status: error ? 500 : 200, headers: { "Content-Type": "application/json" } });
});
