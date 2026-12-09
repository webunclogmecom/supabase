// db_watchdog.js: the 5-minute database watchdog (Trello #265, Fred's pick G1 of 2026-12-02, round 1 picks of 2026-12-08).
// Runs OUTSIDE the database (Railway service db-watchdog, every 5 min) so it still works when the database is down.
// Reads Supabase's health page (SUPABASE_PAT, Fred's pick) and the database's metrics page (Basic service_role:<secret key>),
// posts in #apps-notifications as UnclogMe Apps only when something is wrong: once when it starts (pings Fred, M1),
// a reminder every 30 min while it lasts, once when it is over; a yellow line at most once a day past 80% committed
// memory (W1). Swap counts above 50 MB (S1: about 20 KB is always in use). Spec: Supabase/docs/specs/2026-12-08-db-watchdog-265.md
// DRY_RUN=1 prints instead of posting. WATCHDOG_TEST=1 marks posts [TEST] and never pings. Every limit is an env value.
// It never runs through run_logged.js (that writes to the database, the thing that may be down); it writes its own
// sync_log row (source db-watchdog) when the database answers, and a failed write or post never fails the run.
'use strict';
const fs = require('fs');
const path = require('path');

const E = process.env;
const REF = (E.SUPABASE_URL || '').match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1] || E.SUPABASE_PROJECT_ID;
const KEY = E.SUPABASE_SERVICE_ROLE_KEY;
const DRY = E.DRY_RUN === '1';
const TEST = E.WATCHDOG_TEST === '1';
const LIM = {
  memMinPct: Number(E.WATCHDOG_MEM_MIN_PCT || 15),
  swapMaxMb: Number(E.WATCHDOG_SWAP_MAX_MB || 50),
  connMax: Number(E.WATCHDOG_CONN_MAX || 100),
  commitWarnPct: Number(E.WATCHDOG_COMMIT_WARN_PCT || 80),
  remindMin: Number(E.WATCHDOG_REMIND_MIN || 30),
};
const CHANNEL = E.SLACK_CHANNEL || 'C0BJYHQKZM1'; // #apps-notifications
const FRED = E.SLACK_PING_USER || 'U0AN9B9MVHN';
const STATE_FILE = E.WATCHDOG_STATE_FILE || (fs.existsSync('/data') ? '/data/db-watchdog-state.json' : path.join(require('os').tmpdir(), 'db-watchdog-state.json'));

const et = (d, o = { hour: 'numeric', minute: '2-digit' }) => new Date(d).toLocaleString('en-US', { timeZone: 'America/New_York', ...o });
const etDay = (d) => et(d, { year: 'numeric', month: '2-digit', day: '2-digit' });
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
    s.committed = metric(t, 'node_memory_Committed_AS_bytes');
    s.commitLimit = metric(t, 'node_memory_CommitLimit_bytes');
    s.conns = metric(t, 'pg_stat_database_num_backends');
    s.pgUp = metric(t, 'pg_up');
  }
  return s;
}

// What is wrong right now: a list of short reasons (empty = all fine).
function problems(s) {
  const p = [];
  if (s.healthWhy) p.push({ k: 'health', t: `Supabase's health page did not answer (${s.healthWhy})` });
  for (const x of s.health || []) if (!x.healthy) p.push({ k: 'svc-' + x.name, t: `${label(x.name)} is not healthy (${x.status})` });
  if (s.metricsWhy) p.push({ k: 'metrics', t: `the database's metrics page did not answer (${s.metricsWhy})` });
  if (s.pgUp === 0) p.push({ k: 'pg', t: 'the database reports itself down' });
  if (s.memTotal && s.memAvail != null && (100 * s.memAvail) / s.memTotal < LIM.memMinPct) p.push({ k: 'mem', t: `free memory is down to ${pct(s.memAvail, s.memTotal)} (${gb(s.memAvail)} of ${gb(s.memTotal)})` });
  if (s.swapUsed != null && s.swapUsed > LIM.swapMaxMb * 1e6) p.push({ k: 'swap', t: `${mb(s.swapUsed)} of swap in use` });
  if (s.conns != null && s.conns > LIM.connMax) p.push({ k: 'conns', t: `${s.conns} connections (the limit is 120)` });
  return p;
}
const label = (n) => ({ db: 'The database', auth: 'Sign-in', rest: 'The data API', realtime: 'Live updates', storage: 'File storage' }[n] || n);
const pct = (a, b) => Math.round((100 * a) / b) + '%';
const orRead = (v, f) => (v == null ? 'could not read' : f(v));

function fields(s) {
  const svc = s.health ? (s.health.every((x) => x.healthy) ? 'all healthy' : s.health.filter((x) => !x.healthy).map((x) => label(x.name)).join(', ') + ' not healthy') : 'could not read';
  return [
    ['Free memory', orRead(s.memAvail, (v) => (s.memTotal ? pct(v, s.memTotal) : 'could not read'))],
    ['Swap in use', orRead(s.swapUsed, mb)],
    ['Connections', orRead(s.conns, (v) => `${v} of 120`)],
    ['Supabase services', svc],
  ];
}

function title(p) {
  if (p.some((x) => ['health', 'metrics', 'pg'].includes(x.k) || x.k === 'svc-db')) return 'Database: not answering';
  if (p.some((x) => x.k === 'mem' || x.k === 'swap')) return 'Database: memory is running out';
  if (p.some((x) => x.k === 'conns')) return 'Database: too many connections';
  return 'Database: a Supabase service is not healthy';
}

async function post(head, text, flds, context) {
  const h = (TEST ? '[TEST] ' : '') + head;
  const blocks = [{ type: 'header', text: { type: 'plain_text', text: h.slice(0, 150), emoji: true } }, { type: 'section', text: { type: 'mrkdwn', text } }];
  if (flds) blocks.push({ type: 'section', fields: flds.map(([a, b]) => ({ type: 'mrkdwn', text: `*${a}*\n${b}` })) });
  if (context) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: context }] });
  const msg = { channel: CHANNEL, text: `${h}: ${text.replace(/<@[A-Z0-9]+> /, '')}`, blocks, unfurl_links: false, unfurl_media: false };
  if (DRY) { console.log('WOULD POST', JSON.stringify(msg, null, 1)); return true; }
  if (!E.SLACK_BOT_TOKEN) { console.error('no SLACK_BOT_TOKEN: nothing posted'); return false; } // never counts as sent (Dec 9: a run before the token existed marked an alert open)
  try {
    const r = await fetch('https://slack.com/api/chat.postMessage', { method: 'POST', headers: { Authorization: `Bearer ${E.SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(msg), signal: AbortSignal.timeout(10000) });
    const j = await r.json();
    if (!j.ok) console.error('slack', j.error);
    return j.ok === true;
  } catch (e) { console.error('slack', String(e)); return false; } // a Slack failure never fails the run; no blind retry
}

async function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch {}
  try { // fallback while the database answers: the last run's state in sync_log
    const r = await fetch(`${E.SUPABASE_URL}/rest/v1/sync_log?sync_source=eq.db-watchdog&select=details&order=started_at.desc&limit=1`, { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` }, signal: AbortSignal.timeout(8000) });
    if (r.ok) return (await r.json())[0]?.details?.state || {};
  } catch {}
  return {};
}

async function main() {
  const started = new Date();
  const s = await readNow();
  const p = problems(s);
  const st = await readState();
  const now = Date.now();
  let action = 'none';

  if (p.length && !st.since) {
    const ping = TEST ? '' : `<@${FRED}> `;
    const ok = await post('🔴 ' + title(p), `${ping}Since ${et(now)}: ${p.map((x) => x.t).join('; ')}. When the database stops, every app stops with it, as on Dec 2.`, fields(s), `Checked every 5 minutes. A reminder at ${et(now + LIM.remindMin * 60000)} if it lasts, and a message when it is back to normal.`);
    if (ok) Object.assign(st, { since: now, lastPost: now, title: title(p) });
    action = 'alert';
  } else if (p.length && now - (st.lastPost || 0) >= LIM.remindMin * 60000 - 30000) {
    const mins = Math.round((now - st.since) / 60000);
    const ok = await post(`🟠 Still: ${(st.title || title(p)).replace(/^Database: /, '')} (${mins} minutes)`, `${p.map((x) => x.t).join('; ')}. Since ${et(st.since)}.`, null, `Next reminder at ${et(now + LIM.remindMin * 60000)}.`);
    if (ok) st.lastPost = now;
    action = 'reminder';
  } else if (!p.length && st.since) {
    const mins = Math.round((now - st.since) / 60000);
    const ok = await post('✅ Database: back to normal', `Since ${et(now)}: ${fields(s).map(([a, b]) => `${a.toLowerCase()} ${b}`).join(', ')}. It lasted ${mins} minutes (${et(st.since)} to ${et(now)}).`);
    if (ok) { delete st.since; delete st.lastPost; delete st.title; }
    action = 'back to normal';
  }

  const commitPct = s.committed && s.commitLimit ? (100 * s.committed) / s.commitLimit : null;
  if (commitPct != null && commitPct > LIM.commitWarnPct && st.warnDay !== etDay(now)) {
    const ok = await post('🟡 Database: memory commitment over 80%', `Committed memory reached ${Math.round(commitPct)}% of the limit at ${et(now)}. Nothing is down. The Dec 2 check said: past 80% on a normal day, it is time for the Large server.`, null, 'At most once a day.');
    if (ok) st.warnDay = etDay(now);
  }

  try { if (!DRY) fs.writeFileSync(STATE_FILE, JSON.stringify(st)); } catch (e) { console.error('state file', String(e)); }
  const reading = { memFreePct: s.memTotal && s.memAvail != null ? Math.round((1000 * s.memAvail) / s.memTotal) / 10 : null, swapMb: s.swapUsed != null ? Math.round(s.swapUsed / 1e5) / 10 : null, conns: s.conns, commitPct: commitPct != null ? Math.round(commitPct) : null, unhealthy: (s.health || []).filter((x) => !x.healthy).map((x) => x.name), healthWhy: s.healthWhy, metricsWhy: s.metricsWhy };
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
  assert.deepEqual(problems({ healthWhy: 'no answer in 10 seconds', metricsWhy: 'HTTP 503' }).map((x) => x.k), ['health', 'metrics']);
  console.log('selftest ok');
} else {
  main().catch((e) => { console.error(e); process.exit(1); });
}
