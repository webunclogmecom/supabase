// ============================================================================
// intake-submit — the collector side of the Client Intake System
// Section 4 of Building Apps/docs/2026-09-23_client-intake-build-plan.md
// ============================================================================
// WHAT. The one endpoint the person on site talks to. Four operations ride a single
// POST, all authorised by the intake TOKEN and nothing else. A GET is reserved for
// sending the collector to the form; see the GET branch for why it cannot BE the form:
//
//   GET ?t=<token>                                     -> 302 to planner.unclogme.app/intake.html#code=<token>
//
//   load    { token }                                  -> the questions to show
//   upload  { token, content_type }                    -> a short-lived signed upload URL
//   attach  { token, path, role }                      -> links an uploaded photo to the intake
//   remove  { token, path }                            -> takes an attached photo off the form (before submit)
//   submit  { token, collector, answers, notes? }      -> writes the immutable submission
//
// WHY NO LOGIN. Fred's decision 6, 2026-09-22: "No need to log in, but bear in mind
// the security of it, simple security is enough." Measured reason it has to be this
// way: of the four ACTIVE field staff, ZERO hold an @ayache.com or @unclogme.com
// address, which is the domain gate every staff app enforces, and Grecia (the
// collector named in the flow, already the assignee on 40 of 75 calendar tasks) has
// no email on file at all. The estate precedent is DUMP Schedule, live on shared
// driver phones with no auth by design.
//
// 🛑 THE REASON-PHOTOS GATES DO NOT TRANSFER, AND THIS IS THE REPLACEMENT.
//    2026-09-16_2030_client_reason_photos.sql gates uploads three ways and every one
//    is keyed on a signed-in staff identity: the storage policy is `to authenticated`,
//    fn_reason_photo_path_ok opens with `if auth.uid() is null then return false`, and
//    the attach RPC compares storage owner_id to the caller. An anonymous collector
//    has none of those. So the gates here are TOKEN-DERIVED instead:
//      1. the storage folder is the INTAKE ID the token resolves to, so one intake cannot
//         write into another intake's folder. 🛑 It is the id and NEVER the token itself:
//         photos.storage_path is readable by every staff session (public.photos carries
//         three authenticated SELECT policies with qual true, and client.photos is an
//         unfiltered view), so a token in the path is a live token published to staff.
//         Found by the 2026-09-23 adversarial review of the viewer migration; 0 photos
//         had been stored under the old token-named scheme, so nothing needed moving,
//      2. the number of photo slots per intake is capped (PHOTO_CAP),
//      3. each signed upload URL is good for ONE object. Its lifetime is set by Supabase, not
//         here: MEASURED 2026-09-23 as 7,200 s (the signed-upload JWT's exp - iat). Until v8
//         this file declared SIGNED_UPLOAD_TTL = 900 and returned expires_in: 900, a number it
//         never applied; both are gone,
//      4. the token itself expires (property_intakes.expires_at) and dies on submit.
//
// STRUCTURAL CEILINGS, stated here the way dump-visit-create states its own
// (that one carries ROUTES_DAILY_CAP = 500; this file's equivalents are below).
// They are the only thing standing between an unauthenticated endpoint and an
// unbounded write, so change them deliberately:
//   MAX_BODY_BYTES 262144   PHOTO_CAP 40        MAX_ANSWER_KEYS 200
//   MAX_VALUE_CHARS 4000    MAX_COLLECTOR 120
// PHOTO_CAP (40) caps ATTACHED photos. Uploads are capped separately since v9 by a ledger,
// public.property_intake_uploads: at most 60 signed upload URLs per intake EVER, handed out by
// public.fn_intake_claim_upload_slot under a lock. Attach refuses a path the ledger did not issue
// to this intake, or whose object does not exist.
// ponytail: PHOTO_CAP is checked, then the link inserted, with no lock, so a burst of PARALLEL attaches
// (the form uploads a multi-select in parallel) can pass it by a few. The HARD bound is structural since
// v10: one live link per photo (unique index photo_links_intake_one_live_link_per_photo), and photos <=
// ledger slots <= 60. Move count + insert into one locked RPC if 40 must ever be exact.
//
// v10 (2026-09-24, fourth review): at submit the SERVER decides what a photos answer is (the paths
// actually attached to that question). A client could otherwise claim photos it never attached.
// v11 (2026-09-24, fifth review): a photo attached but not claimed (lost attach response, lost draft)
// still counts when its question was shown; a number answer must be a whole number inside the
// question's min/max (the writer's range, from the tree); a ticked hours day without a real open AND
// close is REFUSED in words naming the day (v10 dropped it silently, and the record is immutable); a
// photo already linked to another question on this form is refused, never reported as attached.
// v12 (2026-09-24, sixth review): a text question marked "single_line" / "max_chars" in the tree (the lock
// box code, whose writer refuses a line break or >100 characters) is refused at submit, not only at accept;
// every answer refusal names the question WITH its section (the 4,000-character one only from v13) ("Grease trap: How many manholes?", there are two);
// an hours answer with a day key outside mon..sun is refused, and a day set to false or "" is unticked;
// a re-attach blocked by a REMOVED link says so instead of blaming another question; the default number
// ceiling is 999,999, the largest value accept's whole-number check takes.
// v14 (2026-09-24, eighth review): the body ceiling is measured in BYTES (it counted UTF-16 units, so up
// to 3x); a NUL or a lone surrogate anywhere in an answer or the name is refused in words (Postgres
// refuses both, which was a 500 no retry fixed); a map pin must be a finite lat/lng in range (any object
// counted as answered); the hours refusals name their question.
// v13 (2026-09-24, seventh review): the one-line check refuses what Postgres [[:cntrl:]] refuses (C1 too,
// U+0085 is a line break); the 4,000-character refusal names its question; an hours key is checked
// against the day names' OWN keys ("constructor" passed `in`).
// v20 (2026-09-29, Fred: "up to 3 pictures for the Alarm" and "prefill the name field at the intake form"): attach
// refuses a photo past the question's max_photos in the form's own snapshot (429 "This question takes at most N
// photos."); load adds assignee_name, the stored name of the linked calendar task's ONE assignee (none when the
// task has zero or several). Both additive: a snapshot without max_photos and a form without a task behave as before.
// v21 (2026-09-29, Fred: "When uploading a photo we need to also have a comment for the photo"): the collector's
// comment per photo. attach stores no caption any more (it stored body.caption unchecked; no page ever sent one), so
// submit is the only writer: it takes notes {<photo path>: text}, refuses a comment that is not one line of at most
// MAX_NOTE characters or holds a character Postgres cannot store (naming its question), and, BEFORE the save that locks
// the form, writes each live photo link's caption: its comment, else null. A page from before v21 sends no notes and
// submits as before, writing no caption. The Page Builder shows the comment on the photo card, read only; the Site
// file never shows it.
// v22 (2026-09-30, Fred: "everytime you add a pic you need to put explaination", and a Remove on the form): on a form
// whose snapshot says photo_note_required (question list version 3), submit refuses a photo the page CLAIMED in an
// answer that has no explanation in notes, naming each question and how many (before fn_intake_missing, the caption
// writes and the lock, so a refusal writes nothing). A photo attached but not claimed (a lost attach reply) is exempt:
// the collector never had a box to write in. A form from version 1 or 2 submits exactly as v21. New op remove {path}:
// before submit only, it soft-deletes the photo's live link on THIS form (deleted_at, deleted_reason; audited as
// intake-collector), so it stops counting under max_photos and PHOTO_CAP and submit never sees it. Nothing is
// hard-deleted (the workspace rule): the file stays in the private bucket and the photos row stays; nothing shows a file
// without a live link. The upload ledger keeps its slot (60 uploads per form, ever: a remove gives none back).
// 2026-12-09 (Trello #278, a survey split between people): load adds rest_by, the first names of the people who have the other
// parts, for one line at the top of the form. Only for a part; a form sent alone gets the reply it always got.
//
// CORS IS `*` ON PURPOSE, and that is not laziness. The authorisation here is the
// bearer token in the body; there is no cookie and no ambient credential, so an
// origin allow-list would protect nothing a token holder could not already do from
// curl. Same posture and same threat model as dump-visit-create. The collector form
// has no domain yet; pinning becomes worth doing when it has one AND something
// ambient exists to protect.
//
// verify_jwt = false in config.toml, deliberately: the caller is anonymous by design.
//
// ⚠ MEASURED 2026-09-22, and it is the consequence of that line: this endpoint answers
//   200 with NO apikey header at all. It is fully public. The token is therefore the
//   ONLY gate, which is what makes the ceilings above load-bearing rather than tidy.
//   Verified end to end the same day, 21 of 21 cases: an unknown token 404s, a
//   malformed one 400s, an expired one 410s, an oversized body 413s, a photo path
//   outside the intake's own folder 400s (the folder was the token until 2026-09-23 and
//   is the intake id since; see point 1 above), a second submit 409s and does NOT overwrite
//   the first, and an upload after submit 409s.
// ============================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
// Its own service-role client (not _shared/supabase-client.ts) only to label its writes: every row this
// function writes is the collector's, and without the header the audit trail files them as "sql".
const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { headers: { 'x-app-source': 'intake-collector' } },
})
// form-page.ts is NOT imported: the gateway cannot serve it (see the GET branch).
// It stays in the repo as the finished form, ready to port to a real web origin.

const MAX_BODY_BYTES = 262_144
const PHOTO_CAP = 40
const MAX_ANSWER_KEYS = 200
const MAX_VALUE_CHARS = 4_000
const MAX_COLLECTOR = 120
const MAX_NOTE = 300   // a photo comment (v21): one line, the form's box takes 300 too
const BUCKET = 'intake-photos'
const FORM_URL = 'https://planner.unclogme.app/intake.html'  // the collector page; see the GET branch
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic'])

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, content-type, x-client-info, apikey, x-app-source',
  'Access-Control-Max-Age': '86400',
}
const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (status: number, message: string, extra: Record<string, unknown> = {}) =>
  json(status, { ok: false, message, ...extra })

type Intake = {
  id: number
  property_id: number
  form_snapshot: Record<string, unknown>
  requested: string[]
  expires_at: string
  submitted_at: string | null
  cancelled_at: string | null
  calendar_task_id: number | null
  survey_id: number | null
  replaced_by: number | null
}

/** Resolve the token to a usable intake, or return the reason it is not usable. */
async function resolveToken(token: unknown, op: string): Promise<{ intake?: Intake; error?: Response }> {
  if (typeof token !== 'string' || token.length < 8 || token.length > 64 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    return { error: fail(400, 'This link is not valid.') }
  }
  const { data, error } = await supabase
    .from('property_intakes')
    .select('id, property_id, form_snapshot, requested, expires_at, submitted_at, cancelled_at, calendar_task_id, survey_id, replaced_by')
    .eq('token', token)
    .maybeSingle()

  if (error) return { error: fail(500, 'Could not open this form, please try again.') }
  // Same message for "no such token" and "cancelled": do not let the endpoint confirm
  // which tokens exist. The one exception (Trello #278 stage 6): a form the office gave to someone else. Its collector may be
  // half way through it, so the page says why it stopped; nothing else about the form is told.
  if (data?.cancelled_at && data.replaced_by) {
    return { error: fail(410, `The office gave ${data.survey_id ? 'your part' : 'this survey'} to someone else${op === 'load' ? '' : ', so nothing was sent'}. If you already have the answers, call the office.`) }
  }
  if (!data || data.cancelled_at) return { error: fail(404, 'This link is no longer active.') }
  if (new Date(data.expires_at).getTime() < Date.now()) {
    return { error: fail(410, 'This link has expired. Ask the office for a new one.') }
  }
  return { intake: data as Intake }
}

/** One object in this intake's folder, looked up by name.
 *  null = it is not there; undefined = storage could not answer.
 *  🛑 Never read undefined as "not there": a storage error must refuse, not approve. */
async function storedObject(intakeId: number, fileName: string): Promise<{ name: string; metadata: Record<string, unknown> | null } | null | undefined> {
  const { data, error } = await supabase.storage.from(BUCKET).list(String(intakeId), { search: fileName, limit: 10 })
  if (error || !Array.isArray(data)) return undefined
  const hit = data.find((o) => o.id !== null && o.name === fileName)
  return hit ? { name: hit.name, metadata: (hit.metadata ?? null) as Record<string, unknown> | null } : null
}

/** The per-question photo limit (tree key max_photos, 2026-09-29) from the form's OWN snapshot, or null. */
function questionMax(snapshot: Record<string, unknown>, key: string): number | null {
  for (const sec of ((snapshot as { sections?: unknown[] }).sections ?? []) as { questions?: unknown[] }[]) {
    for (const q of (sec?.questions ?? []) as { key?: unknown; type?: unknown; max_photos?: unknown }[]) {
      if (q && q.key === key && q.type === 'photos' && Number.isInteger(q.max_photos) && (q.max_photos as number) > 0) return q.max_photos as number
    }
  }
  return null
}

/** "Your name" prefill (2026-09-29): the stored full_name of the linked calendar task's assignee, ONLY when the task
 *  has exactly one. Read at every load, so a reassignment in the Calendar or in Jobber follows. Never an email or a
 *  phone. Any failure sends nothing: the form works without it. */
async function assigneeName(taskId: number | null): Promise<string | null> {
  if (!taskId) return null
  const { data: rows, error } = await supabase.schema('ops').from('calendar_task_assignees')
    .select('employee_id').eq('task_id', taskId).limit(2)
  if (error || !Array.isArray(rows) || rows.length !== 1) return null
  const { data: emp, error: eErr } = await supabase.from('employees').select('full_name').eq('id', rows[0].employee_id).maybeSingle()
  if (eErr || !emp) return null
  const n = String(emp.full_name ?? '').trim().slice(0, MAX_COLLECTOR)
  return n || null
}

/** Trello #278: who has the other questions of a split survey. First names, with an initial when two people of the survey
 *  share one, the reader's own part included; never a state, an email or a phone. rest_by [] = nobody is picked for them. null = a form sent alone, or the read failed: the form works
 *  without the line. again (stage 6): this part asks again for that many answers that were left blank, so the line is about that instead. */
async function restOfSurvey(i: Intake): Promise<{ rest_by?: string[]; again?: number } | null> {
  if (!i.survey_id) return null
  const { data, error } = await supabase.rpc('fn_intake_part_rows', { p_survey_id: i.survey_id })
  if (error || !Array.isArray(data)) return null
  const parts = data as { intake_id: number; people: string[] | null; blanks: number | null }[], others = parts.filter((p) => Number(p.intake_id) !== Number(i.id))
  const again = Number(parts.find((p) => Number(p.intake_id) === Number(i.id))?.blanks ?? 0)
  if (again > 0) return { again }
  if (!others.length) return null
  const names = (of: typeof parts) => [...new Set(of.flatMap((p) => p.people ?? []).map((n) => String(n).trim()).filter(Boolean))].map((n) => n.split(/\s+/))
  const everyone = names(parts)
  return { rest_by: names(others).map(([first, last]) => (last && everyone.filter((n) => n[0] === first).length > 1 ? `${first} ${last[0]}.` : first).slice(0, 40)) }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })

  // ------------------------------------------------------------------ GET
  // 🛑 AN EDGE FUNCTION CANNOT SERVE THE FORM. MEASURED 2026-09-23, DO NOT RETRY IT.
  //    Serving form-page.ts from here was the plan, and it does not work: the Supabase
  //    edge gateway REWRITES an HTML response to `content-type: text/plain` and stamps
  //    `content-security-policy: default-src 'none'; sandbox` on it. `sandbox` with no
  //    `allow-scripts` kills the inline script, so even the rendered page would be
  //    inert. Confirmed in a browser: it displays the raw source as text.
  //    This is NOT a header this function can override, and it is an anti-abuse control
  //    on the platform, so it should not be worked around. JSON from this same function
  //    is untouched (`application/json`), which is how we know it is HTML-specific.
  //
  //    ⇒ THE FORM MUST LIVE ON A REAL WEB ORIGIN. When it does, this GET becomes a 302
  //      to `<form host>/?t=<token>` rather than a page. Keeping the redirect HERE is
  //      deliberate: every link the office has already handed out stays valid, and a
  //      change of form host is then one deploy instead of a reissue of every token.
  //      `form-page.ts` holds the finished form and is the thing to port to that host.
  //    ✅ 2026-09-25: the form lives at FORM_URL (Picture Planner's public/intake.html, built from
  //      form-page.ts by scripts/intake-collector/build.mjs). The token rides in the FRAGMENT as
  //      `code`: a fragment never reaches a server log or a Referer, and `code` is a key the estate's
  //      analytics token guard already scrubs from Lovable's page tracker. 302, never 301: a cached
  //      permanent redirect would pin the form host in browsers we cannot clear. Only a token of the
  //      shape resolveToken accepts is echoed into the Location header.
  if (req.method === 'GET') {
    const t = new URL(req.url).searchParams.get('t') ?? ''
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(t)) {
      return new Response('This link is not valid.', { status: 400, headers: { ...cors, 'Content-Type': 'text/plain; charset=utf-8', 'Referrer-Policy': 'no-referrer' } })
    }
    return new Response(null, { status: 302, headers: { ...cors, Location: `${FORM_URL}#code=${t}`, 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' } })
  }

  if (req.method !== 'POST') return fail(405, 'Method not allowed.')

  const bytes = new Uint8Array(await req.arrayBuffer())
  if (bytes.byteLength > MAX_BODY_BYTES) {
    return fail(413, 'That is too much data to send at once. Submit fewer answers or smaller notes.')
  }
  const raw = new TextDecoder().decode(bytes)

  let body: Record<string, unknown>
  try {
    body = JSON.parse(raw || '{}')
  } catch {
    return fail(400, 'Could not read the request.')
  }

  const op = String(body.op ?? 'load')
  const { intake, error } = await resolveToken(body.token, op)
  if (error) return error
  const i = intake!

  // ---------------------------------------------------------------- load
  if (op === 'load') {
    const { data: prop } = await supabase
      .from('properties')
      .select('name, address, city, client_id, latitude, longitude')
      .eq('id', i.property_id)
      .maybeSingle()
    const coord = (x: unknown) => (x == null || x === '' || !Number.isFinite(Number(x)) ? null : Number(x))
    const [assignee, rest] = await Promise.all([assigneeName(i.calendar_task_id), restOfSurvey(i)])

    return json(200, {
      ok: true,
      intake_id: i.id,
      already_submitted: i.submitted_at !== null,
      submitted_at: i.submitted_at,
      expires_at: i.expires_at,
      requested: i.requested,
      form: i.form_snapshot,
      property: prop
        ? { name: prop.name, address: prop.address, city: prop.city, lat: coord(prop.latitude), lng: coord(prop.longitude) }
        : null,
      photo_cap: PHOTO_CAP,
      // Only when the linked task has exactly one assignee; the page puts it in "Your name" when no draft name is saved.
      ...(assignee ? { assignee_name: assignee } : {}),
      ...(rest ?? {}),
      // The Google Maps BROWSER key for the pin maps (public by design, restricted by referrer to the form's
      // host). No secret, no map: the form falls back to "Use my location".
      maps_key: Deno.env.get('GOOGLE_MAPS_BROWSER_KEY') || null,
    })
  }

  if (i.submitted_at) {
    return fail(409, 'This form has already been submitted. Ask the office if something needs changing.')
  }

  // -------------------------------------------------------------- upload
  if (op === 'upload') {
    const contentType = String(body.content_type ?? 'image/jpeg')
    if (!ALLOWED_MIME.has(contentType)) return fail(400, 'That file type is not supported. Use a photo.')
    const ext = contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp'
      : contentType === 'image/heic' ? 'heic' : 'jpg'

    // The path comes from the upload LEDGER: public.fn_intake_claim_upload_slot hands out at most
    // 60 slots per intake EVER, under a lock, and returns `<intake id>/<uuid>.<ext>` (never the
    // token; see the header, point 1). v8 counted objects already stored, so a burst of calls made
    // before any object landed could mint unlimited URLs (third review round, 2026-09-24).
    const { data: path, error: slotErr } = await supabase.rpc('fn_intake_claim_upload_slot', {
      p_intake_id: i.id, p_ext: ext,
    })
    if (slotErr) return fail(500, 'Could not prepare the upload, please try again.')
    if (typeof path !== 'string' || !path) {
      return fail(429, 'That is the most uploads this form can take. Ask the office for help.')
    }

    const { data: signed, error: sErr } = await supabase.storage
      .from(BUCKET)
      .createSignedUploadUrl(path, { upsert: false })
    if (sErr || !signed) return fail(500, 'Could not prepare the upload, please try again.')

    return json(200, { ok: true, path, token: signed.token, signed_url: signed.signedUrl })
  }

  // -------------------------------------------------------------- attach
  if (op === 'attach') {
    const path = String(body.path ?? '')
    const role = String(body.role ?? '').slice(0, 120)

    // Re-derive rather than trust: the path must be EXACTLY the shape the ledger issues for THIS
    // intake. A startsWith check alone would accept `5/../6/x.jpg` or junk.
    const PATH_RE = new RegExp(`^${i.id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpg|png|webp|heic)$`)
    if (!PATH_RE.test(path)) return fail(400, 'That photo does not belong to this form.')
    if (!role) return fail(400, 'A photo needs to say which question it belongs to.')

    // ...and it must be a path the ledger actually ISSUED to this intake.
    const { data: slot, error: slErr } = await supabase
      .from('property_intake_uploads').select('slot')
      .eq('intake_id', i.id).eq('path', path).maybeSingle()
    if (slErr) return fail(500, 'Could not attach the photo, please try again.')
    if (!slot) return fail(400, 'That photo does not belong to this form.')

    // The object must EXIST, looked up directly by name (v8 scanned a capped page of the folder,
    // which could miss a real file near the cap). The content type is what storage recorded; the
    // bucket's own allow-list is the type control, this re-reads it rather than trusting the caller.
    const obj = await storedObject(i.id, path.slice(path.indexOf('/') + 1))
    if (obj === undefined) return fail(500, 'Could not attach the photo, please try again.')
    if (obj === null) return fail(400, 'That photo has not finished uploading. Please try again.')
    const mime = String((obj.metadata ?? {})['mimetype'] ?? '')
    if (!ALLOWED_MIME.has(mime)) return fail(400, 'That file is not a supported photo.')

    // Re-attaching the same file is a retry on a bad signal, not a second photo.
    const storagePath = `${BUCKET}/${path}`
    const priorPhoto = async (): Promise<number | null | undefined> => {
      const { data, error } = await supabase.from('photos').select('id').eq('storage_path', storagePath).limit(1)
      if (error) return undefined
      return data && data.length ? data[0].id : null
    }
    let photoId = await priorPhoto()
    if (photoId === undefined) return fail(500, 'Could not attach the photo, please try again.')
    // A live link for this photo on this form: the same question means a retry (already attached); a
    // different question means the photo belongs elsewhere, and saying "attached" would be false (v11).
    const liveLinkRoles = async (): Promise<string[] | undefined> => {
      const { data, error } = await supabase
        .from('photo_links').select('role')
        .eq('photo_id', photoId as number).eq('entity_type', 'property_intake').eq('entity_id', i.id)
        .is('deleted_at', null)
      return error || !Array.isArray(data) ? undefined : data.map((l) => String(l.role))
    }
    if (photoId !== null) {
      const roles = await liveLinkRoles()
      if (roles === undefined) return fail(500, 'Could not attach the photo, please try again.')
      if (roles.includes(role)) return json(200, { ok: true, photo_id: photoId, already_attached: true })
      if (roles.length) return fail(409, 'This photo is already attached to another question on this form.')
    }

    // A per-question limit (2026-09-29, Fred: "up to 3 pictures for the Alarm"): max_photos on this question in the
    // form's own snapshot. After the retry above, so re-sending an attached photo still answers "attached". 429 like
    // the two other limits here; the page shows the message and never retries.
    // ponytail: count then insert, like PHOTO_CAP below; two parallel attaches could make one more. The page sends at most the room left.
    const maxHere = questionMax(i.form_snapshot, role)
    if (maxHere !== null) {
      const { count: nHere, error: nErr } = await supabase
        .from('photo_links')
        .select('id', { count: 'exact', head: true })
        .eq('entity_type', 'property_intake')
        .eq('entity_id', i.id)
        .eq('role', role)
        .is('deleted_at', null)
      if (nErr) return fail(500, 'Could not attach the photo, please try again.')
      if ((nHere ?? 0) >= maxHere) {
        return fail(429, `This question takes at most ${maxHere} ${maxHere === 1 ? 'photo' : 'photos'}.`)
      }
    }

    // The cap on ATTACHED photos (the product limit). The ledger above caps uploads.
    const { count, error: cErr } = await supabase
      .from('photo_links')
      .select('id', { count: 'exact', head: true })
      .eq('entity_type', 'property_intake')
      .eq('entity_id', i.id)
      .is('deleted_at', null)
    if (cErr) return fail(500, 'Could not attach the photo, please try again.')
    if ((count ?? 0) >= PHOTO_CAP) {
      return fail(429, `That is the maximum of ${PHOTO_CAP} photos for this visit.`)
    }

    if (photoId === null) {
      const { data: photo, error: pErr } = await supabase
        .from('photos')
        .insert({ storage_path: storagePath, source: 'intake_upload', content_type: mime })
        .select('id')
        .single()
      if (pErr && (pErr as { code?: string }).code === '23505') {
        // photos_storage_path_key: a parallel attach of the same file won the insert. Use its row.
        photoId = await priorPhoto()
        if (typeof photoId !== 'number') return fail(500, 'Could not attach the photo, please try again.')
      } else if (pErr || !photo) {
        return fail(500, 'Could not save the photo, please try again.')
      } else {
        photoId = photo.id
      }
    }

    // entity_type is 'property_intake', never 'property'. See the section 2 migration:
    // customer.client_access_photos publishes 'property' rows to an anon-reachable portal.
    const { error: lErr } = await supabase
      .from('photo_links')
      .insert({ photo_id: photoId, entity_type: 'property_intake', entity_id: i.id, role, caption: null })   // submit writes the comment (v21)
    if (lErr && (lErr as { code?: string }).code === '23505') {
      // One live link per intake photo (v10 index): a parallel attach of this file got there first.
      // Report "attached" only if that link is to THIS question (v11).
      const roles = await liveLinkRoles()
      if (roles === undefined) return fail(500, 'Could not attach the photo, please try again.')
      if (roles.includes(role)) return json(200, { ok: true, photo_id: photoId, already_attached: true })
      if (!roles.length) return fail(409, 'That photo was removed from this form. Take it again.')
      return fail(409, 'This photo is already attached to another question on this form.')
    }
    if (lErr) return fail(500, 'Could not attach the photo, please try again.')

    return json(200, { ok: true, photo_id: photoId })
  }

  // -------------------------------------------------------------- remove
  // v22: a photo attached before submit is taken off the form: its link is soft-deleted (the record, with its reason). The
  // file and the photos row stay (soft delete only): fn_page_photo_ids, get_intake and submit read live links only, so
  // nothing shows it. A retry after a lost reply finds no live link and answers removed: false, which the page treats as done.
  // ponytail: a remove and a submit sent from two phones at the same moment are not atomic (the ceiling of the captions below).
  if (op === 'remove') {
    const path = String(body.path ?? '')
    const PATH_RE = new RegExp(`^${i.id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpg|png|webp|heic)$`)
    if (!PATH_RE.test(path)) return fail(400, 'That photo does not belong to this form.')
    const { data: phs, error: pErr } = await supabase.from('photos').select('id').eq('storage_path', `${BUCKET}/${path}`).limit(1)
    if (pErr || !Array.isArray(phs)) return fail(500, 'Could not remove the photo, please try again.')
    if (!phs.length) return json(200, { ok: true, removed: false })
    const { data: gone, error: dErr } = await supabase.from('photo_links')
      .update({ deleted_at: new Date().toISOString(), deleted_reason: 'Removed on the site survey form by the collector, before submit' })
      .eq('photo_id', phs[0].id).eq('entity_type', 'property_intake').eq('entity_id', i.id).is('deleted_at', null)
      .select('id')
    if (dErr || !Array.isArray(gone)) return fail(500, 'Could not remove the photo, please try again.')
    if (!gone.length) return json(200, { ok: true, removed: false })
    return json(200, { ok: true, removed: true })
  }

  // -------------------------------------------------------------- submit
  if (op === 'submit') {
    const collector = String(body.collector ?? '').trim().slice(0, MAX_COLLECTOR)
    if (!collector) return fail(400, 'Put your name so the office knows who collected this.')
    // Postgres text and jsonb refuse U+0000 and a lone surrogate; left alone they become a 500 that
    // no retry fixes. Checked on every string, nested ones included, before anything is written.
    const unstorable = (x: unknown, depth = 0): boolean =>
      typeof x === 'string' ? x.includes('\u0000') || !x.isWellFormed()
      : depth < 6 && x !== null && typeof x === 'object'
        ? Object.entries(x as Record<string, unknown>).some(([kk, vv]) => unstorable(kk) || unstorable(vv, depth + 1))
        : false
    if (unstorable(collector)) return fail(400, 'Your name has a character that cannot be saved. Type it again.')
    // v21: the collector's comment per photo, {<photo path>: text}. Optional: a page from before v21 sends none.
    const rawNotes = body.notes ?? {}
    if (typeof rawNotes !== 'object' || Array.isArray(rawNotes) || Object.values(rawNotes as Record<string, unknown>).some((x) => typeof x !== 'string')) {
      return fail(400, 'Could not read the photo comments.')
    }
    const notes = rawNotes as Record<string, string>
    const captionWrites: { id: number; caption: string | null }[] = []
    // v22: question list version 3 (fn_intake_form_current) carries photo_note_required; versions 1 and 2 do not.
    const noteRequired = (i.form_snapshot as { photo_note_required?: unknown }).photo_note_required === true

    const rawAnswers = body.answers
    if (rawAnswers === null || typeof rawAnswers !== 'object' || Array.isArray(rawAnswers)) {
      return fail(400, 'Could not read the answers.')
    }
    // v23 (2026-12-18): a page opened before the form's list changed asks other questions than the form now holds, and its
    // answers would be kept where nobody sees them (version 10 asks for the grease trap's size another way). Such a page sends
    // no list number, or an older one: refused in words. The answers stay on the phone and the reloaded page takes them up.
    const listNow = Number((i.form_snapshot as { version?: unknown }).version ?? 0)
    if (listNow >= 10 && Number(body.list ?? 0) !== listNow) {
      return fail(409, 'This form was updated after you opened it. Reload this page, then submit again. Your answers are kept on this phone.')
    }

    const entries = Object.entries(rawAnswers as Record<string, unknown>)
    if (entries.length > MAX_ANSWER_KEYS) return fail(413, 'Too many answers in one submission.')

    // Normalise to the { value: ... } shape public.fn_intake_answered expects. A bare
    // scalar from the form is wrapped rather than rejected, so the predicate that the
    // whole status column rests on can never see a shape it was not written for.
    type Q = { key: string; type?: string; label?: string; min?: number; max?: number; single_line?: boolean; max_chars?: number; section?: string }
    const qs = new Map<string, Q>()
    for (const sec of ((i.form_snapshot as { sections?: unknown[] }).sections ?? []) as { title?: string; questions?: unknown[] }[]) {
      for (const q of (sec?.questions ?? []) as Q[]) {
        if (q && typeof q.key === 'string' && typeof q.type === 'string') qs.set(q.key, { ...q, section: sec?.title })
      }
    }
    const named = (q: Q) => `"${q.section ? q.section + ': ' : ''}${q.label ?? q.key}"`
    const answers: Record<string, unknown> = {}
    for (const [k, v] of entries) {
      if (typeof k !== 'string' || k.length > 120) return fail(400, 'One of the answers has a bad name.')
      const wrapped = (v !== null && typeof v === 'object' && !Array.isArray(v) && 'value' in (v as object))
        ? v as Record<string, unknown>
        : { value: v }
      const val = wrapped.value
      if (unstorable(val)) {
        return fail(400, `${named(qs.get(k) ?? { key: k })} has a character that cannot be saved. Type it again.`)
      }
      if (typeof val === 'string' && val.length > MAX_VALUE_CHARS) {
        return fail(413, `${named(qs.get(k) ?? { key: k })} is too long (at most ${MAX_VALUE_CHARS} characters).`)
      }
      answers[k] = wrapped
    }

    // The server, not the client, decides what three kinds of answer are:
    //  - a NUMBER is a whole number inside the question's min/max (the tree carries the writer's range;
    //    default 0 to 999,999, the largest value accept's whole-number check takes). Refused in words (v11);
    //  - a WEEKLY-HOURS answer needs a real HH:MM open AND close on every ticked day, the only shape the
    //    accept path takes. A day without one is refused, naming the day (v11; v10 dropped it silently);
    //  - a PHOTOS answer is the paths ACTUALLY attached to that question (live photo_links, role = key).
    //    A claimed answer with nothing attached is dropped (v10); an attached photo nobody claimed still
    //    counts when its question was shown (v11).
    // One-line text (the tree says so): the writer refuses a line break or control character, and a length.
    for (const k of Object.keys(answers).filter((k) => qs.get(k)?.type === 'text' && (qs.get(k)?.single_line || qs.get(k)?.max_chars))) {
      const q = qs.get(k) as Q
      const v = (answers[k] as { value?: unknown }).value
      if (v == null) { delete answers[k]; continue }
      if (typeof v !== 'string') return fail(400, `Could not read ${named(q)}.`)
      const t = v.trim()
      if (t === '') { delete answers[k]; continue }
      const max = typeof q.max_chars === 'number' ? q.max_chars : MAX_VALUE_CHARS
      if ((q.single_line && /[\p{Cc}\u2028\u2029]/u.test(t)) || t.length > max) {
        return fail(400, `${named(q)} must be on one line, with at most ${max} characters.`)
      }
      answers[k] = { value: t }
    }
    for (const k of Object.keys(answers).filter((k) => qs.get(k)?.type === 'number')) {
      const q = qs.get(k) as Q
      let v = (answers[k] as { value?: unknown }).value
      if (v == null || (typeof v === 'string' && v.trim() === '')) { delete answers[k]; continue }
      if (typeof v === 'string') v = /^[0-9]+$/.test(v.trim()) ? Number(v.trim()) : NaN
      const min = typeof q.min === 'number' ? q.min : 0
      const max = typeof q.max === 'number' ? q.max : 999_999
      if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
        return fail(400, `${named(q)} needs a whole number from ${min} to ${max}.`
          + (min > 0 ? ' Leave it blank if you do not know it.' : ''))
      }
      answers[k] = { value: v }
    }
    const HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/
    const DAY_NAMES: Record<string, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' }
    for (const k of Object.keys(answers).filter((k) => qs.get(k)?.type === 'weekly_hours')) {
      const v = (answers[k] as { value?: unknown }).value
      if (v == null || v === '') { delete answers[k]; continue }
      const q = qs.get(k) as Q
      if (typeof v !== 'object' || Array.isArray(v)) return fail(400, `Could not read ${named(q)}.`)
      if (Object.keys(v).some((d) => !Object.hasOwn(DAY_NAMES, d))) return fail(400, `Could not read ${named(q)}.`)
      const days: Record<string, { open: string; close: string }> = {}
      for (const d of Object.keys(DAY_NAMES)) {
        const w = (v as Record<string, { open?: unknown; close?: unknown } | false | '' | undefined>)[d]
        if (w == null || w === false || w === '') continue      // an unticked day
        if (typeof w !== 'object') return fail(400, `Could not read ${named(q)}.`)
        if (typeof w.open !== 'string' || typeof w.close !== 'string' || !HHMM.test(w.open) || !HHMM.test(w.close)) {
          return fail(400, `${named(q)}: ${DAY_NAMES[d]} needs an opening and a closing time. For any time, use 00:00 to 00:00, or untick the day.`)
        }
        days[d] = { open: w.open, close: w.close }
      }
      if (Object.keys(days).length) answers[k] = { value: days }
      else delete answers[k]
    }
    for (const k of Object.keys(answers).filter((k) => qs.get(k)?.type === 'gps_pin')) {
      const q = qs.get(k) as Q
      const v = (answers[k] as { value?: unknown }).value
      if (v == null || v === '') { delete answers[k]; continue }
      const p = v as { lat?: unknown; lng?: unknown; accuracy_m?: unknown }
      const lat = typeof p.lat === 'number' ? p.lat : NaN, lng = typeof p.lng === 'number' ? p.lng : NaN
      if (typeof v !== 'object' || Array.isArray(v) || !Number.isFinite(lat) || !Number.isFinite(lng)
        || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        return fail(400, `${named(q)} is not a location this phone gave. Tap the button again.`)
      }
      const acc = typeof p.accuracy_m === 'number' && Number.isFinite(p.accuracy_m) && p.accuracy_m >= 0 ? Math.round(p.accuracy_m) : undefined
      answers[k] = { value: acc === undefined ? { lat, lng } : { lat, lng, accuracy_m: acc } }
    }
    const requested = new Set(Array.isArray(i.requested) ? i.requested : [])
    const photoKeys = [...new Set([...Object.keys(answers), ...requested])].filter((k) => qs.get(k)?.type === 'photos')
    if (photoKeys.length || Object.keys(notes).length) {
      const { data: links, error: lkErr } = await supabase
        .from('photo_links').select('id, photo_id, role, caption')
        .eq('entity_type', 'property_intake').eq('entity_id', i.id).is('deleted_at', null)
      if (lkErr || !Array.isArray(links)) return fail(500, 'Could not check the photos, please try again.')
      const ids = [...new Set(links.map((l) => l.photo_id))]
      const pathOf = new Map<number, string>()
      if (ids.length) {
        const { data: phs, error: phErr } = await supabase.from('photos').select('id, storage_path').in('id', ids)
        if (phErr || !Array.isArray(phs)) return fail(500, 'Could not check the photos, please try again.')
        for (const p of phs) pathOf.set(p.id, String(p.storage_path).replace(`${BUCKET}/`, ''))
      }
      // v21: the caption each live link must carry: its path's comment, trimmed, else null. Checked here and written
      // just before the locking save (below), so a refusal writes nothing and a comment cleared on a retry is cleared.
      for (const l of links) {
        const path = pathOf.get(l.photo_id)
        const c = path && Object.hasOwn(notes, path) ? notes[path].trim() : ''
        if (c) {
          const q = qs.get(String(l.role)) ?? { key: String(l.role) }
          if (unstorable(c)) return fail(400, `A photo comment in ${named(q)} has a character that cannot be saved. Type it again.`)
          if (/[\p{Cc}\u2028\u2029]/u.test(c) || c.length > MAX_NOTE) {
            return fail(400, `The comment on a photo in ${named(q)} must be on one line, with at most ${MAX_NOTE} characters.`)
          }
        }
        // a page from before v21 sends no notes and never touches a caption, so a second phone with an old page cannot
        // wipe the comments of the submit that wins
        if (body.notes != null && (l.caption ?? null) !== (c || null)) captionWrites.push({ id: l.id, caption: c || null })
      }
      const bare: { q: Q; n: number }[] = []   // v22: the claimed photos with no explanation, per question
      for (const k of photoKeys) {
        const paths = links.filter((l) => l.role === k).map((l) => pathOf.get(l.photo_id)).filter((p): p is string => !!p)
        if (!paths.length) { delete answers[k]; continue }
        const cv = (answers[k] as { value?: unknown } | undefined)?.value
        const claimed = new Set(Array.isArray(cv) ? cv.filter((p): p is string => typeof p === 'string') : [])
        if (!(k in answers)) {
          // Attached but not claimed (a lost attach response, a lost draft): it counts only if the
          // collector was shown that question, so no answer to a hidden question enters the record.
          const { data: shown, error: aErr } = await supabase.rpc('fn_intake_applicable', {
            p_snapshot: i.form_snapshot, p_answers: answers, p_key: k,
          })
          if (aErr) return fail(500, 'Could not check the photos, please try again.')
          if (shown !== true) continue
        }
        answers[k] = { value: paths }
        if (noteRequired) {
          const n = paths.filter((p) => claimed.has(p) && !(Object.hasOwn(notes, p) && notes[p].trim())).length
          if (n) bare.push({ q: qs.get(k) ?? { key: k }, n })
        }
      }
      if (bare.length) {
        const order = [...qs.keys()], total = bare.reduce((a, b) => a + b.n, 0)
        bare.sort((a, b) => order.indexOf(a.q.key) - order.indexOf(b.q.key))
        return fail(400, `${total} ${total === 1 ? 'photo has' : 'photos have'} no explanation: ${bare.map((b) => `${named(b.q)} (${b.n})`).join(', ')}. Write what each photo shows in the box under it.`)
      }
    }

    // Status comes from THE rule, public.fn_intake_missing, the same function the views
    // call. This function used to carry its own TypeScript copy, which disagreed with the
    // views on follow-ups hidden by their parent's answer and on whitespace-only answers.
    // It is computed BEFORE the write, so a failure to compute it writes nothing.
    const { data: missing, error: mErr } = await supabase.rpc('fn_intake_missing', {
      p_snapshot: i.form_snapshot, p_requested: i.requested, p_answers: answers,
    })
    if (mErr || !Array.isArray(missing)) return fail(500, 'Could not check the answers, please try again.')

    // v21: the comments, BEFORE the save that locks the form: a failed write answers 500 with nothing submitted, and a
    // retry writes the same. Only links whose caption differs are written.
    // ponytail: one update per changed link (at most PHOTO_CAP), not atomic with the lock: two v21 submits racing (a
    // double tap, or the link open on two phones at once) can each write their comments before one wins the
    // compare-and-set below, so the captions are the last writer's. Upgrade if it ever matters: captions and lock in one RPC.
    for (const w of captionWrites) {
      const { error: cwErr } = await supabase.from('photo_links').update({ caption: w.caption })
        .eq('id', w.id).eq('entity_type', 'property_intake').eq('entity_id', i.id).is('deleted_at', null)
      if (cwErr) return fail(500, 'Could not save the photo comments, please try again.')
    }

    // Atomic compare-and-set: only the first submit wins. `.is('submitted_at', null)`
    // is the whole guard, so two taps on a bad signal cannot produce two submissions.
    const { data: updated, error: uErr } = await supabase
      .from('property_intakes')
      .update({ answers, collector, submitted_at: new Date().toISOString() })
      .eq('id', i.id)
      .is('submitted_at', null)
      .select('id, submitted_at')

    if (uErr) return fail(500, 'Could not save the form, please try again.')
    if (!updated || updated.length === 0) {
      return fail(409, 'This form has already been submitted.')
    }

    return json(200, {
      ok: true,
      intake_id: i.id,
      submitted_at: updated[0].submitted_at,
      status: missing.length === 0 ? 'Complete' : 'Incomplete',
      missing_keys: missing,
    })
  }

  return fail(400, 'Unknown operation.')
})
