// Runs the REAL intake-slack-post function against a stubbed database and a stubbed Slack. Posts nothing.
//   node scripts/checks/intake_slack_post.mjs [path to index.ts]
// What the SQL returns is tested by the migration's VERIFY; a stub cannot test what the database returns.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert';
import { edgeVmSource } from './edge_vm_source.mjs';

const path = process.argv[2] ?? new URL('../../supabase/functions/intake-slack-post/index.ts', import.meta.url);
const src = fs.readFileSync(path, 'utf8');
const js = edgeVmSource(src);
const jwt = (role) => 'h.' + Buffer.from(JSON.stringify({ role })).toString('base64') + '.s';

async function run(result, { body = { kind: 'form_back', id: 1125 }, role = 'service_role', slack = { ok: true, ts: '1.2' }, slackThrows = false, token = 'xoxb', claimFails = false } = {}) {
  const posts = [], patches = [], rpcs = [];
  let handler;
  const ctx = {
    Deno: { env: { get: (k) => ({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc', SLACK_BOT_TOKEN: token })[k] },
            serve: (h) => { handler = h; } },
    fetch: async (url, opts = {}) => {
      url = String(url);
      if (url.endsWith('/rest/v1/rpc/fn_slack_event_claim')) { rpcs.push(JSON.parse(opts.body)); return claimFails ? new Response('{}', { status: 500 }) : Response.json(result); }
      if (url.includes('/rest/v1/slack_event_posts?')) { patches.push({ url, body: JSON.parse(opts.body) }); return new Response(null, { status: 204 }); }
      if (url === 'https://slack.com/api/chat.postMessage') {
        if (slackThrows) throw new Error('connection dropped');
        posts.push(JSON.parse(opts.body)); return Response.json(slack);
      }
      if (url === 'https://slack.com/api/auth.test') return Response.json({ ok: true }, { headers: { 'x-oauth-scopes': 'chat:write,chat:write.customize' } });
      throw new Error('unexpected fetch ' + url);
    },
    Response, JSON, String, Number, Math, Date, Array, Error, atob, btoa, console, encodeURIComponent, Intl, AbortSignal,
  };
  vm.runInNewContext(js, ctx);
  const res = await handler(new Request('https://fn', { method: 'POST', headers: { authorization: 'Bearer ' + jwt(role) }, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json(), posts, patches, rpcs };
}
const allText = (p) => [p.text, ...p.blocks.map((b) => b.text.text)].join('\n');

const form = (o = {}) => ({ kind: 'form_back', ref_id: 1125, test: false, client_code: '901-MSB', client_name: 'Main Street Burger',
  address: '100 Sample Street', city: 'Miami', who: 'Michael Escobar', status: 'Incomplete',
  answered: 22, of: 23, photos: 5, ...o });
const version = (o = {}) => ({ kind: 'version_waiting', ref_id: 842, test: false, client_code: '901-MSB', client_name: 'Main Street Burger',
  address: '100 Sample Street', city: 'Miami', who: 'Dana', property_id: 162, version: 1,
  restored_from: null, live_version: null, ...o });

// a form comes back: one post, header first, the shared helper's shape, the right link, tags on the body line only
{
  const r = await run(form());
  assert.strictEqual(r.status, 200); assert.strictEqual(r.posts.length, 1);
  const p = r.posts[0];
  assert.strictEqual(p.channel, 'C0BJYHQKZM1');
  assert.strictEqual(p.blocks[0].type, 'header'); assert.strictEqual(p.blocks[0].text.text, '📨 Intake form back');
  assert.strictEqual(p.username, 'Picture Planner'); assert.match(p.icon_url, /picture-planner\/icon-512\.png$/);
  assert.strictEqual(p.unfurl_links, false); assert.strictEqual(p.unfurl_media, false);
  const body = p.blocks[1].text.text;
  assert.ok(body.includes('<https://planner.unclogme.app/forms/1125|901-MSB Main Street Burger>'));
  // Fred's pick, Option B, word for word: two lines
  assert.strictEqual(body, '📨 <@U0AL9JZ4V7C> <@U0BKM57UPSS> *<https://planner.unclogme.app/forms/1125|901-MSB Main Street Burger>*, 100 Sample Street, Miami\nMichael Escobar · Incomplete · 22 of 23 answered · 5 photos');
  assert.strictEqual(p.text, '📨 Intake form back: 901-MSB Main Street Burger, from Michael Escobar');
  assert.strictEqual(p.blocks[1].text.verbatim, true);
  assert.ok(!p.text.includes('<@'), 'the phone line carries no tag');
  assert.deepStrictEqual(r.patches[0].body.message_ts, '1.2'); assert.ok(r.patches[0].body.posted_at); assert.strictEqual(r.patches[0].body.error, null);
  assert.ok(r.patches[0].url.includes('event_kind=eq.form_back&ref_id=eq.1125'));
}
// #278: a part of a split survey says which one, and how many are still out; a form sent alone (above) and a survey with one live part say nothing
{
  const line = async (o) => (await run(form(o))).posts[0].blocks[1].text.text.split('\n')[1];
  assert.strictEqual(await line({ part: 2, parts: 2, parts_in: 1 }), 'Michael Escobar · part 2 of 2, 1 part still out · Incomplete · 22 of 23 answered · 5 photos');
  assert.strictEqual(await line({ part: 1, parts: 3, parts_in: 1 }), 'Michael Escobar · part 1 of 3, 2 parts still out · Incomplete · 22 of 23 answered · 5 photos');
  assert.strictEqual(await line({ part: 1, parts: 2, parts_in: 2 }), 'Michael Escobar · part 1 of 2, the survey is all in · Incomplete · 22 of 23 answered · 5 photos');
  assert.strictEqual(await line({ part: 1, parts: 1, parts_in: 1 }), 'Michael Escobar · Incomplete · 22 of 23 answered · 5 photos');
}
// a version waits: the Page Builder link, the form link, the maker is not tagged
{
  const r = await run(version({ who: 'Diego' }), { body: { kind: 'version_waiting', id: 842 } });
  const p = r.posts[0], body = p.blocks[1].text.text;
  assert.strictEqual(p.blocks[0].text.text, '📄 Site file waiting for approval');
  // ?review=1 opens that version's review (#218, 2026-11-17)
  assert.strictEqual(body, '📄 <@U0BKM57UPSS> *<https://planner.unclogme.app/property/162?review=1|901-MSB Main Street Burger>*, 100 Sample Street, Miami\nDiego · version 1 · nothing live yet');
  assert.strictEqual(p.text, '📄 Site file waiting for approval: 901-MSB Main Street Burger, version 1, from Diego');
  assert.ok(!body.includes('U0AL9JZ4V7C'), 'the maker is not tagged');
  const r2 = await run(version({ live_version: 1, version: 2, restored_from: 1 }), { body: { kind: 'version_waiting', id: 842 } });
  assert.ok(r2.posts[0].blocks[1].text.text.endsWith('Dana · version 2 · version 1 is live · restored from version 1'));
  const r3 = await run(version({ who: 'Serena Natali' }), { body: { kind: 'version_waiting', id: 842 } });
  assert.ok(r3.posts[0].blocks[1].text.text.includes('U0AL9JZ4V7C') && !r3.posts[0].blocks[1].text.text.includes('U0BKM57UPSS'), 'Serena made it: only Diego is tagged');
}
// #218 (2026-11-17): the database's approvers are tagged, each by its Slack id, in the order sent; an approver with no Slack id is
// named in plain text; the collector of a form is left out by first name; an empty list tags nobody (never the fallback).
{
  const five = [
    { email: 'aaron@unclogme.com', name: 'Aaron' }, { email: 'contact@unclogme.com', name: 'Diego' },
    { email: 'fred@ayache.com', name: 'Fred' }, { email: 'serena@unclogme.com', name: 'Serena Natali' },
    { email: 'yannick@ayache.com', name: 'Yannick' }];
  const r = await run(form({ approvers: five }));
  assert.ok(r.posts[0].blocks[1].text.text.startsWith('📨 <@U0AMVRCEBHP> <@U0AL9JZ4V7C> <@U0AN9B9MVHN> <@U0BKM57UPSS> <@U0AL2N6NMBM> *<'), r.posts[0].blocks[1].text.text);
  const own = await run(form({ approvers: five, who: 'serena natali' }));
  const t = own.posts[0].blocks[1].text.text;
  assert.ok(!t.includes('U0BKM57UPSS') && t.includes('U0AL2N6NMBM'), 'Serena filled the form: she is not tagged, the others are');
  const named = await run(version({ approvers: [{ email: 'new.person@unclogme.com', name: 'Pat <x>' }, { email: 'YANNICK@ayache.com', name: 'Yannick' }] }), { body: { kind: 'version_waiting', id: 842 } });
  assert.ok(named.posts[0].blocks[1].text.text.startsWith('📄 Pat &lt;x&gt; <@U0AL2N6NMBM> *<'), named.posts[0].blocks[1].text.text);
  const none = await run(version({ approvers: [] }), { body: { kind: 'version_waiting', id: 842 } });
  assert.ok(!none.posts[0].blocks[1].text.text.includes('<@'), 'an empty list tags nobody');
  const test = await run(form({ approvers: five, test: true }), { body: { kind: 'form_back', id: 1125, post_test: true } });
  assert.ok(!allText(test.posts[0]).includes('<@'), 'a test post tags nobody');
}
// a second delivery, a test client without post_test, a form not found: no post and no row written
for (const skip of ['already_claimed', 'test_client', 'not_found']) {
  const r = await run({ skip });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.posts.length, 0); assert.strictEqual(r.patches.length, 0); assert.strictEqual(r.body.reason, skip);
}
// Slack refuses, Slack is unreachable, no token: 200, no retry, the reason on the row, posted_at empty
{
  const a = await run(form(), { slack: { ok: false, error: 'channel_not_found' } });
  assert.strictEqual(a.status, 200); assert.strictEqual(a.posts.length, 1); assert.strictEqual(a.patches[0].body.posted_at, null);
  assert.strictEqual(a.patches[0].body.error, 'Slack: channel_not_found');
  const b = await run(form(), { slackThrows: true });
  assert.strictEqual(b.status, 200); assert.strictEqual(b.patches[0].body.posted_at, null); assert.ok(b.patches[0].body.error.includes('connection dropped'));
  const c = await run(form(), { token: '' });
  assert.strictEqual(c.status, 200); assert.strictEqual(c.patches[0].body.posted_at, null);
}
// a claim the database refuses: 200, nothing posted (the health item lists it)
{
  const r = await run(form(), { claimFails: true });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.posts.length, 0); assert.strictEqual(r.body.reason, 'claim failed');
}
// [TEST] on the main line and the phone line, never in the header, no tags
{
  const r = await run(form({ test: true }), { body: { kind: 'form_back', id: 1125, post_test: true } });
  const p = r.posts[0];
  assert.ok(p.blocks[1].text.text.includes('[TEST] ')); assert.ok(p.text.includes('[TEST] ')); assert.ok(!p.blocks[0].text.text.includes('TEST'));
  assert.ok(!allText(p).includes('<@'));
  assert.strictEqual(r.rpcs[0].p_post_test, true);
}
// a dry run returns the message and writes nothing
{
  const r = await run(form(), { body: { kind: 'form_back', id: 1125, dry_run: true } });
  assert.strictEqual(r.posts.length, 0); assert.strictEqual(r.patches.length, 0); assert.strictEqual(r.rpcs[0].p_dry_run, true); assert.ok(r.body.message.includes('Michael Escobar'));
}
// only the server key; a bad body
{
  const r = await run(form(), { role: 'authenticated' });
  assert.strictEqual(r.status, 403); assert.strictEqual(r.posts.length, 0); assert.strictEqual(r.rpcs.length, 0);
  for (const body of [{ kind: 'nope', id: 1 }, { kind: 'form_back' }, { kind: 'form_back', id: -1 }]) assert.strictEqual((await run(form(), { body })).status, 400);
}
// 🛑 what a person types or a record holds stays text: a typed name cannot ping the channel
{
  const r = await run(form({ who: '<!channel> Pat & <http://evil|click>', client_name: 'Burger & Co' }));
  const t = allText(r.posts[0]);
  assert.ok(!t.includes('<!channel>')); assert.ok(!t.includes('<http://evil')); assert.ok(t.includes('&lt;!channel&gt; Pat &amp;')); assert.ok(t.includes('Burger &amp; Co'));
  // a line break cannot forge a line, and sections are verbatim so a bare @here or URL is not parsed
  const n = await run(form({ who: 'Pat\nComplete · 23 of 23 answered', address: '1 Main\nSt' }));
  const b = n.posts[0].blocks[1].text;
  assert.strictEqual(b.text.split('\n').length, 2); assert.ok(b.text.includes('1 Main St')); assert.ok(b.text.includes('Pat Complete · 23 of 23 answered · Incomplete'));
  assert.strictEqual(b.verbatim, true);
  assert.ok(!n.posts[0].blocks[0].text.verbatim, 'a header is plain_text and has no verbatim');
}
// 🛑 a post never carries a code: even if the row brought extra keys, the message is built from named keys only
{
  const planted = 'PLANTED-7391';
  const r = await run(form({ token: planted, answers: { lock_box: planted }, content: { gate_code: planted }, source: { lock_box_key: planted }, lock_box_key: planted }));
  assert.ok(!JSON.stringify(r.posts[0]).includes(planted));
  const v = await run(version({ content: { gate_code: planted }, source: { lock_box_key: planted } }), { body: { kind: 'version_waiting', id: 842 } });
  assert.ok(!JSON.stringify(v.posts[0]).includes(planted));
  assert.ok(!/\/intake|#code=|\/driver/.test(JSON.stringify(r.posts[0])), 'no intake or Site file link code in a link');
}
// never silently missing; no em dash, no en dash, nothing over Slack's limits
{
  const r = await run(form({ address: null, city: null, status: null, who: null, photos: 1 }));
  const t = allText(r.posts[0]);
  assert.ok(t.includes('Main Street Burger>*\nsomeone · not read · 22 of 23 answered · 1 photo')); assert.ok(!t.includes('1 photos'));
  // a count that could not be read is left out, never printed as 0 (the guide's rule 5)
  const u = await run(form({ answered: null }));
  assert.ok(u.posts[0].blocks[1].text.text.endsWith('Michael Escobar · Incomplete'));
  for (const f of [form(), version()]) {
    const p = (await run(f, { body: { kind: f.kind, id: 1 } })).posts[0];
    assert.ok(!/[\u2013\u2014]/.test(allText(p)));
    assert.ok(p.blocks[0].text.text.length <= 150); assert.ok(p.blocks.length <= 50);
    for (const b of p.blocks.slice(1)) assert.ok(b.text.text.length <= 3000);
  }
}
// #263: the Field Portal stopped a connection. Its own name and icon, no tag, five codes at most, and what a stranger typed stays text
{
  const codes = ['101-ab', '<!channel>', '103-ab\nx', '104-ab', '105-ab', ...Array.from({ length: 15 }, (_, i) => '2' + (10 + i) + '-zz')];
  const stopped = (o = {}) => ({ kind: 'portal_stopped', ref_id: 7, test: false, stopped_at: '2026-12-10T07:31:00Z', codes, approvers: [{ email: 'fred@ayache.com', name: 'Fred' }], ...o });
  const body = { kind: 'portal_stopped', id: 7 };
  const p = (await run(stopped(), { body })).posts[0];
  assert.strictEqual(p.username, 'Field Portal'); assert.match(p.icon_url, /field-portal\/icon-512\.png$/);
  assert.strictEqual(p.blocks[0].text.text, '🔒 Field Portal: too many wrong codes');
  assert.strictEqual(p.blocks[1].text.text, '🔒 *Someone tried 20 wrong client codes today*: the Field Portal stopped answering that connection until tomorrow.\n*Time:* Thu, Dec 10, 2:31 AM ET\n*Codes tried:* 101-AB, &lt;!CHANNEL&gt;, 103-AB X, 104-AB, 105-AB and 15 more\nNothing to do, unless a client calls because their portal does not open. Then tell Fred.');
  assert.strictEqual(p.blocks[1].text.verbatim, true); assert.ok(!allText(p).includes('<@')); assert.ok(!/[\u2013\u2014]/.test(allText(p)));
  const t = (await run(stopped({ test: true }), { body: { ...body, post_test: true } })).posts[0];
  assert.ok(t.text.includes('[TEST] ') && t.blocks[1].text.text.includes('[TEST] '));
  assert.strictEqual((await run(form())).posts[0].username, 'Picture Planner', 'the other posts keep their name');
}
// #278 stage 6: a form that comes in after the page was made says so on its own post; a part that answers the blanks is named as that
{
  const lines = async (o) => (await run(form(o))).posts[0].blocks[1].text.text.split('\n').slice(1);
  const live = { property_id: 162, page_version: 9, page_sent_at: '2026-12-07T20:00:00Z', page_live_at: '2026-12-09T03:30:00Z' };
  // Fred, 2026-12-11: no Slack line for a form that came in after the page (the Page Builder list says "New answers")
  assert.strictEqual((await lines({ part: 1, parts: 2, parts_in: 2, blanks: 0, ...live })).length, 1); assert.strictEqual((await lines({ ...live, page_live_at: null })).length, 1);
  assert.strictEqual((await lines({})).length, 1, 'no page, or a page made after it: two lines, as before');
  assert.ok((await lines({ part: 3, parts: 3, parts_in: 3, blanks: 2 }))[0].startsWith('Michael Escobar · the 2 blank answers, the survey is all in · '));
  assert.ok((await lines({ part: 3, parts: 3, parts_in: 2, blanks: 1 }))[0].startsWith('Michael Escobar · the blank answer, 1 part still out · '));
}
// #278 stage 6, pick N1: the morning post. By person, most first; every code a link to its form; nobody tagged
{
  const f = (intake_id, client_code, people, due = '2026-12-08', survey_id = null) => ({ intake_id, survey_id, client_code, people, due });
  const late = (forms, o = {}) => ({ kind: 'forms_late', ref_id: 20261210, test: false, late_in_all: forms.length, forms, approvers: [{ email: 'fred@ayache.com', name: 'Fred' }], ...o });
  const body = { kind: 'forms_late', id: 20261210 }, post = async (x) => (await run(x, { body })).posts[0], text = (p) => p.blocks.slice(1).map((b) => b.text.text).join('\n');
  const p = await post(late([f(1, '902-AA', ['Ana']), f(2, '901-BB', ['Bea Soto']), f(3, '903-CC', ['Bea Soto']), f(4, '904-DD', [])], { late_in_all: 41 }));
  assert.strictEqual(p.blocks[0].text.text, '⏰ 4 site surveys were due Tue, Dec 8 and are not in');
  const L = (id, c) => `<https://planner.unclogme.app/forms/${id}|${c}>`;
  assert.strictEqual(text(p), `*Bea Soto* · 2: ${L(2, '901-BB')}, ${L(3, '903-CC')}\n*Ana* · 1: ${L(1, '902-AA')}\n*Nobody picked* · 1: ${L(4, '904-DD')}\n<https://planner.unclogme.app/forms?show=late|See all 41 late surveys> to give one to someone else or cancel it. To change its day, move its task in the Calendar.`);
  assert.strictEqual(p.username, 'Picture Planner'); assert.ok(!allText(p).includes('<@')); assert.ok(!/[\u2013\u2014]/.test(allText(p)));
  const one = await post(late([f(1, '902-AA', ['Ana', 'Bea <x>'])]));
  assert.strictEqual(one.blocks[0].text.text, '⏰ 1 site survey was due Tue, Dec 8 and is not in'); assert.ok(text(one).startsWith('*Ana, Bea &lt;x&gt;* · 1: ') && text(one).includes('|Open the late surveys>'));
  assert.strictEqual((await post(late([f(1, '902-AA', ['Ana'], '2026-12-07'), f(2, '901-BB', ['Ana'])]))).blocks[0].text.text, '⏰ 2 site surveys are late', 'a morning that was missed');
  assert.strictEqual((await post(late([f(1, '902-AA', ['Ana'], '2026-12-08', 1), f(2, '902-AA', ['Bea'], '2026-12-08', 1)]))).blocks[0].text.text, '⏰ 1 site survey was due Tue, Dec 8 and is not in', 'two late parts are one survey');
  const many = await post(late(Array.from({ length: 60 }, (_, i) => f(100000 + i, `${900 + i}-LONGCODE`, ['Ana']))));
  assert.ok(text(many).includes(' and 20 more')); for (const b of many.blocks.slice(1)) assert.ok(b.text.text.length <= 3000 && !b.text.text.includes('…'));
  const t = (await run(late([f(1, '112-YA', ['Ana'])], { test: true }), { body: { ...body, post_test: true } })).posts[0];
  assert.ok(t.text.includes('[TEST] ') && text(t).startsWith('[TEST] ') && !t.blocks[0].text.text.includes('TEST'));
}
// Jobber refused a visit's change until we stopped (Fred, 2026-12-19): tags Fred alone, links the visit, never Jobber's raw answer
{
  const refused = (o = {}) => ({ kind: 'jobber_refused', ref_id: 9001, test: false, client_code: '901-MSB', client_name: 'Main <Street> Burger', visit_date: '2026-12-23', start_at: '2026-12-23T14:00:00+00:00',
    truck: 'Moises', why: 'busy', tries: 4, approvers: [{ email: 'serena@unclogme.com', name: 'Serena Natali' }], ...o });
  const body = { kind: 'jobber_refused', id: 9001 };
  const r = await run(refused(), { body }), p = r.posts[0];
  assert.strictEqual(r.posts.length, 1); assert.strictEqual(p.channel, 'C0BJYHQKZM1'); assert.strictEqual(p.username, 'Visit Calendar');
  assert.strictEqual(p.blocks[0].text.text, '⚠️ A change did not reach Jobber');
  assert.strictEqual(p.blocks[1].text.text, '⚠️ <@U0AN9B9MVHN> *<https://ops.unclogme.app/calendar?visit=9001&date=2026-12-23|901-MSB Main &lt;Street&gt; Burger>*: the last change to this visit is on our Calendar, not in Jobber. We tried 4 times and stopped.\n*Visit:* Wed, Dec 23, 9:00 AM ET, Moises\n*Why:* Jobber was busy with the same job every time.\n*What to do:* Open the visit and press Retry sync.');
  assert.ok(!/<@/.test(p.text)); assert.deepStrictEqual(allText(p).match(/<@\w+>/g), ['<@U0AN9B9MVHN>']);
  const t = (await run(refused({ test: true }), { body })).posts[0]; assert.ok(!/<@/.test(allText(t)) && /\[TEST\] /.test(t.text));
  for (const why of ['gone', 'duplicate', 'data', 'other', 'a new word']) { const q = allText((await run(refused({ why, start_at: null, truck: null, tries: 0 }), { body })).posts[0]); assert.match(q, /\*Why:\* [A-Z]/); assert.match(q, /Wed, Dec 23, any time, no truck yet/); assert.match(q, /We stopped trying\./); assert.ok(!/undefined|null|—/.test(q)); }
  assert.strictEqual((await run({ skip: 'test_client' }, { body })).posts.length, 0);
}

console.log('intake_slack_post: all checks passed');
