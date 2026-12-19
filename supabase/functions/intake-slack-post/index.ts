// intake-slack-post: the Slack post when an intake form comes back, and when a Site file version waits for approval.
// Fred, 2026-11-05 (office training film): "Build a Slack post first", then from the mockups "go with option B short": a header
// and two lines, the reader opens the link for the rest. Never tags the person who made the version.
// WHO IS TAGGED (Trello #218, 2026-11-17): every person who can approve a Site file today, as the database returns them in
// `approvers` (the HR App's switch "Approve site files", minus the maker of the version), mapped by email to a Slack tag. Fred:
// "tag the persons who can approve the form (also remember to include the links on the notification so they can just click
// on it and it opens the submitted review)". Until then only Diego and Serena were tagged; that list is now the fallback for
// a database that does not send `approvers`. An approver with no Slack id here is named in plain text, never dropped.
// Shape and rules: docs/reference/slack-notifications.md.
//
// WHO CALLS IT: only the database. public.trg_slack_event_request (triggers zz_slack_form_back on public.property_intakes
// and zz_slack_version_waiting on public.property_pages) queues the call through pg_net, in the same transaction as the
// form or the version. So intake-submit, the public no-login function, is NOT changed and holds no Slack token, and a
// rolled-back write posts nothing. Whatever happens here, the form or the version is already saved.
//
// POSTS ONCE: public.fn_slack_event_claim inserts (kind, id) into public.slack_event_posts first; a second delivery of the
// same event finds the row and posts nothing. A Slack failure is written on that row and NEVER retried (the guide's
// section 5: an unreadable answer may mean it posted). public.fn_notification_health_items lists any event with no
// posted_at from 15 minutes on, in Fred's health email.
//
// NO CODES: the message is built only from the named keys public.fn_slack_event_claim returns. That function never reads
// a lock box code, a gate code, a form's answers, a link code or a version's content. Links use the form's and the
// property's id, never a code.
//
// A COLLECTOR TYPES THEIR OWN NAME on a public form, so it is escaped, its line breaks collapsed, and the sections are
// verbatim: "<!channel>", a bare @here or a pasted URL stay plain text, and a name cannot forge a line of the post.
//
// THE THIRD MESSAGE (Trello #263, 2026-12-10) is the Field Portal's: one connection tried 20 different wrong client codes in a day and
// was stopped until the next (trigger zz_slack_portal_stopped on customer.stopped_visitors). Same queue, same claim, its own name and icon.
// The codes are what a stranger typed, so they are escaped like a typed name. The address is never sent here. Tags nobody.
//
// THE FOURTH MESSAGE (Trello #278 stage 6, Fred's pick N1, 2026-12-10) is OFF since 2026-12-11, before it ever ran: Fred, on the built screens, "i like it all besides
// the Slack notifications". Its timer late-forms-post is gone (migration 2026-12-11_0153); the code below stays unused (kind forms_late), and so does the line a form
// that came in after the page went live had on its own post. The Late filter in Forms and "New answers" in the Page Builder list say it instead.
//
// THE FIFTH MESSAGE (Fred, 2026-12-19: "send a notification on the Ops Portal notification bell and in the Slack apps notifications tagging
// me") is the Visit Calendar's: Jobber refused a visit's change until the automatic retry stopped (triggers zz_slack_jobber_refused and
// zz_slack_jobber_refused_new on public.visit_sync_flags). ref_id is the VISIT; it may post again when the visit is refused again later.
// Tags Fred only. The reason is our own word (`why`), never Jobber's raw answer. The bell counts the same list (jobber_refused).
//
// AUTH: verify_jwt=true PLUS an in-handler service_role gate.
// Body: { kind: "form_back"|"version_waiting"|"portal_stopped"|"forms_late"|"jobber_refused", id: number, dry_run?: boolean, post_test?: boolean }
//   dry_run returns the message and writes nothing. post_test lets a test client's event post once, marked [TEST]; only a
//   holder of the server key can ask for it, and it cannot mark a real client's event as a test (the database decides).
//   Without post_test a test client's event posts nothing, so the collector's live test scripts stay out of the channel.
// Check: node scripts/checks/intake_slack_post.mjs (runs this file against stubs).

import { slackHeader, slackIdentity, slackSections } from "../_shared/slack-notify.ts";
import { isSecretKeyCaller } from "../_shared/service-caller.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CHANNEL = "C0BJYHQKZM1"; // #apps-notifications
const PLANNER = "https://planner.unclogme.app";
const CALENDAR = "https://ops.unclogme.app/calendar";
// Never on a test; never the person who made the version, who cannot approve their own.
// Slack ids by staff email (looked up in Slack 2026-11-17). A new approver gets a line here; until then they are named.
const SLACK_IDS: Record<string, string> = {
  "aaron@unclogme.com": "U0AMVRCEBHP",
  "contact@unclogme.com": "U0AL9JZ4V7C", // Diego
  "fred@ayache.com": "U0AN9B9MVHN",
  "serena@unclogme.com": "U0BKM57UPSS",
  "yannick@ayache.com": "U0AL2N6NMBM",
};
// Used only when the database sends no `approvers` (the body of 2026-11-05).
const FALLBACK = [{ name: "Diego", email: "contact@unclogme.com" }, { name: "Serena Natali", email: "serena@unclogme.com" }];

type Facts = {
  kind: "form_back" | "version_waiting" | "portal_stopped" | "forms_late" | "jobber_refused"; ref_id: number; test: boolean;
  client_code: string | null; client_name: string | null; address: string | null; city: string | null;
  who: string | null;
  approvers?: { email: string; name: string }[];
  // form_back
  status?: string | null; answered?: number | null; of?: number | null; photos?: number | null;
  // Trello #278: only for a part of a survey split between people. part: its place in the form, not the order they come in.
  part?: number; parts?: number; parts_in?: number;
  // how many blank answers this part was asked again for (0 = an ordinary part)
  blanks?: number | null;
  // forms_late
  late_in_all?: number; forms?: { intake_id: number; survey_id: number | null; client_code: string | null; people: string[]; due: string }[];
  // version_waiting
  property_id?: number; version?: number; restored_from?: number | null; live_version?: number | null;
  // portal_stopped
  stopped_at?: string; codes?: string[];
  // jobber_refused
  visit_date?: string; start_at?: string | null; truck?: string | null; why?: string; tries?: number;
};

const json = (p: unknown, status = 200) =>
  new Response(JSON.stringify(p), { status, headers: { "Content-Type": "application/json" } });

function bearerRole(req: Request): string | null {
  if (isSecretKeyCaller(req)) return "service_role";
  try {
    const tok = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    return JSON.parse(atob(tok.split(".")[1] ?? ""))?.role ?? null;
  } catch { return null; }
}

// the guide's rule 9
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const oneLine = (t: string | null | undefined) => String(t ?? "").replace(/\s+/g, " ").trim();
const clean = (t: string | null | undefined, missing: string) => esc(oneLine(t) || missing);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
// a date with no time stays that date; a moment is told in ET
const day = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${d}T12:00:00Z`));

// Why Jobber did not take it, and what to do, by our own word for it (public.fn_jobber_refused_visits).
const REFUSED: Record<string, [string, string]> = {
  busy: ["Jobber was busy with the same job every time.", "Open the visit and press Retry sync."],
  gone: ["Jobber says it no longer has this visit.", "Look for the visit in Jobber, then open it here and press Retry sync."],
  duplicate: ["It looks like a second copy of another visit that day.", "Check Jobber first, then open the visit here."],
  data: ["Something on the visit has to be corrected first.", "Open the visit: the yellow box says what."],
  other: ["Jobber did not give a clear reason.", "Open the visit and press Retry sync."],
};

function buildPost(f: Facts): { header: string; message: string; text: string } {
  const tag = f.test ? "[TEST] " : "";
  if (f.kind === "portal_stopped") {
    const at = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const codes = (f.codes ?? []).map((c) => esc(oneLine(c).toUpperCase()));
    const more = codes.length > 5 ? ` and ${codes.length - 5} more` : "";
    return {
      header: "🔒 Field Portal: too many wrong codes",
      message: `🔒 ${tag}*Someone tried ${codes.length} wrong client codes today*: the Field Portal stopped answering that connection until tomorrow.\n*Time:* ${f.stopped_at ? `${at.format(new Date(f.stopped_at))} ET` : "not recorded"}\n*Codes tried:* ${codes.slice(0, 5).join(", ") || "not recorded"}${more}\nNothing to do, unless a client calls because their portal does not open. Then tell Fred.`,
      text: `🔒 ${tag}Field Portal: someone tried ${codes.length} wrong client codes and was stopped until tomorrow`,
    };
  }
  if (f.kind === "jobber_refused") {
    const name = `${clean(f.client_code, "no code")} ${clean(f.client_name, "no name")}`;
    const when = f.start_at
      ? `${new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(f.start_at))} ET`
      : `${day(f.visit_date!)}, any time`;
    const [why, todo] = REFUSED[f.why ?? "other"] ?? REFUSED.other;
    const tried = Number(f.tries) > 1 ? `We tried ${f.tries} times and stopped.` : "We stopped trying.";
    return {
      header: "⚠️ A change did not reach Jobber",
      message: `⚠️ ${tag}${f.test ? "" : `<@${SLACK_IDS["fred@ayache.com"]}> `}*<${CALENDAR}?visit=${f.ref_id}&date=${f.visit_date}|${name}>*: the last change to this visit is on our Calendar, not in Jobber. ${tried}\n*Visit:* ${when}, ${clean(f.truck, "no truck yet")}\n*Why:* ${why}\n*What to do:* ${todo}`,
      text: `⚠️ ${tag}A change did not reach Jobber: ${name}, visit of ${day(f.visit_date!)}`,
    };
  }
  if (f.kind === "forms_late") {
    const forms = f.forms ?? [], n = new Set(forms.map((x) => x.survey_id ?? x.intake_id)).size;
    const days = [...new Set(forms.map((x) => x.due))].sort();
    const title = days.length === 1 ? `${plural(n, "site survey")} ${n === 1 ? "was" : "were"} due ${day(days[0])} and ${n === 1 ? "is" : "are"} not in` : `${plural(n, "site survey")} ${n === 1 ? "is" : "are"} late`;
    const by = new Map<string, typeof forms>();
    for (const x of forms) { const k = x.people.map(oneLine).filter(Boolean).join(", ") || "Nobody picked"; by.set(k, [...(by.get(k) ?? []), x]); }
    const lines = [...by].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
      .map(([people, list]) => `*${esc(people)}* · ${list.length}: ${list.slice(0, 40).map((x) => `<${PLANNER}/forms/${x.intake_id}|${clean(x.client_code, "no code")}>`).join(", ")}${list.length > 40 ? ` and ${list.length - 40} more` : ""}`);
    const all = Number(f.late_in_all) > n ? `See all ${f.late_in_all} late surveys` : "Open the late surveys";
    return {
      header: `⏰ ${title}`,
      message: `${tag}${lines.join("\n")}\n<${PLANNER}/forms?show=late|${all}> to give one to someone else or cancel it. To change its day, move its task in the Calendar.`,
      text: `⏰ ${tag}${title}`,
    };
  }
  const who = clean(f.who, "someone");
  const subject = `${clean(f.client_code, "no code")} ${clean(f.client_name, "no name")}`;
  const place = [f.address, f.city].map(oneLine).filter(Boolean).join(", ");
  const where = place ? `, ${esc(place)}` : "";
  // The database already leaves out the maker of a version. A form's collector types their own name, so a person is left out
  // when the first word of what was typed is their first name (Serena on her own form).
  const first = (t: string | null | undefined) => oneLine(t).split(" ")[0].toLowerCase();
  const people = Array.isArray(f.approvers) ? f.approvers : FALLBACK;
  const mentions = f.test ? "" : people
    .filter((p) => !(f.who && first(p.name) && first(p.name) === first(f.who)))
    .map((p) => (SLACK_IDS[String(p.email).toLowerCase()] ? `<@${SLACK_IDS[String(p.email).toLowerCase()]}> ` : `${clean(p.name, "someone")} `))
    .join("");

  if (f.kind === "form_back") {
    const url = `${PLANNER}/forms/${f.ref_id}`;
    // the same words as the card on the Forms list, from the same view. A count that could not be read is left out (rule 5).
    const counts = f.answered == null || f.of == null || f.photos == null ? "" : ` · ${f.answered} of ${f.of} answered · ${plural(f.photos, "photo")}`;
    // a part says how many are still out, so nobody starts building thinking it is all there; the status and counts are the part's
    const left = Number(f.parts) > 1 ? Number(f.parts) - Number(f.parts_in) : null;
    const which = Number(f.blanks) > 0 ? (f.blanks === 1 ? "the blank answer" : `the ${f.blanks} blank answers`) : `part ${f.part} of ${f.parts}`;
    const part = left === null ? "" : ` · ${which}, ${left > 0 ? `${plural(left, "part")} still out` : "the survey is all in"}`;
    return {
      header: "📨 Intake form back",
      message: `📨 ${tag}${mentions}*<${url}|${subject}>*${where}\n${who}${part} · ${clean(f.status, "not read")}${counts}`,
      text: `📨 ${tag}Intake form back: ${subject}, from ${who}`,
    };
  }

  // ?review=N opens that version's review on the page (Picture Planner reads it; a page that does not yet only opens the property).
  const url = `${PLANNER}/property/${f.property_id}?review=${f.version}`;
  const parts = [who, `version ${f.version}`, f.live_version ? `version ${f.live_version} is live` : "nothing live yet"];
  if (f.restored_from) parts.push(`restored from version ${f.restored_from}`);
  return {
    header: "📄 Site file waiting for approval",
    message: `📄 ${tag}${mentions}*<${url}|${subject}>*${where}\n${parts.join(" · ")}`,
    text: `📄 ${tag}Site file waiting for approval: ${subject}, version ${f.version}, from ${who}`,
  };
}

const db = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json", "x-app-source": "intake-slack-post" };

async function claim(kind: string, id: number, postTest: boolean, dryRun: boolean) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/fn_slack_event_claim`, {
    method: "POST", headers: db,
    body: JSON.stringify({ p_kind: kind, p_id: id, p_post_test: postTest, p_dry_run: dryRun }),
  });
  if (!r.ok) throw new Error(`claim refused (${r.status})`);
  return await r.json();
}

// Writes the result on the claim row. Its own failure is only logged: the health item then lists the event.
async function record(kind: string, id: number, ts: string | null, error: string | null) {
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/slack_event_posts?event_kind=eq.${kind}&ref_id=eq.${id}`, {
      method: "PATCH", headers: db,
      body: JSON.stringify({ posted_at: error ? null : new Date().toISOString(), message_ts: ts, error }),
    });
  } catch (e) { console.error("record:", e instanceof Error ? e.message : String(e)); }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (bearerRole(req) !== "service_role") return json({ error: "service_role only" }, 403);
  const body = (await req.json().catch(() => null)) ?? {};
  const kind = body.kind, id = Number(body.id);
  if (!["form_back", "version_waiting", "portal_stopped", "forms_late", "jobber_refused"].includes(kind) || !Number.isSafeInteger(id) || id <= 0) {
    return json({ error: "kind and id required" }, 400);
  }
  const dryRun = body.dry_run === true;

  let facts: (Facts & { skip?: string }) | null;
  try { facts = await claim(kind, id, body.post_test === true, dryRun); }
  catch (e) { console.error("slack post:", e instanceof Error ? e.message : String(e)); return json({ posted: false, reason: "claim failed" }); }
  if (!facts || facts.skip) return json({ posted: false, reason: facts?.skip ?? "nothing returned" });

  const post = buildPost(facts);
  if (dryRun) return json({ dry_run: true, ...post });

  const token = Deno.env.get("SLACK_BOT_TOKEN");
  let ts: string | null = null, error: string | null = null;
  if (!token) error = "SLACK_BOT_TOKEN is not set";
  else {
    try {
      const as = kind === "portal_stopped" ? await slackIdentity(token, "Field Portal", "field-portal") : kind === "jobber_refused" ? await slackIdentity(token, "Visit Calendar", "visit-calendar") : await slackIdentity(token, "Picture Planner", "picture-planner");
      const r = await fetch("https://slack.com/api/chat.postMessage", {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          channel: CHANNEL, text: post.text,
          // verbatim here only, the helper is shared: <@U..> tags and <url|label> links still work, typed text is not parsed
          blocks: [slackHeader(post.header), ...slackSections(post.message).map((b: any) => ({ ...b, text: { ...b.text, verbatim: true } }))],
          unfurl_links: false, unfurl_media: false, ...as,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const j = await r.json().catch(() => null);
      if (j?.ok) ts = j.ts ?? null; else error = `Slack: ${j?.error ?? "the answer could not be read"}`;
    } catch (e) { error = `Slack: ${e instanceof Error ? e.message : String(e)}`; }
  }
  if (error) console.error("slack post:", error);
  await record(kind, id, ts, error);
  return json({ posted: !error, ts, reason: error }); // always 200: nothing retries this, and nobody is waiting on it
});
