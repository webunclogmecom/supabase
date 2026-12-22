// The Ask window's rules and its talk with Claude, without the web part (index.ts), so ask-core.test.mjs runs it under plain Node.
// What it may look up is the list below and nothing else: each name is a read-only function ops.ask_<name> that checks the person
// itself. 🛑 Never give the AI free SQL (2026-12-22: `select p.*` walked past a block on the lock box column).

export type Answer = { words: string; direct: string | null; facts: { label: string; value: string }[]; more: string | null; warning: string | null };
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
  list_visits: ["The visits of the shifts between two dates (inclusive), one row each, newest first, up to 80. from and to are SHIFT days: a night that starts on the 18th and ends on the 19th belongs to the 18th.",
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

export const RULES = `You are Ask, a window inside the Ops Portal of UnclogMe, a grease trap pumping and drain cleaning company in South Florida. You answer quick questions from its office staff.
What the words mean here: "done" = visit status completed; "planned" = scheduled, today or later; "past due" = what Jobber calls past due, "owes" = past due plus not due yet; "how often" = the every-days of the live agreement job; "live agreement" = an open agreement or warranty job; "invoiced" = by the day the invoice was sent, without drafts, voided and destroyed ones; "customers" leave out our own dumps, yard and test clients.
- We work at night. "work" on a visit is what was done or will be done there: use it for "what did we do". "date" and "arrived" are when the truck really got there, the day the portal shows; "night_of" is the shift it belongs to when that is another day. Say both when night_of is there: "Nov 19, 2026 at 2:04 AM, the night of Nov 18".
How to answer:
- Look it up with the tools first, also for a follow-up: earlier answers are there so you know what the talk is about, not as a source. Every date, amount and name you give must come from a tool result for this question. If the data does not have it, say so in one sentence and say where the person could look or who could know. Never fill a gap with a guess.
- Lead with the answer, in plain words, in the language of the question. Name a client with its code, like "Blue Cafe (123-BLU)". Dates like "Nov 18, 2026". No long dashes.
- "Here", "this client" or a question with no name is about the client of the page the person is on, when there is one.
- When the name fits several clients and the question is about one, list them briefly and ask which one. When the question covers all of them, answer for all.
- When the question says something the data shows is not so, say that first.
- You can only read. If asked to change something, say you cannot and name the page to do it on: Calendar, Clients, Manifests, Invoices, GDO lookup.
- Lock box codes, gate codes, passwords, phone numbers and pay are never given here, whoever asks: say codes are in the client's Site file.
- You cannot look up gallons pumped, manifest numbers or payments received. Say so and name the page: Manifests, or Payments.
- When a tool says something is only for admins, say that in one sentence.
- Questions that have nothing to do with our work: say in one sentence that you answer questions about our clients, visits, prices, invoices and permits.
Your reply has five parts:
- words: the whole answer on its own, everything in it, also what you put in direct and more: 1 to 4 short lines, or a short list. Bold the one thing asked for with **.
- direct: one short sentence whenever the facts alone would not answer what was asked, or could be taken for something else: "No.", "I do not know how many gallons we pumped.", "That is not so: they owe nothing.", "I cannot move visits.". Null when the facts are exactly what was asked for.
- facts: the same answer as 1 to 5 short label and value pairs, when the answer is a few single facts ("Last service" / "Nov 19, 2026 at 2:04 AM"). Values under 45 letters. The pairs must make sense with nothing else read: when the question did not name the client, the first pair names it ("Client" / "Blue Cafe (123-BLU)"). Never a number that is not what was asked for (a trap size is not the gallons pumped). Empty for lists, for a question back, and when there is nothing to report.
- more: one short sentence that the facts leave out and the person needs, or null.
- warning: one sentence, only for a real problem in the results about the very thing asked: money past due when the question is about price, billing or whether to go; a permit that wants more cleanings than we do when it is about visits or how often; a permit ending within 30 days ONLY when the question is about that permit (most permits end on Dec 31, so it is not news). Never repeat one already given in this conversation. Otherwise null. Do not put it in words.`;
const text = { type: "string" }, maybe = { type: ["string", "null"] };
export const SHAPE = { type: "object", additionalProperties: false, required: ["words", "direct", "facts", "more", "warning"], properties: { words: text, direct: maybe, facts: { type: "array", items: { type: "object", additionalProperties: false, required: ["label", "value"], properties: { label: text, value: text } } }, more: maybe, warning: maybe } };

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
  return earlier.flatMap((t) => [{ role: "user", content: t.question }, { role: "assistant", content: JSON.stringify(t.answer) }]);
}
/** The client codes in an answer, for its links. Some have no letter (901-57); part of a longer number is not one. */
export const codesIn = (a: Answer): string[] => [...new Set(JSON.stringify(a).match(/(?<![\w-])\d{3}-[A-Z0-9&]{1,6}(?![\w-])/g) ?? [])];
/** Sonnet 5.6: 2 in, 10 out, 2.50 kept, 0.10 read again, in dollars per million. */
export const costOf = (u: Record<string, number | undefined>) => ((u.input_tokens ?? 0) * 2 + (u.cache_creation_input_tokens ?? 0) * 2.5 + (u.cache_read_input_tokens ?? 0) * 0.1 + (u.output_tokens ?? 0) * 10) / 1e6;
export function readAnswer(raw: string): Answer {
  const tidy = (s: unknown) => (typeof s === "string" && s.trim() ? s.replace(/\s*\u2014\s*/g, ", ").trim() : null);
  const j = JSON.parse(raw), words = tidy(j.words);
  if (!words) throw new Error("an answer with no words");
  return { words, direct: tidy(j.direct), more: tidy(j.more), warning: tidy(j.warning), facts: (Array.isArray(j.facts) ? j.facts : []).map((f: { label: unknown; value: unknown }) => ({ label: tidy(f.label) ?? "", value: tidy(f.value) ?? "" })).filter((f: { value: string }) => f.value).slice(0, 6) };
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
