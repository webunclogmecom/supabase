// night-route-message.ts: the words of the "night route changed in Jobber" Slack post (Trello #255, plan section 6,
// "The message"; house format docs/reference/slack-notifications.md). Pure: facts in, strings out, so every line shape
// is checked offline (night-route-message.test.mjs). The caller builds the blocks with slackHeader / slackSections.
// Fred's pick D3: posted at once, nobody tagged from 10 PM to 7 AM ET; a test (112-YA) carries [TEST] and no tag.

export type Where =
  | { kind: "stop"; stop: number }        // onto another stop's place
  | { kind: "time"; time: string }        // another time that evening ("9:07 PM")
  | { kind: "day"; day: string }          // another day ("Wed, Dec 2")
  | { kind: "none" };                     // the time was removed
export type NightLine = {
  link?: string;                          // the visit in the Calendar
  label: string;                          // "112-YA client name", or "Night Start"
  wasStop?: number | null;                // in a route: the stop it was
  moved: Where;                           // what Jobber held
  back: { kind: "stop"; stop: number } | { kind: "time"; time: string };   // where the Calendar put it back
};
export type NightEvent = {
  test: boolean;
  truck: string;                          // "Moises", or "No truck yet"
  night: string;                          // "Tue, Dec 1" (the shift date)
  link?: string;                          // the night in the Calendar
  chained: boolean;                       // a route (15-minute places), or real times (switch off)
  lines: NightLine[];
  verified: boolean;                      // the put-back was read back from Jobber
  ourFailure?: { stop: number };          // the Calendar could not send a stop (P11)
  nth: number;                            // the event's number for this truck-night (1 = first)
  threadReply: boolean;                   // a later event that night goes in the first post's thread
  calendarAlsoChanged?: boolean;          // G9: the route was changed in the Calendar at the same time
  postedAtEtHour: number;                 // 0-23, ET: decides the tag (none 10 PM to 7 AM)
};

const DIEGO = "<@U0AL9JZ4V7C>";
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
const linked = (link: string | undefined, label: string) => (link ? `<${link}|${label}>` : label);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
function where(w: Where): string {
  if (w.kind === "stop") return `moved to stop ${w.stop} in Jobber`;
  if (w.kind === "time") return `moved to ${w.time} in Jobber`;
  if (w.kind === "day") return `moved to ${w.day} in Jobber`;
  return "set to no time in Jobber";
}

/** One bullet line. */
export function nightLine(l: NightLine): string {
  const back = l.back.kind === "stop" ? `stop ${l.back.stop} again` : `back at ${l.back.time}`;
  const was = l.wasStop ? `was stop ${l.wasStop}, ` : "";
  return `• ${linked(l.link, l.label)} · ${was}${where(l.moved)} · ${back}`;
}

/** The whole post: header, main line, bullet lines, last line, and the one-line `text`. */
export function nightRouteMessage(e: NightEvent): { header: string; main: string; lines: string[]; last: string; text: string } {
  const tag = e.test ? "[TEST] " : "";
  const who = !e.test && !e.threadReply && e.postedAtEtHour >= 7 && e.postedAtEtHour < 22 ? `${DIEGO} ` : "";
  const title = e.chained ? `${e.truck} · night of ${e.night}` : `night of ${e.night} · ${e.truck}`;
  const differs = !e.verified || !!e.ourFailure;
  const header = `:crescent_moon: ${differs ? "Night route differs in Jobber" : "Night route changed in Jobber"}`;
  const n = e.lines.length;
  let what: string;
  if (e.ourFailure) what = `the Calendar could not send stop ${e.ourFailure.stop} to Jobber. The drivers may see the old order. It keeps trying.`;
  else if (!e.verified) what = `${plural(n, "visit was", "visits were")} moved in Jobber and the Calendar could not put ${n === 1 ? "it" : "them"} back yet. It keeps trying.`;
  else what = `${plural(n, "visit was", "visits were")} moved in Jobber${e.calendarAlsoChanged ? ", and the route was changed in the Calendar at the same time" : ""}. The Calendar put ${e.chained ? "the route" : (n === 1 ? "it" : "them")} back.`;
  const main = e.threadReply && !differs
    ? `↳ ${tag}Update to ${title}: ${n} more ${n === 1 ? "visit was" : "visits were"} moved in Jobber and put back.`
    : `:crescent_moon: ${tag}${who}*${linked(e.link, title)}*: ${what}`;
  const lines = e.lines.map(nightLine);
  if (e.nth >= 3) lines.push(`This is the ${ordinal(e.nth)} time tonight. Someone is changing this route in Jobber. Please check with the driver.`);
  const last = differs ? "If the visit still shows a red dot in 30 minutes, press Retry on it in the Calendar." : "Nothing to do. To change the route, change it in the Calendar.";
  const text = `${tag}Visit Calendar: ${e.truck}, night of ${e.night}: ${e.ourFailure ? `stop ${e.ourFailure.stop} could not be sent to Jobber.` : differs ? `${plural(n, "visit", "visits")} moved in Jobber could not be put back yet.` : `${plural(n, "visit", "visits")} moved in Jobber ${n === 1 ? "was" : "were"} put back.`}`;
  return { header, main, lines, last, text };
}
