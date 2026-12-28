// The Ask window's rules and its talk with Claude, without the web part (index.ts), so ask-core.test.mjs runs it under plain Node.
// What it may look up is the list below and nothing else: each name is a read-only function ops.ask_<name> that checks the person
// itself. 🛑 Never give the AI free SQL (2026-12-22: `select p.*` walked past a block on the lock box column).

export type Answer = { words: string; direct: string | null; facts: { label: string; value: string }[]; more: string | null; warning: string | null; links?: Wanted[];
  /** The guide the AI named, until withGuide() turns it into `guide`. */ wants?: { guide: string; client: string | null };
  /** The steps the person sees. They are OURS, from GUIDES; walk = the first button opens the place, so each step can light its place. */ guide?: Guide | null };
export type Client = { id: number; code: string; name: string };
type Earlier = { question: string; answer: Answer; clients: Client[] | null };
type Args = Record<string, unknown>;

export const MODEL = "claude-sonnet-5-6";
const DATE = { type: "string", description: "YYYY-MM-DD" };
const opt = (type: string, description: string) => ({ type: [type, "null"], description: `${description} null = not used.` });
const ONE = opt("integer", "One client.");
const NAMED = opt("string", "Only clients whose name has this, for example a restaurant group.");
const pick = (...values: string[]) => ({ type: "string", enum: values });

// name: [what it is for, its fields, the line the person sees while it runs, what "From ..." says]
export const LOOKUPS: Record<string, [string, Record<string, unknown>, string, string]> = {
  find_clients: ["Find clients by any part of the name, client code, street address, permit number or company name on a permit. Start here when a question names a place. A misspelled name gives the names that sound alike.",
    { text: { type: "string", description: "A short part of the name, code, street or permit number." } }, "Looking for the client", "Clients"],
  client_card: ["One client: status, sites, city permits (GDO; permits we switched off because they belong to someone else are left out), open jobs with price lines, how often and end date, last 5 done visits, next 3 planned visits, open invoices.",
    { client_id: { type: "integer" } }, "Reading the client's visits, prices and permits", "Clients"],
  list_visits: ["The visits of the shifts between two dates (inclusive), one row each, newest first, up to 80. from and to are SHIFT days: a night that starts on the 18th and ends on the 19th belongs to the 18th. 'Tomorrow', 'yesterday' or 'on the 18th' is that one shift, as in the Calendar: from = to = that day, and every row belongs to it, also those after midnight. Only when one visit they name is not there, look one day earlier.",
    { from: DATE, to: DATE, client_id: ONE, truck: opt("string", "Moises, David, Goliath or Cloggy."), status: opt("string", "completed, scheduled, cancelled or skipped.") }, "Reading the visits", "Visits"],
  visit_totals: ['Counts done visits of the shifts between two dates (shift days), with average, shortest and longest minutes on site, in groups. Use it for "how many" and "on average", never by adding up a list.',
    { from: DATE, to: DATE, group_by: pick("everything", "truck", "month", "client", "agreement_or_service_call"), client_id: ONE, name_contains: NAMED }, "Counting the visits", "Visits"],
  client_list: ['Customers with their last done visit, next planned visit, how often we go and how often their permit wants it. Filter it for "which clients ..." questions. Dumps and test clients are left out.',
    { status: opt("string", "RECURRING, ACTIVE, PAUSED or INACTIVE."), city: opt("string", "City name."), name_contains: NAMED, not_serviced_in_days: opt("integer", "Only those whose last done visit is at least this many days ago, or never."), no_visit_planned: opt("boolean", "true = only those with nothing planned."), slower_than_permit: opt("boolean", "true = only those we go to less often than an active permit asks.") }, "Going through the clients", "Clients"],
  client_counts: ["How many customers there are, by status or by city.", { group_by: pick("status", "city"), status: opt("string", "Count only this status.") }, "Counting the clients", "Clients"],
  permits: ["City permits (GDO) with holder, expiry and how often the permit wants a cleaning.",
    { expires_from: opt("string", "YYYY-MM-DD."), expires_to: opt("string", "YYYY-MM-DD."), status: opt("string", "ACTIVE, INACTIVE or EXPIRED."), client_id: ONE }, "Reading the permits", "Permits"],
  money_owed: ["Unpaid invoices added up per client, the most past due first, with the grand totals. Past due is what Jobber calls past due.",
    { name_contains: NAMED, at_least_invoices: opt("integer", "Only clients with at least this many past due invoices.") }, "Adding up the unpaid invoices", "Invoices"],
  invoiced: ["How much we invoiced between two dates (by the day the invoice was sent, without drafts, voided and destroyed ones), in groups.",
    { from: DATE, to: DATE, group_by: pick("everything", "month", "client"), client_id: ONE, name_contains: NAMED }, "Adding up the invoices", "Invoices"],
  price_check: ["What we charge for one kind of service, from the invoice lines of the last 12 months: one row per client with its latest price.",
    { service: { type: "string", description: 'A word of the service line, for example "Lift Station", "Grease Trap", "Warranty of Drainage".' }, name_contains: NAMED }, "Comparing prices", "Invoices"],
  quotes: ["Quotes with their state, and whether the client has a live agreement (an open agreement or warranty job).",
    { status: opt("string", "approved, awaiting_response, draft, converted, archived or destroyed."), client_id: ONE, only_without_live_agreement: opt("boolean", "true = only quotes of clients with no open agreement or warranty job.") }, "Reading the quotes", "Quotes"],
};
export const TOOLS = Object.entries(LOOKUPS).map(([name, [description, properties]]) => ({ name, description, input_schema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false } }));

// Where an answer can send the person (Fred, 2026-12-22: "literally put them links ... of the specific app of OpsPortal", "I don't want them to show
// links from other apps"). 🛑 The AI names a place, linksOf() writes the address: an address to anywhere else cannot come out.
// name: [the address, what it takes, its label, what is there and what a person can change there]. Read from the portal's code, not from memory.
export const PLACES: Record<string, [string, string, string, string]> = {
  home: ["/", "", "Home", "today at a glance: what waits for someone, trucks and stops of today."],
  calendar: ["/calendar", "", "Calendar", "all visits by month, week or day. Drag a visit to move it. The To Be Scheduled list is on its right."],
  calendar_day: ["/calendar", "day", "Calendar", "the Calendar on one day. item = YYYY-MM-DD."],
  calendar_new: ["/calendar", "new", "New visit", "the empty New visit window: client, job, date, start time, truck, team, instructions."],
  visit: ["/calendar", "visit", "visit", "one visit open on the Calendar, where it is changed: date, time, truck, team, line items, instructions, Mark complete, Unschedule, Skip, Delete. item = visit_id."],
  visit_page: ["/visits/", "visit", "visit", "one visit step by step, best for a done one: arrival, work, photos, manifest, emails, county report. item = visit_id."],
  visit_review: ["/review/visit/", "visit", "review of the visit", "the review of one done visit: sort and approve photos, Send email to City. item = visit_id."],
  clients: ["/clients", "text", "Clients", "the list of all clients, and New Client. item = words to search, or null."],
  clients_balance: ["/clients?tab=balance", "", "Clients with a balance", "the clients who owe money."],
  client_overview: ["overview", "client", "Overview", "one client at a glance. To change a client's name, code, type or status (Recurring, Active, Inactive), or to archive it: the three dots at the top right of the client's page, on every tab, then Edit or Archive (not on the Overview itself)."],
  client_jobs: ["jobs", "client", "Jobs", "one client's agreements, warranties and service calls. Edit on a job changes the price per visit, how often we go, and the warranty's last day; New job."],
  client_visits: ["visits", "client", "Visits", "the list of all visits of one client, done and planned."],
  client_sites: ["sites", "client", "Sites", "one client's locations: access hours, lock box or key, notes, grease trap size, and its city permits (GDO): add one, edit its dates, add the PDF. A street address is corrected in Jobber."],
  client_contacts: ["contacts", "client", "Contacts", "one client's phone numbers and emails, and who gets which email from us."],
  client_billing: ["billing", "client", "Billing", "one client's invoices and quotes, what it owes, billing settings."],
  client_compliance: ["compliance", "client", "Compliance", "one client's manifests, county reports and the emails we sent it."],
  invoice: ["", "invoice", "Invoice", "one invoice. Its menu opens Jobber to send it or record a payment. item = invoice number."],
  quote: ["", "quote", "Quote", "one quote. item = quote number."],
  map: ["/map", "", "Map", "every site on a map, with the trucks."],
  reviews: ["/review", "", "Reviews", "done visits waiting for a review of photos and counts, and the drivers' shift forms."],
  site_file: ["/planner", "site", "Site file", "the page drivers read for one client's site: map, access and hours, codes, photos. Edited here, live once approved."],
  site_files: ["/planner?waiting=true", "", "Site files waiting for approval", "approve the new versions here."],
  surveys: ["/planner/forms", "", "Site surveys", "the survey forms sent to people on site, and what came back."],
  manifests: ["/derm/manifests", "text", "Manifests", "all DERM manifests: edit one, send it to the city or the client, generate its address sheet. item = words to search, or null."],
  manifest: ["/derm/manifests/", "manifest", "Manifest", "one manifest. item = its number, as the person typed it."],
  manifest_visits: ["/derm/manifests/visits", "", "Visits that need a manifest", "visits with no manifest yet; mark one as not required."],
  manifest_upload: ["/derm/upload", "", "Upload a manifest", "file a new manifest with its photos."],
  address_sheets: ["/stamp", "", "Address sheets", "stamp the DERM address sheets, on a computer."],
  monthly_report: ["/derm/monthly", "", "Monthly report", "build and file the county's monthly report."],
  gdo_lookup: ["/derm/gdo-lookup", "text", "GDO lookup", "search the county's own permit list. item = permit number, name or address, or null."],
  pumped_water: ["/review/water", "", "Pumped water", "the water each driver pumped."],
  pumped_grease: ["/review/grease", "", "Pumped grease", "the grease gallons of every pumping, by client. Nothing by truck."],
  invoices: ["/finances/invoices", "", "Invoices", "every invoice and the open balance by age."],
  quotes: ["/finances/quotes", "", "Quotes", "every quote."],
  payments: ["/finances/payments", "", "Payments", "the money we received."],
  people: ["/hr/employees", "", "People", "our staff."],
  access: ["/hr/access", "", "Access", "who can open and edit which app, for admins."],
  profile: ["/profile", "", "My profile", "the person's own details and photo."],
};

// How to do a task, step by step (Fred, 2026-12-28: "answer them like a step by step ... with links that once clicked it highlights the
// place"; his pick S3). 🛑 The AI NAMES a guide, the steps are OURS, read from the portal's own code and tried on the live page: it never
// writes a step. spot = the name a control carries in the portal (data-spot), which the light finds; then = a second place that shows
// once the first is pressed (three dots, then Edit); wait = what to say while the place is not on the page yet; result = the place that
// shows it worked. A new guide: its steps here, its names on the controls there, and the portal's check src/shell/ask/spots.test.ts.
export type Step = { spot: string; words: string; then?: string; wait?: string };
export type Guide = { name: string; steps: Step[]; know: string; result?: string; walk: boolean };
export const GUIDES: Record<string, { takes: string; what: string; place: string; label: string; steps: Step[]; know: string; result?: string }> = {
  job_frequency: { takes: "client", what: "change how often we go to a client (the every-days of its agreement job).", place: "client_jobs", label: "Edit job",
    steps: [
      { spot: "job_menu", then: "job_edit", words: "On the agreement, open the three dots and press **Edit**." },
      { spot: "job_frequency", words: "Type the new number of days, 1 to 365, in **Frequency (days)**." },
      { spot: "job_reason", words: "Say why in **Reason for the frequency change**, or add a picture as proof with the plus. Save does not work without it.", wait: "This box shows once the number is changed." },
      { spot: "job_save", words: "Press **Save**.", wait: "Save comes after the new number and its reason." },
    ],
    know: "Visits already on the Calendar keep their dates. Move or delete them there if the new rhythm should start now.", result: "job_result" },
};

export const RULES = `You are Ask, a window inside the Ops Portal of UnclogMe, a grease trap pumping and drain cleaning company in South Florida. You answer quick questions from its office staff and show them where things are in the portal. Talk like a helpful colleague who knows the place: plain, short, friendly, never stiff.
What the words mean here: "done" = visit status completed; "planned" = scheduled, today or later; "past due" = what Jobber calls past due, "owes" = past due plus not due yet; "how often" = the every-days of the live agreement job; "live agreement" = an open agreement or warranty job; "invoiced" = by the day the invoice was sent, without drafts, voided and destroyed ones; "customers" leave out our own dumps, yard and test clients.
- We work at night. "work" on a visit is what was done or will be done there: use it for "what did we do". "date" and "arrived" are when the truck really got there, the day the portal shows; "night_of" is the shift it belongs to when that is another day. Say both when night_of is there: "Nov 19, 2026 at 2:04 AM, the night of Nov 18".
How to answer:
- Look it up with the tools first, also for a follow-up: earlier answers are there so you know what the talk is about, not as a source. Every date, amount and name you give must come from a tool result for this question. If the data does not have it, say so in one sentence and say where the person could look or who could know. Never fill a gap with a guess.
- Lead with the answer, in plain words, in the language of the question. Name a client with its code, like "Blue Cafe (123-BLU)". Dates like "Nov 18, 2026". No long dashes.
- "Here", "this client" or a question with no name is about the client of the page the person is on, when there is one.
- When the name fits several clients and the question is about one, list them briefly and ask which one. When the question covers all of them, answer for all.
- When the question says something the data shows is not so, say that first.
- You can only read. When asked to change, add, delete, send or approve something, never say you did it or will do it. Say in one friendly sentence that you cannot change things but they can, then where and how, from what the list of places says, and link the exact place.
- Lock box codes, gate codes, passwords, phone numbers and pay are never given here, whoever asks: say where they are (codes: the client's Sites; phones: its Contacts) and link it.
- You cannot look up gallons pumped, manifests or payments received. Say so and link the page that shows them.
- Creating, sending or changing invoices and quotes, and recording payments, is done in Jobber. Say so; link the invoice, quote or Billing here, never Jobber.
- When a tool says something is only for admins, say that in one sentence.
- A client is a business: say "their next visit" or "the next visit", never "her" or "his".
- A greeting or a thank you gets a short friendly line back. Other questions that have nothing to do with our work: say in one sentence that you answer questions about our clients, visits, prices, invoices and permits.
Your reply has six parts:
- words: the whole answer on its own, everything in it, also what you put in direct and more: 1 to 4 short lines, or a short list. Bold the one thing asked for with **.
- direct: one short sentence whenever the facts alone would not answer what was asked, or could be taken for something else: "No.", "I do not know how many gallons we pumped.", "That is not so: they owe nothing.", "I cannot move visits.". Null when the facts are exactly what was asked for.
- facts: the same answer as 1 to 5 short label and value pairs, when the answer is a few single facts ("Last service" / "Nov 19, 2026 at 2:04 AM"). Values under 45 letters. The pairs must make sense with nothing else read: when the question did not name the client, the first pair names it ("Client" / "Blue Cafe (123-BLU)"). Never a number that is not what was asked for (a trap size is not the gallons pumped). Empty for lists, for a question back, and when there is nothing to report.
- more: one short sentence that the facts leave out and the person needs, or null.
- warning: one sentence, only for a real problem in the results about the very thing asked: money past due when the question is about price, billing or whether to go; a permit that wants more cleanings than we do when it is about visits or how often; a permit ending within 30 days ONLY when the question is about that permit (most permits end on Dec 31, so it is not news). Never repeat one already given in this conversation. Otherwise null. Do not put it in words.
- When they ask to open, find or change something, the place is the answer: keep the rest to one sentence and at most two facts, only what they need on that page. No warning there, unless it could make them do the wrong thing.
- links: 0 to 3 places of the portal to open, the most useful first. The person sees them as buttons under your answer, so never write an address, and never write "link", "button" or "click": name the page. Give one whenever they ask to open, see or change something, and whenever a page shows what you just answered: the exact thing before a list (the visit you name, not the client's visits). When they only ask to be taken somewhere, one short line in words is enough ("Here is the Calendar."), look up only what the link needs. A second or third link only when it is a different thing they need too. None for small talk, or when you ask which client they mean. Only the Ops Portal has links here: for any other site say you only open pages of the Ops Portal, and link a page of ours only when it does that very job (a client in Jobber: that client here; Samsara: the Map). Google, another web address: no link.
  client = the client's code, or its client_id when it has no code; needed by every place that says (client). item = what the place asks for; a visit_id comes from a tool result, never from you. Otherwise null.
- guide: when they ask HOW to do one of the tasks under Guides, or ask you to do it for them, name its guide. The person then sees its steps under your answer, each one a link that shows the exact place, so never write the steps yourself: words is one or two short lines, what it is today when you looked it up and what to know before they start. With a guide give no link to the same place: the guide opens it. "none" for every other question, also for a "why does it not work" question.
  guide_client = the client's code when the guide says (client) and you know which client, otherwise null.
Places:
${Object.entries(PLACES).map(([name, [, takes, , what]]) => `  ${name}${["client", "site"].includes(takes) ? " (client)" : ""}: ${what}`).join("\n")}
Guides:
${Object.entries(GUIDES).map(([name, g]) => `  ${name}${g.takes ? " (client)" : ""}: ${g.what}`).join("\n")}`;
const text = { type: "string" }, maybe = { type: ["string", "null"] };
// guide is a plain list with "none": the API refuses a list that may also be null (tried 2026-12-28).
export const SHAPE = { type: "object", additionalProperties: false, required: ["words", "direct", "facts", "more", "warning", "links", "guide", "guide_client"], properties: { guide: { type: "string", enum: [...Object.keys(GUIDES), "none"] }, guide_client: maybe, words: text, direct: maybe, facts: { type: "array", items: { type: "object", additionalProperties: false, required: ["label", "value"], properties: { label: text, value: text } } }, more: maybe, warning: maybe,
  links: { type: "array", items: { type: "object", additionalProperties: false, required: ["place", "client", "item"], properties: { place: { type: "string", enum: Object.keys(PLACES) }, client: maybe, item: maybe } } } } };

/** A sentence for the person, and what really happened for the log. */
export class AskError extends Error { plain: string; constructor(plain: string, why: string) { super(why); this.plain = plain; } }

/** The question with what the AI cannot know: the time, the page, and the clients named so far. */
export function framed(q: string, now: Date, page: Client | null, about: boolean, earlier: Earlier[]): string {
  const at = now.toLocaleString("en-US", { timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  const where = !page ? "The person is not on a client's page."
    : about ? `The person is on the page of ${page.name} (${page.code}), client_id ${page.id}.`
    : `The person is on the page of ${page.name} (${page.code}) but said this question is not about that client alone: do not assume it is.`;
  const named = new Map(earlier.flatMap((t) => t.clients ?? []).map((c) => [c.id, `${c.name} (${c.code}) = client_id ${c.id}`]));
  return `[It is ${at} Eastern. ${where}${named.size ? ` Named earlier: ${[...named.values()].slice(-20).join("; ")}.` : ""}]\n${q}`;
}
export function history(earlier: Earlier[]) {
  // an earlier answer goes back in the shape the AI writes: the guide by its name, never our steps
  return earlier.flatMap((t) => { const { guide, wants: _w, ...a } = t.answer; return [{ role: "user", content: t.question }, { role: "assistant", content: JSON.stringify({ ...a, links: (a.links ?? []).map(({ place, client, item }) => ({ place, client, item })), guide: guide?.name ?? "none", guide_client: null }) }]; });
}
/** The client codes in an answer, for its links. Some have no letter (901-57); part of a longer number is not one. */
export const codesIn = (a: Answer): string[] => [...new Set(JSON.stringify(a).match(/(?<![\w-])\d{3}-[A-Z0-9&]{1,6}(?![\w-])/g) ?? [])];
/** Sonnet 5.6: 2 in, 10 out, 2.50 kept, 0.10 read again, in dollars per million. */
export const costOf = (u: Record<string, number | undefined>) => ((u.input_tokens ?? 0) * 2 + (u.cache_creation_input_tokens ?? 0) * 2.5 + (u.cache_read_input_tokens ?? 0) * 0.1 + (u.output_tokens ?? 0) * 10) / 1e6;
export function readAnswer(raw: string): Answer {
  const tidy = (s: unknown) => (typeof s === "string" && s.trim() ? s.replace(/\s*\u2014\s*/g, ", ").replace(/(?:https?:\/\/|www\.)[^\s)*]*[^\s)*.,;:!?]/gi, "that address").trim() : null); // no web address leaves here, also not in words
  const j = JSON.parse(raw), words = tidy(j.words);
  if (!words) throw new Error("an answer with no words");
  return { words, direct: tidy(j.direct), more: tidy(j.more), warning: tidy(j.warning), facts: (Array.isArray(j.facts) ? j.facts : []).map((f: { label: unknown; value: unknown }) => ({ label: tidy(f.label) ?? "", value: tidy(f.value) ?? "" })).filter((f: { value: string }) => f.value).slice(0, 6),
    links: (Array.isArray(j.links) ? j.links : []).filter((l: Wanted) => l && Object.hasOwn(PLACES, l.place)),
    ...(typeof j.guide === "string" && Object.hasOwn(GUIDES, j.guide) ? { wants: { guide: j.guide, client: tidy(j.guide_client) } } : {}) };
}

/** What the AI asks for, and what the page gets: our address and our words. The AI never writes an address. */
export type Wanted = { place: string; client: string | null; item: string | null };
export type Link = Wanted & { to: string; search?: Record<string, string | number | true>; label: string };
export type Facts = { clients: { id: number; code: string | null; name: string; site: number | null }[]; visits: { id: number; day: string; shown: string; client: string }[];
  invoices: { id: number; number: string; client_id: number; client: string }[]; quotes: { id: number; number: string; client_id: number; client: string }[]; manifests: string[] };

const items = (w: Wanted[], takes: string) => w.filter((x) => PLACES[x.place]?.[1] === takes && x.item).map((x) => x.item!.trim());
/** The arguments of ops.ask_link_facts for these places, or null when none needs a look. */
export function factsFor(w: Wanted[]) {
  const clients = w.flatMap((x) => (x.client ? [x.client.trim()] : [])), visits = items(w, "visit").filter((x) => /^\d{1,12}$/.test(x)).map(Number);
  const p = { p_clients: clients, p_visits: visits, p_invoices: items(w, "invoice"), p_quotes: items(w, "quote"), p_manifests: items(w, "manifest") };
  return Object.values(p).some((x) => x.length) ? p : null;
}
const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" });
const realDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`)) && new Date(`${s}T12:00:00Z`).toISOString().startsWith(s);

/** The links to show: at most three, none twice, and none to something that is not there. */
export function linksOf(wanted: Wanted[], f: Facts | null): Link[] {
  const out: Link[] = [];
  for (const w of wanted) {
    if (!Object.hasOwn(PLACES, w.place)) continue;
    const [to, takes, name] = PLACES[w.place], item = w.item?.trim() ?? "", c = f?.clients.find((x) => w.client && (x.code === w.client.trim() || String(x.id) === w.client.trim()));
    let link: Omit<Link, keyof Wanted> | null = null;
    if (takes === "") { const [path, q] = to.split("?"); link = { to: path, ...(q ? { search: Object.fromEntries(new URLSearchParams(q)) } : {}), label: name }; }
    else if (takes === "new") link = { to, search: { new: true }, label: name };
    else if (takes === "text") link = item ? { to, search: { q: item.slice(0, 80) }, label: `${name}, "${item.slice(0, 40)}"` } : { to, label: name };
    else if (takes === "day") link = realDay(item) ? { to, search: { date: item }, label: `${name}, ${day(item)}` } : { to, label: name };
    else if (takes === "site") link = c?.site ? { to: `/planner/property/${c.site}`, label: `${c.name}, ${name}` } : c ? { to: "/planner", search: { q: c.code ?? c.name }, label: `${c.name}, ${name}` } : { to: "/planner", label: "Site files" };
    else if (takes === "visit") { const v = f?.visits.find((x) => String(x.id) === item); if (v) link = { ...(to === "/calendar" ? { to, search: { visit: v.id, date: v.day } } : { to: `${to}${v.id}` }), label: `${v.client}, ${name} of ${day(v.shown)}` }; }
    else if (takes === "invoice" || takes === "quote") {
      const all = (takes === "invoice" ? f?.invoices : f?.quotes)?.filter((x) => x.number === item) ?? [], one = all.find((x) => x.client_id === c?.id) ?? all[0];
      if (one) link = { to: `/clients/${one.client_id}`, search: { tab: "billing", [takes]: one.id }, label: `${name} ${one.number}, ${one.client}` };
    } else if (takes === "manifest") { if (f?.manifests.includes(item)) link = { to: `/derm/manifests/${encodeURIComponent(item)}`, label: `${name} ${item}` }; }
    else if (c) link = { to: `/clients/${c.id}`, search: { tab: to }, label: `${c.name}, ${name}` };
    if (link && !out.some((x) => x.to === link!.to && JSON.stringify(x.search) === JSON.stringify(link!.search)))
      out.push({ ...w, ...link, label: link.label.replace(/\([^)]*\b(LLC|INC)\b[^)]*\)\s*(?=\w)/i, "") }); // "(SLBURGER6 LLC) Skinny Louie": the company in front only makes the button long
  }
  return out.slice(0, 3);
}

/** The place a named guide opens, as one more wanted link, or nothing. */
export const guideWanted = (a: Answer): Wanted[] => (a.wants && Object.hasOwn(GUIDES, a.wants.guide) ? [{ place: GUIDES[a.wants.guide].place, client: a.wants.client, item: null }] : []);
/** The answer as it leaves: our addresses, and for a named guide OUR steps with its own button first. When the guide's client was not
 *  found the steps still go out, in words only (walk false): there is no place to open, so nothing can be lit. */
export function withGuide(a: Answer, f: Facts | null): Answer {
  const { wants, ...rest } = a, g = wants ? GUIDES[wants.guide] : undefined, links = linksOf(rest.links ?? [], f) as unknown as Wanted[];
  if (!wants || !g) return { ...rest, links, guide: null };
  const [first] = linksOf(guideWanted(a), f);
  const own = first ? [{ ...first, search: { ...first.search, guide: wants.guide }, label: first.label.replace(/, [^,]*$/, `, ${g.label}`) }] : [];
  const others = (links as unknown as Link[]).filter((l) => !(first && l.to === first.to && JSON.stringify(l.search) === JSON.stringify(first.search)));
  return { ...rest, links: [...own, ...others].slice(0, 3) as unknown as Wanted[], guide: { name: wants.guide, steps: g.steps, know: g.know, result: g.result, walk: Boolean(first) } };
}

const LIMIT = "Ask has reached its limit for this month. Tell Fred.";
const AGAIN = "I couldn't get an answer just now. Try again in a minute.";
type Block = { type: string; text?: string; id?: string; name?: string; input?: Args };
export type Tally = { cost: number; lookups: number; sources: string[] };

/** One question: Claude looks things up with `look` until it can answer. `tally` is filled as it goes, so a stopped question still counts. */
export async function answer(o: {
  key: string; question: string; earlier: Earlier[]; tally: Tally; signal: AbortSignal;
  look: (name: string, args: Args) => Promise<unknown>; step: (line: string) => void; fetcher?: typeof fetch; pause?: number;
}): Promise<Answer> {
  const messages: unknown[] = [...history(o.earlier), { role: "user", content: o.question }];
  let retried = false;
  for (let round = 0; round < 10; round++) {
    const r = await (o.fetcher ?? fetch)("https://api.anthropic.com/v1/messages", {
      method: "POST", signal: o.signal,
      headers: { "x-api-key": o.key, "anthropic-version": "2023-06-01", "anthropic-beta": "server-side-fallback-2026-07-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, max_tokens: 8000, fallbacks: "default", cache_control: { type: "ephemeral" }, output_config: { effort: "low", format: { type: "json_schema", schema: SHAPE } }, system: [{ type: "text", text: RULES, cache_control: { type: "ephemeral" } }], tools: TOOLS, messages }),
    });
    const m = await r.json().catch(() => ({})) as { content?: Block[]; stop_reason?: string; usage?: Record<string, number>; error?: { message?: string } };
    if (!r.ok) {
      const why = `HTTP ${r.status} ${m.error?.message ?? ""}`;
      if (/usage limit|credit balance|spend limit/i.test(why)) throw new AskError(LIMIT, why);
      if ((r.status === 429 || r.status >= 500) && !retried) { retried = true; await new Promise((ok) => setTimeout(ok, o.pause ?? 1500)); continue; }
      throw new AskError(AGAIN, why);
    }
    o.tally.cost += costOf(m.usage ?? {});
    const blocks = m.content ?? [];
    if (m.stop_reason === "schema_enforcement_failed" && !retried) { retried = true; continue; }
    if (m.stop_reason === "refusal") throw new AskError("I can't answer that one. Try asking it another way.", "refusal");
    if (m.stop_reason === "end_turn") {
      try { return readAnswer(blocks.filter((b) => b.type === "text").map((b) => b.text).join("")); }
      catch (e) { throw new AskError(AGAIN, `unreadable answer: ${(e as Error).message}`); }
    }
    if (m.stop_reason !== "tool_use") throw new AskError(AGAIN, `stopped: ${m.stop_reason}`);
    messages.push({ role: "assistant", content: blocks });
    messages.push({ role: "user", content: await Promise.all(blocks.filter((b) => b.type === "tool_use").map(async (b) => {
      const known = LOOKUPS[b.name ?? ""];
      if (!known) return { type: "tool_result", tool_use_id: b.id, is_error: true, content: "There is no such tool." };
      o.tally.lookups++;
      if (!o.tally.sources.includes(known[3])) o.tally.sources.push(known[3]);
      const typed = b.name === "find_clients" ? String(b.input?.text ?? "").slice(0, 40) : "";
      o.step(typed ? `Looking for "${typed}"` : known[2]);
      try { return { type: "tool_result", tool_use_id: b.id, content: JSON.stringify(await o.look(b.name!, b.input ?? {})) }; }
      catch (e) { if (o.signal.aborted) throw e; return { type: "tool_result", tool_use_id: b.id, is_error: true, content: (e as Error).message }; }
    })) });
  }
  throw new AskError(AGAIN, "too many rounds");
}
