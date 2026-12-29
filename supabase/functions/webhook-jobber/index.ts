// ============================================================================
// webhook-jobber/index.ts — Jobber webhook receiver (Edge Function)
// ============================================================================
// Jobber sends "thin" webhook notifications:
//   { "topic": "CLIENT_CREATE", "webHookEvent": { "itemId": "base64GID", "occurredAt": "..." } }
//
// Flow: verify HMAC → decode GID → re-query Jobber GraphQL → upsert to v2 tables.
//
// Jobber sunsets May 2026 — this is a data harvest bridge.
// ============================================================================

import { supabase } from '../_shared/supabase-client.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// Dedicated client that stamps inbound Jobber VISIT writes with app_source='jobber'
// (so the visit Activity tab reads "...in Jobber" instead of "System") + optionally the
// Jobber actor's name. NOT the shared `supabase` singleton — that one is reused for
// clients/jobs/invoices/line_items/visit_locations + by webhook-airtable/samsara and MUST
// stay headerless so their ADR-016 attribution is unaffected. Used ONLY for the visits-table
// writes in handleVisit. Completion names come from the stored visits.completed_by column;
// x-actor-name carries createdBy on insert (createdBy has no column).
const _jobberSbUrl = Deno.env.get('SUPABASE_URL')!
const _jobberSbKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
function jobberVisitClient(actorName?: string | null) {
  const headers: Record<string, string> = { 'x-app-source': 'jobber' }
  const a = (actorName ?? '').split('').filter((ch) => ch.charCodeAt(0) >= 32).join('').trim().slice(0, 120)
  if (a) headers['x-actor-name'] = a
  return createClient(_jobberSbUrl, _jobberSbKey, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers } })
}
const supabaseJobber = jobberVisitClient()
import { upsertEntityLink, findEntityBySourceId } from '../_shared/entity-links.ts'
import { ok, badRequest, unauthorized, serverError, logWebhookEvent } from '../_shared/responses.ts'
import { changedCompletion } from '../_shared/visit-completion-diff.ts'
import {
  PAY_API_VERSION, PAYMENT_FIELDS, PAYOUT_FIELDS, INVOICE_EXTRA_FIELDS, QUOTE_EXTRA_FIELDS,
  jobberNumber, paymentGid, payoutGid, writePayments, writePayouts,
} from '../_shared/jobber-payments.ts'

// ---- Constants ----
const JOBBER_GQL = 'https://api.getjobber.com/api/graphql'
const JOBBER_TOKEN_URL = 'https://api.getjobber.com/api/oauth/token'

// ---- City → county fallback ----
// AT enrichment is the authoritative source for properties.county, but
// Jobber-only clients (residential, no AT entry) never get AT data, so
// county would stay NULL forever. This fallback sets county on INSERT
// only — AT can still override on subsequent updates. Built from the
// 2026-05-20 backfill audit (auto-classified 278 of 279 properties).
function inferCountyFromCity(city: string | null | undefined): string | null {
  if (!city) return null
  const c = city.toLowerCase().trim()
  const DADE = new Set([
    'miami','miami beach','surfside','north miami beach','bay harbor islands',
    'aventura','bal harbour','hialeah','pinecrest','indian creek','medley',
    'biscayne park','beverly hills','sunny isles beach','coral gables','doral',
    'miami shores','miami gardens','cutler bay','kendall','south miami',
    'north miami','miami-dade county',
  ])
  const BROWARD = new Set([
    'hollywood','hallandale beach','fort lauderdale','pompano beach',
    'pembroke pines','margate',
  ])
  // 2026-11-02, Fred: "Move all Boca Raton to Palm Beach". Boca Raton used to be filed Broward "by convention";
  // it is in Palm Beach County, and the City of Boca Raton issues its own permit (CCN). Trello iiOp4kSp.
  const PALM_BEACH = new Set(['boca raton', 'delray beach', 'jupiter', 'west palm beach'])
  if (DADE.has(c)) return 'Dade'
  if (BROWARD.has(c)) return 'Broward'
  if (PALM_BEACH.has(c)) return 'Palm Beach'
  return null
}

// ---- HMAC-SHA256 verification ----
async function verifySignature(body: string, signature: string | null): Promise<boolean> {
  const secret = Deno.env.get('JOBBER_WEBHOOK_SECRET')
  if (!secret) {
    console.warn('JOBBER_WEBHOOK_SECRET not set — skipping verification')
    return true // Allow during dev; remove in prod
  }
  if (!signature) return false

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))
  const computed = btoa(String.fromCharCode(...new Uint8Array(sig)))
  return computed === signature
}

// (The +/-7-day date helpers addDaysISO/dateDiff lived here. They were the promotion query's only
//  consumers, and that query moved into public.fn_jobber_resolve_visit on 2026-09-09, where the
//  same window is expressed as `v.visit_date between p_visit_date - 7 and p_visit_date + 7`.)
// ET ('America/New_York') wall-clock { date, time } of a UTC timestamp.
function etParts(d: Date): { date: string; time: string } {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  const p: Record<string, string> = {}
  for (const part of f.formatToParts(d)) p[part.type] = part.value
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}:${p.second}` }
}
// visit_date = the ET CLOCK date of the Jobber start (the day it actually ran, matching how
// Jobber displays it). The operating-night / overnight-shift concept is metadata for
// understanding WHICH shift did the work — it must NOT move the visit's date (Fred 2026-07-02).
// So no early-AM -1 shift: the DB trigger fn_reconcile_visit_operating_date enforces the same.
// (Still ET-based, so it does NOT reintroduce the old `.slice(0,10)` UTC +1 bug — 126 rows.)
function operatingDateET(iso: string | null | undefined): string | null {
  if (!iso) return null
  return etParts(new Date(iso)).date
}

// ---- Decode Jobber base64 GID → { type, numericId } ----
function decodeGid(gid: string): { type: string; numericId: string } | null {
  try {
    const decoded = atob(gid)
    // Jobber's canonical GID format: gid://Jobber/<Type>/<id>
    let match = decoded.match(/^gid:\/\/Jobber\/(\w+)\/(\d+)$/)
    if (match) return { type: match[1], numericId: match[2] }
    // Fallback: accept short form Type/<id> for internal re-encoding paths
    match = decoded.match(/^(\w+)\/(\d+)$/)
    return match ? { type: match[1], numericId: match[2] } : null
  } catch {
    return null
  }
}

// ---- Token management: get a valid Jobber access token ----
async function getAccessToken(): Promise<string> {
  // 1. Try DB-cached token (refreshed by previous calls)
  const { data: cached } = await supabase
    .from('webhook_tokens')
    .select('access_token, refresh_token, client_id, client_secret, expires_at')
    .eq('source_system', 'jobber')
    .maybeSingle()

  if (cached?.access_token && cached.expires_at) {
    if (new Date(cached.expires_at) > new Date(Date.now() + 60_000)) {
      return cached.access_token // Still valid (with 60s buffer)
    }

    // Expired — try refresh
    if (cached.refresh_token && cached.client_id && cached.client_secret) {
      try {
        // Jobber's OAuth token endpoint requires application/x-www-form-urlencoded
        // (OAuth 2.0 spec). Posting JSON here silently fails the refresh and falls
        // back to the (also-expired) env token -> 401 on the next GraphQL call.
        // Fixed 2026-06-01.
        const resp = await fetch(JOBBER_TOKEN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: cached.refresh_token,
            client_id: cached.client_id,
            client_secret: cached.client_secret,
          }).toString(),
        })
        if (resp.ok) {
          const tokens = await resp.json()
          const expiresAt = new Date(Date.now() + (tokens.expires_in ?? 7200) * 1000).toISOString()
          await supabase
            .from('webhook_tokens')
            .update({
              access_token: tokens.access_token,
              refresh_token: tokens.refresh_token ?? cached.refresh_token,
              expires_at: expiresAt,
              updated_at: new Date().toISOString(),
            })
            .eq('source_system', 'jobber')
          return tokens.access_token
        }
      } catch (e) {
        console.error('Jobber token refresh failed:', e)
      }
    }
  }

  // 2. Fall back to env var (manual refresh)
  const envToken = Deno.env.get('JOBBER_ACCESS_TOKEN')
  if (envToken) return envToken

  throw new Error('No valid Jobber access token available')
}

// ---- Jobber GraphQL query ----
async function gql(query: string, variables: Record<string, unknown> = {}, version = '2026-04-16'): Promise<unknown> {
  const token = await getAccessToken()
  const resp = await fetch(JOBBER_GQL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-JOBBER-GRAPHQL-VERSION': version,
    },
    body: JSON.stringify({ query, variables }),
  })

  if (!resp.ok) {
    const text = await resp.text()
    throw new Error(`Jobber GraphQL ${resp.status}: ${text.slice(0, 300)}`)
  }

  // 2026-11-14 (the payments copy): a reply that is not an answer THROWS here, so no handler can read it as "nothing
  // there". Jobber sheds load with an HTML waiting room at HTTP 200, and "This account is not active" comes back as a
  // singular `error` with no `data` key (CLAUDE.md, Jobber's own docs). Before this, every handler already threw on both
  // (a JSON parse error, or a TypeError on data.x); this only makes the message say what happened.
  const ctype = resp.headers.get('content-type') ?? ''
  if (!ctype.includes('json')) {
    throw new Error(`Jobber returned ${ctype || 'no content-type'} at HTTP ${resp.status} (busy/waiting room)`)
  }
  const json = await resp.json()
  if (json.errors?.length) {
    throw new Error(`Jobber GraphQL error: ${JSON.stringify(json.errors[0])}`)
  }
  if (json.error) {
    throw new Error(`Jobber error: ${JSON.stringify(json.error).slice(0, 300)}`)
  }
  if (json == null || typeof json !== 'object' || !('data' in json) || json.data == null) {
    throw new Error(`Jobber reply had no data at HTTP ${resp.status}`)
  }
  return json.data
}

// ============================================================================
// Entity Handlers
// ============================================================================

// ---- client-code NUMBER collisions (2026-08-17) -----------------------------
// The client-code scheme treats the NUMBER as the identity and the letters as a cosmetic tag, so
// `168-609` and `168-AVA` are the SAME client code wearing different clothes. Every guard in this
// file compared the full string and therefore could not see that.
//
// 🛑 THIS IS A REPLAY-LOOP GUARD, NOT A DATA-QUALITY NICETY. Since `2026-08-17_2355` the DB carries
// `clients_active_client_number_uniq`, so writing a colliding number now raises 23505, `handleClient`
// throws, and the */5 poll re-delivers the same CLIENT_UPDATE forever. That is precisely the
// 288-failures/day 145-NON loop the full-string guards were written to stop, one identity level up.
//
// Returns the LIVE holders of this code's number, excluding `selfId`. Empty means the number is free.
// ⚠ Mirrors the index predicate exactly — number = everything before the first '-', the `000` dump
// band is exempt (it shares a number by design), and INACTIVE holders are ignored (a retired client
// frees its number). Keep the two in lockstep: if this is looser than the index, the write 23505s and
// the loop returns; if it is tighter, codes get withheld that the DB would have accepted.
async function liveNumberHolders(
  code: string,
  selfId: number | null,
): Promise<Array<{ id: number; name: string; client_code: string }>> {
  const num = String(code).split('-')[0]
  if (!num || num === '000') return []
  let q = supabase
    .from('clients').select('id, name, client_code')
    .like('client_code', `${num}-%`)
    .neq('status', 'INACTIVE')
    .limit(5)
  if (selfId != null) q = q.neq('id', selfId)
  const { data, error } = await q
  // ⚠ FAIL SAFE, AND "SAFE" HERE MEANS WITHHOLDING THE CODE. A discarded error would return [] and
  // read as "the number is free", which is the one answer that leads to the 23505 and the replay
  // loop. Claiming a collision costs a NULL code and a warning row; claiming freedom costs the sync.
  if (error) {
    return [{ id: -1, name: `(could not verify: ${error.message})`, client_code: `${num}-?` }]
  }
  return (data ?? []) as Array<{ id: number; name: string; client_code: string }>
}

async function handleClient(numericId: string, topic: string): Promise<{ entity_id: number }> {
  const gid = btoa(`gid://Jobber/Client/${numericId}`)
  const data: any = await gql(
    `query($id: EncodedId!) {
      client(id: $id) {
        id isCompany companyName firstName lastName name
        emails { address primary description }
        phones { number primary description }
        billingAddress { street city province postalCode }
        balance isArchived
        customFields { __typename ... on CustomFieldText { label valueText } }
      }
    }`,
    { id: gid }
  )
  const c = data.client
  if (!c) throw new Error(`Client ${numericId} not found in Jobber`)

  // Name resolution: prefer the structured field for the entity flavor,
  // but always fall back to Jobber's denormalized `name` field — many
  // residential records have isCompany=false yet empty firstName/lastName,
  // with the actual display name only in `name`. Without this fallback the
  // webhook landed 4 clients with blank name in 2026-05 (audited 05-12).
  const structured = c.isCompany
    ? (c.companyName || '')
    : `${c.firstName || ''} ${c.lastName || ''}`.trim()
  const name = structured || c.name || ''

  // Skip Jobber test/junk client patterns — these were hard-deleted from our DB
  // 2026-05-04 (X 1-15, "test test", "NOT USE Capas Burger"). Webhook updates
  // on those Jobber-side records would otherwise re-create them in our DB.
  // Pattern allows: "X 1", "X 12", "x 11" (case-insensitive, optional double space),
  // "test", "TEST FOO", "NOT USE ..." prefix.
  if (/^\s*x\s+\d+\s*$/i.test(name) || /^\s*test\b/i.test(name) || /^\s*NOT\s*USE\b/i.test(name)) {
    console.log(`[skip] client ${numericId} matches test/junk name pattern: "${name}"`)
    return { entity_id: -1 }
  }
  const primaryEmail = c.emails?.find((e: any) => e.primary)?.address ?? c.emails?.[0]?.address
  const primaryPhone = c.phones?.find((p: any) => p.primary)?.number ?? c.phones?.[0]?.number
  const addr = c.billingAddress

  // client_code originates in Airtable, but Yan often types the NNN-XX prefix
  // into Jobber's Company Name field too (e.g. "062-TCE The carrot express ...").
  // Parse it on insert so Jobber-only clients still get a code without waiting
  // on Airtable enrichment. We do NOT overwrite an existing code on update —
  // that would clobber Airtable's authoritative value.
  //
  // Patterns we strip (in order of how Yan types them in Jobber):
  //   "062-TCE The carrot..."        — tight  (3 digits + dash + alpha — no space)
  //   "205- SAS Signor SASSI"        — loose  (3 digits + dash + ws + alpha + ws)
  //   "000- Kaffe"                   — bare   (3 digits + dash + ws only, no alpha suffix)
  // The trailing `\s+` requires whitespace between the prefix and the real
  // business name so we don't accidentally strip part of a real name.
  //
  // ⚠⚠ 2026-07-31 — THE NAME IS NO LONGER THE SOURCE OF THE CODE.
  // Yannick added a `Client Code` custom field on Jobber clients and the naming
  // convention flips from "CODE name" to "name - CODE". Read the FIELD first and
  // treat the name only as a legacy fallback, because after the rename there is
  // no prefix left to parse.
  //
  // ⚠ THIS ORDERING IS LOAD-BEARING — DO NOT "SIMPLIFY" BACK TO PREFIX-ONLY.
  // The old parser matched `^NNN-XX ` and stored the REMAINDER as clients.name,
  // which is why our names are clean and codes live in their own column. Against
  // a renamed client ("Herzka Residence - 027-HER") it matches nothing, so it
  // would store the WHOLE STRING — code included — as the display name, for all
  // 274 renamed clients, within one */5 poll, and every app that renders a client
  // name inherits it. Measured before the migration; this block is the fix.
  //
  // Code charset includes '&' (131-M&U is live). The old class was [A-Z0-9]*,
  // which is exactly why 131-M&U is the ONE client whose stored name still
  // carries its prefix today — a working preview of the fleet-wide failure.
  const CODE_RE = String.raw`\d{2,3}\s*-\s*[A-Za-z0-9&]+`
  let parsedCode: string | null = null
  let nameNormalized = name

  // 1) the custom field — authoritative once Yannick's backfill has run
  const cfCode = (c.customFields ?? [])
    .find((f: any) => String(f?.label ?? '').trim().toLowerCase() === 'client code')
    ?.valueText
  if (cfCode && new RegExp(`^${CODE_RE}$`).test(String(cfCode).trim())) {
    parsedCode = String(cfCode).trim().replace(/\s+/g, '')
  }

  // 2) strip the code out of the display name wherever it sits, so clients.name
  //    stays the clean business name through BOTH naming conventions.
  //    Order matters: suffix (new) -> parenthetical -> prefix (legacy).
  const mSuffix = name.match(new RegExp(`^(.*?)\\s+-\\s+(${CODE_RE})\\s*$`))
  const mParen  = name.match(new RegExp(`^(.*?)\\s*[([]\\s*(${CODE_RE})\\s*[)\\]]\\s*$`))
  const mPrefix = name.match(new RegExp(`^\\s*(${CODE_RE})[\\s,:-]+(.+)$`))
  if (mSuffix)      { nameNormalized = mSuffix[1].trim(); parsedCode ??= mSuffix[2].replace(/\s+/g, '') }
  else if (mParen)  { nameNormalized = mParen[1].trim();  parsedCode ??= mParen[2].replace(/\s+/g, '') }
  else if (mPrefix) { nameNormalized = mPrefix[2].trim(); parsedCode ??= mPrefix[1].replace(/\s+/g, '') }
  else {
    // legacy bare "000- Kaffe" pollution: strip, but never promote to a code.
    const bare = name.match(/^\s*\d{3}-\s+/)
    if (bare) nameNormalized = name.replace(bare[0], '').trim()
  }

  // Resolve the Jobber GID to our clients.id, CREATING the row if it is new.
  // Lookup uses the full base64 GID (consistent with populate.js step 1
  // which stores `jc.id` directly — also a base64 GID).
  //
  // 🛑 THIS IS ONE CALL ON PURPOSE. DO NOT SPLIT IT BACK INTO findEntityBySourceId + .insert().
  // Until 2026-09-08 this was a plain SELECT here, an .insert() ~180 lines below, and an
  // upsertEntityLink() after that — THREE PostgREST requests, so THREE transactions, with nothing
  // holding the gap. Once real Jobber webhooks were switched on (2026-08-21) the live webhook and
  // the */5 poll replay both drove this function for the same client, both read "not found", and
  // both inserted. The loser's link then hit idx_esl_source_id (entity_type, source_system,
  // source_id) — which is NOT the column set upsertEntityLink names in its onConflict, so ON
  // CONFLICT could not absorb it — and threw AFTER its client row had already committed.
  // Result: 8 orphan clients, "Bibi's burgers" as FOUR rows from one Jobber client.
  // Measured with an 8-way concurrent probe: the old three-step shape produced 5 rows from one
  // GID; this RPC produced 1. See docs/migrations/2026-09-08_1100_jobber_client_resolve_atomic.sql.
  //
  // ⚠ It MUST go through supabaseJobber: PostgREST forwards that client's `x-app-source: jobber`
  // header to the audit trigger, so the created row still audits as "Changed in Jobber" and not 'sql'.
  const { data: resolved, error: resolveErr } = await supabaseJobber
    .rpc('fn_jobber_resolve_client', {
      p_gid: gid,
      p_name: nameNormalized,
      p_class: typeof c.isCompany === 'boolean' ? (c.isCompany ? 'commercial' : 'residential') : null,
      p_balance: c.balance ?? null,
      p_status: c.isArchived ? 'INACTIVE' : 'ACTIVE',
    })
    .single()
  if (resolveErr || !resolved) {
    throw new Error(`Client resolve failed: ${resolveErr?.message ?? 'no row returned'}`)
  }
  const existingId: number = (resolved as { entity_id: number }).entity_id
  // wasCreated replaces the old "did the SELECT find anything" test. The row now ALWAYS exists by
  // this point, so branching on existingId would send every client down the update path and the
  // client_code parsing below would never run for a new client.
  const wasCreated: boolean = (resolved as { was_created: boolean }).was_created

  // v2 clients table: id, client_code, name, status, balance, notes, client_class
  // NB: `status` is set per-branch below, NOT here. Airtable is canonical for the
  // ACTIVE/RECURRING/PAUSED/INACTIVE distinction; Jobber only knows archived/active.
  // Writing 'ACTIVE' unconditionally clobbered AT's RECURRING/PAUSED on every
  // cron_jobber replay (status flapped — fixed 2026-05-31). See
  // docs/fixes/2026-05-31_client_status_flapping.md.
  const clientRow: Record<string, unknown> = {
    name: nameNormalized,
    balance: c.balance ?? null,
  }
  // client_class: Jobber's `isCompany` is the canonical source of truth for
  // Commercial vs Residential. Added 2026-05-29 (migration
  // 2026-05-29_clients_class.sql). Only writes when isCompany is a real
  // boolean so we don't clobber a backfilled value with NULL on partial
  // payloads.
  if (typeof c.isCompany === 'boolean') {
    clientRow.client_class = c.isCompany ? 'commercial' : 'residential'
  }
  let entityId: number

  if (!wasCreated) {
    // Read current status + code. Airtable owns the ACTIVE/RECURRING/PAUSED/
    // INACTIVE distinction, so DON'T clobber a richer AT status with 'ACTIVE':
    //   - Jobber archived       → INACTIVE (deactivation is authoritative)
    //   - reactivating INACTIVE → ACTIVE
    //   - otherwise             → leave status untouched (preserve AT value)
    const { data: cur } = await supabase
      .from('clients').select('client_code, status, client_class_source, status_source').eq('id', existingId).maybeSingle()
    // Respect a manual client_class override (e.g. residential clients that Jobber
    // reports isCompany=true — 119-ME/121-FRO/126-YM). The DB trigger
    // trg_clients_protect_manual_class also enforces this, but dropping the field
    // here avoids a guaranteed no-op write on every poll. See
    // docs/migrations/2026-06-24_clients_class_source.sql.
    if (cur && (cur as { client_class_source?: string }).client_class_source === 'manual') {
      delete clientRow.client_class
    }
    if (c.isArchived) {
      clientRow.status = 'INACTIVE'
    } else if (cur && cur.status === 'INACTIVE'
               && (cur as { status_source?: string }).status_source !== 'manual') {
      // 🛑 DO NOT REVIVE A CLIENT A HUMAN SWITCHED OFF (2026-08-13).
      // This branch is right for its original case: a client archived in Jobber and later
      // UNARCHIVED should come back to ACTIVE. But it could not tell that from "a human set
      // INACTIVE in the Client App", and Jobber has no idea we changed anything — so a
      // deliberate deactivation survived only until the next */5 poll touched that client,
      // and the revert landed as an ordinary app_source='jobber' audit row with nothing to
      // announce it.
      // clients.status_source ('jobber' | 'manual', migration 2026-08-13_0130) is the same pin
      // client_class_source already provides for client_class, honoured a few lines below.
      // An explicit archive in Jobber still wins, above — there both sides agree.
      clientRow.status = 'ACTIVE'
    }
    // Self-heal client_code only if missing — Airtable owns the authoritative value,
    // and Jobber's company-name prefix is NOT reliable enough to overwrite an existing
    // code (Yan frequently typos/truncates it there: e.g. "133-MU" for 133-MUT,
    // "140-TCY" for 140-TYO). Drift correction was handled out-of-band by the probe
    // scripts/probes/audit_client_code_drift.js, retired 2026-10-07 (timed-jobs move step 0). The check is
    // planned inside the Sunday client sweep (sync-jobber-client-state-sweep), not built yet.
    //
    // GUARD (2026-07-05): only heal if the parsed code isn't already held by another
    // ACTIVE client. Yan sometimes types the same NNN-XX prefix into TWO Jobber records
    // for one business (a Jobber-side duplicate — 145-NON on clients 152 + 153). Writing
    // the shared code onto this row 23505s on clients_active_client_code_uniq, and the
    // */5 poll re-throws + replays the same CLIENT_UPDATE forever (288 failures/day).
    // Skip the code write silently here; the duplicate is surfaced out-of-band
    // (client_insert_potential_dup warning at create time + the weekly dedup audit),
    // and collapsing the two Jobber records is a manual merge decision.
    let healCode = !!(parsedCode && cur && !cur.client_code)
    if (healCode) {
      const { data: codeHolder } = await supabase
        .from('clients').select('id')
        .eq('client_code', parsedCode as string)
        .neq('id', existingId)
        .neq('status', 'INACTIVE')
        .limit(1)
      if (codeHolder && codeHolder.length) healCode = false
    }
    // 🛑 AND THE NUMBER, which is the actual identity. WITHOUT THIS THE GUARD ABOVE IS HALF A GUARD
    // AND THE 288-FAILURES/DAY REPLAY LOOP IT EXISTS TO PREVENT COMES STRAIGHT BACK (2026-08-17).
    // The check above compares the FULL string, so `168-609` is not `168-AVA` and healCode stays
    // true. Since 2026-08-17_2355 the DB also carries `clients_active_client_number_uniq`, so that
    // write now 23505s, `Client update failed` throws, and the */5 poll replays the same
    // CLIENT_UPDATE forever — exactly the 145-NON loop, one identity level up.
    // ⚠ Mirrors the index predicate EXACTLY: everything before the first '-', skipping the 000 dump
    // band (which shares a number by design) and INACTIVE holders (a retired client frees its
    // number). If the two ever drift apart, this stops being a guard and becomes a second opinion.
    if (healCode) {
      const numHolders = await liveNumberHolders(parsedCode as string, existingId)
      if (numHolders.length) {
        healCode = false
        // REPORT, don't just skip. The existing code-collision branch is deliberately silent, which
        // is fine when a human typed the same code twice and the weekly dedup audit will see it. A
        // NUMBER collision is invisible to a code-keyed audit, so nothing else would ever surface it.
        await supabase.from('webhook_events_log').insert({
          source_system: 'jobber',
          event_type: 'client_code_number_collision',
          status: 'warning',
          error_message:
            `Jobber offers code ${parsedCode} for client ${existingId} ("${name}"), but number ` +
            `${String(parsedCode).split('-')[0]} is already held by ` +
            `${numHolders.map((h) => `${h.id}/${h.client_code}/${h.name}`).join(' | ')}. ` +
            `The code was NOT written; the client synced normally. Assign a free number, or merge.`,
          payload: { gid, client_id: existingId, offered_code: parsedCode, holders: numHolders },
        })
      }
    }
    if (healCode) clientRow.client_code = parsedCode
    // supabaseJobber: handleClient is only ever CLIENT_CREATE/UPDATE/DESTROY -> audit
    // app_source='jobber' ("Changed in Jobber") instead of bare 'sql'/"System".
    const { error } = await supabaseJobber.from('clients').update(clientRow).eq('id', existingId)
    if (error) throw new Error(`Client update failed: ${error.message}`)
    entityId = existingId
  } else {
    // INSERT — Jobber-only default; the AT webhook refines status later if the
    // client is in Airtable.
    clientRow.status = c.isArchived ? 'INACTIVE' : 'ACTIVE'
    if (parsedCode) clientRow.client_code = parsedCode
    // 🛑 SYMMETRIC NUMBER GUARD. Same reasoning as the UPDATE path above, and it must run BEFORE the
    // dup sanity-check below, because that one is keyed on the full code and would let a number
    // collision through to the INSERT — which now 23505s on clients_active_client_number_uniq and
    // puts the new client into the replay loop instead of importing it.
    // The client is ALWAYS inserted; only the code is withheld. Jobber's GID is the source of truth
    // for the client's existence, and losing the client because its code clashes would be a far
    // worse outcome than a client with a NULL code that a human assigns later.
    if (parsedCode) {
      const numHolders = await liveNumberHolders(parsedCode, null)
      if (numHolders.length) {
        delete clientRow.client_code
        await supabase.from('webhook_events_log').insert({
          source_system: 'jobber',
          event_type: 'client_code_number_collision',
          status: 'warning',
          error_message:
            `New Jobber client "${name}" (gid ${gid.slice(0, 24)}…) offered code ${parsedCode}, but ` +
            `number ${parsedCode.split('-')[0]} is already held by ` +
            `${numHolders.map((h) => `${h.id}/${h.client_code}/${h.name}`).join(' | ')}. ` +
            `The client WAS imported, without a code. Assign a free number, or merge.`,
          payload: { new_gid: gid, new_name: name, offered_code: parsedCode, holders: numHolders },
        })
      }
    }
    // Sanity check before INSERT: warn if a client with the same client_code,
    // email, or phone already exists. We DO insert (Jobber GID is the source
    // of truth), but log a warning so the weekly dedup audit can catch the
    // mistake. Yan sometimes creates the same business twice in Jobber under
    // different codes/typos — this catches it on day 1 instead of week 4.
    if (parsedCode || primaryEmail || primaryPhone) {
      const orParts: string[] = []
      if (parsedCode) orParts.push(`client_code.eq.${parsedCode}`)
      // Note: email/phone aren't on clients directly (they live on
      // client_contacts). For the warning we just check client_code here;
      // contact-level dedup is the weekly audit's job.
      if (orParts.length) {
        const { data: dup } = await supabase
          .from('clients').select('id, name, status').or(orParts.join(','))
          .limit(3)
        if (dup && dup.length) {
          // GUARD (2026-07-14): mirror the UPDATE-path guard (~L346). If a
          // NON-INACTIVE client already holds parsedCode, do NOT set it on this
          // INSERT — it 23505s on clients_active_client_code_uniq and the */5
          // poll replays the CLIENT_UPDATE forever (the 963-failure loop that
          // hit client 153 / gid 113794289 via the UPDATE path 2026-07-02→06,
          // before THAT path was guarded; this closes the symmetric INSERT gap).
          // Insert the client WITHOUT the code (Jobber GID is source of truth);
          // the warning below + weekly dedup audit surface it for a manual
          // merge / code assignment.
          if (parsedCode && dup.some((d) => (d as { status?: string }).status !== 'INACTIVE')) {
            delete clientRow.client_code
          }
          await supabase.from('webhook_events_log').insert({
            source_system: 'jobber',
            event_type: 'client_insert_potential_dup',
            status: 'warning',
            error_message: `New client "${name}" (gid ${gid.slice(0, 24)}…) inserted with code ${parsedCode}; ${dup.length} existing client(s) share the code: ${dup.map(d => `${d.id}/${d.name}`).join(' | ')}`,
            payload: { new_gid: gid, new_name: name, parsed_code: parsedCode, candidates: dup },
          })
        }
      }
    }
    // The row and its entity_source_links row already exist — fn_jobber_resolve_client created
    // them together, in one transaction, above. This fills in the rest of the Jobber payload on
    // top of that shell. It is an UPDATE and not an INSERT for exactly that reason.
    const { error } = await supabaseJobber
      .from('clients')
      .update(clientRow)
      .eq('id', existingId)
    if (error) throw new Error(`Client seed update failed: ${error.message}`)
    entityId = existingId
  }

  // Upsert entity_source_links — store full base64 GID for consistency with
  // populate.js (which stores `jc.id` directly = base64 GID). Migration
  // scripts feed this value back to Jobber's GraphQL EncodedId param.
  await upsertEntityLink({
    entity_type: 'client',
    entity_id: entityId,
    source_system: 'jobber',
    source_id: gid,
    source_name: name,
    match_method: 'webhook',
    match_confidence: 1.0,
  })

  // Upsert client_contacts from Jobber emails/phones
  //
  // ⚠ THE onConflict LIST IS PINNED TO A CONSTRAINT — DO NOT SHORTEN IT BACK.
  // Migration 2026-07-30_0539 replaced UNIQUE (client_id, contact_role) with
  //   UNIQUE NULLS NOT DISTINCT (client_id, property_id, contact_role)
  // so the Client App's "Add Contact" can hold one contact per ROLE per PROPERTY.
  // PostgREST requires onConflict to name a column set backed by a real unique
  // constraint; the old 2-column form now resolves to nothing and every contact
  // upsert would fail 42P10. Because the Jobber feed is poll-replayed rather than
  // fire-and-forget, that failure would repeat on every poll, not once.
  //
  // `property_id: null` is sent EXPLICITLY (not left to the column default) because
  // it is part of the conflict target. Jobber contacts are client-level: Jobber has
  // no concept of our per-property contacts. NULLS NOT DISTINCT is what keeps the
  // original guarantee intact here — the NULL is treated as a real value, so this
  // still de-duplicates to exactly one client-level `primary` row per client
  // (verified: after this upsert the row count stays 1, it does not become 2).
  if (primaryEmail || primaryPhone) {
    // 🛑 THIS MUST STAY A SINGLE OBJECT, NOT AN ARRAY, AND THAT IS NOT A STYLE POINT.
    // postgrest-js's upsert() has an `if (Array.isArray(values))` branch that reduces
    // Object.keys over EVERY element and sends the UNION as `?columns=`. PostgREST then puts
    // every column in that union into ON CONFLICT DO UPDATE SET, and any element lacking the
    // key is written NULL. With a single object the union path never runs, so a column absent
    // from these six keys survives. That is the entire reason client_contacts.person_role
    // (and person_role_other) cannot be cleared by the */5 poll - measured 2026-09-22 against
    // the real transport, and readable in pg_stat_statements as a six-column DO UPDATE SET.
    // Wrapping this in [ ] to batch contacts would silently break it. `defaultToNull:false`
    // does NOT mitigate it, because those columns default to NULL.
    // See Supabase/CLAUDE.md, "A PostgREST .upsert() WITH AN ARRAY PAYLOAD".
    const contactRow = {
      client_id: entityId,
      property_id: null,
      contact_role: 'primary',
      name: name,
      email: primaryEmail ?? null,
      phone: primaryPhone ?? null,
    }
    await supabase
      .from('client_contacts')
      .upsert(contactRow, { onConflict: 'client_id,property_id,contact_role' })
  }

  // Upsert billing property from Jobber address
  if (addr?.street || addr?.city) {
    // 🛑 SKIP ENTIRELY WHEN A LIVE SERVICE PROPERTY ALREADY HOLDS THIS ADDRESS (2026-09-22).
    // Fred: "we need to make sure we only have one property shown ... I don't need a second property
    // that cannot be seen." Until today this branch minted a billing twin for every client, and 454 of
    // the 471 that existed were an exact address duplicate of a service property, invisible in every
    // app because each one filters them back out. They were merged and soft-deleted by
    // docs/migrations/2026-09-22_1749_merge_billing_twin_properties.sql; this guard is what stops the
    // next CLIENT_UPDATE recreating them. The 17 whose address is genuinely different are KEPT, which
    // is exactly the case this check lets through.
    const normAddr = (s: unknown) =>
      String(s ?? '').toLowerCase().trim().replace(/\s+/g, ' ')
    const billingAddr = normAddr(addr.street)
    if (billingAddr !== '') {
      const { data: liveService } = await supabase
        .from('properties')
        .select('id,address')
        .eq('client_id', entityId)
        .eq('is_billing', false)
        .is('deleted_at', null)
      if ((liveService ?? []).some((p) => normAddr((p as { address?: string }).address) === billingAddr)) {
        console.log(
          `webhook-jobber: skipped billing property for client ${entityId} — a live service property already holds "${addr.street}"`,
        )
        // ⚠ handleClient ends with `return { entity_id: entityId }`; a bare `return` here would hand
        // the caller undefined and break every CLIENT_UPDATE. Return the same shape.
        return { entity_id: entityId }
      }
    }

    // Find existing billing property for this client. Soft-deleted rows are INCLUDED on purpose: if a
    // merged twin's address later becomes genuinely different, the duplicate guard above lets it
    // through and this revives the same row rather than minting a second one.
    const { data: existingProps } = await supabase
      .from('properties')
      .select('id')
      .eq('client_id', entityId)
      .eq('is_billing', true)
      .limit(1)

    const propRow: Record<string, unknown> = {
      client_id: entityId,
      address: addr.street ?? null,
      city: addr.city ?? null,
      state: addr.province ?? 'FL',
      zip: addr.postalCode ?? null,
      is_billing: true,
    }
    // NOTE: Jobber GraphQL ClientAddress type does NOT expose `coordinates`
    // (only the Address type on Property does — see handleProperty). New Jobber
    // clients land with NULL lat/lng here; the weekly geo-backfill cron fills
    // them in via Samsara/Google. Don't add `coordinates` to billingAddress —
    // the GraphQL query will 400 on every CLIENT_UPDATE event.

    if (existingProps?.length) {
      // UPDATE — do NOT touch county; AT enrichment may have set it.
      // `deleted_at: null` revives a row retired by the 2026-09-22 merge. Reaching here already
      // means the duplicate guard above passed, i.e. this billing address is genuinely NOT one of
      // the client's live service addresses, so reviving it is the correct outcome rather than a
      // regression of the merge.
      await supabase.from('properties').update({ ...propRow, deleted_at: null }).eq('id', existingProps[0].id)
    } else {
      // 🛑 ATOMIC find-or-create (2026-09-09), sharing fn_jobber_resolve_property with
      // handleProperty. THIS BRANCH IS THE DOMINANT PROPERTY CREATOR — 452 of the property links
      // in production end in `_billing` — so leaving it on the old four-request shape would have
      // meant "fixing" the property race while the biggest writer stayed outside the lock.
      //
      // ⚠ Its source_id is `<CLIENT_gid>_billing`, a synthetic id, because Jobber models a billing
      //   address as part of the Client and there is no Property gid to store. That is exactly why
      //   the lock is keyed on the CLIENT: this branch and handleProperty could never share a
      //   gid-derived key, and both compete for the same uq_properties_one_primary_per_client slot.
      //
      // ⚠ The old `is_primary: !(existingPrimary && existingPrimary.length > 0)` failed OPEN — on a
      //   read error `!undefined` is true, i.e. it claimed the primary slot, which is the direction
      //   that collides. The decision now happens inside the function where it cannot half-fail.
      const { data: resolvedBillingProp, error: resolveBillingErr } = await supabase
        .rpc('fn_jobber_resolve_property', { p_gid: `${gid}_billing`, p_client_id: entityId })
        .single()
      if (resolveBillingErr || !resolvedBillingProp) {
        throw new Error(`Billing property resolve failed: ${resolveBillingErr?.message ?? 'no row returned'}`)
      }
      const billingPropId: number = (resolvedBillingProp as { entity_id: number }).entity_id
      const billingWasCreated: boolean = (resolvedBillingProp as { was_created: boolean }).was_created

      const { error: billingUpdErr } = await supabase
        .from('properties')
        .update(billingWasCreated
          ? { ...propRow, county: inferCountyFromCity(addr.city) }
          : propRow)
        .eq('id', billingPropId)
      if (billingUpdErr) throw new Error(`Billing property update failed: ${billingUpdErr.message}`)

      // source_name is the one field the resolve function does not set, and it is cosmetic.
      await supabase
        .from('entity_source_links')
        .update({ source_name: `${name} (billing)` })
        .eq('entity_type', 'property').eq('entity_id', billingPropId).eq('source_system', 'jobber')
    }
  }

  return { entity_id: entityId }
}

// Stage 2 (2026-06-27): mirror Jobber's CURRENT assignedUsers into public.visit_team —
// the table the Calendar drawer's team-select AND the on-purpose push read — so the
// Calendar shows the real driver. Diff-only (skip the write when the set already matches,
// so no audit-log churn) and we DO NOT bump visits.team_rev: adopting Jobber's crew must
// never echo back to Jobber as an "office edit" (Jobber is the source of truth for crew).
// assigned_driver_id (NOT watched by trg_push_visit_update) tracks the primary for display.
async function syncVisitTeamFromJobber(visitId: number, nodes: any[] | undefined) {
  const want = new Set<number>()
  for (const member of (nodes || [])) {
    if (!member?.id) continue
    const empId = await findEntityBySourceId('employee', 'jobber', member.id)
    if (empId) want.add(empId)
  }
  // 2026-12-29: a read or write that FAILS is a failure, never "no crew". Each answer is looked at, and a
  // failure throws: the event is then logged 'failed' instead of 'processed' (test: failed-read.test.mjs).
  const { data: curRows, error: curErr } = await supabase.from('visit_team').select('employee_id').eq('visit_id', visitId)
  if (curErr) throw new Error(`visit_team read failed for visit ${visitId}: ${curErr.message}`)
  const cur = new Set((curRows || []).map((r: any) => r.employee_id as number))
  const same = cur.size === want.size && [...want].every((id) => cur.has(id))
  if (same) return
  const ids = [...want]
  const { error: delErr } = await supabase.from('visit_team').delete().eq('visit_id', visitId)
  if (delErr) throw new Error(`visit_team delete failed for visit ${visitId}: ${delErr.message}`)
  if (ids.length) {
    const { error: insErr } = await supabase.from('visit_team').insert(ids.map((id) => ({ visit_id: visitId, employee_id: id })))
    if (insErr) throw new Error(`visit_team insert failed for visit ${visitId}, its crew is empty until the next replay: ${insErr.message}`)
  }
  const { error: drvErr } = await supabase.from('visits').update({ assigned_driver_id: ids[0] ?? null }).eq('id', visitId)
  if (drvErr) throw new Error(`visits.assigned_driver_id write failed for visit ${visitId}: ${drvErr.message}`)
  console.log(`[handleVisit] visit_team mirrored from Jobber for ${visitId}: [${ids.join(',')}]`)
}

async function handleVisit(numericId: string, topic: string): Promise<{ entity_id: number }> {
  const gid = btoa(`gid://Jobber/Visit/${numericId}`)
  const data: any = await gql(
    `query($id: EncodedId!) {
      visit(id: $id) {
        id title visitStatus startAt endAt allDay completedAt completedBy createdBy { name { full } }
        job { id client { id } property { id } }
        invoice { id }
        assignedUsers { nodes { id name { first last } } }
        lineItems(first: 50) { nodes { name description quantity unitPrice totalPrice taxable } }
      }
    }`,
    { id: gid }
  )
  const v = data.visit
  if (!v) throw new Error(`Visit ${numericId} not found in Jobber`)
  // The instant WE witnessed this Jobber value. Stamped here, at the response, because only a read
  // is an attestation: the webhook's own `occurredAt` says when JOBBER THINKS something happened,
  // is second-precision, and 55.0% of genuine VISIT_UPDATE deliveries repeat the same
  // (itemId, occurredAt) pair. The observation ledger orders on THIS, never on occurredAt.
  const jobberReadAt = new Date().toISOString()

  // Pre-2026 cutoff (Fred 2026-05-01): we don't track visits before 2026-01-01.
  // Skip the upsert entirely; if it already exists in our DB, the cleanup
  // migration will eventually catch it. Don't error — just no-op.
  // Named exceptions: a pre-2026 visit enters only when Fred asks for that one visit. Add its Jobber
  // visit GID here, never a date range. 2026-10-26: 041-MB Nov 16 2025, Job #4101 (Fred: "make the
  // visit ... to be shown in the Calendar, and added to the DERM App"; no manifest linked), then the
  // same day "we have in 2025, 5 visits of Grease trap pumping for 041-MB ... add all of those". Only
  // the Job #4101 pumping visits; its 2025 Hydrojet visits (Job 10000112) are deliberately left out.
  const PRE_2026_ALLOWED_VISIT_GIDS = new Set<string>([
    'Z2lkOi8vSm9iYmVyL1Zpc2l0LzE2MTczMDQzMTI=', // 041-MB 2025-03-25
    'Z2lkOi8vSm9iYmVyL1Zpc2l0LzE3MzA5NDYzNTY=', // 041-MB 2025-05-29
    'Z2lkOi8vSm9iYmVyL1Zpc2l0LzE4Mjc1NDI3NDI=', // 041-MB 2025-07-28
    'Z2lkOi8vSm9iYmVyL1Zpc2l0LzE4OTAxNTI1NDI=', // 041-MB 2025-10-16
    'Z2lkOi8vSm9iYmVyL1Zpc2l0LzE5NTM0Njc0NTU=', // 041-MB 2025-11-16
  ])
  const dateForCutoff = (v.startAt ?? v.endAt ?? v.completedAt)?.slice(0, 10)
  if (dateForCutoff && dateForCutoff < '2026-01-01' && !PRE_2026_ALLOWED_VISIT_GIDS.has(gid)) {
    console.log(`[handleVisit] visit ${numericId} dated ${dateForCutoff} — pre-2026, skipping`)
    return { entity_id: 0 }
  }

  // Excluded test / non-synced accounts: their Jobber visits must NEVER enter
  // our DB. Matched by Jobber client GID. (Added 2026-05-30; emptied 2026-06-24 —
  // 112-YA "Yan's Restaurant" un-excluded per Fred so its visits are visible in
  // the Calendar: its old leftover recurring job that generated ~81 visits to 2030
  // was archived in the 2026-06-23 restructure, so 112-YA now has only its real
  // jobs/visits. Re-add a GID here to exclude a future test account.)
  const EXCLUDED_JOBBER_CLIENT_GIDS = new Set<string>([])
  if (v.job?.client?.id && EXCLUDED_JOBBER_CLIENT_GIDS.has(v.job.client.id)) {
    console.log(`[handleVisit] visit ${numericId} belongs to excluded test client ${v.job.client.id} (112-YA) — skipping`)
    return { entity_id: 0 }
  }

  // Resolve FKs via entity_source_links
  // FK lookups — use the full base64 GID directly from Jobber's GraphQL
  // response. Don't decode to numericId; ESL.source_id stores the GID.
  const jobId = v.job?.id ? await findEntityBySourceId('job', 'jobber', v.job.id) : null
  const clientId = v.job?.client?.id ? await findEntityBySourceId('client', 'jobber', v.job.client.id) : null
  const propertyId = v.job?.property?.id ? await findEntityBySourceId('property', 'jobber', v.job.property.id) : null
  const invoiceId = v.invoice?.id ? await findEntityBySourceId('invoice', 'jobber', v.invoice.id) : null

  const existingId = await findEntityBySourceId('visit', 'jobber', gid)

  // Map Jobber status → our status enum
  const statusMap: Record<string, string> = {
    // Canonical enum: 'scheduled' | 'completed' | 'canceled'
    // Jobber returns various scheduling-status values (UPCOMING, TODAY, LATE,
    // UNSCHEDULED, APPROVED, UNVISITED) — all collapse to 'scheduled' for our
    // purposes. COMPLETED and REQUIRES_INVOICING both indicate the visit was
    // performed → 'completed'. Cancellation comes via the DESTROY topic which
    // softStatusFlip sets to 'canceled' separately.
    'completed': 'completed',
    'requires_invoicing': 'completed',
    'upcoming': 'scheduled',
    'today': 'scheduled',
    'late': 'scheduled',
    'unscheduled': 'scheduled',
    'approved': 'scheduled',
    'unvisited': 'scheduled',
  }

  // Infer service_type from the visit title — Jobber's API doesn't expose this
  // field directly. populate.js (one-shot 2026-04-29) got it from matched
  // Airtable visits, but webhook-arrived visits had no enrichment path —
  // resulting in 71% of completed visits having NULL service_type and breaking
  // cadence audits (e.g. Yannick reported 069-TCE config 30d but seeing 60d).
  //
  // Title patterns observed in production (NULL audit 2026-05-12):
  //   "grease trap", standalone "gt" (e.g. "gt & cleaning")  → GT
  //   "lyft station …"                                       → LS
  //   "service call", "clog", "emergency", "hydrojet",
  //     "drain", "riser", "fire pump", "warranty", "repair"  → CL
  //   standalone "service" (not "dump")                      → CL
  //   "dump", inspection / camera / dye / leak / smell       → null
  //     (operational or one-off — not a subscription service)
  //
  // Order matters: LS before GT (so "lyft station cleaning" doesn't get
  // pulled into a future "cleaning"→GT branch); GT before CL (so
  // "gt & cleaning" resolves to GT instead of falling through to CL).
  // ⚠ VOCABULARY CHANGED 2026-08-03. service_type now carries the real service
  // names (Pumping / Cleaning / Warranty of Drainage) rather than GT/CL/WD/LS.
  // Lift Station folds into Pumping, per the service catalogue sheet's column G,
  // which classifies code 04 "Lift Station & Tank Cleaning" as Pumping.
  // The branch below is KEPT even though it now returns the same value as the
  // grease-trap branch: it preserves the documented ordering, and the equipment
  // distinction still lives in service_line_items.location_target.
  const inferServiceType = (title: string | null): string | null => {
    if (!title) return null
    const t = title.toLowerCase()
    if (/lyft\s*station/.test(t)) return 'Pumping'
    if (/grease trap|grease pump|grey water|gray water|\bgt\b/.test(t)) return 'Pumping'
    if (/service call|\bclog|emergency|hydrojet|\bdrain|\briser|fire pump|warranty|\brepair/.test(t)) return 'Cleaning'
    if (/\bservice\b/.test(t) && !/dump/.test(t)) return 'Cleaning'
    return null
  }

  // Derive service_type from the visit's LINE ITEMS, falling back to the title guess, then defaulting
  // to 'Pumping' so a registered visit is never left without one (Fred 2026-06-08).
  //
  // 🛑 THE LABEL COMES FROM THE CATALOGUE, public.service_line_items (Fred, 2026-11-06, Trello #177:
  //    "Have a catalogue for this", "All lines now"). Until today this file had its own hand-typed
  //    map of 10 codes of 28, so a line 21 assessment read Pumping, 18 Unclogging read Cleaning and 28
  //    Dump read Pumping or Cleaning, while the Calendar's service_label and the Field Portal's work
  //    orders read the catalogue. A wrong Pumping here is not cosmetic: it moves the agreement's
  //    schedule (fn_generate_sa_visits last_completed, v_calendar_visit expected_date), takes over a
  //    pumping placeholder (fn_jobber_resolve_visit), expects tank water and fires the no-GDO alert.
  //    Same rule as ops.v_calendar_visit.service_label: of the visit's coded lines, schedulable first,
  //    the LOWEST code that has a label, whatever order Jobber lists them in. So 21 + 01 stays Pumping
  //    (223-CHA, May 2026), and a fee line (25, 26, 27: no label) never decides.
  //    A failed read throws: this function is about to do several more reads of the same database, and
  //    a guess here would be written as if it were real.
  const { data: catalogue, error: catalogueErr } = await supabase.from('service_line_items').select('code, service_type, schedulable')
  if (catalogueErr || !catalogue?.length) throw new Error(`service catalogue read failed: ${catalogueErr?.message ?? 'no rows'}`)
  const catalogueLabel = (names: (string | null | undefined)[]): string | null => {
    const codes = new Set(names.map((n) => n?.match(/^\s*(\d{1,2})\s*-/)?.[1]?.padStart(2, '0')))
    const hit = catalogue.filter((c) => c.service_type && codes.has(c.code))
      .sort((a, b) => Number(!a.schedulable) - Number(!b.schedulable) || a.code.localeCompare(b.code))[0]
    return hit?.service_type ?? null
  }
  // A free-text line (no code) still reads by its words.
  const lineItemSvc = (name: string | null): string | null => {
    if (!name) return null
    const t = name.toLowerCase()
    if (/grease trap/.test(t)) return 'Pumping'
    if (/warranty of drain/.test(t)) return 'Warranty of Drainage'
    if (/main line|auxiliary|aux cleaning|tank cleaning|\bcleaning\b/.test(t)) return 'Cleaning'
    return null
  }

  // The transitional dual-vocabulary lookup was REMOVED 2026-08-03 with Phase C1.
  // It existed because this edge function deploys separately from the SQL
  // migration, so there was necessarily a window where the DB held one
  // vocabulary and this code emitted the other -- and the placeholder-promotion
  // query below matches on service_type, so a mismatch silently INSERTED A
  // DUPLICATE VISIT instead of promoting the placeholder, with no error anywhere.
  // That window is closed: the CHECK constraints now admit only the real service
  // names, so a legacy value cannot exist to be matched.
  //
  // 🛑 THE MATCH ITSELF MOVED TO SQL ON 2026-09-09 AND SO MUST THIS WARNING. The promotion
  //    predicate now lives in public.fn_jobber_resolve_visit as `v.service_type = p_service_type`,
  //    and `serviceType` below is what this handler passes into it. **Any future vocabulary change
  //    must widen THAT predicate, not this file** -- and it must be widened BEFORE the change,
  //    because the failure is silent: a mismatch does not error, it finds nothing and inserts a
  //    duplicate visit instead of promoting the placeholder.

  // Track whether the derive is CONCRETE (line item or explicit title match) vs the bare default,
  // so the inbound UPDATE path can avoid clobbering a stored value with the default when a Jobber
  // title edit drops the keyword (2026-06-27 clobber-class fix). The default applies only to
  // INSERT/promote.
  let serviceTypeConcrete: string | null = catalogueLabel((v.lineItems?.nodes ?? []).map((li: any) => li?.name))
  if (!serviceTypeConcrete) for (const li of (v.lineItems?.nodes ?? [])) { const s = lineItemSvc(li?.name ?? null); if (s) { serviceTypeConcrete = s; break } }
  if (!serviceTypeConcrete) serviceTypeConcrete = inferServiceType(v.title ?? null)
  const serviceType = serviceTypeConcrete ?? 'Pumping'

  const visitRow: Record<string, unknown> = {
    title: v.title ?? null,
    service_type: serviceType,
    visit_status: statusMap[v.visitStatus?.toLowerCase()] ?? 'scheduled',
    start_at: v.startAt ?? null,
    end_at: v.endAt ?? null,
    completed_at: v.completedAt ?? null,
    // completed_by = name of the user who clicked "Complete" in Jobber's app
    // (often Diego, the office processor — NOT the driver). Driver attribution
    // lives in visit_assignments via assignedUsers.
    completed_by: v.completedBy ?? null,
    // visit_date is NOT NULL — derive the ET OPERATING date from startAt → endAt → completedAt
    // (operatingDateET handles the overnight rule + all-day). If all three are missing, skip.
    visit_date: operatingDateET(v.startAt ?? v.endAt ?? v.completedAt),
  }
  if (!visitRow.visit_date) {
    console.log(`[handleVisit] visit ${numericId} has no startAt/endAt/completedAt — skipping`)
    return { entity_id: existingId ?? 0 }
  }
  if (jobId) visitRow.job_id = jobId
  if (clientId) visitRow.client_id = clientId
  if (propertyId) visitRow.property_id = propertyId
  if (invoiceId) visitRow.invoice_id = invoiceId

  // 🛑 ATOMIC find-or-promote-or-create (2026-09-09). Until today this was a SELECT at the top of
  // the handler, an .insert() or a promote UPDATE below, and upsertEntityLink after that — THREE
  // PostgREST requests, so THREE transactions, with nothing spanning them. Jobber double-delivers
  // VISIT_CREATE (160 event_ids delivered 2+ times, 155 of them UNDER ONE SECOND apart) against a
  // handler that runs 500-900ms, so the two deliveries overlap essentially always: both read "not
  // linked", both insert, and the loser's link write hits idx_esl_source_id — which is NOT the
  // column set upsertEntityLink names in its onConflict — and raises 23505 one statement too late,
  // after its visit row has already committed. That produced visits 7884 and 8050.
  //
  // ⚠ The promotion decision moved INTO the function with it, and had to: a gid-only resolve would
  //   not know a supabase_cron placeholder was claimable and would insert a fresh row every time,
  //   manufacturing a duplicate for every recurring visit. See 2026-09-09_1200.
  // ⚠ jobberVisitClient, NOT the shared `supabase` singleton. The INSERT now happens inside the
  //   RPC, and PostgREST forwards this client's `x-app-source: jobber` and `x-actor-name` headers
  //   to the audit trigger. On the plain client every Jobber-created visit would audit as
  //   app_source='sql' with no actor, which is the same regression the 2026-09-08 client work
  //   called out explicitly. The old create path used jobberVisitClient for exactly this reason.
  const { data: resolvedVisit, error: resolveVisitErr } = await jobberVisitClient(v.createdBy?.name?.full)
    .rpc('fn_jobber_resolve_visit', {
      p_gid:          gid,
      p_visit_date:   visitRow.visit_date,
      p_client_id:    clientId,
      p_service_type: serviceType,
    })
    .single()
  if (resolveVisitErr || !resolvedVisit) {
    throw new Error(`Visit resolve failed: ${resolveVisitErr?.message ?? 'no row returned'}`)
  }
  const entityId: number = (resolvedVisit as { entity_id: number }).entity_id
  const promotedFromCron: boolean = (resolvedVisit as { was_promoted: boolean }).was_promoted
  const wasCreated: boolean = (resolvedVisit as { was_created: boolean }).was_created
  if (promotedFromCron || wasCreated) {
    // Promotion used to be invisible in the logs; it is now the one branch worth naming, because a
    // promotion that picks the WRONG placeholder is silent by construction.
    console.log(`[handleVisit] visit ${numericId} -> ${entityId} (${promotedFromCron ? 'PROMOTED a supabase_cron placeholder' : 'created'})`)
  }

  {
    // Loop-guard (2026-06-01; widened 2026-06-24, audit follow-up #3): visits MASTERED by our
    // side — source='visit-calendar' (Calendar) OR 'supabase_cron' (SA generator) — own their
    // SCHEDULE + title; the Calendar/cron -> Jobber push (jobber-push-visit) is the writer. The
    // inbound Jobber poll must NOT clobber their visit_date/start_at/end_at/title/job_id (it would
    // corrupt Anytime/all-day visits — Jobber returns a concrete allDay startAt — and fight the
    // push). It MAY sync COMPLETION (visit_status/completed_at/completed_by) so a field-completed
    // visit reflects in our DB. EXCEPTION (2026-06-26): it MAY also FILL start_at/end_at when ours
    // is NULL and Jobber holds a real timed slot (allDay=false) — Diego routes still-untimed SA
    // visits by setting their hour in Jobber's weekly view; fill-if-empty captures that hour without
    // clobbering a Calendar-set time. Loop-safe: a visit_status change re-fires trg_push_visit_update,
    // but jobber-push-visit only re-asserts the SAME schedule -> Jobber unchanged -> no echo.
    const { data: existing, error: existingErr } = await supabase.from('visits').select('source, start_at, visit_status, completed_at, completed_by').eq('id', entityId).maybeSingle()
    // 2026-12-29: this read feeds the two guards below (a skipped visit, a visit the Calendar owns). Unread, both
    // were skipped and Jobber's time could overwrite the Calendar's. A failed read stops the event ('failed').
    if (existingErr) throw new Error(`visit ${entityId} read failed before the update guards: ${existingErr.message}`)
    // A 'skipped' visit is intentionally REMOVED from Jobber. An in-flight Jobber replay
    // (VISIT_UPDATE/COMPLETE arriving before the removal propagates, or on a stale link if the
    // visitDelete failed) must NOT resurrect it — ignore the inbound change. The skip-removal retry
    // (resolve-stale cron) will unlink it; unskip_visit is the only sanctioned way back to Jobber.
    if (existing?.visit_status === 'skipped') {
      console.log(`[handleVisit] visit ${numericId} is skipped in DB — ignoring inbound Jobber change (not resurrecting)`)
      return { entity_id: entityId }
    }
    if (existing?.source === 'visit-calendar' || existing?.source === 'supabase_cron') {
      const sent: Record<string, unknown> = {}
      if (v.completedAt !== undefined) sent.completed_at = v.completedAt ?? null
      if (v.completedBy !== undefined) sent.completed_by = v.completedBy ?? null
      const inStatus = statusMap[v.visitStatus?.toLowerCase() ?? '']
      if (inStatus) sent.visit_status = inStatus
      // Server audit 2026-12-15 (Fred: "Skip empty Jobber rewrites"): write only what differs, so a replay of an unchanged visit
      // does not wake every open Calendar.
      const compRow = changedCompletion(sent, existing)
      // Adopt the route HOUR Diego sets in Jobber's weekly view for a STILL-UNTIMED visit:
      // FILL start_at/end_at ONLY when ours is NULL and Jobber holds a real timed slot
      // (allDay=false). Diego routes the SA-generated (supabase_cron) visits by dragging
      // them to an hour in Jobber; fill-if-empty captures that without clobbering a
      // Calendar-set time (an already-timed visit's re-time or date move stays the */30
      // drift reconciler's job). Same value flows back via the push -> Jobber unchanged.
      // Trello #255 (plan section 6, Rule B): never fill our empty hour with the last time WE sent. A night stop dragged
      // to Anytime leaves its 15-minute route place in Jobber until the push lands; that is our own stale write, not an
      // hour Diego chose. A real hour typed in Jobber is still taken. If the rule cannot be read, nothing is filled.
      let fillHour = existing.start_at == null && v.allDay === false && !!v.startAt
      if (fillHour) {
        const { data: stale, error: staleErr } = await supabase.rpc('fn_schedule_is_our_stale_send', {
          p_visit_id: entityId, p_date: null, p_start: v.startAt, p_end: v.endAt ?? null, p_all_day: false })
        if (staleErr || stale === true) {
          fillHour = false
          console.log(`[handleVisit] visit ${entityId}: Jobber's hour is our own last send (or unreadable), not filled`)
        }
      }
      if (Object.keys(compRow).length > 0) {
        const { error } = await supabaseJobber.from('visits').update(compRow).eq('id', entityId)
        if (error) throw new Error(`Visit completion/hour-sync failed: ${error.message}`)
      }
      // The fill is its own update, applied only while our hour is STILL empty (#255): a time set in the Calendar
      // between our read above and this write is never overwritten.
      if (fillHour) {
        const { error } = await supabaseJobber.from('visits').update({ start_at: v.startAt, end_at: v.endAt ?? null })
          .eq('id', entityId).is('start_at', null)
        if (error) throw new Error(`Visit hour fill failed: ${error.message}`)
      }
      // Stage 2 (2026-06-27): mirror Jobber's crew into visit_team so the Calendar drawer
      // shows the real driver (these DB-mastered supabase_cron/calendar visits are exactly
      // what the Calendar displays). Diff-only, no team_rev bump -> no echo back to Jobber.
      await syncVisitTeamFromJobber(entityId, v.assignedUsers?.nodes)

      // ---------------------------------------------------------------------------------------
      // OBSERVATION LEDGER (2026-09-09, migration 2026-09-09_1420) — the accelerator.
      // ---------------------------------------------------------------------------------------
      // This branch deliberately does NOT adopt a re-time (see the loop-guard comment above), and
      // that stays true. What changes is that we no longer THROW AWAY the fact that we just looked
      // at Jobber. Recording it here collapses the last-writer-wins interval (lo, hi] from the
      // */30 poll's 30 minutes down to seconds, which is the difference between deciding Fred's
      // 9:30-vs-9:31 case and defaulting it to the Calendar.
      // 🛑 It records an OBSERVATION, it does not decide anything. The reconciler still owns the
      //    decision, so this cannot reintroduce the clobber the loop-guard prevents.
      // 🛑 `read_at`, never `occurredAt`: see the jobberReadAt comment at the fetch.
      // 🛑 Via the PUBLIC wrapper. `sync` is not a PostgREST-exposed schema; .from() there returns
      //    a silent 200 without writing.
      // Best effort: a webhook must never fail because the ledger did.
      if (v.startAt) {
        try {
          const { error: ledgerErr } = await supabase.rpc('fn_record_visit_schedule_observations', {
            p_rows: [{
              visit_id: entityId, jobber_gid: gid,
              start_at: v.startAt, end_at: v.endAt ?? null, all_day: v.allDay ?? null,
              source: 'webhook', outcome: 'hit', observed_at: jobberReadAt,
            }],
          })
          if (ledgerErr) console.error(`[handleVisit] ledger write failed for ${entityId}: ${ledgerErr.message}`)
        } catch (e) {
          console.error(`[handleVisit] ledger write threw for ${entityId}:`, e instanceof Error ? e.message : String(e))
        }
      }

      console.log(`[handleVisit] visit ${numericId} -> ${existing.source}-mastered ${entityId}; completion + fill-hour-if-empty sync`)
      return { entity_id: entityId }
    }
    // Standard update path — Jobber-mastered visit. Do NOT clobber a stored service_type with
    // the bare default: when the derive is non-concrete, omit service_type so the stored value sticks.
    // This also protects a legacy-vocabulary row from being rewritten piecemeal during the
    // migration window; the SQL migration owns that conversion, not this handler.
    const updateRow = serviceTypeConcrete ? visitRow : (() => { const { service_type: _drop, ...rest } = visitRow; return rest })()
    const { error } = await supabaseJobber.from('visits').update(updateRow).eq('id', entityId)
    if (error) throw new Error(`Visit update failed: ${error.message}`)
  }

  // 🛑 THE TRAILING upsertEntityLink IS GONE ON PURPOSE. fn_jobber_resolve_visit writes the link in
  // the SAME transaction as the row, so on create/promote it already exists, and on the fast path it
  // existed before we were called. Re-asserting it here bought nothing and cost the race: its
  // onConflict names (entity_type, entity_id, source_system) while the index that fires on a
  // contested gid is idx_esl_source_id.
  //
  // ⚠ MY FIRST VERSION OF THIS COMMENT SAID "nothing reads entity_source_links.synced_at (checked:
  //   every reference in this repo is a writer)". That check was REPO-SCOPED and missed the
  //   database: `client.entity_source_links` is a SELECT * pass-through that exposes synced_at and
  //   match_method to `authenticated`. So there IS a reader surface. It has taken 0 PostgREST calls
  //   in the pg_stat_statements window, and no app bundle names the column, which is why removing
  //   the refresh is still the right call -- but the honest statement is "no live consumer", not
  //   "no reader". A repo grep is not a census of readers.

  // Sync visit-scoped line items (idempotent: wipe + replace by visit_id). Mirrors the
  // invoice line-item sync — captures each scheduled visit's services verbatim (incl. the
  // formatted "NN - ..." codes) so the registered visit carries its full service detail.
  // 🛑 ATOMIC since 2026-09-25_2350, same race and same fix as handleInvoice: one transaction under a
  // per-visit advisory lock (rewrite_visit_line_items), never .delete() + .insert() again. A failure
  // leaves the previous lines intact; it is still only logged here, as before, because the DERM
  // derivation and visit_locations steps below must run either way.
  // ⚠ public.edit_calendar_visit rewrites visit lines WITHOUT this lock. Measured 2026-09-26: 2 open
  // Jobber-sourced visits and 0 Calendar line edits on Jobber-sourced visits in 90 days, so the two
  // writers do not meet today; if they ever do, add the same lock key there.
  const visitLineNodes: any[] = v.lineItems?.nodes ?? []
  const { error: vliErr } = await supabase.rpc('rewrite_visit_line_items', {
    p_visit_id: entityId,
    p_lines: visitLineNodes.map((n: any) => ({
      name: n.name ?? null,
      description: n.description ?? null,
      quantity: n.quantity ?? null,
      unit_price: n.unitPrice ?? null,
      total_price: n.totalPrice ?? null,
      taxable: n.taxable ?? null,
    })),
  })
  if (vliErr) console.error(`Visit ${numericId}: line_items rewrite failed:`, vliErr.message)

  // Derive DERM-required from this visit's line items (visit/invoice/job-scoped, per the taxonomy
  // "Requires DERM reporting" rule). MONOTONIC + idempotent in SQL: never demotes a known TRUE,
  // never writes NULL, only writes a real change. Best-effort/near-real-time; the nightly pg_cron
  // re-derive (derm-required-rederive) is the catch-up for invoice line items that arrive later.
  // supabaseJobber: the RPC's inner UPDATE inherits request.headers x-app-source='jobber'
  // (SECURITY INVOKER) -> the derm_required flip audits as "Changed in Jobber", not "System".
  const { error: dermErr } = await supabaseJobber.rpc('set_visit_derm_required', { p_visit_id: entityId })
  if (dermErr) console.error(`Visit ${numericId}: set_visit_derm_required failed:`, dermErr.message)

  // Maintain visit_locations (M:N): attribute the visit to its client's GDO-confirmed
  // manhole(s). Seed defaults ONLY when the visit has none yet, so FP/ops manual tagging
  // survives every replay. Single-location client -> its one location; multi-location ->
  // only locations carrying an active GDO (a confirmed manhole). Clients whose locations
  // lack a linked GDO (e.g. Wynd, pending D-track) stay unlinked until tagged.
  if (clientId) {
    const { data: existingVL } = await supabase
      .from('visit_locations').select('visit_id').eq('visit_id', entityId).limit(1)
    if (!existingVL || existingVL.length === 0) {
      const { data: locs } = await supabase
        .from('client_locations').select('id').eq('client_id', clientId)
      let targetLocIds: number[] = []
      if (locs && locs.length === 1) {
        targetLocIds = [locs[0].id]
      } else if (locs && locs.length > 1) {
        const locIds = locs.map((l: any) => l.id)
        const { data: gdoLocs } = await supabase
          .from('gdos').select('client_location_id')
          .eq('status', 'ACTIVE').in('client_location_id', locIds)
        targetLocIds = [...new Set((gdoLocs ?? [])
          .map((g: any) => g.client_location_id).filter((x: any) => x != null))]
      }
      if (targetLocIds.length > 0) {
        const { error: vlErr } = await supabaseJobber.from('visit_locations')
          .insert(targetLocIds.map((id) => ({ visit_id: entityId, client_location_id: id })))
        if (vlErr) console.error(`Visit ${numericId}: visit_locations insert failed:`, vlErr.message)
      }
    }
  }

  // Upsert visit_assignments for assigned team members (historical crew record;
  // upsert-only, never deletes). FIX 2026-05-15: pass member.id (full base64 gid)
  // directly — same format as entity_source_links.source_id stores.
  if (v.assignedUsers?.nodes?.length) {
    for (const member of v.assignedUsers.nodes) {
      if (!member?.id) continue
      const empId = await findEntityBySourceId('employee', 'jobber', member.id)
      if (!empId) continue
      await supabase
        .from('visit_assignments')
        .upsert(
          { visit_id: entityId, employee_id: empId },
          { onConflict: 'visit_id,employee_id' }
        )
    }
  }

  // Stage 2 (2026-06-27): mirror Jobber's crew into visit_team (Calendar drawer + push). No echo.
  await syncVisitTeamFromJobber(entityId, v.assignedUsers?.nodes)

  return { entity_id: entityId }
}

async function handleInvoice(numericId: string, topic: string): Promise<{ entity_id: number }> {
  const gid = btoa(`gid://Jobber/Invoice/${numericId}`)
  // Pull active jobs + archivedJobs + visits.job (fallback chain) so we
  // always find the link. Also pull line items + visit IDs so we can sync
  // invoice-scoped line_items and update linked visits.invoice_id in the
  // same call — Jobber doesn't send VISIT_UPDATE webhooks when only the
  // invoice link changes, so this is the only reliable path to keep
  // visits.invoice_id current.
  const data: any = await gql(
    `query($id: EncodedId!) {
      invoice(id: $id) {
        id invoiceNumber subject invoiceStatus issuedDate dueDate
        amounts { subtotal total invoiceBalance depositAmount }
        client { id }
        jobs { nodes { id } }
        archivedJobs { nodes { id } }
        visits(first: 25) { nodes { id job { id } } }
        lineItems(first: 50) {
          nodes { name description quantity unitPrice totalPrice taxable }
        }
        ${INVOICE_EXTRA_FIELDS}
      }
    }`,
    { id: gid },
    // 2026-09-25: read at 2026-09-09. At 2026-04-16 a VOIDED invoice reads invoiceStatus "awaiting_payment"
    // with a 0 balance (test invoice #3247); only 2026-09-09 says "voided". Keep in step with
    // sync-jobber-invoice-drift, or it writes the old reading back within 6 hours.
    '2026-09-09',
  )
  const inv = data.invoice
  if (!inv) throw new Error(`Invoice ${numericId} not found in Jobber`)

  // Job resolution: active → archived → via-visit
  const jobGid: string | null =
    inv.jobs?.nodes?.[0]?.id ??
    inv.archivedJobs?.nodes?.[0]?.id ??
    (inv.visits?.nodes ?? []).map((v: any) => v?.job?.id).filter(Boolean)[0] ??
    null

  const clientId = inv.client?.id ? await findEntityBySourceId('client', 'jobber', inv.client.id) : null
  const jobId = jobGid ? await findEntityBySourceId('job', 'jobber', jobGid) : null
  // 🛑 ATOMIC RESOLVE. DO NOT SPLIT THIS BACK INTO findEntityBySourceId + .insert().
  // Until 2026-09-08 this was a SELECT here and an .insert() below, with upsertEntityLink after --
  // three PostgREST requests, so three transactions, with nothing spanning them. Once real Jobber
  // webhooks started working (2026-08-21) the live webhook and the */5 poll replay both drove this
  // handler for the same invoice, both read "not found", and both inserted. The loser's link then
  // hit idx_esl_source_id -- NOT the column set upsertEntityLink names in its onConflict -- and
  // threw AFTER its invoice row had already committed.
  // Result: 57 ghost invoices, every one a duplicate of a linked twin, overstating 10 clients'
  // billing totals by $7,939.91 because client.v_client_billing sums invoices with no link filter.
  // Measured with an 8-way concurrent probe: the old shape produced 4 rows from one GID; this
  // produced 1. See docs/migrations/2026-09-08_1300_jobber_invoice_quote_resolve_atomic.sql.
  const { data: resolvedInv, error: resolveInvErr } = await supabase
    .rpc('fn_jobber_resolve_invoice', { p_gid: gid })
    .single()
  if (resolveInvErr || !resolvedInv) {
    throw new Error(`Invoice resolve failed: ${resolveInvErr?.message ?? 'no row returned'}`)
  }
  const existingId: number = (resolvedInv as { entity_id: number }).entity_id

  const invoiceRow: Record<string, unknown> = {
    invoice_number: inv.invoiceNumber ?? null,
    subject: inv.subject ?? null,
    invoice_status: inv.invoiceStatus?.toLowerCase() ?? null,
    sent_at: inv.issuedDate ?? null,
    due_date: inv.dueDate ?? null,
    total: inv.amounts?.total ?? null,
    outstanding_amount: inv.amounts?.invoiceBalance ?? null,
    deposit_amount: inv.amounts?.depositAmount ?? null,
  }
  if (clientId) invoiceRow.client_id = clientId
  if (jobId) invoiceRow.job_id = jobId

  // One path, not two. The row is guaranteed to exist by the resolve above, and the old create
  // and update branches wrote the identical invoiceRow anyway, so the branch had no purpose left.
  const entityId: number = existingId
  const { error } = await supabase.from('invoices').update(invoiceRow).eq('id', entityId)
  if (error) throw new Error(`Invoice update failed: ${error.message}`)

  await upsertEntityLink({
    entity_type: 'invoice',
    entity_id: entityId,
    source_system: 'jobber',
    source_id: gid,
    match_method: 'webhook',
  })

  // Sync invoice-scoped line items: wipe + replace, ATOMICALLY (2026-09-25_2350).
  // 🛑 DO NOT SPLIT THIS BACK INTO .delete() + .insert(). Those were two PostgREST requests, two
  // transactions, and Jobber delivers webhooks in PAIRS: the two runs interleaved as delete, delete,
  // insert, insert and left a duplicate line (invoice #3248, 2026-09-25; 6 live invoices held 8 extra
  // lines, among them $349 + fee counted twice on 275-MLP #3065). rewrite_invoice_line_items takes a
  // per-invoice advisory lock and does both in one transaction. Same rows as before, same predicate.
  // ⚠ Identical lines are LEGITIMATE (21 invoices hold exactly what Jobber holds, repeats included):
  // never dedupe line_items DB-side. Jobber does expose InvoiceLineItem.id; we do not store it, so the
  // whole set is replaced under the lock rather than diffed.
  // A failure now leaves the previous lines intact (one transaction) and is re-thrown at the end of
  // this handler, so the event lands as 'failed' instead of 'processed'. Nothing reads 'failed' rows
  // automatically and a real webhook is never retried (ACK first): visible to a query, replay by hand.
  // ⚠ The lock serialises only callers of rewrite_invoice_line_items. It does not order Jobber READS: a
  // stale read can take the lock last (last writer wins, no duplicate). A lineItems field missing from
  // the reply becomes [] and clears the lines, and only the first 50 are read (both pre-existing).
  const lineItemNodes: any[] = inv.lineItems?.nodes ?? []
  const { error: liErr } = await supabase.rpc('rewrite_invoice_line_items', {
    p_invoice_id: entityId,
    p_lines: lineItemNodes.map((n: any) => ({
      name: n.name ?? null,
      description: n.description ?? null,
      quantity: n.quantity ?? null,
      unit_price: n.unitPrice ?? null,
      total_price: n.totalPrice ?? null,
      taxable: n.taxable ?? null,
    })),
  })
  if (liErr) console.error(`Invoice ${numericId}: line_items rewrite failed:`, liErr.message)

  // Update linked visits' invoice_id. cron_jobber pulls visits with a
  // completedAt cursor — once a visit is completed it's never re-pulled,
  // so the visits.invoice_id sync only works if THIS handler updates them
  // when the invoice arrives.
  const visitGids: string[] = (inv.visits?.nodes ?? []).map((v: any) => v?.id).filter(Boolean)
  for (const vGid of visitGids) {
    const ourVisitId = await findEntityBySourceId('visit', 'jobber', vGid)
    if (ourVisitId) {
      const { error: vErr } = await supabaseJobber.from('visits').update({ invoice_id: entityId }).eq('id', ourVisitId)
      if (vErr) console.error(`Invoice ${numericId}: visit ${ourVisitId} invoice_id update failed:`, vErr.message)
    }
  }

  // 2026-11-14 (the payments copy): the paid date, tax, discount, the tax rate's name, viewed and void details, read in
  // this same query (INVOICE_EXTRA_FIELDS) and written by public.sync_jobber_invoice_extras, the one mapping the
  // backfill uses too. It compares before it writes, so a replay of an unchanged invoice changes nothing.
  const { error: exErr } = await supabase.rpc('sync_jobber_invoice_extras', { p_nodes: [inv] })
  if (exErr) console.error(`Invoice ${numericId}: extras write failed:`, exErr.message)

  if (liErr) throw new Error(`Invoice ${numericId}: line_items rewrite failed (invoice row and visit links written): ${liErr.message}`)
  if (exErr) throw new Error(`Invoice ${numericId}: paid date / tax / void write failed (invoice row, lines and visit links written): ${exErr.message}`)
  return { entity_id: entityId }
}

async function handleJob(numericId: string, topic: string): Promise<{ entity_id: number }> {
  const gid = btoa(`gid://Jobber/Job/${numericId}`)
  const data: any = await gql(
    `query($id: EncodedId!) {
      job(id: $id) {
        id jobNumber title jobStatus startAt endAt
        client { id }
        property { id }
        quote { id }
        customFields { __typename ... on CustomFieldNumeric { label valueNumeric } }
        lineItems(first: 50) { nodes { name description quantity unitPrice totalPrice taxable } }
      }
    }`,
    { id: gid }
  )
  const j = data.job
  if (!j) throw new Error(`Job ${numericId} not found in Jobber`)

  const clientId = j.client?.id ? await findEntityBySourceId('client', 'jobber', j.client.id) : null
  const propertyId = j.property?.id ? await findEntityBySourceId('property', 'jobber', j.property.id) : null
  const quoteId = j.quote?.id ? await findEntityBySourceId('quote', 'jobber', j.quote.id) : null
  // (the existence read moved into fn_jobber_resolve_job, which does it again under the lock)

  const jobRow: Record<string, unknown> = {
    job_number: j.jobNumber ?? null,
    title: j.title ?? null,
    job_status: j.jobStatus?.toLowerCase() ?? null,
    start_at: j.startAt ?? null,
    end_at: j.endAt ?? null,
  }
  if (clientId) jobRow.client_id = clientId
  if (propertyId) jobRow.property_id = propertyId
  if (quoteId) jobRow.quote_id = quoteId
  // Frequency (Jobber "Frequency" numeric custom field) → frequency_days (the SA cadence; SC = 0/absent)
  const freqCF = (j.customFields ?? []).find((cf: any) => (cf?.label ?? '').toLowerCase() === 'frequency')
  if (freqCF && typeof freqCF.valueNumeric === 'number') jobRow.frequency_days = freqCF.valueNumeric

  // 🛑 ATOMIC find-or-create (2026-09-09). Until today this was a SELECT, an .insert() and an
  // upsertEntityLink across THREE PostgREST requests, i.e. three transactions.
  //
  // ⚠ I FIRST REPORTED JOBS AS SAFE AND LEFT THEM ALONE. That was wrong. The reasoning was that
  //   jobs_active_job_number_uniq refuses the loser's INSERT before anything commits — but it is
  //   UNIQUE (job_number) WHERE job_number IS NOT NULL AND job_status <> 'archived', which covers
  //   only 477 of 1,845 rows. Outside it both INSERTs commit and the 23505 moves to the link write
  //   one transaction later, leaving exactly the orphan the claim said was impossible. Worse,
  //   Jobber RECYCLES job_number (99901013 and 99901068 each map to two different GIDs), so that
  //   index can also refuse a GENUINE new job — and with the 200-then-work ACK there is no retry.
  //
  // ⚠ public.fn_record_client_job (the Client App's writer) takes the SAME lock key. Locking one
  //   of a pair serialises nothing. See 2026-09-09_1230.
  // ⚠ p_job_number AND p_job_status are passed so that a jobs_active_job_number_uniq refusal (Jobber
  //   recycles job numbers) fires INSIDE the function, rolling the shell row and its link back
  //   together, rather than in the payload UPDATE one transaction later where it would strand a
  //   linked NULL-status job. 🛑 job_number ALONE NEVER DID THIS (corrected 2026-09-26_0313): the
  //   index covers only rows where its status test is TRUE, and for a NULL-status shell it is NULL,
  //   so the shell must carry Jobber's status to be in the index at all. An ARCHIVED import of a
  //   recycled number still succeeds, as the index intends. Since 2026-09-26_0358 the index excludes
  //   'destroyed' too, so a job Jobber deleted no longer blocks the new job that reuses its number
  //   (when JOB_DESTROY landed first; otherwise the drift archives the old row, 20-42 min measured).
  const { data: resolvedJob, error: resolveJobErr } = await supabase
    .rpc('fn_jobber_resolve_job', {
      p_gid: gid, p_job_number: j.jobNumber ?? null, p_job_status: j.jobStatus?.toLowerCase() ?? null,
    })
    .single()
  if (resolveJobErr || !resolvedJob) {
    throw new Error(`Job resolve failed: ${resolveJobErr?.message ?? 'no row returned'}`)
  }
  const entityId: number = (resolvedJob as { entity_id: number }).entity_id

  const { error: jobUpdErr } = await supabase.from('jobs').update(jobRow).eq('id', entityId)
  if (jobUpdErr) throw new Error(`Job update failed: ${jobUpdErr.message}`)

  // Sync job-scoped line items. Idempotent: wipe job-scoped rows + re-insert what Jobber holds.
  //
  // 🛑 THE `if (isSA)` GATE WAS REMOVED 2026-08-06. It encoded "Service Agreement jobs carry
  // their agreed services; Service Call jobs carry none", which stopped being true when the
  // Client App gained fee lines (codes 25/26/27) on Service Call jobs. With the gate in place a
  // fee pushed to an SC job was real in Jobber but wiped from our mirror within 5 minutes, so
  // the job dialog rendered it UNCHECKED and the next save deleted it from Jobber for real.
  //
  // ⚠ This is writer 2 of THREE that must agree. The others are jobToRecord's `includeLines`
  // in save-client-job and `want = isSA ? nodes : []` in sync-jobber-job-drift. Re-introducing
  // the gate in any one of them re-arms the self-deleting fee. They are one change.
  //
  // ⚠ Safe for DERM only because 2026-08-06_1448 made fee lines answer NULL rather than FALSE
  // in fn_line_item_requires_derm. Mirroring a fee makes it an SC visit's only reachable line,
  // and FALSE would have derived "definitively not required".
  //
  // Measured before the change: of 630 SC jobs, the only 8 holding job-scoped lines in Jobber
  // were archived, so this widens what we mirror with no live back-fill surprise.
  // 🛑 A Service Agreement carries its agreed services; EVERY OTHER JOB KIND CARRIES NONE.
  // Fred, 2026-08-06: "the SC shouldn't have any kind of Line Item … SC can only have line
  // items at the moment of creating a visit. Because it's for the visit." Jobber inherits a
  // job's line items onto every visit it creates, so anything on a Service Call JOB silently
  // becomes the default for every future call.
  // ⚠ I widened this twice on 2026-08-06 to allow fee lines on SC jobs. Both were wrong — a
  // fee on an SC job "works" and still defaults onto every future visit. See the fuller note
  // in sync-jobber-job-drift.
  const isSA = (j.title ?? '').toLowerCase().startsWith('service agreement')
  const jobLineNodes: any[] = isSA ? (j.lineItems?.nodes ?? []) : []
  // Atomic, per-job-serialized rewrite via public.rewrite_job_line_items — ends the concurrent
  // delete-then-insert duplication race (line_items has no unique key by design). Same rows this
  // used to insert; an empty array deletes the job-scope lines and inserts nothing (SC/legacy).
  // 2026-09-25: the RPC's error is no longer discarded. It is atomic, so a failure leaves the previous
  // lines intact; throwing marks the event 'failed' (visible, replayable) instead of 'processed'.
  const { error: jliErr } = await supabase.rpc('rewrite_job_line_items', {
    p_job_id: entityId,
    p_lines: jobLineNodes.map((n: any) => ({
      name: n.name, description: n.description ?? '',
      quantity: n.quantity ?? 1, unit_price: n.unitPrice ?? 0,
      total_price: n.totalPrice ?? 0, taxable: !!n.taxable,
    })),
  })
  if (jliErr) throw new Error(`Job ${numericId}: line_items rewrite failed (job row written): ${jliErr.message}`)

  return { entity_id: entityId }
}

async function handleQuote(numericId: string, topic: string): Promise<{ entity_id: number }> {
  const gid = btoa(`gid://Jobber/Quote/${numericId}`)
  const data: any = await gql(
    `query($id: EncodedId!) {
      quote(id: $id) {
        id quoteNumber title quoteStatus createdAt
        amounts { total }
        client { id }
        property { id }
        ${QUOTE_EXTRA_FIELDS}
      }
    }`,
    { id: gid }
  )
  const q = data.quote
  if (!q) throw new Error(`Quote ${numericId} not found in Jobber`)

  const clientId = q.client?.id ? await findEntityBySourceId('client', 'jobber', q.client.id) : null
  const propertyId = q.property?.id ? await findEntityBySourceId('property', 'jobber', q.property.id) : null
  // 🛑 ATOMIC RESOLVE -- same defect, same fix as handleInvoice above. The quote race produced
  // 10 ghost quotes, the newest at 2026-09-08 11:21 ET, twenty minutes after the client half was
  // fixed. Do not split this back into a lookup plus an insert.
  const { data: resolvedQt, error: resolveQtErr } = await supabase
    .rpc('fn_jobber_resolve_quote', { p_gid: gid })
    .single()
  if (resolveQtErr || !resolvedQt) {
    throw new Error(`Quote resolve failed: ${resolveQtErr?.message ?? 'no row returned'}`)
  }
  const existingId: number = (resolvedQt as { entity_id: number }).entity_id

  // 2026-11-14: sent_at is no longer the creation time (it held createdAt since the start); the real sentAt is written
  // by sync_jobber_quote_extras below, with the approved and converted dates and the quote's lines.
  const quoteRow: Record<string, unknown> = {
    quote_number: q.quoteNumber ?? null,
    title: q.title ?? null,
    quote_status: q.quoteStatus?.toLowerCase() ?? null,
    total: q.amounts?.total ?? null,
  }
  if (clientId) quoteRow.client_id = clientId
  if (propertyId) quoteRow.property_id = propertyId

  const entityId: number = existingId
  const { error } = await supabase.from('quotes').update(quoteRow).eq('id', entityId)
  if (error) throw new Error(`Quote update failed: ${error.message}`)

  await upsertEntityLink({
    entity_type: 'quote',
    entity_id: entityId,
    source_system: 'jobber',
    source_id: gid,
    match_method: 'webhook',
  })

  // 2026-11-14 (the payments copy): the real sent date, approved and converted dates, subtotal, tax, deposit, viewed,
  // and the quote's lines (replaced in one transaction only when they differ), read in this same query.
  const { error: exErr } = await supabase.rpc('sync_jobber_quote_extras', { p_nodes: [q] })
  if (exErr) throw new Error(`Quote ${numericId}: dates / amounts / lines write failed (quote row written): ${exErr.message}`)

  return { entity_id: entityId }
}

// ============================================================================
// Payments and payouts (2026-11-14, the payments copy)
// ============================================================================
// Fred, 2026-11-14: "Build the copy now ... like with the webhook but if we need to have cronjob then decide the
// frequency". Same rules as the invoice handler: never trust the event, re-read the object (whatever the topic: a
// CREATE that lands after a DESTROY re-reads null and writes nothing), a reply that is not an answer throws in gql()
// and writes nothing, one locked writer per kind (public.sync_jobber_payments / sync_jobber_payouts) that replaces the
// allocations and payout lines in ONE transaction and only when they differ. A null re-read is a removal (deleted_at).
// The mapping of Jobber's fields lives in those SQL functions; the selection in _shared/jobber-payments.ts, shared with
// sync-jobber-payments (the timed net) and scripts/sync/backfill_jobber_payments.mjs.
// ⚠ The event's id may be typed (JobberPaymentsCreditCardPaymentRecord/N, OtherPaymentRecord/N ...): only the number is
//   used. A payment whose invoice or quote is not here yet gets it imported through handleInvoice / handleQuote first.
const rpcSb = (fn: string, args: Record<string, unknown>) =>
  supabase.rpc(fn, args) as unknown as Promise<{ data: any; error: { message: string } | null }>
const readPaymentById = async (gid: string) =>
  ((await gql(`query($id: EncodedId!) { paymentRecord(id: $id) { ${PAYMENT_FIELDS} } }`, { id: gid }, PAY_API_VERSION)) as any).paymentRecord ?? null
const importPaymentDep = async (kind: 'invoice' | 'quote', gid: string) => {
  const num = jobberNumber(gid)
  if (!num) throw new Error(`cannot import ${kind} ${gid}: no number`)
  if (kind === 'invoice') await handleInvoice(num, 'PAYMENT_DEPENDENCY')
  else await handleQuote(num, 'PAYMENT_DEPENDENCY')
}

async function handlePayment(numericId: string, topic: string): Promise<{ entity_id: number }> {
  const gid = paymentGid(numericId)
  const node = await readPaymentById(gid)
  const res = await writePayments(rpcSb, node ? [node] : [], node ? [] : [gid], readPaymentById, importPaymentDep)
  if (res.held?.length) throw new Error(`${topic} ${numericId}: payment held, ${JSON.stringify(res.held).slice(0, 300)}`)
  return { entity_id: (await findEntityBySourceId('payment', 'jobber', gid)) ?? 0 }
}

async function handlePayout(numericId: string, topic: string): Promise<{ entity_id: number }> {
  const gid = payoutGid(numericId)
  const data: any = await gql(`query($id: EncodedId!) { payoutRecord(id: $id) { ${PAYOUT_FIELDS} } }`, { id: gid }, PAY_API_VERSION)
  const node = data.payoutRecord ?? null
  const res = await writePayouts(rpcSb, node ? [node] : [], node ? [] : [gid], readPaymentById, importPaymentDep)
  if (res.held?.length) throw new Error(`${topic} ${numericId}: payout held, ${JSON.stringify(res.held).slice(0, 300)}`)
  return { entity_id: (await findEntityBySourceId('payout', 'jobber', gid)) ?? 0 }
}

async function handleProperty(numericId: string, topic: string): Promise<{ entity_id: number }> {
  const gid = btoa(`gid://Jobber/Property/${numericId}`)
  // Jobber exposes property.name (the human-readable label, e.g. "Main location"
  // or the client's company name). Handler was previously not pulling it →
  // 470/470 properties had NULL name (audit 2026-05-13).
  const data: any = await gql(
    `query($id: EncodedId!) {
      property(id: $id) {
        id
        name
        client { id }
        address { street city province postalCode country coordinates { latitude longitude } }
        customFields {
          __typename
          ... on CustomFieldNumeric {
            valueNumeric
            customFieldConfiguration { id }
          }
          ... on CustomFieldText {
            valueText
            customFieldConfiguration { id }
          }
        }
      }
    }`,
    { id: gid }
  )
  const p = data.property
  if (!p) throw new Error(`Property ${numericId} not found in Jobber`)

  const clientId = p.client?.id ? await findEntityBySourceId('client', 'jobber', p.client.id) : null
  const existingId = await findEntityBySourceId('property', 'jobber', gid)

  // Defer-if-orphan: if the property's owning Jobber client hasn't been
  // materialized in canonical yet (race condition: PROPERTY_UPDATE arrived
  // before CLIENT_UPDATE for the same client, or full-sync replay ordering),
  // skip with a log. The next CLIENT_UPDATE webhook will materialize the
  // client, and a subsequent PROPERTY_UPDATE (or full-sync) will pick this
  // property up. Inserting with NULL client_id violates NOT NULL.
  if (!existingId && !clientId) {
    console.log(`[handleProperty] property ${numericId} has no canonical client yet (jobber client.id=${p.client?.id}) — deferring; next CLIENT_UPDATE will materialize`)
    return { entity_id: 0 }
  }

  // ⚠ `?? null` does NOT catch an EMPTY STRING, and Jobber returns "" rather than null for a
  // property with no label. Found by dry-running the property poll before enabling it
  // (scripts/sync/dryrun_property_poll.js): of 389 matched properties, 4 would have had their
  // name rewritten, and one of those was a real loss - property 206 "Burger Fi Doral" -> "".
  // The other 3 were NULL -> "", pure churn that makes every future diff noisier.
  // So: blank from Jobber never overwrites a name we already hold.
  const jobberName = typeof p.name === 'string' ? p.name.trim() : null
  const row: Record<string, unknown> = {
    address: p.address?.street ?? null,
    city: p.address?.city ?? null,
    state: p.address?.province ?? 'FL',
    zip: p.address?.postalCode ?? null,
  }
  if (jobberName) row.name = jobberName
  if (clientId) row.client_id = clientId
  // Coordinates: only set if Jobber returned a non-null value, so we don't
  // overwrite an existing geocoded/Samsara value with NULL.
  if (p.address?.coordinates?.latitude != null)  row.latitude  = p.address.coordinates.latitude
  if (p.address?.coordinates?.longitude != null) row.longitude = p.address.coordinates.longitude

  // 🛑 ATOMIC find-or-create (2026-09-09), AND THE is_primary DECISION MOVED INTO SQL WITH IT.
  //
  // The old shape was a SELECT, a second SELECT deciding is_primary, an .insert() and an
  // upsertEntityLink: four PostgREST requests, four transactions. Two failure modes, opposite in
  // character:
  //   FIRST property for a client  -> both writers see no primary, both insert is_primary=true,
  //     the loser raises 23505 on uq_properties_one_primary_per_client. webhook-jobber ACKs 200
  //     before working and nothing re-processes webhook_events_log, so THE EVENT IS LOST FOREVER.
  //     This fired on 2026-09-02 21:07:32 and was rescued only by an unrelated PROPERTY_UPDATE.
  //   SECOND-or-later property     -> both compute false, the index does not apply, both COMMIT,
  //     and the loser's link write hits idx_esl_source_id. 481 properties sit in that region.
  //
  // ⚠ The is_primary read had to move too, not just be locked. Both TypeScript copies FAIL OPEN
  //   toward claiming the slot on a transport error (this one left isPrimary undefined so the
  //   column DEFAULT of true applied; handleClient computed `!undefined` = true). Claiming is the
  //   direction that collides, so a lock alone would have left the failure path intact.
  //
  // ⚠ The lock is keyed on the CLIENT, not the property gid, because handleClient's billing branch
  //   links as `<client_gid>_billing` and has no property gid at all. See 2026-09-09_1300.
  const { data: resolvedProp, error: resolvePropErr } = await supabase
    .rpc('fn_jobber_resolve_property', { p_gid: gid, p_client_id: clientId })
    .single()
  if (resolvePropErr || !resolvedProp) {
    throw new Error(`Property resolve failed: ${resolvePropErr?.message ?? 'no row returned'}`)
  }
  const entityId: number = (resolvedProp as { entity_id: number }).entity_id
  const propWasCreated: boolean = (resolvedProp as { was_created: boolean }).was_created

  // county is set only on creation: an existing row may carry an enrichment we must not clobber.
  const propUpdateRow = propWasCreated
    ? { ...row, county: inferCountyFromCity(p.address?.city) }
    : row
  const { error: propUpdErr } = await supabase.from('properties').update(propUpdateRow).eq('id', entityId)
  if (propUpdErr) throw new Error(`Property update failed: ${propUpdErr.message}`)


  // --------------------------------------------------------------- custom fields
  // Jobber's numeric custom field has defaultValue 0, no null state and no updatedAt, so a
  // property nobody ever typed into is byte-identical to one a human set to 0. A straight
  // copy would zero 69 properties and destroy 47,732 recorded gallons. Adoption therefore
  // compares against sync.source_field_shadow (what we LAST SAW) and fires only on a real
  // change. ALL of that lives in the RPC, which is the single sanctioned writer of this
  // column; do not inline any part of the decision here. See
  // docs/migrations/2026-08-18_0210_sync_property_custom_field_rpc.sql.
  //
  // p_source_present is the load-bearing argument: `customFields` missing the configuration
  // means Jobber did not answer, which is NOT the same as "the field is empty", and only the
  // caller can tell those apart. Passing the value alone would let a failed read clear a
  // recorded capacity.
  //
  // A failure here must NOT throw. The property row is already written; throwing would fail
  // the whole replay, leave raw.jobber_pull_properties.needs_populate set, and have the poll
  // retry the same property every cycle forever. The shadow means nothing is lost by
  // skipping: the next pass re-reads and re-decides.
  try {
    // ONE list, so a second field cannot get a subtly different set of guards. Bound by
    // configuration GID, never by label: four numeric grease-trap fields exist in the
    // account, two differ only by a capital S, and "GT size" appears twice.
    const SYNCED_CUSTOM_FIELDS: Array<{
      gid: string; label: string; typename: string; read: (n: any) => unknown
    }> = [
      { gid: 'gid://Jobber/CustomFieldConfigurationNumeric/3061111', label: 'Grease Trap size',
        typename: 'CustomFieldNumeric', read: (n) => n.valueNumeric },
      { gid: 'gid://Jobber/CustomFieldConfigurationText/3061112', label: 'Lock Box/Key',
        typename: 'CustomFieldText', read: (n) => n.valueText },
    ]

    for (const cf of SYNCED_CUSTOM_FIELDS) {
      const cfNode = (p.customFields ?? []).find((c: any) =>
        c?.__typename === cf.typename &&
        c?.customFieldConfiguration?.id === btoa(cf.gid))
      const { data: cfDecision, error: cfError } = await supabase.rpc('fn_sync_property_custom_field', {
        p_property_id: entityId,
        p_field_key: cf.gid,
        p_field_label: cf.label,
        p_source_now: cfNode ? cf.read(cfNode) : null,
        p_source_present: !!cfNode,
      })
      if (cfError) {
        console.error(`[handleProperty] custom-field sync failed for property ${entityId} (${cf.label}): ${cfError.message}`)
      } else if (cfDecision && cfDecision !== 'IGNORE' && cfDecision !== 'IN_SYNC') {
        // SEED is normal on a new property. ADOPT / CONFLICT / FROZEN / REFUSED / RACE /
        // NO_ANSWER all mean something a person may want to know about, so they are logged
        // rather than swallowed.
        console.log(`[handleProperty] ${cf.label} ${cfDecision} for property ${entityId}`)
      }
    }
  } catch (e) {
    console.error(`[handleProperty] custom-field sync threw for property ${entityId}: ${(e as Error).message}`)
  }

  // 🛑 RETIRE A BILLING TWIN AT THIS ADDRESS (2026-09-22). The guard in handleClient skips creating
  // one when a live service property already holds the address, but on a BRAND NEW client the
  // CLIENT webhook runs BEFORE the PROPERTY webhook, so at that moment no service property exists
  // yet and the twin is created anyway. Measured the day the guard shipped: client 339-CHA got its
  // billing row at 22:15:52.218Z and its real property at 22:15:52.743Z, half a second apart. The
  // client-side guard alone therefore cannot close this; it has to be closed from this side too,
  // once the real property exists.
  //
  // ⚠ Soft-delete FIRST, then promote: uq_properties_one_primary_per_client is partial on
  //    (is_primary AND deleted_at IS NULL), so retiring the twin is what frees the slot.
  // ⚠ Never let this throw. A property sync failing because a cleanup failed would be a worse bug
  //    than the duplicate it is cleaning up.
  try {
    const { data: me } = await supabase
      .from('properties')
      .select('client_id,address,is_billing,deleted_at')
      .eq('id', entityId)
      .maybeSingle()
    const norm = (s: unknown) => String(s ?? '').toLowerCase().trim().replace(/\s+/g, ' ')
    if (me && me.is_billing !== true && !me.deleted_at && norm(me.address) !== '') {
      const { data: twins } = await supabase
        .from('properties')
        .select('id,address,is_primary')
        .eq('client_id', me.client_id)
        .eq('is_billing', true)
        .is('deleted_at', null)
      const dupes = (twins ?? []).filter((t) => norm((t as { address?: string }).address) === norm(me.address))
      for (const t of dupes) {
        const tw = t as { id: number; is_primary: boolean | null }
        await supabase.from('properties')
          .update({ deleted_at: new Date().toISOString(), is_primary: false })
          .eq('id', tw.id).is('deleted_at', null)
        console.log(
          `webhook-jobber: retired billing twin ${tw.id} for client ${me.client_id} — property ${entityId} holds the same address`,
        )
        if (tw.is_primary === true) {
          const { data: anyPrimary } = await supabase
            .from('properties').select('id')
            .eq('client_id', me.client_id).eq('is_primary', true).is('deleted_at', null).limit(1)
          if (!anyPrimary?.length) {
            await supabase.from('properties').update({ is_primary: true }).eq('id', entityId)
          }
        }
      }
    }
  } catch (e) {
    console.error(`[handleProperty] billing-twin retirement threw for property ${entityId}: ${(e as Error).message}`)
  }

  // The link is written inside fn_jobber_resolve_property, in the same transaction as the row.
  // Re-asserting it here named the wrong conflict target and was one half of the race.
  return { entity_id: entityId }
}

// Soft-delete / status-flip handlers for DESTROY events (JOB_CLOSED re-reads instead, see handleJobClosed).
// Per rule #6 (never hard-delete): we flip a status column so joins + history stay intact.

// Map our entity_type → Jobber's GID Type token (for re-encoding numericId → GID)
const JOBBER_GID_TYPE: Record<string, string> = {
  client: 'Client', job: 'Job', visit: 'Visit',
  invoice: 'Invoice', quote: 'Quote', property: 'Property',
}

async function softStatusFlip(
  entity_type: string,
  table: string,
  statusCol: string,
  newStatus: string,
  numericId: string
): Promise<{ entity_id: number }> {
  // ESL.source_id stores the full base64 GID — reconstruct it for the lookup.
  const gid = btoa(`gid://Jobber/${JOBBER_GID_TYPE[entity_type]}/${numericId}`)
  const existingId = await findEntityBySourceId(entity_type, 'jobber', gid)
  if (!existingId) {
    // Never saw this entity — nothing to flip. Log & acknowledge.
    console.log(`[softStatusFlip ${entity_type}] unknown source_id=${gid} — nothing to update`)
    return { entity_id: 0 }
  }
  // A 'skipped' visit is intentionally removed from Jobber by US — an inbound VISIT_DESTROY for it
  // (usually our own skip-removal echoing back through the poll before the unlink lands) must NOT
  // flip it to 'cancelled' (that would lose the skip status/reason and drop it out of the skip
  // watchdogs). Instead complete the skip's intended end-state: unlink the ESL and keep 'skipped'.
  if (entity_type === 'visit') {
    // 🛑 DESTRUCTURE THE ERROR: a discarded error reads as "not skipped, not completed" and the
    //    flip below then runs against a row this function never actually read. And RETRY before
    //    giving up: the webhook was acknowledged before this ran, Jobber never redelivers, and a
    //    completed visit left linked to a dead GID is what the nightly anomaly reconciler soft-deletes.
    let vrow: { visit_status: string | null } | null = null
    let vErr: { message: string } | null = null
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await supabase.from('visits').select('visit_status').eq('id', existingId).maybeSingle()
      vrow = r.data as { visit_status: string | null } | null
      vErr = r.error
      if (!vErr) break
      await new Promise((res) => setTimeout(res, 500 * (attempt + 1)))
    }
    if (vErr) throw new Error(`visit ${existingId} status read failed after 3 attempts: ${vErr.message}`)
    if (vrow?.visit_status === 'skipped') {
      await supabase.from('entity_source_links').delete()
        .eq('entity_type', 'visit').eq('entity_id', existingId).eq('source_system', 'jobber')
      console.log(`[softStatusFlip visit] ${existingId} is skipped in DB — unlinked instead of cancelling (skip-removal echo)`)
      return { entity_id: existingId }
    }
    // 🛑 A COMPLETED VISIT: WORK THAT HAPPENED IS HISTORY, A PHANTOM IS NOT (2026-09-18).
    //    Until today this branch rewrote every completed visit Jobber destroyed as 'cancelled'. That
    //    was right for ONE shape and wrong for the other, and the review of this change measured both
    //    on the four real rows:
    //      - 8020 (171-CAF): a person completed a duplicate by mistake and deleted just that visit in
    //        Jobber within a minute. 0 photos, 0 manifests, no invoice; its twin 8012 carries the 18
    //        photos and the invoice. Cancelling it was exactly the intent; keeping it "as history"
    //        would serve the customer a phantom completed work order and park it on the DERM
    //        two-week list for ever.
    //      - 8107 / 8108 (112-YA): a JOB_DESTROY cascade destroyed visits that carried photos and a
    //        filed manifest. Cancelling those falsified DERM and invoice history.
    //    So the rule is: EVIDENCE decides, and where there is none, the SHAPE of the destroy does.
    //      evidence (photos, a manifest link, an invoice)  -> keep completed, unlink, FLAG for a person
    //      no evidence, the parent job still exists in Jobber -> a person deleted this one visit: cancel
    //      no evidence, the job is gone or cannot be read     -> a cascade, or unknown: keep, unlink, FLAG
    //    The flag is a visit_sync_flags row (reason jobber_visit_destroyed_after_completion) that the
    //    Calendar's push-health card shows; fn_calendar_push_auto_retry marks an unknown reason
    //    needs_data_fix and never pushes it. The flag is written BEFORE the unlink and fails closed:
    //    once the link is gone a replay resolves nothing, so a lost flag would be unrecoverable.
    //    Unlinking is what keeps the drift reconcilers from reading the dead GID as "Jobber says this
    //    visit is gone" and soft-deleting it; the health function's orphan detector skips completed
    //    and skipped visits for the same reason (migration 2026-09-18_0100).
    if (vrow?.visit_status === 'completed') {
      const [ph, mv, vi] = await Promise.all([
        supabase.from('photo_links').select('id', { count: 'exact', head: true }).eq('entity_type', 'visit').eq('entity_id', existingId).is('deleted_at', null),
        supabase.from('manifest_visits').select('visit_id', { count: 'exact', head: true }).eq('visit_id', existingId),
        supabase.from('visits').select('invoice_id, job_id').eq('id', existingId).maybeSingle(),
      ])
      if (ph.error || mv.error || vi.error) {
        throw new Error(`visit ${existingId} evidence read failed: ${ph.error?.message ?? mv.error?.message ?? vi.error?.message}`)
      }
      const evidence = (ph.count ?? 0) > 0 || (mv.count ?? 0) > 0 || vi.data?.invoice_id != null
      let keep = evidence
      let why = evidence
        ? 'It carries photos, a DERM manifest or an invoice, so the work happened.'
        : ''
      if (!evidence) {
        // No evidence either way: ask Jobber whether the parent job still exists. Null inside a
        // well-formed reply means the job is gone (a job or client deletion cascade); a missing
        // answer is UNKNOWN and is treated like a cascade, the conservative direction.
        let jobState: 'exists' | 'gone' | 'unknown' = 'unknown'
        try {
          const jobGid = vi.data?.job_id ? await (async () => {
            const { data: jl } = await supabase.from('entity_source_links').select('source_id')
              .eq('entity_type', 'job').eq('source_system', 'jobber').eq('entity_id', vi.data!.job_id).maybeSingle()
            return jl?.source_id ? String(jl.source_id) : null
          })() : null
          if (jobGid) {
            const d = await gql(`query J($id:EncodedId!){ job(id:$id){ id } }`, { id: jobGid }) as { job?: { id: string } | null } | null | undefined
            if (d && typeof d === 'object' && 'job' in d) jobState = d.job ? 'exists' : 'gone'
          }
        } catch (e) {
          console.log(`[softStatusFlip visit] ${existingId} job existence read failed: ${e instanceof Error ? e.message : String(e)}`)
        }
        keep = jobState !== 'exists'
        why = jobState === 'exists'
          ? 'Its job still exists in Jobber, so a person deleted this one visit there.'
          : jobState === 'gone'
            ? 'Its job is gone in Jobber too (a job or client deletion), so it is kept as history until a person decides.'
            : 'Jobber could not be asked whether its job still exists, so it is kept as history until a person decides.'
      }

      if (!keep) {
        console.log(`[softStatusFlip visit] ${existingId} completed with no evidence and its job still in Jobber — cancelling (single-visit deletion). ${why}`)
        // fall through to the status flip below: the old behaviour, which matched the human's intent
      } else {
        const { error: flErr } = await supabase.from('visit_sync_flags').upsert({
          visit_id: existingId,
          reason: 'jobber_visit_destroyed_after_completion',
          detail: `Jobber no longer has visit gid://Jobber/Visit/${numericId}; it was deleted there after being completed here. Kept as completed and unlinked from Jobber. ${why} Keep it if the work happened; cancel it here if it was a mistake or a duplicate.`,
          resolved_at: null,
          auto_retry_state: null,
          next_attempt_at: null,
        }, { onConflict: 'visit_id' })
        if (flErr) throw new Error(`visit ${existingId} flag write failed (nothing changed): ${flErr.message}`)
        const { error: ulErr } = await supabase.from('entity_source_links').delete()
          .eq('entity_type', 'visit').eq('entity_id', existingId).eq('source_system', 'jobber')
        if (ulErr) throw new Error(`visit ${existingId} unlink failed (flag written): ${ulErr.message}`)
        console.log(`[softStatusFlip visit] ${existingId} is completed in DB — kept, flagged and unlinked instead of cancelling. ${why}`)
        return { entity_id: existingId }
      }
    }
  }
  // supabaseJobber: every *_DESTROY topic is Jobber-originated -> the
  // cancel/archive audits as "Changed in Jobber" (visits/clients are user-visible).
  const { error } = await supabaseJobber.from(table).update({ [statusCol]: newStatus }).eq('id', existingId)
  if (error) throw new Error(`${table}.${statusCol}='${newStatus}' failed: ${error.message}`)
  return { entity_id: existingId }
}

// CLIENT_DESTROY: the client was deleted in the Jobber UI (permanent there, cascading to its jobs,
// quotes, requests and invoices, each of which arrives as its own *_DESTROY). Our row stays, as
// INACTIVE, with its link and children: rule 6, and the DERM history behind it. Since 2026-09-18 the
// deletion is also RECORDED, as a client_status_changes row with event='deleted_in_jobber', so the
// Clients App can tell "deleted in Jobber" from "archived by us" (audit graft 2) and Status history
// explains why the client went INACTIVE with nobody on our side having touched it. Idempotent: a
// redelivered or replayed event finds the existing ledger row and writes nothing more.
async function handleClientDestroy(id: string): Promise<{ entity_id: number }> {
  const gid = btoa(`gid://Jobber/Client/${id}`)
  const existingId = await findEntityBySourceId('client', 'jobber', gid)
  if (!existingId) {
    console.log(`[CLIENT_DESTROY] unknown source_id=${gid} — nothing to update`)
    return { entity_id: 0 }
  }
  // old_status is read BEFORE the flip (a PAUSED or RECURRING client can be deleted in Jobber too;
  // guessing ACTIVE would falsify the ledger). DESTRUCTURE THE ERROR: a discarded error reads as
  // "status unknown" and the row would still be written, which is the fail-open shape.
  const { data: crow, error: cErr } = await supabase.from('clients').select('status').eq('id', existingId).maybeSingle()
  if (cErr) throw new Error(`client ${existingId} status read failed: ${cErr.message}`)
  const oldStatus: string | null = crow?.status ? String(crow.status) : null

  // The status flip fires trg_clients_cleanup_sa_visits_on_status, which soft-deletes upcoming
  // Service Agreement visits; count them the way client.update_client_status does so the ledger row
  // carries the real visits_removed instead of a hard-coded 0.
  const countUpcoming = async (): Promise<number | null> => {
    const { count, error } = await supabase.from('visits')
      .select('id', { count: 'exact', head: true })
      .eq('client_id', existingId).is('deleted_at', null).eq('visit_status', 'scheduled')
      .gte('visit_date', new Date().toISOString().slice(0, 10))
    return error || typeof count !== 'number' ? null : count
  }
  const before = await countUpcoming()

  const res = await softStatusFlip('client', 'clients', 'status', 'INACTIVE', id)
  // softStatusFlip resolves the GID itself; if its lookup failed transiently it returns entity_id 0
  // without flipping. Never record a deletion the flip did not perform: throw so the event lands as
  // failed and a replay converges (flip no-op once done, ledger row written once).
  if (!res.entity_id || res.entity_id !== existingId) {
    throw new Error(`client ${existingId} CLIENT_DESTROY: status flip did not reach the row (got ${res.entity_id})`)
  }

  const { data: prior, error: priorErr } = await supabase.from('client_status_changes')
    .select('id').eq('client_id', existingId).eq('event', 'deleted_in_jobber').limit(1)
  if (priorErr) throw new Error(`client ${existingId} ledger read failed: ${priorErr.message}`)
  if (prior && prior.length) return res

  const after = await countUpcoming()
  const removed = before != null && after != null ? Math.max(before - after, 0) : 0

  const { error: insErr } = await supabaseJobber.from('client_status_changes').insert({
    client_id: existingId,
    old_status: oldStatus,
    new_status: 'INACTIVE',
    reason: `Deleted in the Jobber UI (CLIENT_DESTROY gid://Jobber/Client/${id})`,
    changed_by: null,
    changed_by_email: null,
    visits_removed: removed,
    event: 'deleted_in_jobber',
  })
  if (insErr) {
    // Two deliveries of the same event can both pass the prior read; the partial unique index
    // client_status_changes_one_deletion_per_client (migration 2026-09-18_0100) makes the second
    // insert a 23505, which is convergence, not a failure.
    if (insErr.code === '23505') {
      console.log(`[CLIENT_DESTROY] client ${existingId} already recorded as deleted_in_jobber (concurrent delivery)`)
      return res
    }
    // Otherwise throw so the event lands as failed rather than processed: a deletion we cannot
    // record is a deletion nobody will see in the app. The flip already committed (PostgREST calls
    // are separate transactions), so a replay converges.
    throw new Error(`client ${existingId} deleted_in_jobber ledger insert failed: ${insErr.message}`)
  }
  console.log(`[CLIENT_DESTROY] client ${existingId} recorded as deleted_in_jobber (was ${oldStatus ?? 'unknown'}, ${removed} upcoming SA visits removed)`)
  return res
}
// 🛑 JOB_CLOSED RE-READS JOBBER. NEVER FLIP IT BLINDLY AGAIN (2026-09-25).
// 'closed' is not a Jobber job status: JobStatusTypeEnum (2026-04-16 and 2026-09-09) has no such value,
// and every 'closed' ever stored (33 of 33) was invented by the old softStatusFlip('closed') here. After
// a close Jobber reports archived, or requires_invoicing (uninvoiced work), or an OPEN status when the
// job was reopened before this late event arrived. A close arrives as one JOB_CLOSED plus two JOB_UPDATEs
// sharing one second-precision occurredAt, in either order (JOB_CLOSED first in 29 of 32). In 32 real
// events the blind flip landed on an already-correct status 8 times (5 over 'archived', 3 over a Client
// App reopen); once, job 765 on 2026-09-25, it was the last write and stayed 'closed' over Jobber's
// 'archived' for 78 s. An archived-to-closed flip also puts the row back into
// jobs_active_job_number_uniq, so on an archived job whose number a live job shares it raises 23505
// (reproduced by a control replay on 1850; latent, never seen live). The 5-minute poll cannot repair
// any of it: it pulls jobs by createdAt and Jobber's job filter has no updatedAt. Only the :15/:45
// drift run would.
// ⇒ A close is a status change like any other: re-read and store Jobber's jobStatus. A failed read
// throws before writing (logged 'failed'); a job Jobber no longer has throws 'not found' and writes nothing.
// ⚠ Nothing orders the (now three) concurrent re-reads, so a read taken just before a quick reopen can
// still land last; the drift is what heals that. Also new for a close: an unknown gid is IMPORTED via
// fn_jobber_resolve_job, and an SA job's job-scope lines are rewritten, as on every JOB_UPDATE.
// Do NOT "harden" softStatusFlip with a generic terminal guard instead: it would stop JOB_DESTROY and
// QUOTE_DESTROY moving archived rows to destroyed.
const handleJobClosed     = (id: string, topic: string) => handleJob(id, topic)
const handleJobDestroy    = (id: string) => softStatusFlip('job',    'jobs',    'job_status', 'destroyed', id)
const handleVisitDestroy  = (id: string) => softStatusFlip('visit',  'visits',  'visit_status', 'cancelled', id) // double-L: canonical enum + visits_visit_status_chk
const handleInvoiceDestroy= (id: string) => softStatusFlip('invoice','invoices','invoice_status','destroyed',id)
const handleQuoteDestroy  = (id: string) => softStatusFlip('quote',  'quotes',  'quote_status','destroyed', id)
async function handlePropertyDestroy(numericId: string): Promise<{ entity_id: number }> {
  const gid = btoa(`gid://Jobber/Property/${numericId}`)
  const existingId = await findEntityBySourceId('property', 'jobber', gid)
  if (!existingId) { console.log(`[PROPERTY_DESTROY] unknown ${gid}`); return { entity_id: 0 } }
  // 🛑 SOFT-DELETE, NOT DELETE. The hard delete this used to do CANNOT SUCCEED and never did:
  //    proven in production on 2026-08-21, on the first real PROPERTY_DESTROY this integration ever
  //    received, with
  //      "violates foreign key constraint jobs_property_id_fkey on table jobs"
  //    because handleJobDestroy soft-deletes and its surviving `destroyed` job still holds
  //    property_id. Nine FKs reference public.properties and five are NO ACTION (jobs, visits,
  //    quotes, notes, ops.visit_requests), so visits and quotes would block it just as surely.
  //    Retaining the row is also what the never-hard-delete rule requires: jobs and visits keep
  //    their history, and the property is simply marked retired.
  //
  // ⚠ `.is('deleted_at', null)` is deliberate. Jobber guarantees only AT-LEAST-ONCE delivery, so
  //    this webhook can arrive twice; without the guard a redelivery would overwrite the original
  //    retirement timestamp with a later one and quietly lose when it actually happened.
  const { error } = await supabase
    .from('properties')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', existingId)
    .is('deleted_at', null)
  if (error) throw new Error(`PROPERTY_DESTROY failed: ${error.message}`)
  return { entity_id: existingId }
}

// ============================================================================
// Topic → Handler dispatch
// ============================================================================
// Visit inbound from Jobber is DISABLED (2026-06-02, per Fred): the Calendar app now
// owns the full visit lifecycle (generated + completed in-app); Jobber visits are no
// longer pulled in, and the office mirrors Calendar visits into Jobber by hand. We still
// ACK these events with 200 so Jobber doesn't retry — we just don't process them.
async function handleVisitInboundDisabled(_id: string, topic: string): Promise<{ entity_id: number }> {
  console.log(`[webhook-jobber] visit-inbound disabled — ignoring ${topic}`)
  return { entity_id: 0 }
}

const TOPIC_HANDLERS: Record<string, (id: string, topic: string) => Promise<{ entity_id: number }>> = {
  CLIENT_CREATE: handleClient,
  CLIENT_UPDATE: handleClient,
  CLIENT_DESTROY: handleClientDestroy,
  // Visit inbound RE-ENABLED 2026-06-05 (Fred, TEMPORARY — repopulate visits from Jobber; turn off ~next week):
  VISIT_CREATE: handleVisit,
  VISIT_UPDATE: handleVisit,
  VISIT_COMPLETE: handleVisit,
  VISIT_DESTROY: handleVisitDestroy,
  INVOICE_CREATE: handleInvoice,
  INVOICE_UPDATE: handleInvoice,
  INVOICE_DESTROY: handleInvoiceDestroy,
  JOB_CREATE: handleJob,
  JOB_UPDATE: handleJob,
  JOB_CLOSED: handleJobClosed,
  JOB_DESTROY: handleJobDestroy,
  QUOTE_CREATE: handleQuote,
  QUOTE_UPDATE: handleQuote,
  QUOTE_SENT: handleQuote,
  QUOTE_APPROVED: handleQuote,
  QUOTE_DESTROY: handleQuoteDestroy,
  PROPERTY_CREATE: handleProperty,
  PROPERTY_UPDATE: handleProperty,
  PROPERTY_DESTROY: handlePropertyDestroy,
  // 2026-11-14 (the payments copy). Live only once Fred adds the six topics in Jobber's Developer Center; until then
  // sync-jobber-payments (every 15 min, nightly window) keeps the copy current. All three re-read the object.
  PAYMENT_CREATE: handlePayment,
  PAYMENT_UPDATE: handlePayment,
  PAYMENT_DESTROY: handlePayment,
  PAYOUT_CREATE: handlePayout,
  PAYOUT_UPDATE: handlePayout,
  PAYOUT_DESTROY: handlePayout,
}

// ============================================================================
// Main handler
// ============================================================================
Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return badRequest('POST only')
  }

  const startMs = Date.now()
  const rawBody = await req.text()
  let payload: any

  try {
    payload = JSON.parse(rawBody)
  } catch {
    return badRequest('Invalid JSON')
  }

  // Verify HMAC signature
  const signature = req.headers.get('x-jobber-hmac-sha256')
  const valid = await verifySignature(rawBody, signature)
  if (!valid) {
    await logWebhookEvent(supabase, 'jobber', payload.topic ?? 'unknown', payload, {
      status: 'failed',
      error_message: 'HMAC verification failed',
      processing_ms: Date.now() - startMs,
    })
    return unauthorized('Invalid HMAC signature')
  }

  // ---- ACCEPT BOTH PAYLOAD SHAPES ---------------------------------------------------------------
  // 🛑 THIS IS WHY NO REAL JOBBER WEBHOOK HAS EVER BEEN PROCESSED (found 2026-08-20).
  //    Jobber documents its payload as NESTED:
  //        { data: { webHookEvent: { topic, appId, accountId, itemId, occurredAt } } }
  //    This function only ever read `payload.topic`, which exists solely in the FLAT shape our own
  //    replays send. So every genuine Jobber delivery fell into the refusal below, and the refusal
  //    RETURNED WITHOUT LOGGING — invisible, for the entire life of the integration.
  //
  //    The evidence, all three strands agreeing:
  //      * The app "Unclogme Supabase Sync" subscribes 22 topics, every one pointing here.
  //      * Only 7 topics have EVER appeared in webhook_events_log, and 6 of them are exactly what
  //        sync-jobber-poll replays; the 7th (PROPERTY_CREATE) comes from our own create-client /
  //        save-client-property replays. The other 16 subscribed topics have zero events, ever.
  //      * A signed NESTED payload returned 400 "Missing topic or itemId"; the FLAT one returned 200.
  //    ⇒ The poll has been silently carrying the whole integration and masking this.
  //
  // ⚠ occuredAt (missing an 'r') is the field name for apps created before 2023-12-08. Both are read
  //   so neither vintage silently loses its timestamp.
  const ev = payload?.data?.webHookEvent ?? payload?.webHookEvent ?? {}
  const topic = payload?.topic ?? ev?.topic
  const itemId = ev?.itemId
  const occurredAt = ev?.occurredAt ?? ev?.occuredAt ?? null

  if (!topic || !itemId) {
    // 🛑 LOG THE REFUSAL. Returning 400 silently is exactly what hid the bug above for so long: a
    //    rejected webhook left no trace anywhere, so the integration looked healthy while every real
    //    delivery was being dropped.
    await logWebhookEvent(supabase, 'jobber', topic ?? 'unparseable', payload, {
      status: 'failed',
      error_message: `Missing topic or itemId. Payload keys: ${Object.keys(payload ?? {}).join(',') || 'none'}`,
      processing_ms: Date.now() - startMs,
    })
    return badRequest('Missing topic or itemId')
  }

  // Decode GID
  const decoded = decodeGid(itemId)
  if (!decoded) {
    await logWebhookEvent(supabase, 'jobber', topic, payload, {
      status: 'failed',
      error_message: `Failed to decode GID: ${itemId}`,
      processing_ms: Date.now() - startMs,
    })
    return badRequest(`Invalid GID: ${itemId}`)
  }

  const handler = TOPIC_HANDLERS[topic]
  if (!handler) {
    // Log and acknowledge — don't fail for unsupported topics
    await logWebhookEvent(supabase, 'jobber', topic, payload, {
      status: 'skipped',
      processing_ms: Date.now() - startMs,
    })
    return ok({ skipped: true, topic })
  }

  // ---- the work, unchanged. Only WHEN it runs relative to the response has changed. -------------
  const process = async () => {
    try {
      const result = await handler(decoded.numericId, topic)
      const elapsedMs = Date.now() - startMs

      await logWebhookEvent(supabase, 'jobber', topic, payload, {
        event_id: itemId,
        entity_type: decoded.type.toLowerCase(),
        entity_id: result.entity_id,
        status: 'processed',
        processing_ms: elapsedMs,
      })
      return { processed: true, topic, entity_id: result.entity_id, ms: elapsedMs }
    } catch (err) {
      const elapsedMs = Date.now() - startMs
      const message = err instanceof Error ? err.message : String(err)
      console.error(`[webhook-jobber] ${topic} failed:`, message)

      await logWebhookEvent(supabase, 'jobber', topic, payload, {
        event_id: itemId,
        status: 'failed',
        error_message: message.slice(0, 1000),
        processing_ms: elapsedMs,
      })
      return { processed: false, topic, error: message.slice(0, 200) }
    }
  }

  // ---- SYNCHRONOUS ESCAPE HATCH, for tests and manual replays ------------------------------------
  // Same idiom as sync-jobber-poll's x-sync-wait. Callers that need the RESULT (our own synthetic
  // PROPERTY_CREATE replay in create-client / save-client-property reads entity_id back) must send
  // this header, or they get an acknowledgement with no entity_id and will report import_failed.
  if (req.headers.get('x-sync-wait') === '1') {
    const res = await process()
    return res.processed ? ok(res) : serverError(String(res.error))
  }

  // ---- ACKNOWLEDGE FIRST, THEN WORK -------------------------------------------------------------
  // 🛑 JOBBER REQUIRES A RESPONSE WITHIN 1 SECOND: "If response times consistently exceed the
  //    1-second limit ... Jobber may disable the app's webhooks to protect other apps and systems."
  //    Measured 2026-08-20 over 7 days: 696 of 17,984 deliveries (3.9%) breached it, worst cases
  //    33.7s, and PROPERTY_CREATE AVERAGED 1,048ms - already over. The cause was structural: the
  //    Jobber GraphQL round-trip and the DB writes all happened before the response.
  //    Their prescribed fix, verbatim: "acknowledge receipt immediately and handle the event in a
  //    background job or queue."
  //
  // ⚠ WHAT THIS TRADES AWAY, STATED PLAINLY: a handler failure used to return 500, and Jobber
  //    retries on non-2xx. Now we have already answered 200, so THERE IS NO RETRY. The compensating
  //    control is that the catch branch above still writes a `failed` row to webhook_events_log, so
  //    a lost event is VISIBLE and replayable rather than silent. Measured failure rate when this
  //    shipped: 0 failed of 17,989 in 7 days, so this is a theoretical exposure today, not an active
  //    one - but it is a real change in semantics and must not be discovered by surprise later.
  //
  // ⚠ HMAC IS STILL VERIFIED BEFORE THIS POINT, and always must be. Acknowledging an unsigned
  //    request would make us an open endpoint.
  //
  // ⚠ processing_ms NOW MEASURES THE BACKGROUND WORK, NOT WHAT JOBBER WAITED FOR. Do not read this
  //    column as the SLA metric any more; time the endpoint directly to measure the acknowledgement.
  // @ts-ignore — EdgeRuntime is provided by the Supabase Edge runtime.
  EdgeRuntime.waitUntil(process())
  return ok({ accepted: true, topic })
})
