// slack-interactions/verify.ts: Slack's signature check and the "done" line of the warranty post (Trello #290). Pure, so
// scripts/checks/slack_interactions.mjs runs it in Node. https://api.slack.com/authentication/verifying-requests-from-slack
export const MAX_AGE_SECONDS = 300;
const enc = (s: string) => new TextEncoder().encode(s);
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Slack's signature: "v0=" + hex HMAC SHA-256 of "v0:<timestamp>:<raw body>", a timestamp within 5 minutes. */
export async function signedBySlack(secret: string | undefined, ts: string | null, sig: string | null, raw: string, nowSeconds: number): Promise<boolean> {
  if (!secret || !ts || !sig || !/^\d+$/.test(ts)) return false;
  if (Math.abs(nowSeconds - Number(ts)) > MAX_AGE_SECONDS) return false;
  const key = await crypto.subtle.importKey("raw", enc(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc(`v0:${ts}:${raw}`)));
  return sameText(`v0=${hex(mac)}`, sig);
}


const plain = (mrkdwn: string) => mrkdwn.replace(/<[^|>]+\|([^>]+)>/g, "$1").replace(/\*/g, "");

// deno-lint-ignore no-explicit-any
type Block = any;
/** The clicked line, done: struck through, who and when, no button. Exported for the check script. */
export function doneLine(b: Block, userId: string, when: string): Block {
  return { type: "section", text: { type: "mrkdwn", text: `✅ ~${plain(b.text?.text ?? "")}~ · taken out by <@${userId}>, ${when}: not renewing` } };
}

