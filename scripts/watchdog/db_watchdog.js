// db_watchdog.js: the 5-minute database watchdog (Trello #265, Fred's pick G1 of 2026-12-02, round 1 picks of 2026-12-08).
// Runs OUTSIDE the database (Railway service db-watchdog, every 5 min) so it still works when the database is down.
// Reads Supabase's health page (SUPABASE_PAT, Fred's pick) and the database's metrics page (Basic service_role:<secret key>),
// posts in #apps-notifications as "Database Watchdog" only when something is wrong: once when it starts (pings Fred, M1),
// a reminder every 30 min while it lasts, once when it is over. Swap counts above 50 MB (S1: about 20 KB is always in use),
// and since 2026-12-12 only while free memory is under 30%: after a peak the server keeps what it moved to swap for days.
// From Dec 11 11:40 PM ET it held 70 MB there with 54% to 58% of its memory free, and this posted 1 alert and 44 reminders in
// 23 hours for nothing (found by the audit of Dec 12; WATCHDOG_SWAP_MEM_PCT=101 brings the old rule back).
// Since 2026-12-09 (Fred: "it's sending often"): a problem is read again about a minute later before it is posted; the health
// page alone not answering is never an alert (it is Supabase's management API, which gave three 502s that day while the
// database was fine); no yellow posts (W1 reversed, "No yellow posts at all"). Both figures go to the morning digest.
// One post when the server restarted since the last check, even if it was up again in time: Supabase's servers run with
// vm.panic_on_oom=1 (supabase/postgres ansible/tasks/setup-tuned.yml), so running out of memory reboots the whole machine, and
// the Dec 8 1:01 to 1:03 PM outage fell between two checks.
// Since 2026-12-30 (Fred's default of Dec 29, after that day's restart; audit Supabase/docs/audits/2026-12-29_server_setup_audit.md):
// - RESERVED memory at 110% or more of what the server can give is a problem of its own. On three weeks of stored readings it
//   marks every bad moment, two of them missed by the rules above (Dec 21 1:30 PM; Dec 29 1:40 PM, 20 minutes before the first alert).
// - Swap more than 70% FULL is a problem whatever the free memory: on Dec 29 this said "back to normal" at 2:05 and 2:15 PM with
//   swap 76% and 96% full, and the server restarted at 2:25. So there is no "back to normal" while it lasts (100 minutes on
//   Dec 21, the longest seen), and a restart ends it (swap starts empty).
// - A NEW kind of problem on top of an open one is told at once, in red, not at the next reminder.
// Spec: Supabase/docs/specs/2026-12-08-db-watchdog-265.md
// DRY_RUN=1 prints instead of posting. WATCHDOG_TEST=1 marks posts [TEST] and never pings. Every limit is an env value.
// It never runs through run_logged.js (that writes to the database, the thing that may be down); it writes its own
// sync_log row (source db-watchdog) when the database answers, and a failed write or post never fails the run.
'use strict';
const fs = require('fs');
const path = require('path');
const { badSecrets, exitOnBadSecrets } = require('../lib/secret-env');

const E = process.env;
const REF = (E.SUPABASE_URL || '').match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1] || E.SUPABASE_PROJECT_ID;
const KEY = E.SUPABASE_SERVICE_ROLE_KEY;
const DRY = E.DRY_RUN === '1';
const TEST = E.WATCHDOG_TEST === '1';
const LIM = {
  memMinPct: Number(E.WATCHDOG_MEM_MIN_PCT || 15),
  swapMaxMb: Number(E.WATCHDOG_SWAP_MAX_MB || 50),
  swapMemPct: Number(E.WATCHDOG_SWAP_MEM_PCT || 30), // swap is a sign of trouble only while free memory is under this
  swapFullPct: Number(E.WATCHDOG_SWAP_FULL_PCT || 70), // ...unless swap itself is this full: then nothing is left for the next rush
  commitMaxPct: Number(E.WATCHDOG_COMMIT_MAX_PCT || 110), // memory reserved by programs, as a share of what the server can give
  connMax: Number(E.WATCHDOG_CONN_MAX || 100),
  remindMin: Number(E.WATCHDOG_REMIND_MIN || 30),
  confirmSec: Number(E.WATCHDOG_CONFIRM_SEC || 65), // the metrics page keeps its figures for about a minute, so sooner reads the same ones
};
const CHANNEL = E.SLACK_CHANNEL || 'C0BJYHQKZM1'; // #apps-notifications
const FRED = E.SLACK_PING_USER || 'U0AN9B9MVHN';
// The post's own name and icon, as every app on the shared bot (Supabase docs/reference/slack-unclogme-apps-bot.md); without them Slack shows "Dump Visits".
const AS = { username: 'Database Watchdog', icon_url: 'https://wbasvhvvismukaqdnouk.supabase.co/storage/v1/object/public/manifests/_brand/favicons/database-watchdog/icon-512.png' };
const STATE_FILE = E.WATCHDOG_STATE_FILE || (fs.existsSync('/data') ? '/data/db-watchdog-state.json' : path.join(require('os').tmpdir(), 'db-watchdog-state.json'));

const et = (d, o = { hour: 'numeric', minute: '2-digit' }) => new Date(d).toLocaleString('en-US', { timeZone: 'America/New_York', ...o });
const gb = (b) => (b / 1e9).toFixed(2) + ' GB';
const mb = (b) => (b < 1e6 ? Math.round(b / 1e3) + ' KB' : Math.round(b / 1e6) + ' MB');

async function get(url, headers) {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
    return r.ok ? { ok: true, body: await r.text() } : { ok: false, why: 'HTTP ' + r.status };
  } catch (e) { return { ok: false, why: e.name === 'TimeoutError' ? 'no answer in 10 seconds' : String(e.message || e) }; }
}

// One value per metric name (summed across label sets), from the Prometheus text the metrics page returns.
function metric(text, name) {
  let sum = null;
  for (const line of text.split('\n')) {
    if (!line.startsWith(name + '{') && !line.startsWith(name + ' ')) continue;
    const v = Number(line.slice(line.lastIndexOf(' ') + 1));
    if (Number.isFinite(v)) sum = (sum ?? 0) + v;
  }
  return sum;
}

async function readNow() {
  const [h, m] = await Promise.all([
    get(`https://api.supabase.com/v1/projects/${REF}/health?services=db,auth,rest,realtime,storage`, { Authorization: `Bearer ${E.SUPABASE_PAT}` }),
    get(`https://${REF}.supabase.co/customer/v1/privileged/metrics`, { Authorization: 'Basic ' + Buffer.from('service_role:' + KEY).toString('base64') }),
  ]);
  const s = { at: new Date().toISOString(), health: null, healthWhy: h.ok ? null : h.why, metricsWhy: m.ok ? null : m.why };
  if (h.ok) { try { s.health = JSON.parse(h.body).map((x) => ({ name: x.name, healthy: x.healthy === true, status: x.status })); } catch { s.healthWhy = 'unreadable answer'; } }
  if (m.ok) {
    const t = m.body;
    s.memTotal = metric(t, 'node_memory_MemTotal_bytes');
    s.memAvail = metric(t, 'node_memory_MemAvailable_bytes');
    const st = metric(t, 'node_memory_SwapTotal_bytes'), sf = metric(t, 'node_memory_SwapFree_bytes');
    s.swapUsed = st != null && sf != null ? st - sf : null;
    s.swapTotal = st;
    s.committed = metric(t, 'node_memory_Committed_AS_bytes');
    s.commitLimit = metric(t, 'node_memory_CommitLimit_bytes');
    s.conns = metric(t, 'pg_stat_database_num_backends');
    s.pgUp = metric(t, 'pg_up');
    s.boot = metric(t, 'node_boot_time_seconds');
    s.stall = metric(t, 'node_pressure_memory_stalled_seconds_total'); // seconds everything waited for memory since the server started
  }
  return s;
}

// What is wrong right now: a list of short reasons (empty = all fine). healthWhy is not one: see the top of the file.
function problems(s) {
  const p = [];
  for (const x of s.health || []) if (!x.healthy) p.push({ k: 'svc-' + x.name, t: `${label(x.name)} is not healthy` });
  if (s.metricsWhy) p.push({ k: 'metrics', t: 'the database did not answer two checks in a row' });
  if (s.pgUp === 0) p.push({ k: 'pg', t: 'the database reports itself down' });
  if (s.memTotal && s.memAvail != null && (100 * s.memAvail) / s.memTotal < LIM.memMinPct) p.push({ k: 'mem', t: `free memory is down to ${pct(s.memAvail, s.memTotal)} (${gb(s.memAvail)} of ${gb(s.memTotal)})` });
  const cp = commitPct(s);
  if (cp != null && cp >= LIM.commitMaxPct) p.push({ k: 'commit', t: `programs have reserved ${Math.round(cp)}% of the memory the server can give (${gb(s.committed)} of ${gb(s.commitLimit)})` });
  const freePct = s.memTotal && s.memAvail != null ? (100 * s.memAvail) / s.memTotal : null; // not readable: the swap figure counts by itself, as before
  const swapPct = s.swapTotal && s.swapUsed != null ? (100 * s.swapUsed) / s.swapTotal : null;
  if (swapPct != null && swapPct > LIM.swapFullPct) p.push({ k: 'swapfull', t: `swap is ${Math.round(swapPct)}% full (${mb(s.swapUsed)} of ${mb(s.swapTotal)}): nothing is left for the next rush` });
  else if (s.swapUsed != null && s.swapUsed > LIM.swapMaxMb * 1e6 && (freePct == null || freePct < LIM.swapMemPct)) p.push({ k: 'swap', t: `${mb(s.swapUsed)} of swap in use${freePct == null ? '' : ` with free memory at ${Math.round(freePct)}%`}` });
  if (s.conns != null && s.conns > LIM.connMax) p.push({ k: 'conns', t: `${s.conns} connections (the limit is 120)` });
  return p;
}
const commitPct = (s) => (s.committed && s.commitLimit ? (100 * s.committed) / s.commitLimit : null);
// The kinds of problem that were not there at the last look of an open alert (none when nothing is open, or on a state from before 2026-12-30).
const newKinds = (st, p) => (st.since && st.kinds ? p.map((x) => x.k).filter((k) => !st.kinds.includes(k)) : []);
const label = (n) => ({ db: 'The database', auth: 'Sign-in', rest: 'The data API', realtime: 'Live updates', storage: 'File storage' }[n] || n);
const pct = (a, b) => Math.round((100 * a) / b) + '%';
const orRead = (v, f) => (v == null ? 'could not read' : f(v));

function fields(s) {
  const svc = s.health ? (s.health.every((x) => x.healthy) ? 'all healthy' : s.health.filter((x) => !x.healthy).map((x) => label(x.name)).join(', ') + ' not healthy') : 'could not read';
  return [
    ['Free memory', orRead(s.memAvail, (v) => (s.memTotal ? pct(v, s.memTotal) : 'could not read'))],
    ['Swap in use', orRead(s.swapUsed, (v) => (s.swapTotal ? `${mb(v)} of ${mb(s.swapTotal)}` : mb(v)))],
    ['Reserved memory', orRead(commitPct(s), (v) => Math.round(v) + '% of what the server can give')],
    ['Connections', orRead(s.conns, (v) => `${v} of 120`)],
    ['Supabase services', svc],
  ];
}

function title(p) {
  if (p.some((x) => ['metrics', 'pg', 'svc-db'].includes(x.k))) return 'Database: not answering';
  if (p.some((x) => ['mem', 'swap', 'commit', 'swapfull'].includes(x.k))) return 'Database: memory is running out';
  if (p.some((x) => x.k === 'conns')) return 'Database: too many connections';
  return 'Database: a Supabase service is not healthy';
}

// head = one emoji + the subject; the main line repeats the emoji and carries [TEST] (docs/reference/slack-notifications.md).
async function post(head, text, flds, context) {
  const test = TEST ? '[TEST] ' : '';
  const blocks = [{ type: 'header', text: { type: 'plain_text', text: head.slice(0, 150), emoji: true } }, { type: 'section', text: { type: 'mrkdwn', text: `${test}${head.split(' ')[0]} ${text}` } }];
  if (flds) blocks.push({ type: 'section', fields: flds.map(([a, b]) => ({ type: 'mrkdwn', text: `*${a}*\n${b}` })) });
  if (context) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: context }] });
  const msg = { channel: CHANNEL, text: `${test}${head}: ${text.replace(/<@[A-Z0-9]+> /, '')}`, blocks, unfurl_links: false, unfurl_media: false };
  if (DRY) { console.log('WOULD POST', JSON.stringify({ ...msg, ...AS }, null, 1)); return true; }
  if (!E.SLACK_BOT_TOKEN) { console.error('no SLACK_BOT_TOKEN: nothing posted'); return false; } // never counts as sent (Dec 9: a run before the token existed marked an alert open)
  try {
    for (const as of [AS, {}]) { // a clear refusal with the name and icon is tried once without them: the alarm matters more than its look
      const r = await fetch('https://slack.com/api/chat.postMessage', { method: 'POST', headers: { Authorization: `Bearer ${E.SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ ...msg, ...as }), signal: AbortSignal.timeout(10000) });
      const j = await r.json();
      if (j.ok === true) return true;
      console.error('slack', j.error);
    }
    return false;
  } catch (e) { console.error('slack', String(e)); return false; } // a Slack failure never fails the run; no blind retry
}

// Once a day, on the first run after 6 AM ET: yesterday's figures from Supabase's logs for the morning health email
// (Trello #265 step 6; Fred, Dec 8: here and not a GitHub job, whose daily runs start 8 to 14 hours late). Writes one
// sync_log row (source db-digest, details.day + details.lines) that public.log_db_digest_health() reads at 13:28 UTC.
// Logs API facts (measured, see scripts/probes/edge_logs.js): ClickHouse over one table `logs`, both bounds required,
// 24 hours per query, 1000 rows max, errors inside an HTTP 200, 10 queries a minute per token.
const APPS = { 'calendar.unclogme.app': 'Visit Calendar', 'ops.unclogme.app': 'Ops Portal', 'admin.unclogme.app': 'Admin Review', 'derm.unclogme.app': 'DERM Tracker', 'clients.unclogme.app': 'Client App', 'fp.unclogme.app': 'Field Portal', 'stamp.unclogme.app': 'Stamp Studio', 'planner.unclogme.app': 'Picture Planner', 'hub.unclogme.app': 'Hub' };
const appOf = (h) => (!h ? 'server jobs' : APPS[h] || (h.endsWith('.lovable.app') ? 'Lovable previews' : h));
const isoDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
function etMidnight(day) {
  for (const off of ['-05:00', '-04:00']) { const t = new Date(`${day}T00:00:00${off}`); if (isoDay(t) === day && et(t, { hour: '2-digit', hourCycle: 'h23' }) === '00') return t; }
  return null;
}
// The object a statement works on: the same rule as public.fn_db_query_label in the database (keep the two in step).
function queryLabel(q) {
  const m = /"([a-z_][a-z0-9_]*)"[.]"([a-z_][a-z0-9_]*)"[(]/.exec(q) || /(?:from|join)\s+"?([a-z_][a-z0-9_]*)"?[.]"?([a-z_][a-z0-9_]*)/i.exec(q) || /\b(?!pg_catalog[.])([a-z_][a-z0-9_]*)[.]([a-z_][a-z0-9_]*)\s*[(]/i.exec(q);
  return m ? `${m[1]}.${m[2]}` : String(q || '').replace(/\s+/g, ' ').slice(0, 60);
}
const top = (rows, k) => rows.slice(0, k).map(([name, n]) => `${name} ${n}`).concat(rows.length > k ? [`other ${rows.slice(k).reduce((a, [, n]) => a + n, 0)}`] : []).join(', ');

async function logs(sql, from, to) {
  const u = new URL(`https://api.supabase.com/v1/projects/${REF}/analytics/endpoints/logs`);
  u.searchParams.set('sql', sql);
  u.searchParams.set('iso_timestamp_start', from.toISOString().replace('.000Z', 'Z'));
  u.searchParams.set('iso_timestamp_end', to.toISOString().replace('.000Z', 'Z'));
  const r = await fetch(u, { headers: { Authorization: `Bearer ${E.SUPABASE_PAT}` }, signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || j.error || !Array.isArray(j.result)) throw new Error(`HTTP ${r.status} ${JSON.stringify((j && (j.error || j.message)) || '').slice(0, 120)}`);
  if (j.result.length >= 1000) throw new Error('hit the 1000-row cap');
  return j.result;
}

async function digestLines(day) {
  const from = etMidnight(day), to = new Date(from.getTime() + 864e5); // shortcut: the one 25-hour day a year loses its last hour (the API clips at 24 h)
  const stops = await logs(`select log_attributes['parsed.query_id'] id, count() n, any(substring(log_attributes['parsed.query'], 1, 4000)) q from logs where source = 'postgres_logs' and event_message = 'canceling statement due to statement timeout' group by id order by n desc limit 300`, from, to);
  const hosts = await logs(`select domain(coalesce(nullIf(log_attributes['request.headers.origin'], ''), log_attributes['request.headers.referer'])) h, count() n, countIf(toInt32OrZero(log_attributes['response.status_code']) >= 500) e5 from logs where source = 'edge_logs' group by h order by n desc limit 300`, from, to);
  const slow = await logs(`select log_attributes['request.path'] p, count() n, quantile(0.95)(toFloat64OrNull(log_attributes['response.origin_time'])) p95 from logs where source = 'edge_logs' and startsWith(log_attributes['request.path'], '/rest/v1/') and (log_attributes['request.method'] = 'GET' or startsWith(log_attributes['request.path'], '/rest/v1/rpc/')) group by p having n >= 20 order by p95 desc limit 3`, from, to);
  const requests = hosts.reduce((a, x) => a + Number(x.n), 0);
  if (!requests) return { lines: ['From the logs: Supabase returned no requests at all for this day, so these figures prove nothing.'], requests };
  const by = (rows, key, val) => [...rows.reduce((m, x) => m.set(key(x), (m.get(key(x)) || 0) + Number(val(x))), new Map())].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const st = by(stops, (x) => queryLabel(x.q), (x) => x.n), er = by(hosts, (x) => appOf(x.h), (x) => x.e5);
  const nSt = st.reduce((a, [, n]) => a + n, 0), nEr = er.reduce((a, [, n]) => a + n, 0);
  return {
    requests, stops: nSt, errors: nEr,
    lines: [
      `Stopped at the 8-second limit: ${nSt}${nSt ? ` (${top(st, 3)})` : ''}`,
      `Server errors: ${nEr}${nEr ? ` (${top(er, 3)})` : ''}, of ${requests.toLocaleString('en-US')} requests`,
      slow.length ? `Slowest reads (the slowest 1 call in 20): ${slow.map((x) => `${String(x.p).replace(/^\/rest\/v1\/(rpc\/)?/, '')} ${(Number(x.p95) / 1000).toFixed(1)} s`).join(', ')}` : 'Slowest reads: no read was called 20 times',
    ],
  };
}

async function digest(st, now) {
  const today = isoDay(now);
  if (Number(et(now, { hour: '2-digit', hourCycle: 'h23' })) < 6 || st.digestDay === today) return;
  const day = isoDay(etMidnight(today).getTime() - 3600e3); // yesterday, Eastern
  let d, status = 'success';
  try { d = await digestLines(day); } catch (e) {
    st.digestTries = st.digestTriesDay === today ? (st.digestTries || 0) + 1 : 1; st.digestTriesDay = today;
    console.error('digest', String(e.message || e));
    if (st.digestTries < 3) return; // the next run, 5 minutes later, tries again
    d = { lines: [`From the logs: could not read Supabase's logs 3 times this morning (${String(e.message || e).slice(0, 120)}).`] }; status = 'error';
  }
  const r = await fetch(`${E.SUPABASE_URL}/rest/v1/sync_log`, { method: 'POST', signal: AbortSignal.timeout(8000), headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ sync_source: 'db-digest', started_at: new Date(now), finished_at: new Date(), status, details: { day, ...d } }) });
  if (r.ok) st.digestDay = today; else console.error('digest sync_log HTTP', r.status); // not written: the next run tries again
}

async function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch {}
  try { // fallback while the database answers: the last run's state in sync_log
    const r = await fetch(`${E.SUPABASE_URL}/rest/v1/sync_log?sync_source=eq.db-watchdog&select=details&order=started_at.desc&limit=1`, { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` }, signal: AbortSignal.timeout(8000) });
    if (r.ok) return (await r.json())[0]?.details?.state || {};
  } catch {}
  return {};
}

// The server started again since the last check. shortcut: a restart of Postgres alone (the machine stays up) is only in the morning digest.
const restarted = (s, st) => !!(s.boot && st.boot && s.boot - st.boot > 60);

// One reading, and when it shows a problem that is not posted yet, a second one: only what is still wrong counts.
async function check(st, read = readNow) {
  const first = await read();
  if (!problems(first).length || (st.since && !newKinds(st, problems(first)).length)) return first;
  console.log('first reading:', problems(first).map((x) => x.k).join(', '), first.metricsWhy || '');
  await new Promise((r) => setTimeout(r, LIM.confirmSec * 1000));
  return read();
}

async function main() {
  const started = new Date();
  const now = started.getTime();
  const st = await readState();
  const s = await check(st);
  const p = problems(s);
  const ping = TEST ? '' : `<@${FRED}> `;
  const re = restarted(s, st);
  const reAt = re ? et(s.boot * 1000) + ' ET' : '';
  let action = 'none', told = !re;

  if (p.length && !st.since) {
    const ok = await post('🔴 ' + title(p), `${ping}Since ${et(now)} ET: ${p.map((x) => x.t).join('; ')}. When the database stops, every app stops with it, as on Dec 2.`, fields(s), `Checked every 5 minutes. A reminder at ${et(now + LIM.remindMin * 60000)} ET if it lasts, and a message when it is back to normal.`);
    if (ok) Object.assign(st, { since: now, lastPost: now, title: title(p) });
    action = 'alert';
  } else if (p.length && newKinds(st, p).length) {
    const fresh = p.filter((x) => newKinds(st, p).includes(x.k)), rest = p.filter((x) => !fresh.includes(x));
    const ok = await post('🔴 ' + title(p), `${ping}Since ${et(now)} ET, on top of the alert of ${et(st.since)} ET: ${fresh.map((x) => x.t).join('; ')}.${rest.length ? ` Still: ${rest.map((x) => x.t).join('; ')}.` : ''}`, fields(s), `Next reminder at ${et(now + LIM.remindMin * 60000)} ET.`);
    if (ok) Object.assign(st, { lastPost: now, title: title(p) });
    action = 'again';
  } else if (p.length && now - (st.lastPost || 0) >= LIM.remindMin * 60000 - 30000) {
    const mins = Math.round((now - st.since) / 60000);
    const ok = await post(`🟠 Still: ${(st.title || title(p)).replace(/^Database: /, '')} (${mins} minutes)`, `${p.map((x) => x.t).join('; ')}. Since ${et(st.since)} ET.`, null, `Next reminder at ${et(now + LIM.remindMin * 60000)} ET.`);
    if (ok) st.lastPost = now;
    action = 'reminder';
  } else if (!p.length && st.since) {
    const mins = Math.round((now - st.since) / 60000);
    const ok = await post('✅ Database: back to normal', `Since ${et(now)} ET: ${fields(s).map(([a, b]) => `${a.startsWith('Supabase') ? a : a.toLowerCase()} ${b}`).join(', ')}. It lasted ${mins} minutes (${et(st.since)} to ${et(now)} ET).${re ? ` The server restarted at ${reAt}.` : ''}`);
    if (ok) { delete st.since; delete st.lastPost; delete st.title; delete st.kinds; told = true; }
    action = 'back to normal';
  } else if (re) {
    told = await post('🟠 Database: the server restarted', `${ping}It restarted at ${reAt} and is answering again. Every app was down just before that.`, fields(s), 'One message per restart.');
    action = 'restart';
  }
  if (s.boot && told) st.boot = s.boot;
  if (st.since) st.kinds = p.map((x) => x.k); // what is wrong at this look: a kind that comes back later is new again

  const cp = commitPct(s);
  if (!DRY && E.WATCHDOG_NO_LOG !== '1') await digest(st, now).catch((e) => console.error('digest', String(e))); // never fails the check
  try { if (!DRY) fs.writeFileSync(STATE_FILE, JSON.stringify(st)); } catch (e) { console.error('state file', String(e)); }
  const reading = { memFreePct: s.memTotal && s.memAvail != null ? Math.round((1000 * s.memAvail) / s.memTotal) / 10 : null, swapMb: s.swapUsed != null ? Math.round(s.swapUsed / 1e5) / 10 : null, swapPct: s.swapTotal && s.swapUsed != null ? Math.round((100 * s.swapUsed) / s.swapTotal) : null, conns: s.conns, commitPct: cp != null ? Math.round(cp) : null, unhealthy: (s.health || []).filter((x) => !x.healthy).map((x) => x.name), healthWhy: s.healthWhy, metricsWhy: s.metricsWhy, memStallSec: s.stall != null ? Math.round(s.stall) : null };
  console.log(JSON.stringify({ action, problems: p.map((x) => x.k), reading }));
  if (DRY || E.WATCHDOG_NO_LOG === '1') return;
  try { // best effort: the database may be the thing that is down
    await fetch(`${E.SUPABASE_URL}/rest/v1/sync_log`, { method: 'POST', signal: AbortSignal.timeout(8000), headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ sync_source: 'db-watchdog', started_at: started, finished_at: new Date(), duration_seconds: (Date.now() - started) / 1000, status: 'success', details: { host: E.RAILWAY_SERVICE_NAME ? 'railway' : 'local', action, problems: p.map((x) => x.k), reading, state: st, test: TEST } }) });
  } catch (e) { console.error('sync_log', String(e)); }
}

// Self-check of the two pure parts (node db_watchdog.js --selftest): a must-fire case and a must-not-fire case.
if (process.argv.includes('--selftest')) {
  const assert = require('assert');
  const txt = 'node_memory_MemTotal_bytes{a="1"} 4e9\nnode_memory_MemAvailable_bytes{a="1"} 4e8\npg_stat_database_num_backends{d="x"} 60\npg_stat_database_num_backends{d="y"} 50\n';
  assert.equal(metric(txt, 'pg_stat_database_num_backends'), 110);
  assert.equal(metric(txt, 'node_memory_MemTotal'), null);
  const bad = { health: [{ name: 'db', healthy: true }], memTotal: 4e9, memAvail: 4e8, swapUsed: 20480, conns: 110, pgUp: 1 };
  assert.deepEqual(problems(bad).map((x) => x.k), ['mem', 'conns']);
  const good = { health: [{ name: 'db', healthy: true }], memTotal: 4e9, memAvail: 2.8e9, swapUsed: 20480, conns: 13, pgUp: 1 };
  assert.deepEqual(problems(good), []);
  // a key pasted on two lines stops the run by NAME (2026-12-20: its fetch error printed half the key into the log)
  assert.deepEqual(badSecrets({ SUPABASE_PAT: 'sbp_a\nb', SLACK_BOT_TOKEN: 'xoxb-ok', SUPABASE_URL: 'a b', RAILWAY_X_KEY: 'a b' }), ['SUPABASE_PAT']);
  // Dec 11 to 12: 70 MB left in swap after a peak, more than half the memory free: 45 posts for nothing. Swap counts only when memory is short too.
  assert.deepEqual(problems({ ...good, memAvail: 2.2e9, swapUsed: 70e6 }), []);
  assert.deepEqual(problems({ ...good, memAvail: 1.0e9, swapUsed: 70e6 }).map((x) => x.k), ['swap']);
  assert.deepEqual(problems({ ...good, memAvail: 4e8, swapUsed: 70e6 }).map((x) => x.k), ['mem', 'swap']);
  assert.deepEqual(problems({ ...good, memTotal: null, memAvail: null, swapUsed: 70e6 }).map((x) => x.k), ['swap']);
  assert.deepEqual(problems({ ...good, memAvail: 1.0e9, swapUsed: 20480 }), []);
  // 2026-12-30: reserved memory and a full swap. Real readings: Dec 21 1:30 PM (124% reserved, 34% free: the old rules said nothing),
  // Dec 29 2:15 PM (65% free, swap 96% full: the old rules said "back to normal", 10 minutes before the restart).
  const SW = 1073.74e6, CL = 2.936e9;
  assert.deepEqual(problems({ ...good, memAvail: 1.35e9, committed: 1.24 * CL, commitLimit: CL }).map((x) => x.k), ['commit']);
  assert.deepEqual(problems({ ...good, committed: 1.09 * CL, commitLimit: CL }), []);
  assert.deepEqual(problems({ ...good, committed: null, commitLimit: CL }), []);
  assert.deepEqual(problems({ ...good, memAvail: 2.6e9, swapUsed: 985.6e6, swapTotal: SW }).map((x) => x.k), ['swapfull']);
  assert.deepEqual(problems({ ...good, memAvail: 2.55e9, swapUsed: 698.2e6, swapTotal: SW }), []); // Dec 15 11:15 AM: 65% full, memory free: over
  assert.deepEqual(problems({ ...good, memAvail: 3.9e8, swapUsed: 1073.6e6, swapTotal: SW, committed: 1.61 * CL, commitLimit: CL }).map((x) => x.k), ['mem', 'commit', 'swapfull']);
  assert.deepEqual(problems({ ...good, memAvail: 1.0e9, swapUsed: 230.7e6, swapTotal: SW }).map((x) => x.k), ['swap']); // the old swap rule still holds under 70%
  assert.equal(title([{ k: 'commit' }]), 'Database: memory is running out');
  assert.equal(title([{ k: 'swapfull' }]), 'Database: memory is running out');
  assert.ok(fields({ ...good, swapTotal: SW, committed: 1.24 * CL, commitLimit: CL }).some(([a, b]) => a === 'Reserved memory' && b.startsWith('124%')));
  assert.ok(fields(good).some(([a, b]) => a === 'Reserved memory' && b === 'could not read'));
  // a new kind on top of an open alert is new; the same kinds, nothing open, or a state from before this change are not
  assert.deepEqual(newKinds({ since: 1, kinds: ['swapfull'] }, [{ k: 'commit' }, { k: 'swapfull' }]), ['commit']);
  assert.deepEqual(newKinds({ since: 1, kinds: ['commit', 'swapfull'] }, [{ k: 'swapfull' }]), []);
  assert.deepEqual(newKinds({ since: 1 }, [{ k: 'commit' }]), []);
  assert.deepEqual(newKinds({}, [{ k: 'commit' }]), []);
  assert.deepEqual(problems({ healthWhy: 'no answer in 10 seconds', metricsWhy: 'HTTP 503' }).map((x) => x.k), ['metrics']);
  assert.deepEqual(problems({ ...good, health: null, healthWhy: 'HTTP 502' }), []); // Dec 9, 3:00 AM, 10:55 AM and 2:00 PM: three false alarms
  assert.deepEqual(problems({ ...good, health: [{ name: 'auth', healthy: false }] }).map((x) => x.k), ['svc-auth']);
  // the digest's pure parts: the same label fixtures as the migration 2026-12-08_2200, and Eastern midnight both sides of a clock change
  assert.equal(queryLabel('WITH pgrst_source AS (SELECT "pgrst_call".* FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL "ops"."calendar_grease_estimates"("p_from" := pgrst_body."p_from") pgrst_call) SELECT pg_catalog.count(_postgrest_t)'), 'ops.calendar_grease_estimates');
  assert.equal(queryLabel('WITH pgrst_source AS ( SELECT "ops"."v_calendar_visit"."id" FROM "ops"."v_calendar_visit" )'), 'ops.v_calendar_visit');
  assert.equal(queryLabel('select * from client."v_client_billing" where x = $1'), 'client.v_client_billing');
  assert.equal(queryLabel('SELECT pg_catalog.count(*), public.fn_refresh_stop_facts()'), 'public.fn_refresh_stop_facts');
  assert.equal(queryLabel('BEGIN'), 'BEGIN');
  assert.equal(etMidnight('2026-12-08').toISOString(), '2026-12-08T05:00:00.000Z');
  assert.equal(etMidnight('2026-07-04').toISOString(), '2026-07-04T04:00:00.000Z');
  assert.equal(appOf(''), 'server jobs');
  assert.equal(appOf('calendar.unclogme.app'), 'Visit Calendar');
  assert.equal(top([['a', 5], ['b', 3], ['c', 2], ['d', 1], ['e', 1]], 3), 'a 5, b 3, c 2, other 2');
  assert.deepEqual([[{ boot: 1000 }, {}], [{ boot: 1000 }, { boot: 1000 }], [{ boot: null }, { boot: 1000 }], [{ boot: 5000 }, { boot: 1000 }]].map(([a, b]) => restarted(a, b)), [false, false, false, true]);
  // the second reading: a blip is dropped, a problem that lasts is kept, an alert already posted is not read twice
  LIM.confirmSec = 0;
  const seq = (...a) => { const f = async () => (f.n++, a.shift()); f.n = 0; return f; };
  const down = { health: null, healthWhy: 'HTTP 502', metricsWhy: 'HTTP 503' };
  (async () => {
    const full = { ...good, memAvail: 2.6e9, swapUsed: 985.6e6, swapTotal: SW }, peak = { ...full, committed: 1.3 * CL, commitLimit: CL };
    for (const [st, reads, n, want] of [[{}, [good], 1, []], [{}, [down, good], 2, []], [{}, [down, down], 2, ['metrics']], [{}, [bad, bad], 2, ['mem', 'conns']], [{ since: 1 }, [down], 1, ['metrics']],
      [{ since: 1, kinds: ['swapfull'] }, [full], 1, ['swapfull']], [{ since: 1, kinds: ['swapfull'] }, [peak, full], 2, ['swapfull']], [{ since: 1, kinds: ['swapfull'] }, [peak, peak], 2, ['commit', 'swapfull']]]) {
      const f = seq(...reads);
      assert.deepEqual(problems(await check(st, f)).map((x) => x.k), want);
      assert.equal(f.n, n);
    }
    console.log('selftest ok');
  })().catch((e) => { console.error(e); process.exit(1); });
} else if (process.argv.includes('--digest')) { // node db_watchdog.js --digest YYYY-MM-DD: print that day's lines, write nothing
  digestLines(process.argv[process.argv.indexOf('--digest') + 1]).then((d) => console.log(JSON.stringify(d, null, 1)), (e) => { console.error(e); process.exit(1); });
} else if (require.main === module) {
  exitOnBadSecrets(); // a key on two lines would print itself in a fetch error
  main().catch((e) => { console.error(e); process.exit(1); });
} else module.exports = { problems, title, fields, newKinds, commitPct, LIM }; // for a replay of stored readings: nothing runs
