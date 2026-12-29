// Standing check of the Field Portal's limit on wrong client codes (Trello #263).  node --env-file=.env scripts/checks/field_portal_code_limit.mjs
// Runs the real functions as the browser's role, from invented addresses, inside ONE transaction that always ends in an error,
// so nothing is saved and no Slack message goes out. --control: the same questions to functions WITHOUT the limit must fail.
// --sql <migration.sql>: rehearse a file first, in the same undone transaction.
import fs from "node:fs";
import { needEnv } from "../lib/need-env.mjs";
needEnv("SUPABASE_PROJECT_ID", "SUPABASE_PAT");
const { SUPABASE_PROJECT_ID: REF, SUPABASE_PAT: PAT } = process.env;
const arg = (n) => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; };
const run = async (query) => { const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, { method: "POST", headers: { Authorization: `Bearer ${PAT}`, "Content-Type": "application/json" }, body: JSON.stringify({ query }) }); return { status: r.status, text: await r.text() }; };

const TEST = (full) => `do $t$
declare r jsonb := '[]'; a jsonb; n int; ok boolean; i int; v_ro text;
begin
  -- 19 different wrong codes, one of them 30 times, and 50 printed reports: still open
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.10","x-forwarded-for":"198.51.100.1, 203.0.113.10"}', true);
  set local role anon;
  for i in 1..19 loop perform customer.get_client_portal('900-x' || i); end loop;
  for i in 1..30 loop perform customer.get_client_by_code(' 900-X1 '); end loop;
  for i in 1..50 loop perform customer.get_client_portal('000-report'); end loop;
  a := customer.get_client_portal('112-ya');
  r := r || jsonb_build_object('t', '19 different wrong codes: the right one still opens', 'ok', a #>> '{client,client_code}' = '112-YA');
  -- the 20th closes every door for that connection, whatever it writes in x-forwarded-for
  a := customer.get_client_by_code('900-x20');
  r := r || jsonb_build_object('t', 'the 20th is answered as a wrong code', 'ok', a is null);
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.10","x-forwarded-for":"198.51.100.77"}', true);
  r := r || jsonb_build_object('t', 'then the right link gets no answer', 'ok', customer.get_client_portal('112-ya') = '{"stopped": true}');
  r := r || jsonb_build_object('t', 'and neither does the sign-in', 'ok', customer.get_client_by_code('112-YA') = '{"stopped": true}');
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.11"}', true);
  r := r || jsonb_build_object('t', 'another connection is not touched', 'ok', customer.get_client_portal('112-ya') #>> '{client,client_code}' = '112-YA');
  -- IPv6: one /64 is one connection
  for i in 1..20 loop perform set_config('request.headers', format('{"cf-connecting-ip":"2001:db8:1:1::%s"}', i), true); perform customer.get_client_portal('901-x' || i); end loop;
  perform set_config('request.headers', '{"cf-connecting-ip":"2001:db8:1:1:ffff::9"}', true);
  r := r || jsonb_build_object('t', 'IPv6: changing address inside one /64 does not help', 'ok', customer.get_client_portal('112-ya') = '{"stopped": true}');
  perform set_config('request.headers', '{"cf-connecting-ip":"2001:db8:1:2::1"}', true);
  r := r || jsonb_build_object('t', 'IPv6: the next /64 is another connection', 'ok', customer.get_client_portal('112-ya') #>> '{client,client_code}' = '112-YA');
  ${full ? `
  -- a read-only call (GET) is refused, right code or wrong
  begin
    set local transaction_read_only = on;
    perform customer.get_client_portal('112-ya');
    v_ro := 'answered';
    raise exception 'undo' using errcode = 'P0099';
  exception when sqlstate 'PT405' then v_ro := 'refused'; when sqlstate 'P0099' then null; end;
  r := r || jsonb_build_object('t', 'a GET is refused', 'ok', v_ro = 'refused');
  -- the browser cannot reach the internals
  begin perform customer.client_id_for_code('112-YA', null); ok := false; exception when insufficient_privilege then ok := true; end;
  r := r || jsonb_build_object('t', 'the browser cannot call the document lookup', 'ok', ok);
  begin perform 1 from customer.stopped_visitors; ok := false; exception when insufficient_privilege then ok := true; end;
  r := r || jsonb_build_object('t', 'the browser cannot read who is stopped', 'ok', ok);
  -- the server key: never limited by itself, limited for the visitor it names
  set local role service_role;
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.50"}', true);
  for i in 1..25 loop perform customer.get_client_by_code('902-x' || i); end loop;
  r := r || jsonb_build_object('t', 'the server key is not limited', 'ok', customer.get_client_by_code('112-YA') ->> 'slug' = '112-ya');
  r := r || jsonb_build_object('t', 'documents: the right code finds its client', 'ok', (customer.client_id_for_code(' 112-ya', '203.0.113.60') ->> 'client_id') is not null);
  r := r || jsonb_build_object('t', 'documents: 112-% finds nobody', 'ok', customer.client_id_for_code('112-%', '203.0.113.60') = '{"client_id": null}');
  for i in 1..19 loop perform customer.client_id_for_code('903-x' || i, '203.0.113.60'); end loop;
  r := r || jsonb_build_object('t', 'documents: 20 wrong codes stop that visitor', 'ok', customer.client_id_for_code('112-YA', '203.0.113.60') = '{"stopped": true}');
  r := r || jsonb_build_object('t', 'documents: staff the function checked are let through', 'ok', (customer.client_id_for_code('112-YA', null) ->> 'client_id') is not null);
  reset role;
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.60"}', true);
  set local role anon;
  r := r || jsonb_build_object('t', 'one count for every door', 'ok', customer.get_client_portal('112-ya') = '{"stopped": true}');
  reset role;
  -- lifting a stop, and the next day
  update customer.stopped_visitors set lifted_at = now() where visitor = '203.0.113.60';
  set local role anon;
  r := r || jsonb_build_object('t', 'lifting the stop opens it again', 'ok', customer.get_client_portal('112-ya') #>> '{client,client_code}' = '112-YA');
  reset role;
  update customer.stopped_visitors set day = day - 1 where visitor = '203.0.113.10'; update customer.wrong_codes set day = day - 1 where visitor = '203.0.113.10';
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.10"}', true);
  set local role anon;
  r := r || jsonb_build_object('t', 'the next day it opens by itself', 'ok', customer.get_client_portal('112-ya') #>> '{client,client_code}' = '112-YA');
  reset role;
  -- the Slack message: its facts, once, never for a test, at most 5 a day
  a := public.fn_slack_event_claim('portal_stopped', (select id from customer.stopped_visitors where visitor = '203.0.113.60'), false, true);
  r := r || jsonb_build_object('t', 'Slack: the facts are the codes and the time, never the address', 'ok', jsonb_array_length(a -> 'codes') = 20 and a ->> 'stopped_at' is not null and not (a ->> 'test')::boolean and a::text not like '%203.0.113%');
  a := public.fn_slack_event_claim('portal_stopped', (select id from customer.stopped_visitors where visitor = '203.0.113.60'));
  r := r || jsonb_build_object('t', 'Slack: the first claim posts, the second does not', 'ok', a ? 'codes' and public.fn_slack_event_claim('portal_stopped', (select id from customer.stopped_visitors where visitor = '203.0.113.60')) ->> 'skip' = 'already_claimed');
  for i in 1..20 loop perform customer.fn_note_wrong_code('203.0.113.70', '000-test-' || i); end loop;
  r := r || jsonb_build_object('t', 'Slack: our own test codes post nothing', 'ok', public.fn_slack_event_claim('portal_stopped', (select id from customer.stopped_visitors where visitor = '203.0.113.70')) ->> 'skip' = 'test_client');
  for n in 80..86 loop for i in 1..20 loop perform customer.fn_note_wrong_code('203.0.113.' || n, '904-x' || i); end loop; end loop;
  select count(*) into n from customer.stopped_visitors s where s.day = (now() at time zone 'America/New_York')::date and public.fn_slack_event_claim('portal_stopped', s.id, true, true) ? 'codes';
  r := r || jsonb_build_object('t', 'Slack: at most 5 messages a day', 'ok', n = 5);
  r := r || jsonb_build_object('t', 'both tables are audited', 'ok', (select count(*) from pg_trigger t where t.tgrelid in ('customer.wrong_codes'::regclass, 'customer.stopped_visitors'::regclass) and t.tgfoid = 'audit.log_change'::regproc) = 2);
  ` : ""}
  reset role;
  raise exception 'RESULT%', r;
end $t$;`;

const sqlFile = arg("--sql"), control = process.argv.includes("--control");
let head = "begin; set local lock_timeout='3s'; set local statement_timeout='55s';";
if (sqlFile) { const m = fs.readFileSync(sqlFile, "utf8"); const a = m.indexOf("\nbegin;\n"), b = m.lastIndexOf("\nnotify pgrst"); if (a < 0 || b < a) throw new Error("the file has no begin; ... notify pgrst"); head = m.slice(a, b); }
const out = await run(head + "\n" + TEST(!control));
const m = out.text.match(/RESULT(\[.*?\])(?:\\n|")/s);
if (!m) { console.error("NO RESULT", out.status, out.text.slice(0, 900)); process.exit(2); }
const rows = JSON.parse(m[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\"));
for (const x of rows) console.log((x.ok === true ? "PASS  " : "FAIL  ") + x.t);
const bad = rows.filter((x) => x.ok !== true).length;
console.log(`${rows.length - bad} of ${rows.length} pass${control ? " (control: the limit questions MUST fail)" : ""}`);
process.exit(control ? (bad >= 3 ? 0 : 1) : bad ? 1 : 0);