// ============================================================================
// jobber-push-visit — Calendar → Jobber write-back (Phase 2)
// ----------------------------------------------------------------------------
// Mirrors create / move-date / title / delete of `source='calendar'` visits
// into Jobber. The Calendar app is the MASTER; Jobber follows.
//
// Invoked by a DB trigger (pg_net) with JSON body { op, visit_id } and an
// Authorization: Bearer <service_role_key> header. Deployed WITH verify_jwt=true
// (pinned in supabase/config.toml): the gateway verifies the JWT signature and the
// handler additionally requires role=service_role (bearerRole below only DECODES the
// token, so the gateway MUST verify it — do NOT deploy this one --no-verify-jwt).
//
//   op = 'upsert'  -> create (if no Jobber link) or edit schedule/title (if linked)
//   op = 'delete'  -> visitDelete in Jobber (soft-delete: visits.deleted_at set)
//
// Reads + refreshes the jobber_write token from public.webhook_tokens. Resolves
// the target Jobber job from OUR DB (visits.job_id -> entity_source_links, else
// the client's single active job). No match -> skip + write public.visit_sync_flags.
// Links the created Jobber visit GID back via entity_source_links so the read-sync
// dedups it (no loop).
// ============================================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isSecretKeyCaller } from "../_shared/service-caller.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GQL_VERSION = "2026-04-16";
const TZ = "America/New_York";
const db = createClient(SUPABASE_URL, SERVICE_KEY);

// A read that FAILS is a failure, never "no such row" (2026-12-29, after the restart of that day).
// supabase-js answers { data: null, error } when the Data API refuses (504 PGRST003, pool full) or is
// down; code that looked only at `data` took that for an empty answer: the visit read said "visit gone"
// and the visit was marked CONFIRMED with nothing sent to Jobber. Thrown here, it lands in the catch at
// the bottom: flag push_exception + sync_state 'failed', which fn_calendar_push_auto_retry sends again.
// Test: failed-read.test.mjs. Never read `data` alone on a read that decides something.
function must<T>(what: string, r: { data: T; error?: { message?: string } | null }): T {
  if (r.error) throw new Error(`database did not answer (${what}): ${r.error.message ?? "no message"}`);
  return r.data;
}

// ---- Jobber write token: read + refresh from webhook_tokens('jobber_write') ----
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
  if (!r.ok) throw new Error(`token refresh failed ${r.status}: ${(await r.text()).slice(0, 150)}`);
  const t = await r.json();
  const exp = JSON.parse(atob(t.access_token.split(".")[1])).exp * 1000;
  await db.from("webhook_tokens").update({
    access_token: t.access_token, refresh_token: t.refresh_token || data.refresh_token,
    expires_at: new Date(exp).toISOString(), updated_at: new Date().toISOString(),
  }).eq("source_system", "jobber_write");
  return t.access_token;
}

class VisitCreateResponseError extends Error {
  readonly rejectedBeforeExecution: boolean;
  readonly gid: string | undefined;

  constructor(message: string, rejectedBeforeExecution: boolean, gid: unknown) {
    super(message);
    this.rejectedBeforeExecution = rejectedBeforeExecution;
    this.gid = typeof gid === "string" && gid.length ? gid : undefined;
  }
}

async function gql(token: string, query: string, variables?: unknown, retryPolicy: "standard" | "visit-create" = "standard", _retry = 0): Promise<any> {
  const r = await fetch("https://api.getjobber.com/api/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-JOBBER-GRAPHQL-VERSION": GQL_VERSION },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json().catch(() => ({}));
  const creatingVisit = retryPolicy === "visit-create";
  // Only Jobber's documented pre-execution cost rejection can replay visitCreate.
  // developer.getjobber.com/docs/using_jobbers_api/api_rate_limits/
  const cost = j?.extensions?.cost;
  const error = Array.isArray(j?.errors) && j.errors.length === 1 ? j.errors[0] : null;
  const available = cost?.throttleStatus?.currentlyAvailable;
  const rejectedBeforeExecution = creatingVisit && r.status === 200 && j?.data === undefined &&
    error?.extensions?.code === "THROTTLED" && error.path === undefined &&
    cost?.actualQueryCost === 0 && typeof cost?.requestedQueryCost === "number" &&
    typeof available === "number" && cost.requestedQueryCost > available;
  const throttled = r.status === 429 ||
    (Array.isArray(j.errors) && j.errors.some((e: any) =>
      e?.extensions?.code === "THROTTLED" || /throttl/i.test(e?.message || "")));
  if ((creatingVisit ? rejectedBeforeExecution : throttled) && _retry < 5) {
    const waitMs = Math.min(30_000, 1_000 * Math.pow(2, _retry)) + _retry * 250;
    console.log(`[push] Jobber throttled — backoff ${waitMs}ms (retry ${_retry + 1}/5)`);
    await new Promise((s) => setTimeout(s, waitMs));
    return gql(token, query, variables, retryPolicy, _retry + 1);
  }
  if (creatingVisit && (!r.ok || j?.errors)) {
    throw new VisitCreateResponseError(
      j?.errors ? `GraphQL: ${JSON.stringify(j.errors).slice(0, 300)}` : `Jobber visitCreate HTTP ${r.status}`,
      rejectedBeforeExecution,
      j?.data?.visitCreate?.createdVisits?.[0]?.id,
    );
  }
  if (j.errors) throw new Error(`GraphQL: ${JSON.stringify(j.errors).slice(0, 300)}`);
  return j.data;
}

// our entity -> Jobber GID via the bridge table
async function jobberGid(entityType: string, entityId: number, requireRead = false): Promise<string | null> {
  const { data, error } = await db.from("entity_source_links")
    .select("source_id").eq("entity_type", entityType).eq("entity_id", entityId)
    .eq("source_system", "jobber").maybeSingle();
  // 2026-12-29: every caller needs the read, not only the create race. A failed read used to read as
  // "unlinked": a delete answered "no link" and settled, an update fell into the create path.
  if (error) throw new Error(requireRead ? "could not verify existing Jobber visit link" : `database did not answer (${entityType} link): ${error.message ?? "no message"}`);
  return data?.source_id ?? null;
}

async function linkVisit(visitId: number, gid: string) {
  const { error: writeError } = await db.from("entity_source_links").upsert(
    { entity_type: "visit", entity_id: visitId, source_system: "jobber", source_id: gid },
    { onConflict: "entity_type,source_system,source_id", ignoreDuplicates: true },
  );

  let failure = writeError?.message;
  if (!writeError) {
    // A duplicate-ignore write also succeeds when another visit owns the GID.
    // Verify ownership before recording a schedule acknowledgement.
    const { data: link, error: readError } = await db.from("entity_source_links")
      .select("entity_id")
      .eq("entity_type", "visit").eq("source_system", "jobber").eq("source_id", gid)
      .maybeSingle();
    if (readError) failure = readError.message;
    else if (!link) failure = "Jobber visit link could not be verified";
    else if (String(link.entity_id) !== String(visitId)) failure = "Jobber visit is already linked to a different local visit";
    else return;
  }

  try {
    await flag(visitId, "link_write_failed", `${gid}: ${failure}`);
  } catch (flagError) {
    console.error("Could not flag Jobber visit link failure", visitId, flagError);
  }
  throw new Error(`linkVisit ${visitId}: ${failure}`);
}

async function flag(visitId: number, reason: string, detail: string) {
  await db.from("visit_sync_flags").upsert(
    { visit_id: visitId, reason, detail, resolved_at: null },
    { onConflict: "visit_id" },
  );
  console.log(`[push] FLAG visit ${visitId}: ${reason} — ${detail}`);
}
async function clearFlag(visitId: number) {
  await db.from("visit_sync_flags").update({ resolved_at: new Date().toISOString() }).eq("visit_id", visitId).is("resolved_at", null);
}

// Writes a flag ONLY if no unresolved flag already exists (added 2026-07-28).
// ⚠ flag() upserts on visit_id, so calling it unguarded from the catch-all would OVERWRITE a precise
// reason written deeper in the push (create_error, no_job_match, unmapped_employee, delete_error…)
// with a generic one. The specific message is the useful one; the catch-all is the fallback for
// failures nobody anticipated. Never reverse this precedence.
async function flagIfNone(visitId: number, reason: string, detail: string) {
  const { data, error } = await db.from("visit_sync_flags")
    .select("visit_id, reason").eq("visit_id", visitId).is("resolved_at", null).maybeSingle();
  // On a read error, write anyway: a possibly-duplicated reason beats losing the only record of why
  // this failed. Silence is the failure mode this whole change exists to remove.
  if (!error && data) { console.log(`[push] visit ${visitId}: keeping existing flag "${data.reason}"`); return; }
  await flag(visitId, reason, detail);
}

// resolve the target Jobber job GID for a visit
async function resolveJobGid(visit: any): Promise<{ gid: string } | { error: string }> {
  if (visit.job_id) {
    // CROSS-CLIENT GUARD (2026-07-09 push-safety audit): a visit whose job_id points at
    // ANOTHER client's job (bad backfill / raw PATCH — create_calendar_visit validates this,
    // but PostgREST inserts don't) would be filed under the WRONG client's Jobber schedule
    // and invoice. Refuse instead.
    const job = must("job", await db.from("jobs").select("client_id").eq("id", visit.job_id).maybeSingle());
    if (job && job.client_id !== visit.client_id) return { error: `job_client_mismatch: job ${visit.job_id} belongs to client ${job.client_id}, visit is client ${visit.client_id}` };
    const g = await jobberGid("job", visit.job_id);
    return g ? { gid: g } : { error: `job_id=${visit.job_id} has no jobber link` };
  }
  const jobs = must("jobs of the client", await db.from("jobs").select("id,job_status").eq("client_id", visit.client_id));
  const active = (jobs || []).filter((j: any) => !["archived", "closed", "destroyed"].includes(j.job_status));
  if (active.length === 1) {
    const g = await jobberGid("job", active[0].id);
    return g ? { gid: g } : { error: "single active job has no jobber link" };
  }
  return { error: active.length === 0 ? "client has no active job" : `ambiguous: ${active.length} active jobs — set visits.job_id` };
}

// UTC timestamp -> { date:'YYYY-MM-DD', time:'HH:MM:SS', timezone } in ET wall-clock
function etParts(d: Date) {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
  const p: Record<string, string> = {};
  for (const part of f.formatToParts(d)) p[part.type] = part.value;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}:${p.second}`, timezone: TZ };
}
function visitSchedule(visit: any) {
  // No specific time -> "Anytime" / all-day in Jobber: send the date with NO time
  // component and Jobber sets allDay=true spanning the full ET day.
  if (!visit.start_at) {
    const d = { date: visit.visit_date, timezone: TZ };
    return { startAt: d, endAt: d };
  }
  const start = new Date(visit.start_at);
  const end = visit.end_at ? new Date(visit.end_at) : new Date(start.getTime() + 60 * 60 * 1000);
  // ALL-DAY ENCODED AS TIMESTAMPS (2026-07-09 push-safety audit): inbound sync materializes
  // Jobber all-day visits as start_at = ET midnight + end_at = ET 23:59:xx of the SAME day.
  // Pushing that shape as a TIMED schedule flips Jobber's allDay visit into a timed-midnight
  // one (this misplaced 7 completed visits historically). PAIR TEST — only the full-day span
  // maps back to date-only; a genuine midnight-timed visit (e.g. 00:00-01:00) stays timed.
  {
    const s = etParts(start), e = etParts(end);
    if (s.time === "00:00:00" && s.date === e.date && /^23:59:\d\d$/.test(e.time)) {
      const d = { date: s.date, timezone: TZ };
      return { startAt: d, endAt: d };
    }
  }
  // Timed visit -> include the ET wall-clock time.
  return { startAt: etParts(start), endAt: etParts(end) };
}

// ---- Jobber mutations ----
// Both ask Jobber for the schedule it now holds (Trello #255, P8): the read-back costs no extra call.
const M_CREATE = `mutation($jobId: EncodedId!, $input: VisitCreateInput!){ visitCreate(jobId:$jobId, input:$input){ createdVisits{ id startAt endAt allDay } userErrors{ message path } } }`;
const M_EDIT_SCHED = `mutation($id: EncodedId!, $input: VisitEditScheduleInput!){ visitEditSchedule(id:$id, input:$input){ userErrors{ message path } visit{ startAt endAt allDay } } }`;
const M_EDIT = `mutation($id: EncodedId!, $attributes: VisitEditAttributes!){ visitEdit(id:$id, attributes:$attributes){ userErrors{ message path } } }`;
const M_DELETE = `mutation($ids: [EncodedId!]!){ visitDelete(visitIds:$ids){ userErrors{ message path } } }`;
const M_ASSIGN = `mutation($id: EncodedId!, $input: VisitEditAssignedUsersInput!){ visitEditAssignedUsers(visitId:$id, input:$input){ userErrors{ message path } } }`;
// Service-Call visits carry their own line items (the services done on that call);
// Service-Agreement visits do NOT — their priced line items live on the Jobber SA job.
const M_LI_CREATE = `mutation($id: EncodedId!, $input: VisitCreateLineItemInput!){ visitCreateLineItems(visitId:$id, input:$input){ userErrors{ message path } } }`;

// "The Jobber visit behind our gid is gone." Jobber says this several ways, and it can
// arrive EITHER as a userErrors entry OR as a TOP-LEVEL GraphQL error that gql() THROWS.
// Module-scope since 2026-08-24 because BOTH the delete and the upsert path need it; it
// used to be declared inside the delete branch only, which is precisely why the upsert
// path had no guard and retried a dead gid for ever (visit 7318, 5 days, 4 attempts,
// auto_retry_state='exhausted'). Do not re-scope this to one branch.
const ALREADY_GONE = /not found|could not be found|does not exist/i;
const M_LI_DELETE = `mutation($id: EncodedId!, $input: VisitDeleteLineItemsInput!){ visitDeleteLineItems(visitId:$id, input:$input){ userErrors{ message path } } }`;
const Q_VISIT_LI  = `query($jobId: EncodedId!){ job(id:$jobId){ visits(first:50){ nodes{ id lineItems(first:50){ nodes{ id name } } } } } }`;
// FIXED-PRICE line-item strip (2026-07-15): on a FIXED_PRICE job the invoice = the SUM of the job's
// line items, and Jobber attaches the job's template lines to EACH created visit as EXTRA charges
// that STACK — 031-KRU #99901021 went $559.06 -> $1,639.06 after two visits were pushed. VISIT_BASED
// jobs are immune (job total = one visit's template; per-visit lines are how it bills). So after
// creating a visit on a FIXED_PRICE job we remove the just-inherited lines at the JOB level:
// visitDeleteLineItems only UNLINKS from the visit (the object survives on the job); jobDeleteLineItems
// removes the object. Only ever strips when a base line-item set exists ELSEWHERE on the job.
const M_JOB_LI_DELETE = `mutation($id: EncodedId!, $input: JobDeleteLineItemsInput!){ jobDeleteLineItems(jobId:$id, input:$input){ userErrors{ message path } } }`;
const Q_JOB_FIXED = `query($id: EncodedId!){ job(id:$id){ billingType lineItems(first:50){ nodes{ id } } visits(first:50){ nodes{ id lineItems(first:50){ nodes{ id } } } } } }`;
// Completion as a first-class two-way field-group (2026-07-10): the Calendar's complete /
// uncomplete must reach Jobber (visits.visit_status completed<->scheduled), not just our DB.
// Jobber has dedicated mutations that return the visit so we can VERIFY the result.
const Q_VISIT_COMPLETED = `query($id: EncodedId!){ visit(id:$id){ id completedAt } }`;
const M_COMPLETE   = `mutation($id: EncodedId!, $input: VisitCompleteInput){ visitComplete(visitId:$id, input:$input){ userErrors{ message path } visit{ id completedAt } } }`;
const M_UNCOMPLETE = `mutation($id: EncodedId!){ visitUncomplete(visitId:$id){ userErrors{ message path } visit{ id completedAt } } }`;
function ue(payload: any): string | null { const e = payload?.userErrors; return e && e.length ? JSON.stringify(e) : null; }

// -------------------------------------------------------------------------------------------
// OBSERVATION LEDGER (2026-09-09, migration 2026-09-09_1420) — the sharpest `lo` we can get.
// -------------------------------------------------------------------------------------------
// A clean visitEditSchedule return is an ATTESTED statement that JOBBER HELD OUR VALUE at this
// instant, at millisecond resolution, and it costs nothing: no extra Jobber call, no round trip.
// It is the second clock the Calendar<->Jobber last-writer-wins rule needs and cannot get from
// Jobber directly (the GraphQL Visit type has NO updatedAt: 31 fields, includeDeprecated:true,
// verified live 2026-09-09).
//
// Why it is load-bearing, measured over the 30 visits behind all 1,078 `jobber_time_differs`
// banner appearances in 45 days: a push ACK sits strictly between the office edit and the first
// drift surfacing in 29 of 30 (median lag 0.779s, max 5.17s; the 30th confirms in the same
// transaction via the edit_calendar_visit_verified saga). With the ACK as `lo`, T <= lo holds and
// those episodes decide ADOPT — which the historical oracle says was right: the value that
// actually stuck was Jobber's in 19 and ours in 0. WITHOUT the ACK the identical rule decides
// PUSH on all 30 and is wrong on all 30. Do not remove this call to "simplify" the push.
//
// 🛑 TIMED PUSHES ONLY. For an all-day push Jobber stores ET midnight of the date, and deriving
//    that instant here would mean inverting a wall-clock date back through the EDT/EST boundary,
//    a second implementation of a conversion that already lives in the BEFORE trigger. The */30
//    poll observes the all-day value correctly, and the all-day arm is never auto-decided anyway.
// 🛑 BEST EFFORT, NEVER FATAL. Jobber has already accepted the write by the time we get here; a
//    ledger failure must not turn a successful push into sync_state='failed'.
// 🛑 VIA THE PUBLIC WRAPPER. `sync` is not a PostgREST-exposed schema, so db.from('sync...')
//    returns a SILENT 200 WITHOUT WRITING (sync-jobber-billing-observe hit exactly that on its
//    first live run). Do not "simplify" this to .from().
async function recordJobberScheduleAck(visitId: number, gid: string, visit: any, sched: any): Promise<void> {
  try {
    if (!sched?.startAt || typeof sched.startAt.time !== "string") return;  // all-day: see above
    if (!visit?.start_at) return;
    const { error } = await db.rpc("fn_record_visit_schedule_observations", {
      p_rows: [{
        visit_id: visitId,
        jobber_gid: gid,
        start_at: new Date(visit.start_at).toISOString(),
        end_at: visit.end_at ? new Date(visit.end_at).toISOString() : null,
        all_day: false,
        source: "push_ack",
        outcome: "hit",
        observed_at: new Date().toISOString(),
      }],
    });
    if (error) console.error(`[push] ledger ack failed for visit ${visitId}: ${error.message}`);
  } catch (e) {
    console.error(`[push] ledger ack threw for visit ${visitId}:`, e instanceof Error ? e.message : String(e));
  }
}

// -------------------------------------------------------------------------------------------
// THE NIGHT ROUTE (Trello #255, build step 4b). Plan: Building Apps/Ops Portal/docs/specs/2026-11-30-255-night-shift-
// view-plan.md, section 5; reference Supabase/docs/reference/jobber-night-route.md.
// The database answers "what should Jobber hold for this visit" (public.fn_visit_jobber_slot): a row only for a visit
// still to do in a night route, no row = the real time exactly as before (P6). While night_chain_mode is 'off' it
// answers no row for every visit, so the only new effects are the read-back log and the sent record.
// -------------------------------------------------------------------------------------------
type Slot = { slot_start: string; slot_end: string; chain_vehicle_id: number | null; guarded: boolean };

// The 6 PM / 6 AM boundary, here ONLY to fail closed when the database cannot answer (P7: a night visit is never sent
// at its real time by mistake). The rule itself is public.fn_visit_shift.
// shortcut: duplicates fn_visit_shift's boundary; change both together if the night window ever changes.
function isNightStart(visit: any): boolean {
  if (!visit?.start_at) return false;
  const s = visitSchedule(visit);
  if (typeof (s.startAt as any).time !== "string") return false;   // Anytime
  const h = Number((s.startAt as any).time.slice(0, 2));
  return h >= 18 || h < 6;
}

// #255 P10: did a night visit's place change while its schedule was being sent? Since 2026-12-22 also asked when it was sent at its own
// time (a neighbour dragged there and back puts it in the route again) and after a create: marked confirmed then, it stayed out of its
// place in Jobber until the half-hour run.
async function placeMoved(visitId: number, visit: any, sent: Slot | null): Promise<boolean> {
  if (!sent && !isNightStart(visit)) return false;
  const { data, error } = await db.rpc("fn_visit_jobber_slot", { p_visit_id: visitId });
  if (error) return true;
  const now = (Array.isArray(data) ? data[0] : data) as Slot | undefined;
  if (!sent) return !!now?.slot_start;
  return !now?.slot_start || new Date(now.slot_start).getTime() !== new Date(sent.slot_start).getTime()
    || new Date(now.slot_end).getTime() !== new Date(sent.slot_end).getTime();
}

// Jobber's read-back against what we sent, at minute precision (P8). "" = equal; a sentence = how it differs;
// null = Jobber returned no schedule to compare.
function scheduleDiff(sched: any, jv: any): string | null {
  if (!jv?.startAt) return null;
  const sentAllDay = typeof sched.startAt.time !== "string";
  const js = etParts(new Date(jv.startAt));
  if (sentAllDay || jv.allDay) {
    return sentAllDay && jv.allDay && js.date === sched.startAt.date ? "" : `Jobber holds ${jv.allDay ? "Anytime " + js.date : js.date + " " + js.time.slice(0, 5)}, we sent ${sentAllDay ? "Anytime " + sched.startAt.date : sched.startAt.date + " " + sched.startAt.time.slice(0, 5)}`;
  }
  const je = jv.endAt ? etParts(new Date(jv.endAt)) : null;
  const same = js.date === sched.startAt.date && js.time.slice(0, 5) === sched.startAt.time.slice(0, 5)
    && (!je || (je.date === sched.endAt.date && je.time.slice(0, 5) === sched.endAt.time.slice(0, 5)));
  return same ? "" : `Jobber holds ${js.date} ${js.time.slice(0, 5)}, we sent ${sched.startAt.date} ${sched.startAt.time.slice(0, 5)}`;
}

// The sent record (D15, P9): the last schedule Jobber confirmed holding, which the guard compares against. The instants
// are the ones we converted FROM (the route place or the visit's own times), never re-derived from the ET wall clock.
// Returns false when it could not be written; a route visit then is not confirmed (its held place depends on it).
async function recordScheduleSent(visitId: number, visit: any, sched: any, slot: Slot | null): Promise<boolean> {
  try {
    const allDay = typeof sched.startAt.time !== "string";
    const start = slot ? slot.slot_start : visit.start_at;
    const end = slot ? slot.slot_end : (visit.end_at ?? (visit.start_at ? new Date(new Date(visit.start_at).getTime() + 3600_000).toISOString() : null));
    const { error } = await db.rpc("fn_record_schedule_sent", {
      p_entity_type: "visit", p_entity_id: visitId,
      p_start: allDay ? null : start, p_end: allDay ? null : end, p_all_day: allDay,
      p_chain_vehicle_id: slot ? slot.chain_vehicle_id : null, p_all_day_date: allDay ? sched.startAt.date : null,
    });
    if (error) { console.error(`[push] sent record failed for visit ${visitId}: ${error.message}`); return false; }
    return true;
  } catch (e) {
    console.error(`[push] sent record threw for visit ${visitId}:`, e instanceof Error ? e.message : String(e));
    return false;
  }
}

// Push a visit's line items (with prices) onto its Jobber visit. For Service-Agreement
// visits this pushes the office's PER-VISIT overrides (set via the drawer) onto the Jobber
// visit, replacing the inherited job lines (SA billing is per-visit / VISIT_BASED, so the
// invoice reads the visit's lines). Un-edited SA visits carry NO visit-scoped line_items,
// so the empty-items guard below no-ops them — leaving the Jobber visit's inherited lines
// intact. Idempotent: deletes the visit's existing Jobber line items first, then re-creates.
async function syncVisitLineItems(token: string, visit: any, visitGid: string, isUpdate: boolean) {
  const items = must("line items", await db.from("line_items").select("name,description,quantity,unit_price").eq("visit_id", visit.id));
  if (!items || !items.length) return;
  // ⚠ NO-OP OVERRIDE GUARD (2026-08-03, Fred: "stop the bleeding at the source").
  // create_calendar_visit writes one visit-scoped row per picked service at
  // COALESCE(p_line_item_prices…, s.unit_price, 0). MEASURED: service_line_items.unit_price is NULL
  // on ALL 28 catalogue rows, so with no user price override every row lands at $0 with no
  // description. Pushing that set is actively harmful in two ways, because visitCreateLineItems
  // MINTS BRAND-NEW shared JobLineItem objects on the JOB and then unlinks the inherited priced
  // templates:
  //   (a) the visit's real price is replaced by $0, and
  //   (b) when that visit is later deleted/skipped/cancelled the minted objects are STRANDED on the
  //       job forever as qty-0 orphans — Jobber has no VisitLineItem type, so a per-visit override
  //       renders quantity 0 at job scope and shows up as a duplicate service.
  // That is the duplicate-line-item bug Fred reported (15 jobs), reproduced on 137/137 eligible SA
  // jobs in docs/audits/2026-07-18_qty0_line_item_residue_audit.md, and observed live on
  // 2026-08-03: visit 7648 created 18:21:53Z -> Jobber objects 221733691/221733692 born 18:21:55Z.
  // An all-zero, description-less set carries NO information the inherited template does not
  // already carry, so skip the push entirely and let Jobber keep its own priced templates.
  // MEASURED 2026-08-03: 525 of 1519 visit-scoped rows are in this category; the other 994 carry a
  // real price from p_line_item_prices and MUST still push, which is why this is per-VISIT
  // (items.some) and not per-row — a visit mixing a priced line with a $0 line still pushes in full.
  const carriesInfo = items.some((it: any) =>
    (Number.isFinite(Number(it.unit_price)) && Number(it.unit_price) > 0) ||
    ((it.description ?? "").trim() !== "")
  );
  if (!carriesInfo) {
    // 🛑 THE QUESTION IS NOT "DOES THE JOB HAVE TEMPLATES". It is "does Jobber already
    // show THIS VISIT what we dispatched". Two earlier attempts got this wrong and both
    // were caught by live probes, so the history is worth keeping:
    //   v1 "skip when the job has any line that is not mine" — a job line belonging to a
    //      DIFFERENT visit counted as something to inherit, so a new visit on a job that
    //      already had one silently displayed that other visit's service. Measured: visit
    //      7819 dispatched "12 - Main Line Cleaning" onto Excelsior job 99901029 and Jobber
    //      showed "18 - Unclogging Hydrojet".
    //   v2 "skip when the job has lines no visit references (true templates)" — on a real SA
    //      job every line was already visit-linked, so it PUSHED and minted a duplicate:
    //      job 99900820 went from 2 job lines to 3, and the visit's previous line was
    //      orphaned, because visitDeleteLineItems only UNLINKS (the object survives on the
    //      job). That is exactly the qty-0 residue the 2026-08-03 guard exists to prevent.
    //
    // So compare NAMES against what this visit displays today:
    //   * every dispatched service already shown  -> SKIP. Nothing to add, and pushing would
    //     churn the objects, replace a priced line with $0, and strand the old one.
    //   * anything missing (blank visit, or it is showing someone else's service) -> PUSH.
    // This keeps the SA protection (the inherited priced template carries the same service
    // name, so it is a subset and we leave it alone) while fixing both blank and wrong-service
    // visits on jobs with no template of their own.
    let alreadyShown = false;
    try {
      const jobGidForCheck = await jobberGid("job", visit.job_id);
      if (jobGidForCheck) {
        const jr = await gql(token, Q_VISIT_LI, { jobId: jobGidForCheck });
        const vnode = (jr.job?.visits?.nodes || []).find((n: any) => n.id === visitGid);
        const shown = new Set<string>((vnode?.lineItems?.nodes || []).map((x: any) => String(x.name).trim()));
        // subset test, never equality: a job whose visit legitimately carries EXTRA priced
        // lines must not be stripped back to our smaller $0 set.
        alreadyShown = shown.size > 0 && items.every((it: any) => shown.has(String(it.name).trim()));
      }
    } catch (e) {
      // Fail toward the conservative skip: if Jobber cannot be read we do not know what the
      // visit shows, and minting $0 lines blind is the harmful direction.
      console.log(`[push] visit ${visit.id}: could not read the visit's Jobber line items (${e instanceof Error ? e.message : String(e)}) — keeping the conservative skip`);
      return;
    }
    if (alreadyShown) {
      console.log(`[push] visit ${visit.id}: ${items.length} line item(s) all $0 with no description, and Jobber already shows this visit every one of them — skipping visitCreateLineItems (no churn, no qty-0 residue)`);
      return;
    }
    console.log(`[push] visit ${visit.id}: ${items.length} line item(s) all $0, and Jobber is NOT showing this visit all of them — pushing so it shows its own service instead of blank or another visit's`);
  }
  // ALWAYS reconcile (create + update). CREATE-FIRST-THEN-DELETE-OLD (reordered 2026-07-09
  // push-safety audit): the old delete-then-create left the Jobber visit with ZERO line items
  // if the create failed mid-flight (throttle/5xx) — and nothing retries 'lineitems', so a
  // completed visit could invoice $0. Both phases are id-addressed, so capturing the OLD ids
  // first and deleting them AFTER a successful create converges identically without the
  // empty-window. Idempotent — every push converges Jobber to exactly our set.
  let oldIds: string[] = [];
  {
    const jobGid = await jobberGid("job", visit.job_id);
    if (jobGid) {
      const jr = await gql(token, Q_VISIT_LI, { jobId: jobGid });
      const node = (jr.job?.visits?.nodes || []).find((n: any) => n.id === visitGid);
      oldIds = (node?.lineItems?.nodes || []).map((x: any) => x.id);
    }
  }
  const lineItems = items.map((it: any) => {
    // Money coercion (2026-07-09 audit): default quantity ONLY when NULL/NaN — a deliberate
    // qty-0 (comped line) must NOT become 1 × full price in Jobber. Round totals to cents.
    const up = Number.isFinite(Number(it.unit_price)) ? Number(it.unit_price) : 0;
    const qty = (it.quantity == null || !Number.isFinite(Number(it.quantity))) ? 1 : Number(it.quantity);
    const desc = (it.description ?? "").trim();
    // Send the per-line-item description (Jobber's LineItem.description) when set (Fred 2026-07-02).
    return { name: it.name, unitPrice: up, quantity: qty, totalPrice: Math.round(up * qty * 100) / 100, saveToProductsAndServices: false, ...(desc ? { description: desc } : {}) };
  });
  const c = await gql(token, M_LI_CREATE, { id: visitGid, input: { lineItems } });
  const ce = ue(c.visitCreateLineItems); if (ce) throw new Error(`visitCreateLineItems: ${ce}`);
  if (oldIds.length) {
    const d = await gql(token, M_LI_DELETE, { id: visitGid, input: { lineItemIds: oldIds } });
    const de = ue(d.visitDeleteLineItems); if (de) throw new Error(`visitDeleteLineItems(old): ${de}`);
  }
  // Final reconcile (concurrency self-heal): if a racing 2nd push (e.g. a rapid
  // re-save or the inbound poll) duplicated items, trim Jobber back to exactly our
  // DB set, per-name count. No-op when already in sync — costs one extra query.
  try {
    const jobGid2 = await jobberGid("job", visit.job_id);
    if (jobGid2) {
      const jr2 = await gql(token, Q_VISIT_LI, { jobId: jobGid2 });
      const node2 = (jr2.job?.visits?.nodes || []).find((n: any) => n.id === visitGid);
      const jb = (node2?.lineItems?.nodes || []) as Array<{ id: string; name: string }>;
      const want = new Map<string, number>();
      for (const it of items) want.set(it.name, (want.get(it.name) || 0) + 1);
      const seen = new Map<string, number>(); const extraIds: string[] = [];
      for (const ji of jb) { const n = (seen.get(ji.name) || 0) + 1; seen.set(ji.name, n); if (n > (want.get(ji.name) || 0)) extraIds.push(ji.id); }
      if (extraIds.length) {
        const dd = await gql(token, M_LI_DELETE, { id: visitGid, input: { lineItemIds: extraIds } });
        const dde = ue(dd.visitDeleteLineItems);
        console.log(dde ? `[push] dedupe warn: ${dde}` : `[push] deduped ${extraIds.length} racing duplicate line item(s) on ${visitGid}`);
      }
    }
  } catch (e) { console.log(`[push] dedupe skipped: ${e instanceof Error ? e.message : e}`); }
  console.log(`[push] synced ${lineItems.length} line item(s) to Jobber visit ${visitGid}`);
}

// See M_JOB_LI_DELETE note. Removes a freshly-created visit's inherited lines from a FIXED_PRICE
// job — but ONLY when a base line-item set exists elsewhere on the job, so we never strip the job's
// sole/base lines (e.g. the first visit that carries them). No-op for VISIT_BASED. Idempotent; a
// failure here never blocks the visit's existence in Jobber (best-effort, logged).
async function stripInheritedLineItemsFixedPrice(token: string, jobGid: string, visitGid: string) {
  try {
    const r = await gql(token, Q_JOB_FIXED, { id: jobGid });
    const job = r.job;
    if (!job || job.billingType !== "FIXED_PRICE") return;
    const allJobLi: string[] = (job.lineItems?.nodes || []).map((n: any) => n.id);
    const vnode = (job.visits?.nodes || []).find((n: any) => n.id === visitGid);
    const visitLi: string[] = (vnode?.lineItems?.nodes || []).map((n: any) => n.id);
    if (!visitLi.length) return;
    const baseElsewhere = allJobLi.filter((id: string) => !visitLi.includes(id));
    if (!baseElsewhere.length) { console.log(`[push] fixed-price: keeping visit ${visitGid} lines — they are the job's only (base) line items`); return; }
    const d = await gql(token, M_JOB_LI_DELETE, { id: jobGid, input: { lineItemIds: visitLi } });
    const de = ue(d.jobDeleteLineItems);
    console.log(de ? `[push] fixed-price strip warn on ${jobGid}: ${de}` : `[push] fixed-price: stripped ${visitLi.length} inherited line item(s) from job ${jobGid} for visit ${visitGid}`);
  } catch (e) { console.log(`[push] fixed-price strip skipped: ${e instanceof Error ? e.message : String(e)}`); }
}

async function handle(op: string, visitId: number, payloadGid?: string, changed?: string[]) {
  const token = await getJobberToken();
  const visit = must("visit", await db.from("visits").select("*").eq("id", visitId).maybeSingle());

  // ---- DELETE (deleted_at set, Calendar cancel = visit_status'cancelled', skip = 'skipped', or explicit op) ----
  if (op === "delete" || (visit && (visit.deleted_at || visit.visit_status === "cancelled" || visit.visit_status === "skipped"))) {
    const gid = payloadGid || (visit ? await jobberGid("visit", visitId) : null);
    if (!gid) { console.log(`[push] delete: visit ${visitId} has no jobber link — nothing to delete`); return { ok: true, note: "no link" }; }
    // IDEMPOTENT delete. Jobber's poll-replay can double-deliver, so a 2nd delete
    // hits an already-gone visit. Jobber surfaces "already gone" two different ways:
    //   (a) a TOP-LEVEL GraphQL error ("Visit does not exist") — gql() THROWS this
    //       (the path actually observed in Prod 2026-06-29, visit 6606), and
    //   (b) a visitDelete userErrors entry (defensive — Jobber is inconsistent).
    // Both mean the visit is gone, which is the desired end-state — treat as SUCCESS:
    // skip the throw, still unlink, let the handler mark sync_state='confirmed'.
    // Only a GENUINE error (anything not matching ALREADY_GONE) aborts.
    // ALREADY_GONE is now module-scope (see its definition) so the UPSERT path can use
    // the same regex. It used to be declared right here, which is why upsert had no guard.

    // 🛑 CAPTURE THIS VISIT'S LINE IDS **BEFORE** THE DELETE, OR THEY BECOME UNFINDABLE.
    // `visitDeleteLineItems` only UNLINKS; the JobLineItem object survives at job scope and
    // renders as a qty-0 duplicate for ever (see docs/audits/2026-08-03_qty0_orphan_cleanup
    // _and_source_fix.md). Deleting the visit has the same effect, so a visit whose lines we
    // minted strands them. MEASURED 2026-08-19 on Excelsior job 99901029: deleting a probe
    // visit left "12 - Service Call - Cleaning - Main Line Cleaning" x0 behind, and the job
    // page then showed that service TWICE. Once the visit is gone we can no longer tell which
    // job lines were its, so the read has to happen first.
    let mintedByThisVisit: string[] = [];
    try {
      const jobGidForCleanup = visit ? await jobberGid("job", visit.job_id) : null;
      if (jobGidForCleanup) {
        const jr = await gql(token, Q_JOB_FIXED, { id: jobGidForCleanup });
        const mine = (jr.job?.visits?.nodes || []).find((n: any) => n.id === gid);
        const mineIds: string[] = (mine?.lineItems?.nodes || []).map((x: any) => x.id);
        // keep only lines NO OTHER visit also references - a shared line is not ours to remove
        const othersIds = new Set<string>(
          (jr.job?.visits?.nodes || [])
            .filter((n: any) => n.id !== gid)
            .flatMap((n: any) => (n.lineItems?.nodes || []).map((x: any) => x.id)),
        );
        mintedByThisVisit = mineIds.filter((id) => !othersIds.has(id));
      }
    } catch (e) {
      console.log(`[push] delete: could not pre-read line items for cleanup (${e instanceof Error ? e.message : String(e)}) — proceeding with the delete`);
    }

    try {
      const d = await gql(token, M_DELETE, { ids: [gid] });
      const err = ue(d.visitDelete);
      if (err && !ALREADY_GONE.test(err)) { await flag(visitId, "delete_error", err); throw new Error(`visitDelete: ${err}`); }
      if (err) console.log(`[push] delete: Jobber visit ${gid} already gone (userError: ${err}) — treating as deleted (visit ${visitId})`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // A genuine (non-already-gone) delete failure leaves the visit still booked in Jobber — flag it
      // so ops.v_calendar_push_health surfaces it (esp. a skip whose removal did not land).
      if (!ALREADY_GONE.test(msg)) { await flag(visitId, "delete_error", msg); throw e; }
      console.log(`[push] delete: Jobber visit ${gid} already gone (${msg}) — treating as deleted (visit ${visitId})`);
    }
    // Now remove the stranded lines. Best-effort and AFTER the visit is gone, so a failure
    // here can never block the delete itself; re-checked against the live job so we only touch
    // lines that really ended up referenced by nobody.
    if (mintedByThisVisit.length) {
      try {
        const jobGidForCleanup = visit ? await jobberGid("job", visit.job_id) : null;
        if (jobGidForCleanup) {
          const jr2 = await gql(token, Q_JOB_FIXED, { id: jobGidForCleanup });
          const stillReferenced = new Set<string>(
            (jr2.job?.visits?.nodes || []).flatMap((n: any) => (n.lineItems?.nodes || []).map((x: any) => x.id)),
          );
          const orphaned = mintedByThisVisit.filter((id) => !stillReferenced.has(id));
          if (orphaned.length) {
            const dl = await gql(token, M_JOB_LI_DELETE, { id: jobGidForCleanup, input: { lineItemIds: orphaned } });
            const dle = ue(dl.jobDeleteLineItems);
            console.log(dle
              ? `[push] delete: orphan cleanup warn on job ${jobGidForCleanup}: ${dle}`
              : `[push] delete: removed ${orphaned.length} line item(s) stranded by visit ${visitId}`);
          }
        }
      } catch (e) {
        console.log(`[push] delete: orphan cleanup skipped (${e instanceof Error ? e.message : String(e)})`);
      }
    }

    // unlink so a later un-cancel (upsert) cleanly re-creates instead of editing a dead GID
    must("unlink", await db.from("entity_source_links").delete()
      .eq("entity_type", "visit").eq("entity_id", visitId).eq("source_system", "jobber"));
    console.log(`[push] deleted Jobber visit ${gid} + unlinked (our visit ${visitId})`);
    return { ok: true, deleted: gid };
  }

  if (!visit) return { ok: true, note: "visit gone, not a delete" };
  const CAL_MASTERED = visit.source === "visit-calendar" || visit.source === "supabase_cron";

  const existingGid = await jobberGid("visit", visitId);
  // Jobber-MASTERED visit (source='jobber', born in Jobber, e.g. a Service Call Diego created
  // there): Jobber owns schedule/crew/title/completion, so we NEVER push those. But the office
  // CAN edit the visit's LINE ITEMS (the Service-Call services / a per-line description) in the
  // Calendar drawer, and that SHOULD reach Jobber (2026-07-23d). So honor the 'lineitems' group
  // ONLY, and only for an already-linked visit — NEVER create a Jobber visit for a jobber-mastered
  // row (that would duplicate the visit Diego booked in Jobber).
  if (!CAL_MASTERED) {
    const li = Array.isArray(changed) ? changed.filter((x: string) => x === "lineitems") : ["lineitems"];
    if (!li.length) { console.log(`[push] visit ${visitId} source=${visit.source} — non-lineitems change; ignoring`); return { ok: true, note: `source=${visit.source}: non-lineitems change ignored` }; }
    if (!existingGid) { console.log(`[push] visit ${visitId} source=${visit.source} — unlinked; refusing to create a Jobber visit for a jobber-mastered row`); return { ok: true, note: "jobber-mastered, unlinked — not created" }; }
    changed = li;
    console.log(`[push] visit ${visitId} source=${visit.source} — pushing line-items only`);
  }
  let sched = visitSchedule(visit);
  // The night route (#255): a visit still to do in a route goes to Jobber at its 15-minute place (P5, P6). Fail CLOSED
  // for a night visit only (P7): a day or Anytime visit falls back to its real time, so a fault here never stops them.
  let slot: Slot | null = null;
  // A guarded visit that is no longer scheduled never has its schedule pushed (P12): the time Jobber holds stays.
  let skipSchedule = false;
  if (CAL_MASTERED) {
    // #255 P4 (step 6): a visit being CREATED is not yet a member of its route (members are linked visits), so it asks for
    // its place "as if" it were one (ops.fn_night_chain counts that one visit); without this a new night visit went to Jobber
    // at its real time (found by the step 6 smoke test). A linked visit asks plainly, as before.
    const { data: sl, error: slErr } = await db.rpc("fn_visit_jobber_slot", {
      p_visit_id: visitId, p_as_if: existingGid ? null : { visit: { id: visitId, start_at: visit.start_at } },
    });
    if (slErr) {
      if (isNightStart(visit)) throw new Error(`night route place could not be read: ${slErr.message}`);
      console.error(`[push] night route place not read for day visit ${visitId}: ${slErr.message} (real time sent)`);
    } else {
      const row = (Array.isArray(sl) ? sl[0] : sl) as Slot | undefined;
      if (row?.slot_start) {
        slot = row;
        sched = { startAt: etParts(new Date(row.slot_start)), endAt: etParts(new Date(row.slot_end)) };
      }
    }
    if (visit.visit_status !== "scheduled") {
      const { data: g, error: gErr } = await db.rpc("fn_visit_guarded", { p_visit_id: visitId });
      skipSchedule = gErr ? isNightStart(visit) : g === true;
    }
  }
  // Planned crew (public.visit_team; fall back to the legacy single
  // assigned_driver_id) -> Jobber user GIDs. Jobber assigns a TEAM
  // (teamMemberIdsToAssign on create, visitEditAssignedUsers on update). An empty
  // team clears the assignment. (VisitEditScheduleInput carries only start/end,
  // so assignment is always a separate mutation on update.)
  const teamGids: string[] = [];
  const teamUnmapped: number[] = [];
  {
    const teamRows = must("crew", await db.from("visit_team").select("employee_id").eq("visit_id", visit.id));
    const empIds = (teamRows && teamRows.length)
      ? teamRows.map((r: any) => r.employee_id)
      : (visit.assigned_driver_id ? [visit.assigned_driver_id] : []);
    for (const eid of empIds) { const g = await jobberGid("employee", eid); if (g) teamGids.push(g); else teamUnmapped.push(eid); }
  }
  // UNMAPPED-CREW GUARD (2026-07-09 push-safety audit): an employee with no Jobber user link
  // used to be SILENTLY dropped — a crew edit could push a partial team, or (all-unmapped)
  // assignedUserIds=[] which WIPES the Jobber crew, indistinguishable from a deliberate clear.
  // Fail loudly instead so the office sees it and Jobber's crew stays untouched.
  const assertTeamMapped = async () => {
    if (teamUnmapped.length) {
      await flag(visitId, "unmapped_employee", `employee id(s) ${teamUnmapped.join(",")} have no Jobber user link — crew NOT pushed`);
      throw new Error(`unmapped employee(s) ${teamUnmapped.join(",")} — refusing to push a partial/empty crew`);
    }
  };

  // ---- UPDATE (already linked) ----
  // "On-purpose" push: edit ONLY the field-groups the office actually changed in the
  // Calendar (the trigger passes them as `changed`). CREW is pushed ONLY when the team
  // was edited on purpose ('crew' in changed) — so a time move / truck change / status
  // flip never clobbers Jobber's driver (the bug). A null `changed` (legacy caller)
  // falls back to the full push; an empty `changed` is a no-op.
  if (existingGid) {
   // 🛑 EVERY Jobber mutation below can hit a gid whose visit no longer exists, and until
   // 2026-08-24 none of them was guarded: the DELETE path treated "gone" as success and
   // unlinked, the UPSERT path threw for ever. Visit 7318 sat failed for 5 days, 4 attempts,
   // auto_retry_state='exhausted', because "Visit not found" comes back as a TOP-LEVEL
   // GraphQL error that gql() THROWS - so it never reached any ue() userErrors check. The
   // guard has to WRAP THE CALLS, not inspect their results. The try is deliberately opened
   // here rather than re-indenting ~70 lines of working push logic.
   try {
    const groups: string[] | null = Array.isArray(changed) ? changed : (changed === undefined ? null : []);
    const wants = (g: string) => groups === null || groups.includes(g);
    // crew + instructions are EMPTY-CLOBBER-prone (our value is usually empty/null): push them ONLY
    // when the office EXPLICITLY edited that field — never on a legacy/unscoped null `changed` (e.g. a
    // drift-reconciler HEAL re-assert). Defense-in-depth against re-introducing the driver/instructions clobber.
    const wantsStrict = (g: string) => Array.isArray(groups) && groups.includes(g);
    const did: string[] = [];
    let unverifiedPlace = false;   // #255: a route place Jobber did not read back stays 'pending'
    if (wants("schedule") && skipSchedule) did.push("schedule:guarded-kept");
    else if (wants("schedule")) {
      const s = await gql(token, M_EDIT_SCHED, { id: existingGid, input: sched });
      const se = ue(s.visitEditSchedule); if (se) throw new Error(`visitEditSchedule: ${se}`);
      // P8: Jobber says what it now holds. A route place must match to the minute or the push fails (the retry ladder
      // sends it again); a day visit only logs a difference for now (2 Calendar visits carry seconds we never send).
      const diff = scheduleDiff(sched, s.visitEditSchedule?.visit);
      if (diff && slot) throw new Error(`visitEditSchedule read-back: ${diff}`);
      if (diff) console.log(`[push] schedule read-back differs for visit ${visitId} (log only): ${diff}`);
      if (diff === null) console.log(`[push] schedule read-back missing for visit ${visitId}`);
      did.push(slot ? "schedule:night-route" : "schedule");
      // ATTESTED: Jobber accepted our schedule, so it holds our value as of now. This is the only
      // place in the estate that knows that at millisecond resolution — record it before anything
      // else can fail. Deliberately AFTER the userErrors check and INSIDE the `wants("schedule")`
      // branch: a push that mutates nothing must never claim a Jobber observation.
      // A route visit's ack is its PLACE, which is what Jobber holds (#255), not the visit's real time.
      await recordJobberScheduleAck(visitId, existingGid, slot ? { start_at: slot.slot_start, end_at: slot.slot_end } : visit, sched);
      // P9: the sent record only for what Jobber confirmed (a day visit's logged difference is not recorded).
      if (!diff && !(await recordScheduleSent(visitId, visit, sched, slot)) && slot) throw new Error("night route: the sent record could not be written");
      if (slot && diff === null) unverifiedPlace = true;
    }
    {
      // title and instructions are INDEPENDENT: push title ONLY when title changed, instructions
      // ONLY when notes changed — so a title-only edit never wipes a Jobber visit instruction
      // (all cron visits have notes=NULL). 2026-06-27 audit fix.
      const attrs: Record<string, unknown> = {};
      if (wants("title") && visit.title) attrs.title = visit.title;
      if (wantsStrict("notes")) attrs.instructions = visit.notes ?? null;
      if (Object.keys(attrs).length) {
        const e = await gql(token, M_EDIT, { id: existingGid, attributes: attrs });
        const ee = ue(e.visitEdit); if (ee) throw new Error(`visitEdit: ${ee}`);
        did.push(Object.keys(attrs).join("+"));
      }
    }
    if (wantsStrict("crew")) {
      // Only on a deliberate team edit (explicit 'crew' group). Pushes the office's team (incl. empty = cleared on purpose).
      await assertTeamMapped();
      const a = await gql(token, M_ASSIGN, { id: existingGid, input: { assignedUserIds: teamGids } });
      const ae = ue(a.visitEditAssignedUsers); if (ae) throw new Error(`visitEditAssignedUsers: ${ae}`);
      did.push(`crew:${teamGids.length}`);
    }
    if (wants("lineitems")) {
      await syncVisitLineItems(token, visit, existingGid, true);
      did.push("lineitems");
    }
    // ---- COMPLETION (two-way, 2026-07-10) ----
    // Sync the visit's completion state to Jobber when the office DELIBERATELY flipped it
    // (wantsStrict — only when the DB trigger detected a completed<->scheduled change; never on a
    // legacy/unscoped null `changed` or a reconciler HEAL, so we don't fight the inbound
    // cron_jobber_reconcile_completion). Idempotent: read Jobber's current state and act ONLY on a
    // diff, then VERIFY from the returned payload (no false success). Cancelled/skipped never reach
    // here — they route to the DELETE branch above.
    if (wantsStrict("completion")) {
      const jv = await gql(token, Q_VISIT_COMPLETED, { id: existingGid });
      const jobberCompleted = !!jv.visit?.completedAt;
      const dbCompleted = visit.visit_status === "completed";
      if (dbCompleted && !jobberCompleted) {
        const c = await gql(token, M_COMPLETE, { id: existingGid, input: { completedAt: visit.completed_at ?? null } });
        const ce = ue(c.visitComplete);
        // Surface a Jobber rejection as a visit_sync_flag (push-health notification) — never fail silently.
        if (ce) { await flag(visitId, "complete_push_rejected", `Jobber refused to complete visit ${existingGid}: ${ce}`); throw new Error(`visitComplete: ${ce}`); }
        if (!c.visitComplete?.visit?.completedAt) { await flag(visitId, "complete_push_unverified", `visitComplete returned no completedAt for ${existingGid}`); throw new Error(`visitComplete: Jobber still not completed after complete (visit ${visitId})`); }
        did.push("completed");
      } else if (!dbCompleted && jobberCompleted) {
        const u = await gql(token, M_UNCOMPLETE, { id: existingGid });
        const uErr = ue(u.visitUncomplete);
        // The office un-completed a visit Jobber won't un-complete (most commonly: it's already
        // INVOICED). Flag it so the office is NOTIFIED (Fred 2026-07-10) rather than the uncomplete
        // dead-ending + being re-reverted by the inbound reconcile. Resolve the invoice in Jobber
        // first, then it can be un-completed.
        if (uErr) { await flag(visitId, "uncomplete_rejected", `Jobber refused to un-complete visit ${existingGid} (often: already invoiced — un-invoice in Jobber, then retry): ${uErr}`); throw new Error(`visitUncomplete: ${uErr}`); }
        if (u.visitUncomplete?.visit?.completedAt) { await flag(visitId, "uncomplete_unverified", `Jobber still shows completed after uncomplete for ${existingGid}`); throw new Error(`visitUncomplete: Jobber still completed after uncomplete (visit ${visitId})`); }
        did.push("uncompleted");
      } else {
        did.push("completion:in-sync");
      }
    }
    console.log(`[push] updated Jobber visit ${existingGid} [${did.join(",") || "noop"}] (our visit ${visitId})`);
    // P10: confirm only what is true. If the route place moved while this ran (a neighbour was dragged), the visit stays
    // 'pending' and the 3-minute net sends the new place; it is never marked confirmed on a place it no longer has.
    if (did.some((d) => d === "schedule:night-route" || d === "schedule") && (unverifiedPlace || await placeMoved(visitId, visit, slot))) {
      return { ok: true, updated: existingGid, did, stillPending: true };
    }
    return { ok: true, updated: existingGid, did };
   } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!ALREADY_GONE.test(msg)) throw e;   // a real failure still aborts, unchanged

    // The Jobber visit is gone. UNLINK so we stop editing a ghost — this matches what the
    // delete path already does, and its own comment states the intent: "unlink so a later
    // un-cancel (upsert) cleanly re-creates instead of editing a dead GID".
    must("unlink", await db.from("entity_source_links").delete()
      .eq("entity_type", "visit").eq("entity_id", visitId).eq("source_system", "jobber"));

    // ⚠ DELIBERATELY NOT falling through to CREATE in the same run. Unlinking is enough:
    // the next real push takes the CREATE branch on purpose. Silently re-creating a visit
    // that somebody deleted in Jobber is not a decision a catch block should make, and the
    // reason it vanished (Jobber lost it / the office deleted it) changes the right answer.
    // A human decides; this just stops the bleeding and says so.
    //
    // flagged:true uses the handler's existing convention — sync_state='failed' and the flag
    // SURVIVES, but nothing throws, so the permanent exception loop ends. Before this, the
    // catch-all wrote a generic 'push_exception' and the real cause lived only in an edge log.
    await flag(visitId, "jobber_visit_vanished",
      `Jobber no longer has visit ${existingGid} (${msg.slice(0, 200)}). Unlinked. Decide: re-create it in Jobber by editing the visit again, or cancel it here.`);
    console.log(`[push] visit ${visitId}: Jobber gid ${existingGid} vanished — unlinked, flagged, not re-created`);
    return { ok: true, flagged: true, unlinked: existingGid, note: "jobber visit vanished" };
   }
  }

  // ---- CREATE (not linked) ----
  // Only auto-create Jobber visits for 'scheduled' rows — a status flip on an
  // old unlinked visit (e.g. marked completed in Calendar) must not spawn a
  // brand-new Jobber visit.
  if (visit.visit_status !== "scheduled") { console.log(`[push] visit ${visitId} status=${visit.visit_status}, unlinked — not creating in Jobber`); return { ok: true, note: "non-scheduled, not created" }; }
  // Task 3 (2026-06-27): Jobber horizon = next 60 days + the single next visit per job.
  // A cron SA visit beyond that window stays DB-ONLY (the Calendar shows 6 months); the
  // generator's daily promote step creates it in Jobber once it rolls into the 60-day window.
  {
    const inScope = must("Jobber window", await db.rpc("fn_visit_in_jobber_scope", { p_visit_id: visitId }));
    if (inScope === false) {
      console.log(`[push] visit ${visitId} (${visit.visit_date}, ${visit.source}) beyond Jobber 60d horizon — DB-only, not created`);
      return { ok: true, note: "beyond-jobber-horizon" };
    }
  }
  const job = await resolveJobGid(visit);
  if ("error" in job) { await flag(visitId, "no_job_match", job.error); return { ok: true, flagged: job.error }; }
  const raceGid = await jobberGid("visit", visitId, true);
  if (raceGid) return { ok: true, note: "already-linked-race" };

  // One database insert arbitrates concurrent pushes across Edge isolates. Keep the
  // claim after dispatch until the link is confirmed: a lost reply may mean Jobber created it.
  const attemptId = crypto.randomUUID();
  const { error: claimError } = await db.from("jobber_visit_create_claims")
    .insert({ visit_id: visitId, attempt_id: attemptId });
  if (claimError?.code === "23505") return { ok: false, createPending: true };
  if (claimError) throw new Error("could not claim Jobber visit creation");

  let releaseClaim = true;
  let newGid: string;
  let createdRead: any = null;   // #255 P8: the schedule Jobber says it created
  try {
    // The previous claimant may have linked and released between the first read and insert.
    if (await jobberGid("visit", visitId, true)) return { ok: true, note: "already-linked-race" };
    if (teamUnmapped.length) await flag(visitId, "unmapped_employee", `created without employee id(s) ${teamUnmapped.join(",")} — no Jobber user link`);
    const input = { visits: [{ title: visit.title || null, instructions: visit.notes ?? null, schedule: { ...sched, notifyTeam: false, teamMemberIdsToAssign: teamGids } }] };
    releaseClaim = false;
    let c;
    let responseError: VisitCreateResponseError | undefined;
    try {
      c = await gql(token, M_CREATE, { jobId: job.gid, input }, "visit-create");
    } catch (error) {
      if (!(error instanceof VisitCreateResponseError)) throw error;
      responseError = error;
    }
    const ce = ue(c?.visitCreate);
    newGid = responseError?.gid ?? c?.visitCreate?.createdVisits?.[0]?.id;
    createdRead = c?.visitCreate?.createdVisits?.[0] ?? null;
    if (newGid) {
      const { data: recorded, error: recordError } = await db.from("jobber_visit_create_claims")
        .update({ jobber_gid: newGid }).eq("visit_id", visitId).eq("attempt_id", attemptId)
        .select("visit_id").maybeSingle();
      if (recordError || !recorded) {
        await flag(visitId, "link_write_failed", `${newGid}: could not record Jobber create result`);
        throw new Error(`could not record created Jobber visit ${newGid}`);
      }
    }
    if (responseError) {
      releaseClaim = responseError.rejectedBeforeExecution;
      throw responseError;
    }
    if (ce) {
      // An explicit empty create result with validation errors can be retried
      // after the data is fixed. Missing results and partial creates stay claimed.
      releaseClaim = Array.isArray(c.visitCreate.createdVisits) && c.visitCreate.createdVisits.length === 0;
      await flag(visitId, "create_error", ce);
      throw new Error(`visitCreate: ${ce}`);
    }
    if (!newGid) throw new Error("visitCreate returned no visit id");
    // An inbound writer may already own the GID. linkVisit verifies ownership;
    // on failure retain the claim and GID without deleting a potentially linked visit.
    await linkVisit(visitId, newGid);
    releaseClaim = true;
  } finally {
    if (releaseClaim) {
      try {
        const { error } = await db.from("jobber_visit_create_claims").delete()
          .eq("visit_id", visitId).eq("attempt_id", attemptId);
        if (error) console.error("[push] could not release Jobber visit create claim", visitId);
      } catch {
        console.error("[push] could not release Jobber visit create claim", visitId);
      }
    }
  }
  // Acknowledge only after the returned Jobber GID is linked to this visit.
  // A route visit's ack and sent record are its PLACE (#255); a route place Jobber did not confirm stays 'pending'.
  await recordJobberScheduleAck(visitId, newGid, slot ? { start_at: slot.slot_start, end_at: slot.slot_end } : visit, sched);
  const cdiff = scheduleDiff(sched, createdRead);
  if (cdiff) console.log(`[push] create read-back differs for visit ${visitId}${slot ? "" : " (log only)"}: ${cdiff}`);
  const sentOk = cdiff ? false : await recordScheduleSent(visitId, visit, sched, slot);
  await clearFlag(visitId);
  await syncVisitLineItems(token, visit, newGid, false);
  await stripInheritedLineItemsFixedPrice(token, job.gid, newGid);
  console.log(`[push] created Jobber visit ${newGid} on job ${job.gid} (our visit ${visitId})`);
  if ((slot && (!sentOk || cdiff === null)) || await placeMoved(visitId, visit, slot)) return { ok: true, created: newGid, stillPending: true };
  return { ok: true, created: newGid };
}

function bearerRole(req: Request): string | null {
  if (isSecretKeyCaller(req)) return "service_role"; // a secret key (2026-10-23, legacy-keys plan)
  const m = (req.headers.get("authorization") || "").match(/^Bearer (.+)$/);
  if (!m) return null;
  try { return JSON.parse(atob(m[1].split(".")[1])).role ?? null; } catch { return null; }
}

Deno.serve(async (req) => {
  // auth: require a service_role JWT. Deployed with verify_jwt=true so the gateway
  // verifies the signature; we additionally require role=service_role so the public
  // anon key cannot invoke this. The DB trigger sends the service_role key.
  if (bearerRole(req) !== "service_role") return new Response("forbidden", { status: 403 });
  let body: any;
  try { body = await req.json(); } catch { return new Response("bad json", { status: 400 }); }
  const op = String(body.op || "upsert");
  const visitId = Number(body.visit_id);
  if (!visitId) return new Response("missing visit_id", { status: 400 });
  try {
    const res = await handle(op, visitId, body.jobber_gid, Array.isArray(body.changed) ? body.changed : undefined);
    if ("createPending" in res && res.createPending) {
      return Response.json({ ok: false, error: "Jobber visit creation already claimed" }, { status: 409 });
    }
    // sync_state confirmation (Calendar↔Jobber "no success unless Jobber confirms"): mark 'confirmed'
    // when the visit reached its settled state — pushed/updated/created, OR legitimately nothing-to-do
    // (beyond-horizon DB-only / no link to delete). Mark 'failed' when we could NOT settle it
    // (no job match / create error / a thrown error). A sync_state-only UPDATE does not re-fire the
    // push trigger (its WHEN watches visit_date/start_at/title/..., never sync_state) so no loop.
    // #255 P10: a night route visit whose place moved while this ran stays 'pending' (the 3-minute net re-sends it).
    if ((res as any)?.stillPending) {
      await db.from("visits").update({ sync_state: "pending" }).eq("id", visitId);
      return new Response(JSON.stringify(res), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const settled = res?.ok === true && !res?.flagged;
    // Resolve any stale flag once the visit actually settles (added 2026-07-28). Without this, a flag
    // written by an earlier failed attempt survives a later success, and ops.v_calendar_push_health
    // (which filters resolved_at IS NULL) keeps showing 'push_failed' for a visit that is now fine.
    // clearFlag was previously called on the create path only, so every other success leaked one.
    if (settled) await clearFlag(visitId);
    await db.from("visits").update({ sync_state: settled ? "confirmed" : "failed" }).eq("id", visitId);
    return new Response(JSON.stringify(res), { status: 200, headers: { "Content-Type": "application/json" } });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[push] FATAL visit ${visitId}:`, msg);
    // Record WHY (added 2026-07-28). Previously this path set sync_state='failed' and nothing else, so
    // an unanticipated failure — a Jobber 5xx, a network drop, an auth blip — produced a visit flagged
    // 'not_in_jobber' in the Calendar with reason NULL and detail NULL, and the actual error existed
    // only in an edge log nobody reads. That is exactly what happened to visits 7409/7410 on
    // 2026-07-28 during a ~25-minute Jobber failure window: two visits stuck, cause unrecoverable
    // after the fact. Deliberately BEFORE the sync_state write so the reason exists by the time the
    // 'failed' state is visible.
    await flagIfNone(visitId, "push_exception", msg.slice(0, 500));
    await db.from("visits").update({ sync_state: "failed" }).eq("id", visitId);
    return new Response(JSON.stringify({ ok: false, error: msg }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
});
