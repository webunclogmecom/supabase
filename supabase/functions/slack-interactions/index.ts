// slack-interactions: the one door for clicks on the posts of our apps bot "UnclogMe Apps" (Slack: Interactivity, Request URL =
// this function). First and only button: "Not renewing" on the daily warranty post (Trello #290; Fred, 2026-12-21: "I like a
// switch on the job and a button in the slack post, can we do both?", "On UnclogMe Apps"). A click takes that job out of the
// reminder through client.set_warranty_reminder_from_slack (it only takes out; putting it back is the switch in the job dialog),
// then changes that line of the post to "taken out by <person>". Nothing else is posted. An edit pings nobody.
//
// AUTH: verify_jwt=false (Slack sends no JWT). EVERY request must carry Slack's signature: HMAC SHA-256 of "v0:<timestamp>:<body>"
// with SLACK_SIGNING_SECRET (Supabase secret, pasted by Fred), compared in constant time, and a timestamp within 5 minutes.
// Without the secret every request is refused (fail closed). https://api.slack.com/authentication/verifying-requests-from-slack
import { BUTTON_ACTION } from "../warranty-end-reminder/message.ts";
import { doneLine, signedBySlack } from "./verify.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
// Staff first names by Slack id (the bot may not read profiles: no users:read scope). Anyone else is shown by their Slack handle.
const NAMES: Record<string, string> = { U0AL9JZ4V7C: "Diego", U0BKM57UPSS: "Serena", U0AN9B9MVHN: "Fred", U0AL2N6NMBM: "Yan" };

const etTime = () => new Date().toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";
// deno-lint-ignore no-explicit-any
type Block = any;
const ok = () => new Response("", { status: 200 });

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("", { status: 405 });
  const raw = await req.text();
  const signed = await signedBySlack(Deno.env.get("SLACK_SIGNING_SECRET"), req.headers.get("x-slack-request-timestamp"),
    req.headers.get("x-slack-signature"), raw, Math.floor(Date.now() / 1000));
  if (!signed) return new Response("", { status: 401 });

  let payload: Block;
  try { payload = JSON.parse(new URLSearchParams(raw).get("payload") ?? "{}"); } catch { return ok(); }
  if (payload?.type !== "block_actions") return ok();
  const act = (payload.actions ?? []).find((a: Block) => a?.action_id === BUTTON_ACTION);
  if (!act) return ok();
  const jobId = Number(act.value);
  const userId = String(payload.user?.id ?? "");
  const name = NAMES[userId] ?? String(payload.user?.username ?? payload.user?.name ?? userId);
  const tell = (text: string) => payload.response_url
    ? fetch(payload.response_url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ response_type: "ephemeral", replace_original: false, text }) }).catch(() => null)
    : null;
  if (!Number.isInteger(jobId) || jobId <= 0) { await tell("This button holds no job, so nothing changed."); return ok(); }

  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/set_warranty_reminder_from_slack`, {
    method: "POST",
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json",
      "Content-Profile": "client", "x-app-source": "slack-interactions" },
    body: JSON.stringify({ p_job_id: jobId, p_slack_name: name }),
  });
  if (!r.ok) {
    console.error(`[slack-interactions] take-out refused for job ${jobId}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    await tell("This job could not be taken out of the warranty reminder. Open it in the Ops Portal and turn the reminder off there.");
    return ok();
  }
  const token = Deno.env.get("SLACK_BOT_TOKEN");
  const msg = payload.message, channel = payload.channel?.id ?? payload.container?.channel_id;
  if (token && msg?.ts && channel && Array.isArray(msg.blocks)) {
    const when = etTime();
    const blocks = msg.blocks.map((b: Block) => b?.accessory?.action_id === BUTTON_ACTION && String(b.accessory.value) === String(jobId) ? doneLine(b, userId, when) : b);
    const up = await fetch("https://slack.com/api/chat.update", {
      method: "POST", headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ channel, ts: msg.ts, text: msg.text ?? "Warranties ending", blocks }),
    }).then((x) => x.json()).catch(() => null);
    if (!up?.ok) console.error(`[slack-interactions] the post was not edited: ${up?.error ?? "no answer"}`);
  }
  return ok();
});
