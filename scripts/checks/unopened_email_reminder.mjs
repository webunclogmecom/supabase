// unopened_email_reminder.mjs - runs the REAL supabase/functions/unopened-email-reminder/index.ts (types stripped by
// Node 22) against a stubbed database and a stubbed Slack, and asserts what is posted.
//   node scripts/checks/unopened_email_reminder.mjs
// The rules (Trello 5EG5sSSG, Fred 2026-12-28): only an email to a city, or the monthly report to the county, that could
// not be received, any day, in #apps-notifications. Which emails those are is public.fn_city_emails_not_received; here:
// the words, Diego tagged once on the first line (never on a [TEST]), the link to the visit, one-line phone text then the
// whole message (Viktor), names escaped, no em dash, one sync_log row per run that is not a dry run, and in it
// not_received, the field that stops an email from being posted twice.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert';
import { edgeVmSource } from './edge_vm_source.mjs';

const src = fs.readFileSync(new URL('../../supabase/functions/unopened-email-reminder/index.ts', import.meta.url), 'utf8');
const IMPORT = 'import { slackHeader, slackIdentity, slackSections } from "../_shared/slack-notify.ts";';
assert.ok(src.includes(IMPORT), 'the function imports the shared helpers');
const js = edgeVmSource(src);
const jwt = (role) => 'h.' + Buffer.from(JSON.stringify({ role })).toString('base64') + '.s';

const WED = '2026-10-21T15:00:00Z', TUE = '2026-10-20T15:00:00Z';

async function run(list, { body = { as_of: WED }, role = 'service_role', slack = { ok: true, ts: '1.2' }, scopes = 'chat:write,chat:write.customize', env = { SLACK_BOT_TOKEN: 'xoxb' }, logFails = 0 } = {}) {
  const posts = [], logs = [], rpc = [];
  let handler;
  const ctx = {
    Deno: { env: { get: (k) => ({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc', ...env })[k] },
            serve: (h) => { handler = h; } },
    fetch: async (url, opts = {}) => {
      url = String(url);
      if (url.endsWith('/rest/v1/rpc/fn_city_emails_not_received')) {
        rpc.push(JSON.parse(opts.body));
        if (list === 'THROW') throw new Error('rpc network down');
        if (list === 'HTTP500') return new Response('{"message":"boom"}', { status: 500 });
        return Response.json(list);
      }
      if (url === 'https://slack.com/api/chat.postMessage') { posts.push(JSON.parse(opts.body)); return Response.json(slack); }
      if (url === 'https://slack.com/api/auth.test') return Response.json({ ok: true }, { headers: { 'x-oauth-scopes': scopes } });
      if (url === 'https://x.supabase.co/rest/v1/sync_log') { if (logFails-- > 0) return new Response('x', { status: 500 }); logs.push(JSON.parse(opts.body)); return new Response(null, { status: 201 }); }
      throw new Error('unexpected fetch ' + url);
    },
    Response, Request, JSON, String, Number, Math, Date, Array, Map, Set, Error, Intl, atob, btoa, console, encodeURIComponent,
  };
  vm.runInNewContext(js, ctx);
  const res = await handler(new Request('https://fn', { method: 'POST', headers: { authorization: 'Bearer ' + jwt(role) }, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json(), posts, logs, rpc };
}
const body = (p) => p.blocks.filter((b) => b.type === 'section').map((b) => b.text.text).join('\n');
const e = (o) => ({
  target: 'city', source_table: 'visit_photo_email_sends', send_id: 1, client_code: '067-TCE',
  client_name: 'The carrot express Central kitchen', city: 'Hallandale Beach', visit_id: 6139, visit_date: '2026-10-19',
  app: 'admin_review', kind: 'job report', via: 'admin_review', sent_by_name: 'Diego', sent_at: '2026-10-20T13:34:00Z',
  delivery_status: 'not_delivered', to_count: 2, delivered_count: 0, refused_count: 2, bounce_reason: null, ...o,
});
let n = 0; const ok = (m) => { n++; console.log('  ok  ' + m); };

// 1. one sent by a person, one automatic, the county's monthly report: the exact words
const list = { emails: [
  e({ send_id: 5, delivery_status: 'partly_bounced', refused_count: 1, client_name: 'A & B <x>' }),
  e({ send_id: 6, source_table: 'derm_email_sends', app: 'derm_tracker', kind: 'manifest', client_code: '091-SB', client_name: 'Street Bar',
      city: 'Surfside', visit_id: 6253, visit_date: '2026-10-15', via: 'automatic', sent_by_name: null, bounce_reason: 'mailbox full' }),
  e({ send_id: 33, target: 'county', source_table: 'lwt_monthly_sends', app: 'derm_tracker', kind: 'monthly report', client_code: null,
      client_name: null, city: null, visit_id: null, visit_date: null, via: null, sent_by_name: null }),
] };
const real = await run(list);
assert.strictEqual(real.status, 200);
assert.deepStrictEqual(real.rpc[0], { p_as_of: '2026-10-21T15:00:00.000Z' }, 'the list is read as of the run');
const p = real.posts[0], b = body(p);
assert.strictEqual(real.posts.length, 1); assert.strictEqual(p.channel, 'C0BJYHQKZM1');
assert.deepStrictEqual(p.blocks[0], { type: 'header', text: { type: 'plain_text', text: '📭 City email not received', emoji: true } });
assert.strictEqual(b, [
  '⚠️ <@U0AL9JZ4V7C> *Not received (3):*',
  '• <https://admin.unclogme.app/review/6139|067-TCE A &amp; B &lt;x&gt;> · Hallandale Beach · job report, visit Oct 19 · sent Tue, Oct 20 by Diego: 1 of 2 inboxes could not receive it',
  "• <https://derm.unclogme.app/visits/6253|091-SB Street Bar> · Surfside · manifest, visit Oct 15 · sent automatically Tue, Oct 20: the city's email system could not receive it (mailbox full)",
  "• Monthly report to the county · sent Tue, Oct 20, sender not recorded: the county's email system could not receive it",
  'Check the city email on the property in the Client App, then send it again.',
  "Check the county's email address, then send the monthly report again.",
].join('\n'), b);
assert.ok(p.text.startsWith('📭 DERM Tracker: 3 city emails not received\n\n') && p.text.endsWith(b), 'phone line, then the whole message');
assert.ok(!/open(ed)?\b/i.test((b + p.text).replace(/Open (Admin|DERM)/g, '')), 'nothing about opened or not opened');
assert.ok(!/—/.test(b + p.text), 'no em dash');
assert.strictEqual(p.username, 'DERM Tracker'); assert.ok(p.icon_url.endsWith('/_brand/favicons/derm-tracker/icon-512.png'));
assert.strictEqual(p.unfurl_links, false);
ok('the post: person, automatic and county, each in its own words, Diego once');
assert.strictEqual(real.logs.length, 1); assert.strictEqual(real.logs[0].sync_source, 'unopened_email_reminder');
assert.strictEqual(real.logs[0].status, 'success'); assert.strictEqual(real.logs[0].details.posted, true);
assert.deepStrictEqual([...real.logs[0].details.not_received], ['visit_photo_email_sends:5', 'derm_email_sends:6', 'lwt_monthly_sends:33']);
ok('the run record names what was posted, in the form the list reads');

// 2. the record could not be saved the first time: tried again, because without it the same email is posted again
const once = await run(list, { logFails: 1 });
assert.strictEqual(once.posts.length, 1); assert.strictEqual(once.logs.length, 1); assert.strictEqual(once.body.sync_log_error, null);
ok('a failed run record is saved on the second try');

// 3. nothing listed: no post, a success record
const none = await run({ emails: [] });
assert.strictEqual(none.posts.length, 0); assert.strictEqual(none.logs[0].status, 'success');
assert.strictEqual(none.logs[0].details.reason, 'nothing to report');
ok('nothing listed: no post, run recorded');

// 4. any day posts, Tuesday and Saturday too
for (const iso of [TUE, '2026-10-24T15:00:00Z']) assert.strictEqual((await run(list, { body: { as_of: iso } })).posts.length, 1, iso);
ok('posts on any day');

// 5. dry run: the text, no post, no record; test: [TEST], nobody tagged, own source, any day
const dry = await run(list, { body: { dry_run: true, as_of: TUE } });
assert.strictEqual(dry.posts.length, 0); assert.strictEqual(dry.logs.length, 0);
assert.ok(dry.body.text.startsWith('📭 DERM Tracker:'));
const tst = await run(list, { body: { test: true, as_of: TUE } });
assert.strictEqual(tst.posts.length, 1);
assert.ok(tst.posts[0].text.startsWith('📭 [TEST] DERM Tracker:'), tst.posts[0].text);
const tb = body(tst.posts[0]);
assert.ok(tb.startsWith('⚠️ [TEST] *Not received (3):*'), tb);
assert.ok(!/<@/.test(tb + tst.posts[0].text), 'a [TEST] post tags nobody');
assert.strictEqual(tst.logs[0].sync_source, 'unopened_email_reminder_test');
assert.ok(!/TEST/.test(p.text + b), 'a normal post carries no TEST mark');
ok('dry run and [TEST] behave');

// 6. a long list is capped at 40 lines and split under Slack's limits
const many = await run({ emails: Array.from({ length: 45 }, (_, i) => e({ send_id: 100 + i })) });
const mb = body(many.posts[0]);
assert.strictEqual((mb.match(/^• /gm) || []).length, 40);
assert.ok(mb.includes('…and 5 more in the apps.'));
for (const blk of many.posts[0].blocks) if (blk.type === 'section') assert.ok(blk.text.text.length <= 3000);
assert.strictEqual(many.logs[0].details.not_received.length, 45, 'all 45 recorded, not the 40 shown');
ok('long list capped and split, every email recorded');

// 7. refusals: Slack says no -> 502 + error record; not service_role -> 403; broken list -> 500; no token -> 500
const refused = await run(list, { slack: { ok: false, error: 'not_in_channel' } });
assert.strictEqual(refused.status, 502); assert.strictEqual(refused.logs[0].status, 'error');
assert.match(refused.logs[0].error_details.message, /Slack refused the post \(slack: not_in_channel\)/);
assert.strictEqual((await run(list, { role: 'authenticated' })).status, 403);
const broken = await run({ message: 'boom' });
assert.strictEqual(broken.status, 500); assert.strictEqual(broken.posts.length, 0); assert.match(broken.logs[0].details.error, /unexpected shape/);
assert.strictEqual((await run('HTTP500')).status, 500);
const thrown = await run('THROW');
assert.strictEqual(thrown.status, 500); assert.strictEqual(thrown.logs[0].status, 'error');
const noTok = await run(list, { env: {} });
assert.strictEqual(noTok.status, 500); assert.match(noTok.logs[0].details.error, /SLACK_BOT_TOKEN/);
const plain = await run(list, { scopes: 'chat:write' });
assert.ok(!('username' in plain.posts[0]), 'no custom name without chat:write.customize');
ok('refusals and errors are recorded, nothing posted');

console.log(`unopened_email_reminder: ${n} checks passed`);
