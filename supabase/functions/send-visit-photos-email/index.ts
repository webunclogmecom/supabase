// ============================================================================
// send-visit-photos-email — the Admin Review "Send email to City" button
// ============================================================================
// Fred, 2026-08-15: the gate is classification, "because the model for the email
// it's gonna be a text i give you + the classified photos attached to it."
//
// 🛑 THIS IS NOT send-derm-email. That one mails manifest PDFs to municipal FOG
// inboxes resolved from public.properties.city_emails (per property since 2026-08-21). This one mails a body plus
// the visit's CLASSIFIED PHOTOS. Different payload, different gate, different log
// table (public.visit_photo_email_sends, NOT derm_email_sends).
//
// 🛑 CITY SENDING IS LIVE SINCE 2026-09-15 (Fred: "make it on production now"). From 2026-08-15 to
// 2026-09-15 this function was hard-wired to a test recipient with is_test = true on every row;
// those rows stay in visit_photo_email_sends as history and count for nothing (the automatic city
// email, derm.v_city_email_candidates, only reads is_test = false rows once city_email_live_sends
// is true).
// 🛑 THE RECIPIENT IS NOT READABLE FROM THE REQUEST BODY, DELIBERATELY. The To address is the
// visit's property: public.properties.city_emails of visits.property_id, every element containing
// '@', trimmed and lower-cased, in stored order (the same rule public.v_visit_city_email.city_emails
// shows the operator in the dialog, 2026-09-15_0925). A body `test_recipient` is refused with 400
// test_recipient_retired, so a stale bundle can never send for real while claiming a test. Cc and
// Bcc remain caller-supplied and stay domain-locked to the internal allowlist below.
// A compliance copy of every real send goes to derm@ayache.com, as send-derm-email does for its city sends;
// since D5 (2026-10-20) as a separate archive email, not a Bcc (see _shared/archive-copy.ts).
//
// 🛑 AND UNLIKE send-derm-email, THIS FUNCTION ACTUALLY CHECKS WHO IS CALLING.
// send-derm-email is deployed verify_jwt=true but asserts no role, and the public
// anon key is a valid JWT, so its effective gate is "holds a key that ships in every
// browser bundle". Here the bearer token is validated with auth.getUser() and a
// request with no real user is refused. verify_jwt is half a gate; this is the
// other half.
// ============================================================================

// 🛑 2026-08-15, SECOND PASS: THE ATTACHMENT IS NOW ONE PDF, NOT N LOOSE PHOTOS.
// Fred, after visually checking a real send: "we attached the image on the email ... but
// we can't know which images are for before and after service, so instead of those images,
// I think it's better if we get the report from the FP App, which let's us save it as a
// PDF." He is right, and loose attachments could not be fixed by naming them: Gmail shows
// thumbnails, so Before-1.jpg / After-1.jpg told the recipient nothing.
// The Field Portal already renders a print-ready 2-page Service Report with LABELLED
// "Before Service Pictures" / "After Service Pictures" sections, so that document is the
// answer and it is rendered to PDF by the pdf-service.
// ⇒ The whole ImageScript resize path is GONE, and with it the memory ceiling that capped
// attachments at 10 photos. One PDF carries every photo.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { checkAppAction } from '../_shared/access-check.ts'
import { hiddenCopies, sendArchiveCopy } from '../_shared/archive-copy.ts'
import { recentSends, repeatAnswer, type Employee } from '../_shared/repeat-send.ts'   // Q4, 2026-12-13

// 🛑 DO NOT PUT `encodeBase64` FROM std/encoding/base64.ts BACK HERE. It is what killed
// this function on every report over roughly 5MB, and it failed INVISIBLY (2026-08-25).
// ⚠ "5MB" is not a rounding of the 15.6MB below: the largest attachment that EVER sent
// successfully was 5,185,461 B and the median was 2,711,018 B, so the cliff sat just above
// the median. This was never an exotic edge case, it was the next slightly bigger report.
//
// Measured on visit 6188 (076-TCE), reproduced 3 times, read from the edge log:
//     Shutdown  reason=Memory  cpu=877  total=277.7MB  heap=262.1MB  external=15.6MB
// The 15.6MB is the PDF itself, sitting off-heap in its ArrayBuffer. The 262MB is this
// one encoding step. std@0.224.0 builds its output with `result += ...` FOUR TIMES PER
// THREE INPUT BYTES, so a 15.6MB PDF performs ~20.8 MILLION single-character string
// concatenations and leaves V8 holding a cons-string tree an order of magnitude larger
// than the 20.8MB of base64 it is actually producing.
//
// ⚠ THE FAILURE MODE IS WHY THIS COMMENT IS LONG. An OOM is a PLATFORM kill, not an
// exception: no catch runs, `finally` never runs, logSend never fires, so NOTHING reaches
// visit_photo_email_sends and the whole event is absent from the database. The caller gets
// HTTP 546 {"code":"WORKER_RESOURCE_LIMIT"} — note the key is `code`, not `error`, so
// Admin Review's error map misses it and the dialog sits on "Sending..." for ever.
// A silent failure on a compliance send is the worst outcome this function has.
//
// ✅ `send-derm-email` carries an IDENTICAL COPY of the encoder below (ported 2026-08-25,
// v26). The two copies MUST stay byte-identical; scripts/probes/b64_chunked_test.js reads
// both files and fails on drift. Do not edit one without the other.
const B64_CHUNK = 3 * 16384 // 49152 bytes. MUST stay a multiple of 3 — see below.
const FROM_CHARCODE_MAX = 8192 // spread arg count; ~65536+ throws RangeError.

/**
 * Base64 without the cons-string explosion: encode in blocks, join once.
 *
 * 🛑 B64_CHUNK MUST BE A MULTIPLE OF 3. Base64 encodes 3 input bytes to 4 output chars,
 * so slicing on a multiple of 3 lets each block encode independently and the pieces
 * concatenate exactly. A chunk size that is NOT a multiple of 3 makes btoa emit '='
 * padding in the MIDDLE of the stream, which produces a corrupt attachment that still
 * looks like valid base64 and still sends — i.e. a broken PDF in a regulator's inbox with
 * no error anywhere. The round-trip assertion at the call site is what guards this.
 */
function encodeBase64Chunked(bytes: Uint8Array): string {
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += B64_CHUNK) {
    const chunk = bytes.subarray(i, Math.min(i + B64_CHUNK, bytes.length))
    let bin = ''
    for (let j = 0; j < chunk.length; j += FROM_CHARCODE_MAX) {
      bin += String.fromCharCode(...chunk.subarray(j, j + FROM_CHARCODE_MAX))
    }
    parts.push(btoa(bin))
  }
  return parts.join('')
}

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')
const RESEND_FROM = Deno.env.get('RESEND_FROM') ?? 'Unclogme <onboarding@resend.dev>'
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? ''

// 🛑 The compliance archive copy on every real send goes to derm@ayache.com (ARCHIVE_INBOX in
// _shared/archive-copy.ts). Since D5 (2026-10-20) it is its OWN email, sent right after the city email
// together with any caller Bcc, so the city email carries only its To and Cc and an open on it is the
// city's (migration 2026-10-20_1900). Never shown to the recipient.

// 🛑 THE 48 HOURS IS THE CREW'S POSTING DEADLINE, NOT A SEND DELAY (Fred, 2026-08-18).
// This constant used to drive a hard time gate: no send until completed_at + 48h, always.
// Fred overruled it the day after choosing it, with the business rule the number actually
// comes from: *"if it already had the images uploaded once, then it's okay, because when
// they upload the pictures they post all of them ... the 48 hours is: after the visit is
// done, they put at the latest 48 hours on the notes."* So:
//
//   photos present + all classified  =>  sendable NOW, no waiting
//   zero photos                      =>  blocked by the no_photos gate below, and THIS
//                                        constant only feeds that message ("the crew has
//                                        up to 48h to post")
//
// ⚠ THE RESIDUAL RISK IS REAL AND MEASURED, AND FRED IS TAKING IT KNOWINGLY. 17% of
// photo-bearing visits (69 of 407, last 90d) received images in more than one IMPORT
// batch (>2h apart); 16 had gaps over 24h. Import times conflate driver behaviour with
// our 6h sync cadence, so the true multi-post rate is lower, but it is not zero — the
// prior measurement saw a 35.68h gap between consecutive photos on one visit. What holds
// the line instead of the clock:
//   * the classification gate below: a photo arriving AFTER classification makes the
//     visit unclassified again (is_reopened), and an unclassified visit cannot send;
//   * the Reopened chip in the Admin Review queue, so a person sees it;
//   * confirm_resend, for a straggler that arrives after a send.
// 🛑 Do NOT reintroduce a time gate here without Fred reversing the 2026-08-18 ruling.
const CREW_POSTING_DEADLINE_HOURS = 48

// 🛑 THE TEST RECIPIENT IS CALLER-SUPPLIED BUT DOMAIN-LOCKED, AND THE LOCK LIVES HERE.
// Fred, 2026-08-16, asked for a modal to choose which address the test goes to. That
// reintroduces a caller-supplied recipient, which is exactly the shape of the
// send-derm-email defect: it accepts `test_recipient` as ANY string containing '@' with
// no allowlist, so whoever can reach the function decides who receives a client's
// compliance documents. The difference that makes this acceptable is the allowlist below:
// the worst a caller can do is reach an internal inbox.
// ⚠ THE UI ALSO VALIDATES. THAT IS CONVENIENCE, NOT A CONTROL. A UI check is bypassed by
// anyone posting directly, so this regex is the only thing actually holding the line.
const ALLOWED_RECIPIENT_DOMAINS = ['ayache.com', 'unclogme.com']

// 🛑 A REGEX LITERAL, NOT A STRING PASSED TO new RegExp(). This was written the other way
// first and it was silently WRONG: inside a JS string literal '\s' is not a recognised
// escape and collapses to a bare 's', and '\.' collapses to '.', so
//     new RegExp('^[^@\s]+@(' + ... + ')$')
// compiled to ^[^@s]+@(ayache.com|unclogme.com)$ — MEASURED, that is the literal .source
// of the broken version. Two independent defects, in opposite directions:
//   accepts  fred@ayacheXcom, fred@ayache-com, fred@unclogmeQcom   (unescaped dots match
//            ANY character, so a lookalike domain passes the allowlist)
//   rejects  swanson@ayache.com                                    ([^@s] excludes the
//            letter "s", not whitespace, so valid addresses are refused)
// The false-ACCEPT is the one that matters: a domain allowlist that admits arbitrary
// lookalike domains is not an allowlist. Same class of bug as the SQL regex-transport
// trap in the root CLAUDE.md: the escape never survived the layer it was written in.
// A literal has no such layer.
const RECIPIENT_RE = /^[^@\s]+@(ayache\.com|unclogme\.com)$/i

// Cc / Bcc are CALLER-SUPPLIED RECIPIENTS on a compliance email, so they are held to exactly the
// same allowlist as the To address. Nothing about a copy makes it safer than the original.
const MAX_COPY_RECIPIENTS = 10
/**
 * 🛑 REFUSES, NEVER SILENTLY DROPS. Dropping a bad address would send the mail while the sender
 * believes someone was copied, which is worse than not sending: they would never find out. The
 * offending address is named back so the UI can point at the right chip.
 */
function parseCopyList(raw: unknown, field: string, exclude: string[]): { list: string[] } | { error: string } {
  if (raw == null) return { list: [] }
  const arr = Array.isArray(raw) ? raw : [raw]
  const seen = new Set(exclude.map((e) => e.toLowerCase()))
  const out: string[] = []
  for (const v of arr) {
    const a = String(v ?? '').trim()
    if (!a) continue
    if (!RECIPIENT_RE.test(a)) return { error: `${field} address not allowed: ${a}` }
    const k = a.toLowerCase()
    if (seen.has(k)) continue // already the To address, or a duplicate within the list
    seen.add(k)
    out.push(a)
  }
  if (out.length > MAX_COPY_RECIPIENTS) return { error: `${field} accepts at most ${MAX_COPY_RECIPIENTS} addresses` }
  return { list: out }
}

// The literal above and the list are two statements of one rule, so assert they agree at
// module load rather than discovering a drift when a send is refused.
for (const d of ALLOWED_RECIPIENT_DOMAINS) {
  if (!RECIPIENT_RE.test(`probe@${d}`)) {
    throw new Error(`recipient allowlist drift: ${d} is listed but rejected by RECIPIENT_RE`)
  }
}
if (RECIPIENT_RE.test('probe@evil.com') || RECIPIENT_RE.test('probeXayache!com')) {
  throw new Error('recipient allowlist is too permissive; check the escaping in RECIPIENT_RE')
}

// 2026-09-15: the caller-supplied test recipient and its resolver were deleted at go-live (Fred,
// 2026-08-16: "when changed to prod we need to remove that modal. On prod it needs to send directly
// to the correct email set for it"). The recipient is resolved from the visit's property below.

// The Field Portal report, rendered to PDF by the pdf-service on Railway. Both secrets
// already exist for generate-fog-manifest / generate-derm-address-pdf; reused, not new.
const PDF_SERVICE_URL = Deno.env.get('PDF_SERVICE_URL')
const PDF_SERVICE_API_KEY = Deno.env.get('PDF_SERVICE_API_KEY')
// ⚠ MUST EXCEED THE RENDERER'S OWN WORST CASE, OR WE GIVE UP FIRST AND LOG A TIMEOUT
// FOR A RENDER THAT WAS ABOUT TO SUCCEED. Measured on the pdf-service: 30s render wall
// + up to 10s context close + up to 10s browser close = ~50s worst case. 45s was under
// that and would have produced misleading "pdf_service_unreachable" rows.
const PDF_TIMEOUT_MS = 65_000

// The largest raw PDF we will attempt to attach.
//
// 🛑 DO THE ARITHMETIC BEFORE CHANGING THIS, AND DO NOT SET IT TO "30MB".
// Resend's cap is 40MB per email AFTER base64, and base64 is 4*ceil(n/3), so:
//     30 MiB of PDF -> 41,943,040 base64 bytes = 40.0 MiB = 41.9 MB decimal
// which is AT or OVER the cap before the HTML body, the text part, the headers, the JSON
// and the MIME overhead are counted at all. The first version of this constant was 30 MiB
// and was therefore a guard that permitted precisely what it existed to refuse. Corrected
// the same day it shipped.
//     25 MiB of PDF -> 34,952,536 base64 bytes = 35.0 MB decimal, ~5MB of headroom.
// It is also still about 2x the largest report ever produced (12.97MB, visit 6568), so it
// refuses nothing real.
//
// ⚠ This is a DELIVERABILITY limit, not the memory limit. The memory limit is what the
// chunked encoder at the top of this file exists to respect, and the two are independent:
// raising this without re-measuring heap is how the 2026-08-25 outage comes back.
// ⚠ And it is not the same as what a MUNICIPALITY will accept: plenty of mail servers
// reject at 10-25MB, so a send that passes this guard can still bounce at the far end.
const MAX_PDF_BYTES = 25 * 1024 * 1024

// 🛑 THE OLD 10-PHOTO CAP IS GONE, AND SO IS THE REASON FOR IT.
// The first version attached N re-encoded JPEGs and hit the worker's MEMORY ceiling
// (measured: 10 photos worked at 1.6MB/6.6s; 17 returned WORKER_RESOURCE_LIMIT, and 17
// with every decode REMOVED failed FASTER, at 3.0s, which is what ruled out CPU).
// Attaching a single server-rendered PDF removes that whole class of problem: nothing is
// decoded here, one document carries every photo, and the FP report labels which are
// before and which are after. The Resend ceiling is 40MB and a rendered report is a
// couple of MB, so the only guard still needed is the sanity check on the returned bytes.
const ALLOWED_ORIGINS = new Set([
  'https://admin.unclogme.app',
  'https://audit.unclogme.app',
  'https://ops.unclogme.app',   // the Ops Portal's Admin Review (2026-11-09)
])

function corsHeadersFor(origin: string | null): Record<string, string> {
  const allowed = origin && ALLOWED_ORIGINS.has(origin) ? origin : 'https://admin.unclogme.app'
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, content-type, x-client-info, apikey, x-app-source',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  }
}

function json(body: Record<string, unknown>, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
}

const PHASE_LABEL: Record<string, string> = {
  before: 'Before', after: 'After', internal: 'Internal', extra: 'Extra',
}

// ---------------------------------------------------------------------------
// COPY. Fred's template, supplied verbatim 2026-08-15 ("email #1 for the city as
// soon as the job is completed"). Styling matches the DERM app on his instruction
// "remember to add the Style for it, like the DERM App does", so the brand tokens
// below are the SAME constants send-derm-email uses: same logo object, same font
// stack, same 600px card on #f4f5f7 with the #f14714 top rule and the grey footer.
//
// 🛑 THE BODY IS NOT A REQUEST PARAMETER, ON PURPOSE. To change the wording you edit
// this file and redeploy. If the caller could pass body text, the caller would choose
// what a regulator reads.
//
// ⚠ "Service Type: Grease Trap Cleaning" is FIXED TEXT because Fred's template
// hard-codes it, while [Client Name] / [Address] / [Date] are placeholders. It is
// deliberately not derived from visits.service_type. Flagged to Fred: a lift-station
// or grey-water visit would still say "Grease Trap Cleaning". Do not silently change
// it, that is his copy to a regulator.
// ---------------------------------------------------------------------------
const LOGO_URL = 'https://wbasvhvvismukaqdnouk.supabase.co/storage/v1/object/public/manifests/_brand/unclogme-logo.jpg'
const FONT_STACK = "'Manrope', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
const SERVICE_TYPE_LABEL = 'Grease Trap Cleaning'
const CONTACT_EMAIL = 'contact@unclogme.com'
const CONTACT_PHONE = '(305) 339-5638'
const CONTACT_TEL = '+13053395638'
// Fred, 2026-08-27: footer is exactly two lines - "Licensed Grease Trap Hauler" then this.
// 🛑 It renders TWICE, once in the HTML footer and once in the plain-text alternative. Change both
// or the text part of the email silently keeps the old wording.
//
// 🛑 CORRECTED 2026-09-04. This block used to say these were company DECAL numbers and
// explicitly "NOT the hauler licence number". That was WRONG, and it is worth knowing why the wrong
// version was believable: the label was written in one editing pass on 2026-08-27 and then copied,
// so it read as an established fact while resting on nothing upstream.
//
// Fred, 2026-09-04, giving the canonical table for the first time:
//     Dade    - Hauler license LW-1133     · Decals: Moises C1184, David C0976
//     Broward - Hauler license WT-26-0104  · Decals: Moises 07675, David 07058
//
// ⇒ These two ARE the company HAULER LICENSES, one per county, which is exactly what the
//   "Licensed Grease Trap Hauler" heading above them claims. The DECALS are the per-truck numbers,
//   they live in public.vehicle_decals, and they are NOT printed here.
//
// ⚠ The canonical copy is now public.company_hauler_licenses (migration 2026-09-04_1738). These
// stay hard-coded because an edge function rendering a footer should not take a DB dependency on a
// value that only changes on a legal filing. If they ever diverge, the table wins.
// Reference: docs/reference/company-credentials.md
//
// 🛑 Do NOT put `LC-0607` here or anywhere else. Fred, 2026-08-27: *"that number LC-0607 is not
//    really from us"*. It was printed on customer-facing surfaces for months and is being purged.
// 🛑 The Dade number carries a HYPHEN. Fred, 2026-09-04: *"Keep the Hyphen over a white-space."*
//    It shipped with a space until then. Do not "normalise" it back.
const HAULER_LICENSES = 'Miami-DADE: LW-1133 &middot; Broward: WT-26-0104'
const HAULER_LICENSES_TEXT = 'Miami-DADE: LW-1133 - Broward: WT-26-0104'

function escapeHtml(s: string | null): string {
  return (s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c))
}

// 'YYYY-MM-DD' -> 'Month D, YYYY'. Same tz-safe helper as send-derm-email.
function fmtDate(d: string | null): string {
  if (!d) return ''
  try {
    return new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
  } catch { return d }
}

// 🛑 `properties.address` is INCONSISTENT and a blanket join duplicates the tail.
// Measured over the 894 properties that have one: 56 already contain the city inline
// and 9 contain the zip, while the other 838 are street-only. Naively joining all four
// parts produced this real subject line on the first live test:
//     "... 9509 Harding Ave, Surfside, FL 33154, Surfside, FL, 33154 ..."
// So append a part only when it is not already in the string. Note `state` is stored
// as "Florida" on some rows and "FL" on others, hence the abbreviation check too.
function composeAddress(address: string | null, city: string | null, state: string | null, zip: string | null): string {
  const base = (address ?? '').trim()
  const has = (needle: string | null) => {
    const n = (needle ?? '').trim()
    if (!n) return true   // nothing to add
    return base.toLowerCase().includes(n.toLowerCase())
  }
  const ST: Record<string, string> = { florida: 'FL' }
  const stateTxt = (state ?? '').trim()
  const stateAbbr = ST[stateTxt.toLowerCase()] ?? stateTxt
  const parts = [base]
  if (!has(city)) parts.push((city ?? '').trim())
  // US convention is "Surfside, FL 33154": state and zip are one field separated by a
  // space, not two comma-separated ones. Build that tail before joining.
  const tail = [
    (stateAbbr && !has(stateTxt) && !has(stateAbbr)) ? stateAbbr : '',
    !has(zip) ? (zip ?? '').trim() : '',
  ].filter(Boolean).join(' ')
  if (tail) parts.push(tail)
  const out = parts.filter(Boolean).join(', ').replace(/\s*,\s*,+/g, ',').trim()
  return out || 'Address not on file'
}

function buildSubject(v: VisitRow): string {
  return `Grease Trap Service Completed — ${v.client_name}, ${v.address} (${fmtDate(v.visit_date)})`
}

function detailRow(label: string, value: string): string {
  return `<tr>
<td valign="top" style="padding:4px 14px 4px 0;font-family:${FONT_STACK};font-size:14px;line-height:1.6;color:#6b7280;white-space:nowrap;">${label}</td>
<td valign="top" style="padding:4px 0;font-family:${FONT_STACK};font-size:14px;line-height:1.6;color:#111827;font-weight:600;">${value}</td>
</tr>`
}

// `counts` is the CLASSIFICATION tally for the visit, not a count of attachments: there
// is exactly one attachment now (the report), and it contains all of the photos.
// 🛑 THE PHASES THE ATTACHMENT ACTUALLY CONTAINS. `internal` is deliberately absent.
// ONE definition, used by BOTH builders. There were two independent `Object.values(counts)` sums
// here (HTML and plain text) and fixing only the first left the plain-text body still saying
// "(17 photos)" — which is the exact line the regulator reads. Keeping two copies in step by
// hand is what produced this defect; do not re-inline it.
const CUSTOMER_PHASES = ['before', 'after', 'extra'] as const
const customerPhotoCount = (counts: Record<string, number>): number =>
  CUSTOMER_PHASES.reduce((a, p) => a + (counts[p] ?? 0), 0)

// 🛑 `hasDermDocs` MEANS "THE ATTACHED REPORT ALREADY CARRIES THE MANIFESTS", NOT "A MANIFEST
// EXISTS". Fred, 2026-08-25: if the email already has the DERM Manifests on it, the "will be
// sent in a separate email" note has to go, "because it would make no sense otherwise."
//
// ⚠ THE TWO CONDITIONS ARE NOT THE SAME AND THE DIFFERENCE IS 53 VISITS. Measured: 700
// completed visits carry a `manifest_visits` link, but 53 of those have a NULL
// `customer.work_orders.derm_manifest_url` because the FP blackout pipeline has not published
// a redacted document for them yet (see the blackout section in CLAUDE.md). Keying this flag on
// the LINK would drop the note from those 53 while the report still shows no manifest, leaving
// the client with neither the documents nor the promise of them. So it is keyed on
// `customer.work_orders`, which is the exact source the Field Portal report renders from.
function buildHtml(v: VisitRow, counts: Record<string, number>, includePhotos = true, hasDermDocs = false): string {
  const name = escapeHtml(v.client_name)
  const addr = escapeHtml(v.address)
  const vdate = escapeHtml(fmtDate(v.visit_date))
  const beforeN = counts.before ?? 0
  const afterN = counts.after ?? 0
  // 🛑 THE COUNT MUST MATCH THE ATTACHMENT, AND `internal` IS NOT IN THE ATTACHMENT (2026-08-16).
  // This summed EVERY classification, internal included, so the covering email told a municipal
  // regulator "(17 photos)" while the PDF carried 14. Measured on visit 7751: before 5 + after 5 +
  // extra 4 = 14 in the report, internal 3, total 17 in the email. A regulator who counts the
  // photos finds three fewer than promised, which on a compliance document reads as withheld
  // evidence — the exact impression the internal filter exists to prevent.
  // ⚠ `internal` is ALSO struck from the breakdown below: naming it would announce to the city that
  // photos exist which they are not being shown. Worse than the wrong total.
  // ⇒ Anything added to PHASE_LABEL that the customer payload does not serve must be excluded here
  // too. The rule is "count what is in the attachment", not "count what we hold".
  const totalN = customerPhotoCount(counts)
  const breakdown = CUSTOMER_PHASES
    .map((p) => [PHASE_LABEL[p], counts[p] ?? 0] as const)
    .filter(([, n]) => n > 0)
    .map(([l, n]) => `${l} ${n}`)
    .join(' &middot; ')

  // 2026-09-15: the amber test strip that sat above the card during the testing era is gone;
  // every send is real and the card is what the municipality receives.

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta http-equiv="X-UA-Compatible" content="IE=edge"><title>Grease Trap Service Completed</title></head>
<body style="margin:0;padding:0;background-color:#f4f5f7;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:#f4f5f7;">Grease trap service completed for ${name} at ${addr} on ${vdate}. Job Completion Report attached.</div>
<!-- ⚠ The photo-state clause was removed here on 2026-08-24 TOO, and not because Fred asked about
     the preheader -- he asked about the card. This is the hidden inbox-PREVIEW line, and leaving it
     conditional would have made the same email say "with before &amp; after photos" in the inbox
     and "Service details only" on the card. That contradiction would have been introduced BY the
     card change, so removing it is part of that change, not scope added to it. -->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f5f7;"><tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;background-color:#ffffff;border-radius:12px;border:1px solid #e6e8eb;">
<tr><td style="padding:26px 36px 18px 36px;border-bottom:2px solid #f14714;"><img src="${LOGO_URL}" alt="UnclogMe" width="144" height="48" style="display:block;border:0;outline:none;text-decoration:none;height:48px;width:144px;"></td></tr>

<tr><td style="padding:30px 36px 0 36px;font-family:${FONT_STACK};">
<p style="margin:0 0 16px 0;font-size:16px;line-height:1.5;font-weight:700;color:#111827;">Dear Environmental Compliance Team,</p>
<p style="margin:0 0 20px 0;font-size:15px;line-height:1.65;color:#374151;">We are writing to confirm that the scheduled grease trap service for the location below has been successfully completed.</p>
</td></tr>

${hasDermDocs ? '' : `
<tr><td style="padding:0 36px 20px 36px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#eff5ff;border:1px solid #bfdbfe;border-radius:10px;"><tr>
<td width="52" valign="top" style="width:52px;padding:16px 0 16px 16px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" valign="middle" width="26" height="26" style="width:26px;height:26px;line-height:26px;background-color:#2563eb;border-radius:13px;font-family:${FONT_STACK};font-size:15px;font-weight:700;color:#ffffff;">i</td></tr></table></td>
<td valign="top" style="padding:16px 18px 16px 4px;font-family:${FONT_STACK};font-size:14px;line-height:1.6;color:#1e3a8a;"><strong style="font-weight:700;">Please note:</strong> The DERM Manifest and Transporter Manifest will be sent in a separate email once the collected material has been delivered to the approved disposal facility. You will receive that confirmation shortly.</td>
</tr></table>
</td></tr>
`}

<tr><td style="padding:0 36px 24px 36px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#fff7f4;border:1px solid #ffd9c9;border-radius:10px;"><tr><td style="padding:16px 18px;">
<p style="margin:0 0 10px 0;font-family:${FONT_STACK};font-size:12px;font-weight:700;letter-spacing:0.6px;text-transform:uppercase;color:#d63d12;">Service Details</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0">
${detailRow('Client', name)}
${detailRow('Location', addr)}
${detailRow('Service Date', vdate)}
${detailRow('Service Type', SERVICE_TYPE_LABEL)}
</table>
</td></tr></table>
</td></tr>

<tr><td style="padding:0 36px 24px 36px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f8fafc;border:1px solid #e6e8eb;border-radius:10px;"><tr><td style="padding:16px 18px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle" width="40" style="width:40px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" valign="middle" height="40" style="width:40px;height:40px;background-color:#f14714;border-radius:8px;font-family:Arial,Helvetica,sans-serif;font-size:11px;font-weight:bold;color:#ffffff;letter-spacing:0.5px;">PDF</td></tr></table></td>
<td valign="middle" style="padding-left:14px;font-family:${FONT_STACK};">
<!-- 🛑 2026-08-24, Fred: this card is FIXED COPY. It used to describe the photo state -- the
     title gained "(with before &amp; after photos)" / "(service photos)" and the subtitle read
     either "Service details only &middot; photos not included" or a live count and phase
     breakdown. He asked for plain "Job Completion Report" / "Service details only" in BOTH
     branches, chosen explicitly over changing the no-photos branch alone: "that's it, even if it
     have pictures or it doesn't."
     WARNING: do NOT re-derive this from includePhotos/beforeN/afterN/totalN/breakdown. Those
     consts are now UNUSED BY THIS CARD and are deliberately left in place rather than swept up in
     a copy change to a compliance email: each carries a lesson that would be lost with it --
     breakdown the note that "internal" must never be named to a city, and totalN that
     customerPhotoCount() exists because Object.values(counts) once leaked the internal tally into
     a municipal email. Removing them is a separate, safe follow-up.
     WARNING 2: this comment sits INSIDE a JS template literal. A backtick here terminates the
     string and the deploy fails to parse -- which is exactly how the first attempt at this change
     died. Never use backticks in an HTML comment inside these builders.
     ⚠ Behaviour is UNCHANGED: includePhotos still gates the send (refuses when photos were asked
     for but none exist, or any are unclassified) and is still written to
     public.visit_photo_email_sends.include_photos. Only the words moved. -->
<div style="font-size:14px;font-weight:600;color:#111827;line-height:1.3;">Job Completion Report</div>
<div style="font-size:13px;color:#6b7280;line-height:1.3;padding-top:2px;">Service details only</div>
</td></tr></table>
</td></tr></table>
</td></tr>

<tr><td style="padding:0 36px 8px 36px;font-family:${FONT_STACK};">
<p style="margin:0 0 16px 0;font-size:15px;line-height:1.65;color:#374151;">If you have any questions or need additional information regarding this service, please don't hesitate to reach out to us at <a href="mailto:${CONTACT_EMAIL}" style="color:#d63d12;text-decoration:underline;font-weight:600;">${CONTACT_EMAIL}</a> or call us directly at <a href="tel:${CONTACT_TEL}" style="color:#d63d12;text-decoration:underline;font-weight:600;">${CONTACT_PHONE}</a>.</p>
<p style="margin:0 0 22px 0;font-size:15px;line-height:1.65;color:#374151;">Thank you for your continued partnership in keeping our community compliant and clean.</p>
<p style="margin:0 0 4px 0;font-size:15px;line-height:1.65;font-weight:700;color:#111827;">The UnclogMe Team</p>
</td></tr>

<tr><td style="padding:18px 36px 26px 36px;background-color:#fafbfc;border-top:1px solid #eef0f2;font-family:${FONT_STACK};">
<p style="margin:0 0 4px 0;font-size:13px;font-weight:700;color:#374151;">Licensed Grease Trap Hauler</p>
<p style="margin:0 0 6px 0;font-size:12px;line-height:1.5;color:#6b7280;">${HAULER_LICENSES}</p>
<p style="margin:0;font-size:12px;line-height:1.5;color:#9ca3af;"><a href="mailto:${CONTACT_EMAIL}" style="color:#9ca3af;text-decoration:underline;">${CONTACT_EMAIL}</a> &middot; ${CONTACT_PHONE} &middot; <a href="https://unclogme.com" style="color:#9ca3af;text-decoration:underline;">unclogme.com</a></p>
</td></tr>
</table>
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;"><tr><td style="padding:16px 36px;text-align:center;font-family:${FONT_STACK};font-size:11px;color:#b6bcc4;line-height:1.5;">Sent by Unclogme LLC for FOG / grease-trap compliance notification.</td></tr></table>
</td></tr></table>
</body></html>`
}

// Plain-text alternative. Resend sends both; a text part measurably helps deliverability
// to municipal gateways, which is the whole audience for this message.
function buildText(v: VisitRow, counts: Record<string, number>, includePhotos = true, hasDermDocs = false): string {
  const totalN = customerPhotoCount(counts)   // NOT Object.values(counts) — that included internal
  return [
    'Dear Environmental Compliance Team,', '',
    'We are writing to confirm that the scheduled grease trap service for the location below has been successfully completed.', '',
    'Service Details:',
    `  - Client: ${v.client_name}.`,
    `  - Location: ${v.address}.`,
    `  - Service Date: ${fmtDate(v.visit_date)}.`,
    `  - Service Type: ${SERVICE_TYPE_LABEL}.`, '',
    // Mirrors the HTML card above, which is fixed copy as of 2026-08-24 (see the comment there).
    // The text/plain part must not describe the photo state either, or a plain-text client sees
    // wording the HTML one does not.
    'Attached: Job Completion Report (service details only)', '',
    // Must drop out in lockstep with the HTML block above, or a plain-text reader is promised a
    // second email that a HTML reader is not. See the comment on buildHtml for why this is keyed
    // on the report's own source rather than on whether a manifest link exists.
    ...(hasDermDocs ? [] : ['Please note: The DERM Manifest and Transporter Manifest will be sent in a separate email once the collected material has been delivered to the approved disposal facility. You will receive that confirmation shortly.', '']),
    `If you have any questions or need additional information regarding this service, please don't hesitate to reach out to us at ${CONTACT_EMAIL} or call us directly at ${CONTACT_PHONE}.`, '',
    'Thank you for your continued partnership in keeping our community compliant and clean.', '',
    'The UnclogMe Team',
    'Licensed Grease Trap Hauler',
    HAULER_LICENSES_TEXT,
    `${CONTACT_EMAIL} - ${CONTACT_PHONE} - unclogme.com`,
  ].join('\n')
}

interface VisitRow {
  visit_id: number; client_name: string; client_code: string | null
  address: string; visit_date: string; public_id: string | null
}
interface Prepared {
  filename: string; content: string; content_type: string; phase: string; bytes: number
}

Deno.serve(async (req: Request) => {
  const cors = corsHeadersFor(req.headers.get('origin'))
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors)
  if (!RESEND_API_KEY) return json({ error: 'email_not_configured', detail: 'RESEND_API_KEY not set' }, 503, cors)

  // -- AUTH. A real signed-in user, not merely a valid-looking JWT. -----------
  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!bearer) return json({ error: 'unauthorized', detail: 'no bearer token' }, 401, cors)
  const authClient = createClient(SUPABASE_URL, ANON_KEY || SERVICE_KEY)
  const { data: userData, error: userErr } = await authClient.auth.getUser(bearer)
  const user = userData?.user
  if (userErr || !user?.id) {
    // This is the branch the anon key lands in: it is a valid JWT with no user.
    return json({ error: 'unauthorized', detail: 'a signed-in staff user is required' }, 401, cors)
  }
  const actorEmail = user.email ?? null
  const actorUserId = user.id
  // Access phase 2 (2026-10-20_1430): Edit in Admin Review (watch: logged, on: refused)
  const denied = await checkAppAction(bearer, 'send_visit_photos_email')
  if (denied) return json({ error: 'no_access', detail: denied.message }, denied.status, cors)

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return json({ error: 'bad_json' }, 400, cors) }
  const visitId = Number(body?.visit_id)
  if (!Number.isFinite(visitId) || visitId <= 0) return json({ error: 'visit_id_required' }, 400, cors)
  // Q4: "Send again" on the 10-minute question (confirm_repeat) is a confirmed re-send too, so one flag is enough.
  const confirmRepeat = body?.confirm_repeat === true
  const confirmResend = body?.confirm_resend === true || confirmRepeat
  // 🛑 DEFAULT IS PHOTOS-IN, AND THE TEST IS `!== false`, NOT `=== true`.
  // Admin Review's checkbox is "Send email with photos", checked by default. Every
  // caller that predates it sends no such key, and must keep sending photos. Reading
  // `=== true` would silently strip the photos from every existing integration.
  const includePhotos = (body as Record<string, unknown>)?.include_photos !== false

  // 🛑 Refused BEFORE any render or send, and deliberately not logged: a caller that still ships a
  // test recipient is a stale bundle from the testing era, and nothing was attempted.
  const staleTest = (body as Record<string, unknown>)?.test_recipient
  if (staleTest !== undefined && staleTest !== null && String(staleTest).trim() !== '') {
    return json({
      error: 'test_recipient_retired',
      detail: 'The city recipient is the property\'s City Email and cannot be chosen per send. Reload the app.',
    }, 400, cors)
  }

  // Resolved from the visit's property below; declared here because logSend closes over them and
  // runs on skip paths that fire before the resolution (same temporal-dead-zone rule as hasDermDocs).
  let recipientEmail: string | null = null
  let ccList: string[] = []
  let bccList: string[] = []

  const sb = createClient(SUPABASE_URL, SERVICE_KEY, {
    global: { headers: { 'x-app-source': 'send-visit-photos-email' } },
  })

  // 🛑 DECLARED HERE, NOT AT ITS ASSIGNMENT, AND THAT IS LOAD-BEARING. `logSend` closes over
  // this and runs on skip paths (visit_not_found, not_derm_required, no_photos ...) that fire
  // hundreds of lines before the work_orders lookup below. A `let` read from its temporal dead
  // zone throws ReferenceError, and logSend swallows exceptions - so every early skip would
  // silently stop being logged. false is also the correct value on every one of those paths:
  // nothing was attached, so nothing may suppress the automatic city email.
  // 2026-09-12: boolean | null. NULL = the work_orders lookup did not answer (error, throw, or a
  // skip path before the lookup). Since 2026-09-11 a logged FALSE on a status='sent' row UNLOCKS
  // the automatic city email, so "unknown" must never be written as false: a lookup error on a
  // report that did carry the manifest would otherwise send the city the sheet twice.
  // derm.v_city_email_candidates reads NULL from timing (before blacked_at = without, after = with).
  // The letter note below treats NULL like false (keep the "will be sent separately" note).
  let hasDermDocs: boolean | null = null

  // Returns the new row's id (null when the insert failed), so the D5 archive result can be written on
  // the SAME row. `extra` overrides columns on the one call that needs it (the sent row).
  const logSend = async (
    status: string, reason: string | null, photoCount: number, bytes: number,
    resendId: string | null, subject: string | null, extra: Record<string, unknown> = {},
  ): Promise<number | null> => {
    try {
      const { data, error } = await sb.from('visit_photo_email_sends').insert({
        // recipient_email is NOT NULL: skip paths that fire before the property is resolved log an
        // empty string, never a placeholder address (the testing era logged the test inbox here).
        visit_id: visitId, recipient_email: recipientEmail ?? '', status, reason,
        is_test: false, photo_count: photoCount, bytes_sent: bytes,
        resend_email_id: resendId, subject, include_photos: includePhotos,
        // 🛑 THE INTERLOCK, BOTH WAYS SINCE 2026-09-11. TRUE cancels the automatic city email for
        // every manifest on this visit (derm.v_city_email_candidates -> 'suppressed_manual').
        // FALSE on a status='sent' row is what UNLOCKS it ('awaiting_manual_send' -> waiting /
        // ready), and include_photos on that same row is the photo choice the automatic email
        // copies. No manual send, no automatic email (Fred, 2026-09-11). It is
        // deliberately `hasDermDocs`, i.e. "the attached report ALREADY CARRIES the manifests",
        // never "a manifest_visits link exists": 53 completed visits have the link while the
        // blackout pipeline has not published a document, so keying on the link would suppress
        // an email the city never received. Fails toward FALSE, which duplicates at worst and
        // matches the "a separate email will follow" note the same flag drives.
        include_manifest: hasDermDocs,
        // 🛑 The ONLY record a Bcc ever leaves. Nobody on the thread can see it.
        cc_emails: ccList, bcc_emails: bccList,
        sent_by_email: actorEmail, sent_by_user_id: actorUserId,
        ...extra,
      }).select('id').maybeSingle()
      if (error) console.error(`[send-visit-photos-email] log insert failed: ${error.message}`)
      return (data as { id?: number } | null)?.id ?? null
    } catch (e) {
      console.error(`[send-visit-photos-email] log insert threw: ${String((e as Error)?.message ?? e)}`)
      return null
    }
  }

  try {
    // -- visit + client + address -------------------------------------------
    const { data: v, error: vErr } = await sb
      .from('visits')
      // ⚠ properties columns are address / city / state / zip. NOT address_line1 or
      // postal_code: those were a guess, and PostgREST reported them only at runtime
      // (the deploy succeeded regardless, so nothing caught it until the first call).
      .select('id, visit_date, completed_at, deleted_at, client_id, property_id, public_id, derm_required, clients(name, client_code), properties(address, city, state, zip, city_emails)')
      .eq('id', visitId)
      .maybeSingle()
    if (vErr) throw new Error(`visit lookup failed: ${vErr.message}`)
    if (!v) { await logSend('skipped', 'visit_not_found', 0, 0, null, null); return json({ error: 'visit_not_found' }, 404, cors) }
    if (v.deleted_at) { await logSend('skipped', 'visit_deleted', 0, 0, null, null); return json({ error: 'visit_deleted' }, 409, cors) }

    // -- GREY WATER GATE: this visit's report never goes to the city ------------
    // 🛑 Fred, 2026-09-24: "No, grey water reports don't go to the city." public.v_visit_not_for_city
    // (2026-09-24_2110) is the one list: grey water pumping that is not DERM required. GATE 1 below does
    // NOT cover it: 30 completed grey water visits are stored derm_required = TRUE on purpose (filed
    // before grey water stopped being DERM required), and since 2026-09-24_1353 customer.work_orders
    // renders their report. It runs BEFORE GATE 0 on purpose: answering "no City email on file" for a
    // grey water visit would invite someone to add one. Same rule and order as send-derm-email's city
    // arm and derm.v_city_email_candidates. A lookup error refuses (fail closed): nothing is sent.
    const { data: notForCity, error: nfcErr } = await sb
      .from('v_visit_not_for_city').select('visit_id').eq('visit_id', visitId).maybeSingle()
    if (nfcErr) {
      console.error(`[send-visit-photos-email] not-for-city lookup failed: ${nfcErr.message}`)
      await logSend('error', 'grey_water_check_failed', 0, 0, null, null)
      return json({
        error: 'grey_water_check_failed',
        detail: 'Could not check whether this is a grey water visit, so nothing was sent. Try again in a minute.',
      }, 503, cors)
    }
    if (notForCity) {
      await logSend('skipped', 'grey_water', 0, 0, null, null)
      return json({
        error: 'grey_water',
        detail: 'This is a grey water pumping visit. Grey water reports do not go to the city, so there is nothing to send.',
      }, 409, cors)
    }

    const cl = (v as Record<string, any>).clients ?? {}
    const pr = (v as Record<string, any>).properties ?? {}
    const visitRow: VisitRow = {
      visit_id: visitId,
      client_name: cl?.name ?? 'Unknown client',
      client_code: cl?.client_code ?? null,
      address: composeAddress(pr?.address, pr?.city, pr?.state, pr?.zip),
      visit_date: String(v.visit_date ?? '').slice(0, 10),
      public_id: (v as Record<string, any>).public_id ?? null,
    }

    // -- GATE 0: the visit's property must carry a city inbox ------------------
    // The To address, resolved server-side and only here. Mirrors public.v_visit_city_email.city_emails
    // (2026-09-15_0925), which is what the dialog shows the operator as "To".
    const cityEmails = [...new Set(((pr?.city_emails ?? []) as unknown[])
      .map((e) => String(e ?? '').trim().toLowerCase())
      .filter((e) => e.includes('@')))]
    if (cityEmails.length === 0) {
      await logSend('skipped', 'no_city_email', 0, 0, null, null)
      return json({
        error: 'no_city_email',
        detail: 'This property has no City email on file, so the report has nowhere to go. Add the email on the property first.',
      }, 409, cors)
    }
    recipientEmail = cityEmails.join(', ')

    // Cc / Bcc parsed AFTER the To addresses so a copy that duplicates one is dropped rather than
    // double-sent. A refused copy address returns before any render, unlogged (nothing was attempted).
    const ccParsed = parseCopyList((body as Record<string, unknown>)?.cc, 'Cc', cityEmails)
    if ('error' in ccParsed) return json({ error: 'recipient_not_allowed', detail: ccParsed.error }, 422, cors)
    const bccParsed = parseCopyList((body as Record<string, unknown>)?.bcc, 'Bcc', [...cityEmails, ...ccParsed.list])
    if ('error' in bccParsed) return json({ error: 'recipient_not_allowed', detail: bccParsed.error }, 422, cors)
    ccList = ccParsed.list
    bccList = bccParsed.list

    // -- GATE 1: the visit must be DERM-required ------------------------------
    // 🛑 Fred, 2026-08-15: "it means the visit needs to be DERM Required, because the way
    // it shows in the FP app is if it's a derm required." That is not a preference, it is
    // a hard dependency: the FP report reads `customer.work_orders`, which ends with
    // `AND COALESCE(v.derm_required, true) = true`, so a non-DERM visit has NO report at
    // all. Verified live: visit 7751 (true) renders the full 2-page report; visit 7674
    // (false) renders "Report not available".
    // ⚠ THE EXPRESSION IS `COALESCE(..., true)`, NOT `IS TRUE`. NULL counts as required
    // and is the fail-safe answer (39 completed NULL visits ARE visible in the portal).
    // Writing `=== true` here would silently refuse those.
    // ⚠ Since 2026-09-24_1353 the view also admits grey water pumping whatever derm_required says, so
    // for a grey water visit the renderer is no longer a second barrier. The grey water gate above is.
    const dermRequired = (v as Record<string, any>).derm_required
    if (dermRequired === false) {
      await logSend('skipped', 'not_derm_required', 0, 0, null, null)
      return json({
        error: 'not_derm_required',
        detail: 'The Field Portal only publishes a Service Report for DERM-required visits, so there is nothing to attach.',
      }, 409, cors)
    }
    if (!visitRow.client_code || !visitRow.public_id) {
      await logSend('skipped', 'no_report_url', 0, 0, null, null)
      return json({ error: 'no_report_url', detail: 'Visit has no client_code or public_id, so the report URL cannot be built.' }, 409, cors)
    }

    // -- the gate: EVERY image on this visit must be classified --------------
    const { data: links, error: lErr } = await sb
      .from('photo_links')
      .select('id, photos!inner(storage_path, file_name, content_type, size_bytes)')
      .eq('entity_type', 'visit').eq('entity_id', visitId).is('deleted_at', null)
    if (lErr) throw new Error(`photo lookup failed: ${lErr.message}`)

    const images = (links ?? []).filter((l: any) => String(l.photos?.content_type ?? '').startsWith('image/'))

    // 🛑 BOTH PHOTO GATES ARE ABOUT THE ATTACHMENT, SO NEITHER APPLIES WHEN THE SENDER
    // HAS DELIBERATELY EXCLUDED THE PHOTOS (2026-08-20).
    //   no_photos       exists so a regulator is never promised evidence that is not
    //                   there. With include_photos=false nothing is promised.
    //   not_classified  exists so a photo cannot reach a city labelled as the wrong
    //                   phase, and so a late straggler re-opens the visit. With no
    //                   photos in the attachment there is nothing to mislabel.
    // Keeping them would make the checkbox refuse exactly the visits it is most useful
    // for: the ones whose photos have not arrived or are not yet classified.
    // ⚠ This is the one place the two features interact. If a THIRD reason to block is
    //   ever added here, decide explicitly whether it is about the attachment or about
    //   the visit, and only skip it if it is about the attachment.
    if (includePhotos && images.length === 0) {
      await logSend('skipped', 'no_photos', 0, 0, null, null)
      return json({
        error: 'no_photos',
        detail: `No photos have arrived for this visit yet. The crew has up to ${CREW_POSTING_DEADLINE_HOURS} hours after completion to post them to Jobber notes; they import on the next sync after that.`,
        crew_posting_deadline_hours: CREW_POSTING_DEADLINE_HOURS,
      }, 409, cors)
    }

    const { data: cls, error: cErr } = await sb
      .from('photo_classifications')
      .select('photo_link_id, service_phase')
      .in('photo_link_id', images.map((l: any) => l.id))
    if (cErr) throw new Error(`classification lookup failed: ${cErr.message}`)
    // phaseBy feeds only phaseCounts (the per-phase numbers in the email body), never the gate below.
    const phaseBy = new Map<number, string>((cls ?? []).map((c: any) => [c.photo_link_id, c.service_phase]))

    // 2026-10-12: the gate READS public.v_visit_photo_counts, the count the Admin Review queue chip and its
    // "Send email to City" pre-check read, so the server and the app can never disagree on what "sorted" means.
    // Since migration 2026-10-12_1335 that view counts only the 4 phases a reviewer can pick: 'unknown', which
    // Confirm saves for a photo left untagged, is NOT sorted. This gate used to subtract the number of
    // classification rows from the number of images, which let 62 untagged photos on 32 visits through
    // (12:22 ET). Do not copy the phase list back here: scripts/checks/photo_sort_gate.mjs fails if the gate
    // stops reading the view.
    // No row for a visit that has photos = nothing counts as sorted (fail closed). A failed read throws, like the
    // lookups above.
    const { data: pc, error: pcErr } = await sb
      .from('v_visit_photo_counts')
      .select('total_images, classified_images')
      .eq('visit_id', visitId)
      .maybeSingle()
    if (pcErr) throw new Error(`photo count lookup failed: ${pcErr.message}`)
    const imageTotal = pc ? Number(pc.total_images) : images.length
    const unclassified = imageTotal - (pc ? Number(pc.classified_images) : 0)
    if (includePhotos && unclassified > 0) {
      await logSend('skipped', `not_classified:${unclassified}`, 0, 0, null, null)
      return json({ error: 'not_classified', unclassified, total: imageTotal }, 409, cors)
    }

    // -- (REMOVED 2026-08-18, Fred's ruling) THE TIME-BASED SETTLING GATE STOOD HERE ----
    // It blocked every send until completed_at + 48h, even with a full classified photo
    // set. Fred: photos are posted all at once, so once they have arrived there is
    // nothing to wait for; the 48h is the crew's deadline to post, which is now carried
    // by the no_photos message above. The late-straggler case is covered by the
    // classification gate (a new photo makes the visit unclassified again and the queue
    // shows it as Reopened) and by confirm_resend after a send. See the block comment on
    // CREW_POSTING_DEADLINE_HOURS for the measured residual risk that ruling accepts.

    // -- idempotency: send-derm-email had none until D1 (2026-12-13), and it double-sent 9 times ----
    const { data: prior, error: pErr } = await sb
      .from('visit_photo_email_sends')
      .select('id, sent_at, sent_by_email, photo_count')
      .eq('visit_id', visitId).eq('status', 'sent').eq('is_test', false)
      .order('sent_at', { ascending: false }).limit(1)
    if (pErr) throw new Error(`send-log lookup failed: ${pErr.message}`)
    // Q4 (Fred: "Q4 yes"): D1's question for this report too, the rule in _shared/repeat-send.ts. The newest real send of
    // this visit less than 10 minutes old asks first, even when the app passed confirm_resend (it does whenever it knows of
    // a send), and before already_sent, whose words say less. Nothing is rendered or sent; confirm_repeat sends.
    const now = Date.now()
    const recent = recentSends(prior ?? [], now)
    if (recent.length > 0 && !confirmRepeat) {
      const { data: emps } = await sb.from('employees').select('id, full_name, email')
      return json(repeatAnswer(recent[0], 1, 'city', (emps ?? []) as Employee[], now), 409, cors)
    }
    if (prior && prior.length > 0 && !confirmResend) {
      return json({
        error: 'already_sent',
        detail: 'This visit was already emailed. Re-send with confirm_resend to override.',
        previous: prior[0],
      }, 409, cors)
    }

    // -- render the Field Portal Service Report to PDF -----------------------
    // ONE attachment, produced from the FP page the client already sees, so the
    // municipality gets labelled "Before Service Pictures" / "After Service Pictures"
    // sections instead of N indistinguishable images.
    if (!PDF_SERVICE_URL || !PDF_SERVICE_API_KEY) {
      await logSend('error', 'pdf_service_not_configured', 0, 0, null, null)
      return json({ error: 'service_not_configured', detail: 'PDF_SERVICE_URL / PDF_SERVICE_API_KEY not set' }, 503, cors)
    }

    const phaseCounts = { before: 0, after: 0, internal: 0, extra: 0 } as Record<string, number>
    for (const p of phaseBy.values()) if (p in phaseCounts) phaseCounts[p]++

    // -- does the report already carry the DERM documents? --------------------
    // Read from `customer.work_orders`, the SAME source the Field Portal report renders its
    // "A - FOG eManifest" / "B - WWTP Disposal Receipt" blocks from, so the note in the email
    // body can never disagree with what is actually in the attached PDF.
    // 🛑 .schema('customer') IS LOAD-BEARING: `sb` is built without a schema, so omitting it
    // silently queries public.work_orders, which does not exist, and the catch below would then
    // leave hasDermDocs=NULL for EVERY send (it was false until 2026-09-12). That failure keeps the
    // note on a report that has the manifests and logs include_manifest NULL, which neither unlocks
    // nor cancels the automatic city email by itself.
    // hasDermDocs is declared next to logSend (see the note there). Only assigned here.
    try {
      const { data: wo, error: woErr } = await sb
        .schema('customer')
        .from('work_orders')
        .select('derm_manifest_url')
        .eq('id', visitRow.public_id)
        .maybeSingle()
      if (woErr) {
        console.error(`[send-visit-photos-email] work_orders lookup failed: ${woErr.message}`)
      } else {
        // 2026-09-11: derm_manifest_url ONLY. A WWTP receipt is not the DERM manifest: counting it
        // (12 live receipt-only visits at the time) dropped the "will be sent separately" note
        // from a report that carries no manifest AND, through include_manifest below, cancelled
        // an automatic city email the city never received. public.v_visit_report_manifest was
        // narrowed in the same change (2026-09-11_2230_city_email_manual_send_gate.sql).
        hasDermDocs = !!wo?.derm_manifest_url
      }
    } catch (e) {
      console.error(`[send-visit-photos-email] work_orders lookup threw: ${String((e as Error)?.message ?? e)}`)
    }

    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), PDF_TIMEOUT_MS)
    let pdfBytes: Uint8Array
    try {
      const target = `${PDF_SERVICE_URL.replace(/\/$/, '')}/generate/visit-report`
      const up = await fetch(target, {
        method: 'POST', signal: ctrl.signal,
        headers: { Authorization: `Bearer ${PDF_SERVICE_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_code: visitRow.client_code,
          public_id: visitRow.public_id,
          include_photos: includePhotos,
        }),
      })

      // 🛑 409 means the renderer REFUSED, and every reason it refuses is a reason not
      // to send. Never fall through and email a PDF of an error page to a regulator.
      //   report_not_available -> the FP page showed the placeholder. For a DERM-required
      //                           visit that should be impossible, so it means something
      //                           upstream changed and a human needs to look.
      //   client_mismatch      -> the rendered report is for a DIFFERENT client than the
      //                           one we asked about. Measured 2026-08-15: the FP report
      //                           resolves purely from public_id and IGNORES the client
      //                           slug in the URL, so /293-alc/visit/<306-16 id>/report
      //                           happily serves 306-16's report. Sending that would put
      //                           one client's compliance document in a regulator's inbox
      //                           under another client's name.
      if (up.status === 409) {
        let code = 'report_not_available'
        try { code = (await up.clone().json())?.error ?? code } catch { /* keep default */ }
        await logSend('skipped', code, 0, 0, null, null)
        return json({
          error: code,
          detail: code === 'client_mismatch'
            ? 'The rendered report belongs to a different client. Nothing was sent.'
            : 'The Field Portal has no report for this visit.',
        }, 409, cors)
      }
      // The renderer caps concurrent Chromium instances; a burst is a retry, not a failure.
      if (up.status === 503) {
        await logSend('skipped', 'renderer_busy', 0, 0, null, null)
        return json({ error: 'renderer_busy', detail: 'The report renderer is busy. Try again in a moment.' }, 503, cors)
      }
      if (!up.ok) {
        const detail = (await up.text().catch(() => '')).slice(0, 300)
        await logSend('error', `pdf_service_${up.status}`, 0, 0, null, null)
        return json({ error: 'pdf_service_failed', status: up.status, detail }, 502, cors)
      }

      // ⚠ Check the CONTENT TYPE, not just the status. The repo has been bitten by an
      // upstream returning HTML at HTTP 200 (Jobber's waiting room), and a PDF-shaped
      // pipeline that accepts HTML would attach an error page.
      const ctype = up.headers.get('content-type') ?? ''
      if (!ctype.includes('pdf')) {
        await logSend('error', `pdf_service_bad_ctype:${ctype.slice(0, 40)}`, 0, 0, null, null)
        return json({ error: 'pdf_service_bad_content_type', detail: ctype }, 502, cors)
      }
      pdfBytes = new Uint8Array(await up.arrayBuffer())
    } catch (e) {
      const msg = ctrl.signal.aborted ? `timeout after ${PDF_TIMEOUT_MS}ms` : String((e as Error)?.message ?? e)
      await logSend('error', `pdf_service:${msg}`.slice(0, 200), 0, 0, null, null)
      return json({ error: 'pdf_service_unreachable', detail: msg }, 502, cors)
    } finally {
      clearTimeout(timer)
    }

    // A PDF starts with %PDF. Cheap structural check so a 0-byte or truncated render
    // cannot be emailed as if it were a document.
    if (pdfBytes.byteLength < 1000 || String.fromCharCode(...pdfBytes.slice(0, 4)) !== '%PDF') {
      await logSend('error', `pdf_invalid:${pdfBytes.byteLength}b`, 0, 0, null, null)
      return json({ error: 'pdf_invalid', bytes: pdfBytes.byteLength }, 502, cors)
    }

    const total = pdfBytes.byteLength

    // 🛑 A CEILING WE ENFORCE OURSELVES, CHECKED BEFORE WE ENCODE ANYTHING.
    // Resend's documented limit is 40MB per email AFTER base64, which is 30MB of raw PDF,
    // so past this the send would be refused by them regardless. Checking it here turns an
    // oversized report into a LOGGED, readable refusal instead of a silent platform kill.
    // ⚠ This is a real refusal, not a formality: it is the only thing standing between a
    // pathological report and the failure mode described at the top of this file.
    if (total > MAX_PDF_BYTES) {
      await logSend('skipped', `pdf_too_large:${total}b`, 0, total, null, null)
      return json({
        error: 'pdf_too_large',
        bytes: total,
        limit_bytes: MAX_PDF_BYTES,
        detail: 'The rendered report is too large to email. Send it without photos, or reduce the photos on the visit.',
      }, 409, cors)
    }

    const reportName = `Service-Report-${visitRow.client_code}-${visitRow.visit_date}.pdf`
    const encoded = encodeBase64Chunked(pdfBytes)

    // The control for the multiple-of-3 trap in encodeBase64Chunked. Base64 of n bytes is
    // exactly 4*ceil(n/3) chars; mid-stream '=' padding makes it LONGER. This is cheap,
    // it is O(1), and it is the difference between shipping a corrupt PDF and refusing.
    const expectedB64Len = 4 * Math.ceil(total / 3)
    if (encoded.length !== expectedB64Len) {
      await logSend('error', `b64_length_mismatch:${encoded.length}!=${expectedB64Len}`, 0, total, null, null)
      return json({ error: 'attachment_encode_failed', detail: 'Base64 length check failed; nothing was sent.' }, 500, cors)
    }

    const prepared: Prepared[] = [{
      filename: reportName,
      content: encoded,
      content_type: 'application/pdf',
      phase: 'report',
      bytes: total,
    }]
    const skipped: { file: string; reason: string }[] = []

    // Fred's subject line, verbatim: "Grease Trap Service Completed — [Client Name],
    // [Address] ([Date])".
    const subject = buildSubject(visitRow)
    const html = buildHtml(visitRow, phaseCounts, includePhotos, hasDermDocs === true)
    const text = buildText(visitRow, phaseCounts, includePhotos, hasDermDocs === true)
    const attachments = prepared.map((p) => ({ filename: p.filename, content: p.content, content_type: p.content_type }))
    // 🛑 D5 (2026-10-20): NO Bcc on the city email. The archive inbox and every caller Bcc get their copy as a
    // separate email below, so an open on this one belongs to the city (Resend counts one open for everyone on
    // an email). bcc_emails on the row still records who got a hidden copy; hidden_copies_separate says how.
    const hidden = hiddenCopies(bccList, true)
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: RESEND_FROM,
        to: cityEmails,
        ...(ccList.length ? { cc: ccList } : {}),
        reply_to: CONTACT_EMAIL,
        subject, html, text, attachments,
      }),
    })
    const er = await res.json().catch(() => ({}))
    if (!res.ok) {
      await logSend('error', 'resend_failed', prepared.length, total, null, subject)
      return json({ error: 'resend_failed', detail: er }, 502, cors)
    }

    const resendId = (er as { id?: string })?.id ?? null
    const sentAt = new Date()
    const rowId = await logSend('sent', null, prepared.length, total, resendId, subject,
      { bcc_emails: hidden, hidden_copies_separate: true })

    // The archive copy. It never throws and never changes the row's status: the city email has gone. Its result
    // goes on the SAME row; a missing archive id reaches the health email (city_email_archive_missing).
    const archive = resendId
      ? await sendArchiveCopy({
          apiKey: RESEND_API_KEY ?? '', cityEmailId: resendId, from: RESEND_FROM, to: hidden,
          cityTo: cityEmails, cityCc: ccList, sentAt, subject, html, text, attachments, replyTo: CONTACT_EMAIL,
        })
      : { id: null, error: 'the city email came back without a Resend id, so no archive copy was sent' }
    if (archive.error) console.error(`[send-visit-photos-email] archive copy failed for visit ${visitId}: ${archive.error}`)
    if (rowId != null) {
      try {
        const { error } = await sb.from('visit_photo_email_sends')
          .update({ archive_resend_email_id: archive.id, archive_error: archive.error }).eq('id', rowId)
        if (error) console.error(`[send-visit-photos-email] archive result not saved on row ${rowId}: ${error.message}`)
      } catch (e) {
        console.error(`[send-visit-photos-email] archive result not saved on row ${rowId}: ${String((e as Error)?.message ?? e)}`)
      }
    }
    return json({
      ok: true, is_test: false, sent_to: cityEmails, visit_id: visitId,
      attached: prepared.length, bytes: total,
      by_phase: prepared.reduce((a, p) => { a[p.phase] = (a[p.phase] ?? 0) + 1; return a }, {} as Record<string, number>),
      skipped, resend_email_id: resendId, subject,
      archive_email_id: archive.id, archive_error: archive.error,
    }, 200, cors)
  } catch (e) {
    const msg = String((e as Error)?.message ?? e)
    await logSend('error', msg.slice(0, 200), 0, 0, null, null)
    return json({ error: 'unexpected', detail: msg }, 500, cors)
  }
})
