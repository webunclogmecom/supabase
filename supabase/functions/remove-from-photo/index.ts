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
// THE SERVER MAKES NO PICTURE (Trello #287, Dec 17: "why is this happening"). Until then it decoded, resized, blended and encoded
// full photos here and Supabase stopped it for CPU or memory (status 546, 4 of 6 real uses). Now { ..., blend: "browser" } answers
// Gemini's picture as it came and the browser puts only the painted part into the photo (clean-photo.ts in both apps). 🛑 Never
// decode or encode a photo in this function again. The old way stays only for a page opened before that day, until it is taken out.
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
  'Clean this photo: remove everything inside the masked area, whatever it is (crates, boxes, bins, bags, tools, hoses, ' +
  'vehicles, people, with their shadows and reflections), and rebuild the floor, wall or ground behind it so it matches ' +
  'the rest of the photo: the same material, light and perspective. Do not add anything new, no people, no objects, no text.'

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

/** Width and height from the file's own header: nothing is decoded. */
function sizeOf(b: Uint8Array): { w: number; h: number } | null {
  if (b[0] === 0x89 && b[1] === 0x50) { const v = new DataView(b.buffer, b.byteOffset); return { w: v.getUint32(16), h: v.getUint32(20) } }
  for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
    const m = b[i + 1]
    if (m === 0xff) { i++; continue }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] }
    i += 2 + ((b[i + 2] << 8) | b[i + 3])
  }
  return null
}
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c })
/** The painted strokes, white on black, as a grey PNG: one byte a pixel, squeezed by the platform's own deflate. */
async function maskPng(w: number, h: number, strokes: { x: number; y: number; r: number }[]): Promise<Uint8Array> {
  const px = new Uint8Array((w + 1) * h) // each row starts with its filter byte, 0
  for (const s of strokes) {
    const cx = s.x * w, cy = s.y * h, r = Math.max(2, s.r * w)
    for (let y = Math.max(0, Math.ceil(cy - r)); y <= Math.min(h - 1, Math.floor(cy + r)); y++) {
      const half = Math.sqrt(r * r - (y - cy) ** 2), a = Math.max(0, Math.round(cx - half)), z = Math.min(w, Math.round(cx + half) + 1)
      if (z > a) px.fill(255, y * (w + 1) + 1 + a, y * (w + 1) + 1 + z)
    }
  }
  const idat = new Uint8Array(await new Response(new Blob([px]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer())
  const chunk = (type: string, data: Uint8Array) => {
    const o = new Uint8Array(12 + data.length), v = new DataView(o.buffer)
    v.setUint32(0, data.length); for (let i = 0; i < 4; i++) o[4 + i] = type.charCodeAt(i)
    o.set(data, 8)
    let c = 0xffffffff; for (let i = 4; i < 8 + data.length; i++) c = CRC[(c ^ o[i]) & 255] ^ (c >>> 8)
    v.setUint32(8 + data.length, (c ^ 0xffffffff) >>> 0)
    return o
  }
  const head = new Uint8Array(13), hv = new DataView(head.buffer); hv.setUint32(0, w); hv.setUint32(4, h); head[8] = 8 // 8 bit, grey
  const parts = [Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), chunk('IHDR', head), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

/** What went wrong at Google, in words a person can act on; the raw answer goes to the log, never to the screen. No tech word
 *  in a message (no Gemini, Google, server, key, request): the office reads them (Fred, 2026-12-17: "the error messages can't be
 *  tech messages, make it simpler for the people who aren't tech savvy"). */
function refusal(status: number, raw: string): { status: number; code: string; message: string } {
  if (status === 429 && /spend|billing|budget|monthly|prepay|credit/i.test(raw)) return { status: 429, code: 'spend_limit', message: 'Photo cleaning is used up for this month. Ask Fred.' }
  if (status === 429) return { status: 429, code: 'busy', message: 'Too many photos are being cleaned right now. Wait a minute and try again. What you painted is still there.' }
  if (status === 401 || status === 403) return { status: 502, code: 'key', message: 'Photo cleaning is not working right now. Tell Fred.' }
  if (status >= 500) return { status: 502, code: 'google_down', message: 'Photo cleaning is not working right now. Try again in a few minutes. What you painted is still there.' }
  if (/safety|policy|prohibited|blocked/i.test(raw)) return { status: 422, code: 'refused', message: "This part of the photo can't be cleaned. Paint a smaller part, away from faces, and try again." }
  return { status: 502, code: 'not_accepted', message: 'This photo could not be cleaned this time. Try again, and tell Fred if it happens again.' }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json(405, { ok: false, message: 'Method not allowed.' })
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
  if (!token) return json(401, { ok: false, message: 'Please sign in again.' })
  const denied = await checkAppAction(token, 'remove_people_from_photo')
  if (denied) return json(denied.status, { ok: false, message: denied.message })
  if (!KEY) return json(500, { ok: false, message: 'Photo cleaning is not working right now. Tell Fred.' })

  let b: { property_id?: unknown; photo_id?: unknown; strokes?: unknown; blend?: unknown }
  try { b = await req.json() } catch { return json(400, { ok: false, message: 'Something went wrong. Reload the page and try again.' }) }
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
  if (!isJpeg && !isPng) return json(415, { ok: false, message: "This photo can't be cleaned. Try a different photo." })
  const inBrowser = b.blend === 'browser'
  let base: Image | null = null
  if (!inBrowser) try { base = await decode(bytes) as Image } catch { return json(415, { ok: false, message: "This photo can't be cleaned. Try a different photo." }) }
  const size = base ? { w: base.width, h: base.height } : sizeOf(bytes)
  if (!size) return json(415, { ok: false, message: "This photo can't be cleaned. Try a different photo." })
  const W = size.w, H = size.h
  if (Math.min(W, H) < 512) return json(422, { ok: false, message: 'This photo is too small to clean. Try a bigger photo.' })

  const mask = await maskPng(W, H, strokes as { x: number; y: number; r: number }[])
  const body = {
    model: MODEL,
    input: [
      { type: 'image', mime_type: isPng ? 'image/png' : 'image/jpeg', data: encodeBase64Chunked(bytes), annotations: [{ type: 'image_metadata', reference_type: 'base_image' }] },
      { type: 'image', mime_type: 'image/png', data: encodeBase64Chunked(mask), annotations: [{ type: 'image_metadata', reference_type: 'mask' }] },
      { type: 'text', text: PROMPT },
    ],
    response_modalities: ['text', 'image'],
    generation_config: { thinking_level: 'medium' },
    response_format: { type: 'image', mime_type: inBrowser ? 'image/jpeg' : 'image/png', image_size: '2K' },
  }
  let r: Response
  try {
    r = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: { 'x-goog-api-key': KEY, 'Content-Type': 'application/json', 'Api-Revision': '2026-05-20' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    })
  } catch (e) {
    const slow = (e as Error)?.name === 'TimeoutError'
    console.error('clean', slow ? 'timeout' : 'no_answer', 'photo', photoId)
    return slow ? json(504, { ok: false, code: 'timeout', message: 'Cleaning took too long. Try again, or paint a smaller part.' })
      : json(502, { ok: false, code: 'no_answer', message: 'Photo cleaning is not working right now. Try again in a few minutes. What you painted is still there.' })
  }
  const j = await r.json().catch(() => ({}))
  if (!r.ok) {
    const raw = String(j?.error?.message ?? '').slice(0, 200), no = refusal(r.status, raw)
    console.error('clean', no.code, 'photo', photoId, 'google', r.status, raw)
    return json(no.status, { ok: false, code: no.code, message: no.message })
  }
  const out = (j.steps ?? []).filter((s: { type?: string }) => s.type === 'model_output').flatMap((s: { content?: unknown[] }) => s.content ?? [])
  const img = out.find((c: { type?: string }) => c.type === 'image') as { data?: string; mime_type?: string } | undefined
  if (!img?.data) {
    console.error('clean', 'no_picture', 'photo', photoId, JSON.stringify(j).slice(0, 300))
    return json(502, { ok: false, code: 'no_picture', message: 'No cleaned photo came back. Try again, or paint a little more around what has to go.' })
  }
  if (!base) return json(200, { ok: true, blend: 'browser', image: img.data, mime: img.mime_type ?? 'image/jpeg', width: W, height: H })

  // the photo as served everywhere, Gemini's picture only where it was painted (8 px wider, the edge blended)
  let ai: Image
  try { ai = await decode(fromB64(img.data)) as Image } catch { return json(502, { ok: false, message: 'No cleaned photo came back. Try again, or paint a little more around what has to go.' }) }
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
