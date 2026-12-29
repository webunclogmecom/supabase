// map_samsara_rule.mjs - the Map tab's Samsara answers (client.map_samsara(), migration 2026-11-30_0100_map_readers.sql,
// Trello #241) against the NIGHTLY TIME ON SITE RULE'S OWN CODE: the site builder inlined in
// supabase/functions/time-on-site-samsara-recheck/index.ts (V15SITE: buildRows site(), insideShape, metres), read from this
// repo at run time and run here unchanged. Same data for both: the links, Fred's overrides and the place verdicts as
// public.fn_time_on_site_recheck_visits reads them, and every place of public.v_samsara_place_review as the places.
//   node --env-file=.env scripts/checks/map_samsara_rule.mjs           (from Supabase/)
//   CONTROL=1 ... same, with the overrides left out of the rule's input: the overridden sites must then DISAGREE, which
//                 proves the comparison bites.
// For every live site of a real client with a map point it compares (1) the set of places the rule uses and (2) for the
// site's own place (its property link), inside or outside. Prints property ids only; exit 0 = every site agrees.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { needEnv } from '../lib/need-env.mjs'
needEnv('SUPABASE_PAT')

const control = process.env.CONTROL === '1'
const src = readFileSync(fileURLToPath(new URL('../../supabase/functions/time-on-site-samsara-recheck/index.ts', import.meta.url)), 'utf8')
const block = src.split('// ==== BEGIN site.mjs')[1]?.split('// ==== END site.mjs ====')[0]
if (!block || !block.includes('function buildRows(read, places)')) { console.log('UNKNOWN: could not find the rule\'s site builder in index.ts'); process.exit(2) }
const body = block.slice(block.indexOf('\n') + 1)   // drop the rest of the BEGIN comment line
const V15SITE = new Function(`${body}; return V15SITE;`)()
if (typeof V15SITE?.buildRows !== 'function') { console.log('UNKNOWN: the site builder did not load'); process.exit(2) }

const sql = async (query) => {
  const r = await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.SUPABASE_PAT}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  })
  const j = await r.json()
  if (!Array.isArray(j)) throw new Error('read failed: ' + JSON.stringify(j).slice(0, 300))
  return j
}

// The rule's read, as public.fn_time_on_site_recheck_visits builds it (all clients instead of a window's), and the places.
const [{ read }] = await sql(`select jsonb_build_object(
  'properties', (select jsonb_agg(jsonb_build_object('id', p.id, 'client_id', p.client_id, 'lat', p.latitude::float8,
      'lng', p.longitude::float8, 'is_billing', coalesce(p.is_billing, false)) order by p.id)
     from public.properties p where p.deleted_at is null),
  'place_links', (select jsonb_agg(jsonb_build_object('entity_type', l.entity_type, 'entity_id', l.entity_id, 'place_id', l.source_id)
      order by l.entity_type, l.entity_id, l.source_id)
     from public.entity_source_links l where l.source_system = 'samsara' and l.entity_type in ('property', 'client')),
  'overrides', coalesce((select jsonb_agg(jsonb_build_object('property_id', o.property_id,
      'spot', case when o.spot_fix_id is null then null else (select jsonb_build_object('lat', r.latitude::float8, 'lng', r.longitude::float8)
               from public.vehicle_telemetry_readings r where r.id = o.spot_fix_id) end,
      'place_id', o.place_id, 'place_unlink', o.place_unlink, 'extra_place_id', o.extra_place_id) order by o.property_id)
     from public.time_on_site_site_overrides o), '[]'::jsonb),
  'place_verdicts', (select jsonb_agg(jsonb_build_object('place_id', r.samsara_address_id, 'verdict', r.verdict, 'distance_m', r.distance_m)
      order by r.samsara_address_id) from public.v_samsara_place_review r),
  'places', (select jsonb_agg(jsonb_build_object('id', r.samsara_address_id, 'latitude', r.place_latitude::float8,
      'longitude', r.place_longitude::float8, 'geofence', r.place_geofence) order by r.samsara_address_id)
     from public.v_samsara_place_review r where coalesce(r.place_name, '') not like '[TEST]%'),
  'sites', (select jsonb_agg(p.id order by p.id) from public.properties p join public.clients c on c.id = p.client_id
     where p.deleted_at is null and p.latitude is not null and p.longitude is not null and coalesce(c.client_code, '') not like '000-%')
) as read`)
const [{ sam }] = await sql('select client.map_samsara() as sam')

if (control) read.overrides = []
const props = new Map(read.properties.map((p) => [p.id, p]))
const rows = V15SITE.buildRows({ ...read, visits: read.sites.map((pid) => ({ id: pid, property_id: pid, client_id: props.get(pid).client_id, window: [0, 0] })) }, read.places)
const placeById = new Map(read.places.map((p) => [String(p.id), p]))
const ownLink = new Map(read.place_links.filter((l) => l.entity_type === 'property').map((l) => [l.entity_id, String(l.place_id).replace(/^addr_/, '')]))

let checked = 0, withPlace = 0, overridden = 0
const bad = []
for (const r of rows) {
  const ours = sam.sites[String(r.property_id)] ?? {}
  const want = [...new Set(r.site.place_ids)].sort(), got = [...(ours.rule ?? [])].sort()
  if (JSON.stringify(want) !== JSON.stringify(got)) bad.push(`site ${r.property_id}: the rule uses [${want}], the Map says [${got}]`)
  const own = ownLink.get(r.property_id), g = own ? placeById.get(own) : null
  if (g) {
    withPlace++
    const p = props.get(r.property_id), inside = V15SITE.insideShape({ lat: p.lat, lng: p.lng }, g)
    if (ours.own !== own || ours.inside !== inside) bad.push(`site ${r.property_id}: own place ${own} inside=${inside}, the Map says ${ours.own} inside=${ours.inside}`)
  }
  if (read.overrides.some((o) => o.property_id === r.property_id)) overridden++
  checked++
}
// Controls on the instrument itself: enough sites and places to mean something.
if (checked < 400 || withPlace < 150) { console.log(`UNKNOWN: only ${checked} sites and ${withPlace} with a place were compared`); process.exit(2) }
console.log(`${checked} sites compared (${withPlace} with their own place, ${read.places.length} places, ${read.overrides.length} overrides in the rule's input)`)
if (control) {
  // Without the overrides the rule must disagree with the Map on at least one overridden site.
  if (bad.length === 0) { console.log('CONTROL FAIL: the rule without overrides still agrees everywhere: the comparison does not bite'); process.exit(1) }
  console.log(`CONTROL OK: without the overrides ${bad.length} site(s) disagree, as they must`); process.exit(0)
}
if (bad.length) { for (const b of bad.slice(0, 40)) console.log('FAIL ' + b); console.log(`${bad.length} site(s) disagree`); process.exit(1) }
console.log('OK: the Map and the nightly time on site rule agree on every site')
