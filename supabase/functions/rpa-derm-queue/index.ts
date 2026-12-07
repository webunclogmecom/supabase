// ============================================================================
// rpa-derm-queue/index.ts — Edge Function
// ============================================================================
// Read endpoint for Jonathan's GDO Online Reporting bot: "what should I report?"
// Work unit = a Line-Item-27 VISIT linked to a manifest, not yet reported.
// Contract: docs/handoffs/2026-07-21_rpa_bot_reply_to_john.md.
//
// GET /functions/v1/rpa-derm-queue            → up to 25 live-queue manifests
// GET /functions/v1/rpa-derm-queue?mode=dryrun → historical sample (testing)
// GET /functions/v1/rpa-derm-queue?mode=peek   → the live queue, READ ONLY: same rows
//     and order as live, NO lease (2026-10-20). For the bot's 08:00 digest "in queue"
//     count: its live fetch leased every waiting row for 20h, so a visit waiting at
//     08:00 was filed about 20h late. Never file a peeked row: it is not leased.
// GET /functions/v1/rpa-derm-queue?mode=waiting → READ ONLY, NO lease (2026-12-07, Trello #266 step 3): the reports
//     the Tracker counts as waiting that the bot NEVER tried (derm.fn_gdo_pending() rows with attempted_at NULL, the
//     rule the Ops Portal counts and Fred's health email names). For the bot's 08:00 digest "Not tried yet" group:
//     when the county times out, a run stops after 3 timeouts and the rest of the queue gets no ledger row, so the
//     bot's own lists could not name it. Shape: { generated_at, mode: 'waiting', count, reports: [{ visit_id,
//     manifest_id, gdo_id, gdo_number, client_code, client_name, ticket_number, visit_date }] }. Never file these.
//
// Auth: header `x-rpa-key` matched against the RPA_BOT_KEYS secret
// (comma-separated list so a key rotation is add-new, swap, remove-old with
// zero downtime). verify_jwt=false in config.toml — the bot has no Supabase
// JWT; this header IS the auth. Server-to-server only, no CORS surface.
//
// Response shape (documented for Jonathan in the repo README):
// { generated_at, mode: 'live'|'dryrun'|'peek', count, reports: [{   (mode 'waiting': its own shape, above)
//     visit_id, manifest_id, dry_run, client_code, client_name, client_email,
//     address, city, zip, county, gdo_number, service_date, dump_ticket_date,
//     ticket_number, jurisdiction, white_manifest_number, disposal_facility,
//     documents: { address: [], receipt: [] }   // always empty since 2026-10-18 (v31)
// }]}
// documents (2026-10-18_2100): sent EMPTY, key kept so the shape does not change. The county's GDO online report
// form takes no attachment and the bot never downloaded these (read in its code and docs), so signing the raw
// multi-client sheet only exposed other clients' rows. A report is never held for a sheet.
// ticket_number (2026-07-24) = the dump-ticket number to file, regardless of
// county: Miami-Dade loads carry it as the white manifest #, Broward/PBC loads
// as the yellow Septage Receiving #. USE THIS, not white_manifest_number, which
// is NULL for Broward loads (kept only for back-compat). jurisdiction is
// 'dade' | 'broward' | 'unknown'.
//
// Lifecycle gates (SUCCESS permanent, 20h attempt cooldown, data-errors held
// until the manifest changes) live in public.v_derm_portal_queue — the DB is
// the single source of queue truth, this fn only shapes JSON.
// ============================================================================

import { createClient } from 'jsr:@supabase/supabase-js@2'
import { toQueueItem } from '../_shared/rpa-queue-item.ts'

const BATCH_CAP = 25
// Dry-run only: how many rows of v_derm_portal_dryrun to read before sampling.
// The view holds 49 rows (2026-09-18) and only grows if the launch cutoff moves;
// 500 leaves room and stays under PostgREST's own 1000-row default.
const DRYRUN_SCAN_CAP = 500

// Dry-run sampling: rows arrive grouped by jurisdiction, newest first within each
// group. Round-robin across the groups (sorted by name, so the order is stable:
// broward, dade, unknown) until the cap, so every jurisdiction that has rows is
// represented however lopsided the counts are. Live mode never calls this.
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>
function interleaveByJurisdiction(rows: Row[], cap: number): Row[] {
  const groups = new Map<string, Row[]>()
  for (const r of rows) {
    const k = typeof r.jurisdiction === 'string' ? r.jurisdiction : 'unknown'
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k)!.push(r)
  }
  const lanes = [...groups.keys()].sort().map((k) => groups.get(k)!)
  const out: Row[] = []
  for (let i = 0; out.length < cap && lanes.some((l) => i < l.length); i++) {
    for (const lane of lanes) {
      if (i < lane.length && out.length < cap) out.push(lane[i])
    }
  }
  return out
}

const KEYS = (Deno.env.get('RPA_BOT_KEYS') ?? '')
  .split(',')
  .map((k) => k.trim())
  .filter(Boolean)

function json(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405)

  if (KEYS.length === 0) {
    console.error('RPA_BOT_KEYS secret not configured')
    return json({ error: 'service_not_configured' }, 503)
  }
  const presented = req.headers.get('x-rpa-key') ?? ''
  if (!KEYS.includes(presented)) return json({ error: 'unauthorized' }, 401)

  const url = new URL(req.url)
  // 2026-10-20 (v33): an unknown mode is REFUSED, never read as live. Live is the one mode that leases, so a typo
  // ('Peek', 'peeek') used to hold every waiting visit for 20h while looking like a harmless read.
  // v34: a mistyped KEY ('?Mode=peek') was ignored, so the call was live and leased; any query key other than one
  // `mode` is refused too.
  const keys = [...url.searchParams.keys()]
  if (keys.some((k) => k !== 'mode') || keys.length > 1) {
    return json({ error: 'unknown_query', allowed: ['mode'], note: 'omit mode for the live queue' }, 400)
  }
  const rawMode = url.searchParams.get('mode')
  if (rawMode !== null && rawMode !== 'dryrun' && rawMode !== 'peek' && rawMode !== 'waiting') {
    return json({ error: 'unknown_mode', allowed: ['dryrun', 'peek', 'waiting'], note: 'omit mode for the live queue' }, 400)
  }
  const mode = rawMode === 'dryrun' ? 'dryrun' : rawMode === 'peek' ? 'peek' : rawMode === 'waiting' ? 'waiting' : 'live'
  const view = mode === 'dryrun' ? 'v_derm_portal_dryrun' : 'v_derm_portal_queue'

  // x-app-source tags the lease writes as 'gdo-report-bot' for the activity
  // trail (Automated GDO Reporting), not the generic fallback. 2026-07-21i.
  const sb = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { global: { headers: { 'x-app-source': 'gdo-report-bot' } } },
  )

  // WAITING (2026-12-07, #266): read only, never leases, never the queue view. The rule lives once, in
  // derm.fn_gdo_pending() (service_role holds EXECUTE since 2026-12-07_1200); names come from the DERM fields view.
  if (mode === 'waiting') {
    const { data: pend, error: pErr } = await sb.schema('derm').rpc('fn_gdo_pending')
    if (pErr) {
      console.error('waiting query failed:', pErr.message)
      return json({ error: 'waiting_query_failed' }, 500)
    }
    const never = ((pend ?? []) as Row[]).filter((p) => p.attempted_at === null && p.gdo_id !== null)
    let reports: Row[] = []
    if (never.length > 0) {
      const { data: f, error: fErr } = await sb
        .from('v_derm_portal_fields')
        .select('visit_id, manifest_id, gdo_id, gdo_number, client_code, client_name, ticket_number, visit_date')
        .in('visit_id', [...new Set(never.map((p) => p.visit_id))])
      if (fErr) {
        console.error('waiting names failed:', fErr.message)
        return json({ error: 'waiting_query_failed' }, 500)
      }
      const want = new Set(never.map((p) => `${p.visit_id}:${p.gdo_id}`))
      reports = ((f ?? []) as Row[])
        .filter((r) => want.has(`${r.visit_id}:${r.gdo_id}`))
        .sort((a, b) => String(a.visit_date).localeCompare(String(b.visit_date)) || a.visit_id - b.visit_id
          || String(a.gdo_number).localeCompare(String(b.gdo_number)))
    }
    return json({ generated_at: new Date().toISOString(), mode, count: reports.length, reports }, 200)
  }

  // LIVE: oldest first, capped, the DB decides. Unchanged since launch.
  //
  // DRY-RUN (2026-09-18, Fred: "i'd expect to read all kind when i do the
  // dry-run if it's for testing"): the sample used to be the 25 OLDEST rows of
  // v_derm_portal_dryrun, which are all Miami-Dade (Jan-Apr 2026). The view's
  // Broward rows (2 of 49) sat past the cap, so a bot tested against dry-run had
  // never once seen a yellow ticket. The sample is now newest-first within each
  // jurisdiction and interleaved across them (broward, dade, broward, dade, dade
  // ...), so every kind lands inside the cap whatever the counts. It is a
  // SAMPLE, not a queue: no lease, no ordering contract, capped at the same 25.
  let rows: Row[] | null
  if (mode !== 'dryrun') {
    const { data, error } = await sb
      .from(view)
      .select('*')
      .order('dump_ticket_date', { ascending: true })
      .order('manifest_id', { ascending: true })
      .limit(BATCH_CAP)
    if (error) {
      console.error('queue query failed:', error.message)
      return json({ error: 'queue_query_failed' }, 500)
    }
    rows = data
  } else {
    const { data, error } = await sb
      .from(view)
      .select('*')
      .order('jurisdiction', { ascending: true })
      .order('dump_ticket_date', { ascending: false })
      .order('manifest_id', { ascending: true })
      .limit(DRYRUN_SCAN_CAP)
    if (error) {
      console.error('dryrun query failed:', error.message)
      return json({ error: 'queue_query_failed' }, 500)
    }
    rows = interleaveByJurisdiction(data ?? [], BATCH_CAP)
  }

  // One row per code-27 VISIT to report online. The item shape lives in _shared/rpa-queue-item.ts (2026-10-29):
  // the DERM Tracker's "File it with the bot" sends the bot the same item.
  const reports = (rows ?? []).map((r) => toQueueItem(r, mode === 'dryrun'))

  // Dispense lease (hardening 2026-07-21f): hold each LIVE code-27 VISIT we hand
  // out for 20h even before any result lands, so a crash between the portal
  // report and the result POST cannot cause a re-dispense -> double-report.
  // Dryrun fetches do not lease. Best-effort: a lease failure must not block
  // serving the batch (the submission gates are the backstop).
  if (mode === 'live' && reports.length > 0) {
    const { error: leaseErr } = await sb
      .from('derm_portal_leases')
      // 🛑 The lease is per (VISIT, PERMIT) since 2026-08-31. It used to be keyed
      // on the visit alone, which meant dispensing one permit of a multi-permit
      // manifest hid its siblings for the full 20h, which is what made Casa Neos
      // take three days to file three permits. A NULL gdo_id still blocks the
      // whole ticket (legacy rows, and the conservative direction).
      .upsert(
        reports.map((r) => ({
          visit_id: r.visit_id,
          gdo_id: r.gdo_id ?? null,
          leased_at: new Date().toISOString(),
        })),
        { onConflict: 'visit_id,gdo_id' },
      )
    if (leaseErr) console.error('lease upsert failed (serving anyway):', leaseErr.message)
  }

  // ---- why is the queue empty? -------------------------------------------------
  // Jonathan, 2026-08-25: "the queue read empty on the 21st-23rd while 11024 sat
  // excluded, so 'empty' and 'stuck' looked identical. Even a one-line count like
  // '1 row excluded (data-error)' would have saved the archaeology on both ends."
  //
  // 🛑 count:0 used to mean BOTH "nothing to file" and "a filing is stuck and nobody
  //    can see it". GDO-11024 sat behind exactly that ambiguity for three days.
  //
  // ⚠ ADDITIVE ONLY. `count` and `reports` keep their exact meaning; anything already
  //   parsing this response cannot break.
  // ⚠ A failure here must NOT fail the queue. `held.available:false` says the summary
  //   could not be computed, because an ABSENT `held` and an EMPTY `held` must not
  //   look the same - that is the very confusion this block exists to remove.
  let held: Record<string, unknown> = { available: false }
  try {
    const { data: heldRows, error: heldErr } = await sb
      .from('v_derm_portal_queue_held')
      .select('held_by')
      .not('held_by', 'is', null)
    if (heldErr) throw new Error(heldErr.message)
    const by: Record<string, number> = {}
    for (const r of (heldRows ?? []) as { held_by: string }[]) {
      by[r.held_by] = (by[r.held_by] ?? 0) + 1
    }
    // sibling_won_this_pass is NOT a hold: another visit of the same client on the same dump holds that permit's
    // slot (the view keeps the visit closest to the dump), and its filing covers this one. Counting it as held would
    // send someone hunting a problem that does not exist.
    const { sibling_won_this_pass: siblings = 0, before_launch_cutoff: preCutoff = 0, ...gates } = by
    const gateTotal = Object.values(gates).reduce((n, v) => n + v, 0)
    held = {
      available: true,
      total: gateTotal,
      by_reason: gates,
      not_held: {
        sibling_won_this_pass: siblings,
        before_launch_cutoff: preCutoff,
      },
      note:
        'Rows this pass is NOT serving, and why. `total`/`by_reason` are real holds. ' +
        '`already_filed` is the healthy steady state, not a problem. `no_permit` means the client has no ' +
        'GDO permit on file: never served to you, our health email names it, and it serves by itself once ' +
        'the permit is entered. `data_error` means a ' +
        'non-retryable failure is holding the row until something about it changes - if you ' +
        'fixed the cause OUTSIDE our database (a county portal credential, a permit ' +
        'registration) tell us and we will re-open it; we cannot see that from here. ' +
        '`not_held` entries are not problems: another visit on the same dump holds that permit (its ' +
        'filing covers this one), or the visit predates the launch cutoff.',
    }
  } catch (e) {
    console.error('held summary failed (serving anyway):', e instanceof Error ? e.message : String(e))
    held = { available: false, error: 'held_summary_unavailable' }
  }

  return json(
    { generated_at: new Date().toISOString(), mode, count: reports.length, reports, held },
    200,
  )
})
