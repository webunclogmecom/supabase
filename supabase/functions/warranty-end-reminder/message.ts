// warranty-end-reminder/message.ts: the words and blocks of the daily warranty post (Trello #290; Fred, 2026-12-21:
// "S1, K2 and all defaults"). One line per job with a "Not renewing" button (S1), the jobs that end first on top, at most
// MAX_LINES lines and then how many more (Slack takes 50 blocks). A test names Diego and Serena without tagging them
// ("remember we do not tag when testing"). The `text` carries the summary and the whole list, because Viktor reads only
// `text` (docs/reference/slack-notifications.md). Pure: no database, no Slack call.
import { slackHeader } from "../_shared/slack-notify.ts";

export type WarrantyEnd = {
  job_id: number; job_number: string; client_id: number; client_code: string; client_name: string;
  end_on: string; // the warranty's last day, YYYY-MM-DD, Eastern
  days_left: number;
};

export const DIEGO = "<@U0AL9JZ4V7C>";
export const SERENA = "<@U0BKM57UPSS>";
export const MAX_LINES = 40;
export const BUTTON_ACTION = "warranty_not_renewing";
const PORTAL = "https://ops.unclogme.app";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const left = (n: number) => `${n} day${n === 1 ? "" : "s"} left`;
const plainLine = (j: WarrantyEnd) => `${j.client_code} ${j.client_name} · job #${j.job_number} · ends ${day(j.end_on)} · ${left(j.days_left)}`;

/** previewOf (a test only): the date the list is drawn for, said on a small line so nobody takes it for today's list. */
export function warrantyEndMessage(items: WarrantyEnd[], opts: { test?: boolean; previewOf?: string } = {}) {
  const tag = opts.test ? "[TEST] " : "";
  const who = opts.test ? "Diego" : DIEGO, fyi = opts.test ? "Serena" : SERENA;
  const all = [...items].sort((a, b) => a.end_on.localeCompare(b.end_on) || a.client_code.localeCompare(b.client_code));
  const shown = all.slice(0, MAX_LINES), more = all.length - shown.length;
  const n = all.length;
  const what = `${n} Warranty of Drainage job${n === 1 ? " ends" : "s end"} within 30 days.`;
  const ask = n === 1 ? "Extend it in Jobber, or take it out if it will not be renewed." : "Extend each one in Jobber, or take it out if it will not be renewed.";
  const blocks: unknown[] = [
    slackHeader("🛡️ Warranties ending"),
    { type: "section", text: { type: "mrkdwn", text: `🛡️ ${tag}${who} *${what}* ${ask} FYI ${fyi}` } },
  ];
  if (opts.test && opts.previewOf) {
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `Test: the list as it will read on ${new Date(`${opts.previewOf}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}. Today no warranty ends within 30 days. The buttons do nothing yet.` }] });
  }
  for (const j of shown) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `<${PORTAL}/clients/${j.client_id}?tab=jobs|${esc(j.client_code)} ${esc(j.client_name)}> · job #${esc(j.job_number)} · ends ${day(j.end_on)} · *${left(j.days_left)}*` },
      accessory: { type: "button", text: { type: "plain_text", text: "Not renewing", emoji: false }, action_id: BUTTON_ACTION, value: String(j.job_id) },
    });
  }
  if (more > 0) blocks.push({ type: "section", text: { type: "mrkdwn", text: `…and ${more} more ending later. They show up here as the first ones are extended or taken out.` } });
  const text = `🛡️ ${tag}${what} ${ask}\n${all.map(plainLine).join("\n")}`;
  return { text, blocks };
}
