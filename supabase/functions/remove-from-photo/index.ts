// =============================================================================
// remove-from-photo: takes out what a person painted on a photo (people, a shadow, a car, loose things) and fills in what
// is behind it, with Google Gemini (Trello #284, pick R2 "you paint what has to go"; Fred, 2026-12-15: "go with ... Gemini",
// "should we setup the gemini ai api for the remove people ?", and after the test on six survey photos: "yes build the
// remove people button").
//
// WHO. A staff sign-in with Picture Planner Edit (hr.check_app_action 'remove_people_from_photo', migration
// 2026-12-15_1915), asked AS THE CALLER; our server key passes the same check (tests).
// WHAT. POST { property_id, photo_id, strokes: [{ x, y, r }] } (shares 0 to 1 of the photo as the Site files serve it; r is a
// share of its width) -> { ok, image (base64 JPEG), mime, width, height }.
//   1. The photo must belong to the site (public.fn_page_photo_ids): it is read here, never sent by the browser, so the paid
//      service only ever sees our own site photos.
//   2. The painted strokes become a black and white mask of the same size; Gemini (gemini-nano-banana-3, "hard mask-based
//      editing": only the white part may change, Google's docs read 2026-12-15) rebuilds what is behind.
//   3. Only the painted part (a little wider, edges softened) is taken from Gemini's picture; the rest is the photo as served
//      (Fred's default: "Only the spot where the person stood changes").
// Nothing is stored here: the person sees before and after and presses Keep it; the page then uploads the result as a new site
// photo with the person's own sign-in (client.add_site_photo). The photo as it was taken is never changed.
// Paid key: Google does not train on these photos. 🛑 Never log a photo, a mask or the key. verify_jwt = true (config.toml).
// =============================================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { decode, Image } from 'https://deno.land/x/imagescript@1.3.0/mod.ts'
import { checkAppAction } from '../_shared/access-check.ts'

const URL_ = Deno.env.get('SUPABASE_URL')!
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const KEY = Deno.env.get('GEMINI_API_KEY') ?? ''
const MODEL = 'gemini-nano-banana-3'
const db = createClient(URL_, SERVICE, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { 'x-app-source': 'remove-from-photo' } } })
const PUBLIC_BUCKET = 'GT - Visits Images', PRIVATE_BUCKET = 'intake-photos'
const BOX = { width: 1600, height: 1600, resize: 'contain' as const, quality: 92 } // never a width alone: that crops (Trello #244)
const PROMPT =
  'Remove everything inside the masked area (people, their shadows, vehicles or loose objects) and rebuild what is ' +
  'behind it so it matches the rest of the photo: the same floor, walls, light and perspective. Do not add anything new, ' +
  'no people, no objects, no text.'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, content-type, x-client-info, apikey, x-app-source',
}
const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

// send-derm-email's chunked base64 (the std one stops a function near 5 MB without a trace)
const B64_CHUNK = 3 * 16384, FROM_CHARCODE_MAX = 8192
function encodeBase64Chunked(bytes: Uint8Array): string {
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += B64_CHUNK) {
    const chunk = bytes.subarray(i, Math.min(i + B64_CHUNK, bytes.length))
    let bin = ''
    for (let j = 0; j < chunk.length; j += FROM_CHARCODE_MAX) bin += String.fromCharCode(...chunk.subarray(j, j + FROM_CHARCODE_MAX))
    parts.push(btoa(bin))
  }
  return parts.join('')
}
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const encPath = (p: string) => p.split('/').map(encodeURIComponent).join('/')

async function photoBytes(bucket: string, path: string): Promise<Uint8Array | null> {
  let url: string | null = null
  if (bucket === PUBLIC_BUCKET) url = `${URL_}/storage/v1/render/image/public/${encodeURIComponent(PUBLIC_BUCKET)}/${encPath(path)}?width=${BOX.width}&height=${BOX.height}&resize=contain&quality=${BOX.quality}`
  else if (bucket === PRIVATE_BUCKET) {
    const { data } = await db.storage.from(PRIVATE_BUCKET).createSignedUrl(path, 300, { transform: BOX })
    url = data?.signedUrl ?? null
  }
  if (!url) return null
  const r = await fetch(url, { headers: { Accept: 'image/jpeg,image/png;q=0.9' } })
  return r.ok ? new Uint8Array(await r.arrayBuffer()) : null
}

/** The painted strokes as a white-on-black picture, `grow` pixels wider than painted. */
function maskOf(w: number, h: number, strokes: { x: number; y: number; r: number }[], grow: number): Image {
  const m = new Image(w, h)
  m.fill(0x000000ff)
  for (const s of strokes) m.drawCircle(Math.round(s.x * w), Math.round(s.y * h), Math.max(2, Math.round(s.r * w) + grow), 0xffffffff)
  return m
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json(405, { ok: false, message: 'Method not allowed.' })
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
  if (!token) return json(401, { ok: false, message: 'Please sign in again.' })
  const denied = await checkAppAction(token, 'remove_people_from_photo')
  if (denied) return json(denied.status, { ok: false, message: denied.message })
  if (!KEY) return json(500, { ok: false, message: 'Removing people is not set up yet. Ask Fred.' })

  let b: { property_id?: unknown; photo_id?: unknown; strokes?: unknown }
  try { b = await req.json() } catch { return json(400, { ok: false, message: 'Could not read the request.' }) }
  const pid = Number(b.property_id), photoId = Number(b.photo_id)
  const strokes = Array.isArray(b.strokes) ? b.strokes : []
  const fine = (v: unknown, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= hi
  if (!Number.isSafeInteger(pid) || pid < 1 || !Number.isSafeInteger(photoId) || photoId < 1) return json(400, { ok: false, message: 'Reload the page and try again.' })
  if (!strokes.length || strokes.length > 4000 || !strokes.every((s) => s && fine(s.x, 1) && fine(s.y, 1) && fine(s.r, 0.5) && s.r > 0))
    return json(400, { ok: false, message: 'Paint over what has to go first.' })

  const { data: ids, error } = await db.rpc('fn_page_photo_ids', { p_property_id: pid })
  if (error) return json(503, { ok: false, message: 'The photo could not be read. Try again.' })
  const own = (ids as { photo_id: number; bucket: string; path: string }[] | null)?.find((x) => Number(x.photo_id) === photoId)
  if (!own) return json(404, { ok: false, message: 'This photo is no longer on this site. Reload the page.' })
  const bytes = await photoBytes(own.bucket, own.path)
  if (!bytes) return json(503, { ok: false, message: 'The photo could not be read. Try again.' })
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8, isPng = bytes[0] === 0x89 && bytes[1] === 0x50
  if (!isJpeg && !isPng) return json(415, { ok: false, message: 'This photo cannot be changed here (its file type).' })
  let base: Image
  try { base = await decode(bytes) as Image } catch { return json(415, { ok: false, message: 'This photo cannot be changed here.' }) }
  const W = base.width, H = base.height
  if (Math.min(W, H) < 512) return json(422, { ok: false, message: 'This photo is too small to change.' })

  const sent = maskOf(W, H, strokes as { x: number; y: number; r: number }[], 0)
  const body = {
    model: MODEL,
    input: [
      { type: 'image', mime_type: isPng ? 'image/png' : 'image/jpeg', data: encodeBase64Chunked(bytes), annotations: [{ type: 'image_metadata', reference_type: 'base_image' }] },
      { type: 'image', mime_type: 'image/png', data: encodeBase64Chunked(await sent.encode(1)), annotations: [{ type: 'image_metadata', reference_type: 'mask' }] },
      { type: 'text', text: PROMPT },
    ],
    response_modalities: ['text', 'image'],
    generation_config: { thinking_level: 'medium' },
    response_format: { type: 'image', mime_type: 'image/png', image_size: '2K' },
  }
  let r: Response
  try {
    r = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: { 'x-goog-api-key': KEY, 'Content-Type': 'application/json', 'Api-Revision': '2026-05-20' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    })
  } catch {
    return json(504, { ok: false, message: 'The photo service took too long. Try again.' })
  }
  const j = await r.json().catch(() => ({}))
  if (r.status === 429) return json(429, { ok: false, message: 'The photo service is busy. Wait a minute and try again.' })
  if (!r.ok) return json(502, { ok: false, message: 'The photo service refused the photo. Try again.', detail: `status=${r.status} ${String(j?.error?.message ?? '').slice(0, 200)}` })
  const out = (j.steps ?? []).filter((s: { type?: string }) => s.type === 'model_output').flatMap((s: { content?: unknown[] }) => s.content ?? [])
  const img = out.find((c: { type?: string }) => c.type === 'image') as { data?: string } | undefined
  if (!img?.data) return json(502, { ok: false, message: 'No picture came back. Try again.' })

  // the photo as served everywhere, Gemini's picture only where it was painted (8 px wider, the edge blended)
  let ai: Image
  try { ai = await decode(fromB64(img.data)) as Image } catch { return json(502, { ok: false, message: 'The picture that came back could not be read.' }) }
  if (ai.width !== W || ai.height !== H) ai.resize(W, H)
  const keep = maskOf(W, H, strokes as { x: number; y: number; r: number }[], 8), core = maskOf(W, H, strokes as { x: number; y: number; r: number }[], 2)
  const bb = base.bitmap, ab = ai.bitmap, kb = keep.bitmap, cb = core.bitmap
  for (let i = 0; i < bb.length; i += 4) {
    if (!kb[i]) continue
    const a = cb[i] ? 1 : 0.5 // the 6 px ring between the paint and the edge is half and half
    bb[i] = bb[i] * (1 - a) + ab[i] * a; bb[i + 1] = bb[i + 1] * (1 - a) + ab[i + 1] * a; bb[i + 2] = bb[i + 2] * (1 - a) + ab[i + 2] * a
  }
  const jpeg = await base.encodeJPEG(90)
  return json(200, { ok: true, image: encodeBase64Chunked(jpeg), mime: 'image/jpeg', width: W, height: H })
})
