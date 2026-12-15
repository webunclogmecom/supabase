// =============================================================================
// remove-from-photo: takes out what a person painted on a photo (people, a shadow, a car, loose things) and fills in what
// is behind it, with Google Gemini (Trello #284, pick R2 "you paint what has to go"; Fred, 2026-12-15: "go with ... Gemini",
// then "should we setup the gemini ai api for the remove people ?").
//
// STAGE 1, THE TEST (2026-12-15): only our own server key may call it, so no app can spend money with it yet. The test
// sends six of our survey photos with a painted mask and shows Fred the results. The Mark up button comes after his OK,
// and with it a staff sign-in check here (hr.fn_check_app picture_planner edit) and the photo read from storage by its id.
//
// WHAT. POST { image, image_mime, mask } (base64; the mask a black and white PNG of the same size, white = what goes)
// -> { ok, image, mime } the picture Gemini made. The caller keeps the rest of the photo as it was taken and uses this
// picture only where the person painted (Fred's default: "Only the spot where the person stood changes").
// Model gemini-nano-banana-3, "hard mask-based editing": only the white part of the mask may change (Google's docs,
// read 2026-12-15). Paid key: Google does not train on these photos.
// 🛑 Never log a photo, a mask or the key. verify_jwt = true (the default; service-caller.ts needs it).
// =============================================================================
import { isSecretKeyCaller } from '../_shared/service-caller.ts'

const KEY = Deno.env.get('GEMINI_API_KEY') ?? ''
const MODEL = 'gemini-nano-banana-3'
const MAX_B64 = 14_000_000 // about 10 MB of picture
const PROMPT =
  'Remove everything inside the masked area (people, their shadows, vehicles or loose objects) and rebuild what is ' +
  'behind it so it matches the rest of the photo: the same floor, walls, light and perspective. Do not add anything new, ' +
  'no people, no objects, no text.'

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { ok: false, message: 'Method not allowed.' })
  if (!isSecretKeyCaller(req)) return json(403, { ok: false, message: 'Removing people is not open yet.' })
  if (!KEY) return json(500, { ok: false, message: 'The photo service is not set up.' })
  let b: { image?: unknown; image_mime?: unknown; mask?: unknown }
  try { b = await req.json() } catch { return json(400, { ok: false, message: 'Could not read the request.' }) }
  const okB64 = (v: unknown) => typeof v === 'string' && v.length > 100 && v.length < MAX_B64 && /^[A-Za-z0-9+/=]+$/.test(v)
  const mime = b.image_mime === 'image/png' ? 'image/png' : 'image/jpeg'
  if (!okB64(b.image) || !okB64(b.mask)) return json(400, { ok: false, message: 'A photo and a painted mask are needed.' })

  const body = {
    model: MODEL,
    input: [
      { type: 'image', mime_type: mime, data: b.image, annotations: [{ type: 'image_metadata', reference_type: 'base_image' }] },
      { type: 'image', mime_type: 'image/png', data: b.mask, annotations: [{ type: 'image_metadata', reference_type: 'mask' }] },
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
      signal: AbortSignal.timeout(140_000),
    })
  } catch (e) {
    return json(504, { ok: false, message: 'The photo service took too long. Try again.', detail: String(e).slice(0, 120) })
  }
  const j = await r.json().catch(() => ({}))
  if (!r.ok) return json(502, { ok: false, message: 'The photo service refused the photo.', status: r.status, detail: String(j?.error?.message ?? '').slice(0, 300) })
  const out = (j.steps ?? []).filter((s: { type?: string }) => s.type === 'model_output').flatMap((s: { content?: unknown[] }) => s.content ?? [])
  const img = out.find((c: { type?: string }) => c.type === 'image') as { data?: string; mime_type?: string } | undefined
  if (!img?.data) {
    const said = out.filter((c: { type?: string }) => c.type === 'text').map((c: { text?: string }) => c.text ?? '').join(' ').slice(0, 300)
    return json(502, { ok: false, message: 'No picture came back.', detail: said })
  }
  return json(200, { ok: true, image: img.data, mime: img.mime_type ?? 'image/png', usage: j.usage ?? null })
})
