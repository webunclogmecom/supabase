// redact-manifest-sheet — FP Blackout generator (rev 2, adversarial-review fixes wf_511c398b).
//
// Redacts a shared DERM address sheet for one (manifest, client): black everything except the form
// header [0, header_y) and the client's own Stamp band. Targets come from derm.fn_blackout_targets
// (fully-banded sheets only, order-consistency + page-identity gated, fingerprint-stale). Output:
// manifests/redacted/m<manifest_id>-<fp10>.jpg; the superseded object is DELETED after a successful
// swap; ledger derm.redacted_manifest_docs flips atomically; failures land in
// derm.redacted_manifest_errors with exponential backoff (<=48h); every run appends one heartbeat row
// to derm.blackout_sweep_log.
//
// AUTH: verify_jwt=true (config.toml pinned) + an in-handler role gate — the caller's JWT must carry
// role=service_role (the gateway already verified the signature; same pattern as jobber-push-visit).
// Invoked by pg_cron (redact-manifest-sweep, every 5 minutes, limit 1: the edge CPU cap allows about one copy per
// request), by the trigger that fires when a sheet is completed (derm.fn_publish_on_complete), and by itself:
//
// ALL THE COPIES OF A SHEET, ONE AFTER THE OTHER, IN SECONDS (2026-11-12). Fred: "if it can be done instantly then go
// ahead". Until this day a sheet's copies came one per 5-minute sweep: 27 minutes for a sheet of 7 clients. Now a run
// that MADE a copy starts the next run itself (a new request, so a new CPU allowance), until a run makes nothing. A run
// whose copy FAILED does not start another: the failed copy waits for its retry and the 5-minute sweep carries on from
// there. MAX_CHAIN bounds it whatever happens. Nothing else about a copy changed.

import { decode, Image } from "https://deno.land/x/imagescript@1.3.0/mod.ts";
import { isSecretKeyCaller } from "../_shared/service-caller.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BLACK = 0x000000ff;
const TIME_BUDGET_MS = 15000;
const MAX_CHAIN = 60; // runs started one by the other; the largest sheet on record has 19 clients

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function bearerRole(req: Request): string | null {
  if (isSecretKeyCaller(req)) return "service_role"; // a secret key (2026-10-23, legacy-keys plan)
  try {
    const tok = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const payload = JSON.parse(atob(tok.split(".")[1] ?? ""));
    return payload?.role ?? null;
  } catch {
    return null;
  }
}

// Minimal EXIF orientation sniff (JPEG APP1, tag 0x0112). Returns 1 when absent/unreadable.
function exifOrientation(b: Uint8Array): number {
  try {
    if (b[0] !== 0xff || b[1] !== 0xd8) return 1;
    let o = 2;
    while (o + 4 < b.length) {
      if (b[o] !== 0xff) break;
      const marker = b[o + 1];
      const size = (b[o + 2] << 8) | b[o + 3];
      if (marker === 0xe1 && size >= 14) {
        const t = o + 4;
        if (String.fromCharCode(...b.subarray(t, t + 4)) === "Exif") {
          const tiff = t + 6;
          const le = b[tiff] === 0x49;
          const rd16 = (p: number) => (le ? b[p] | (b[p + 1] << 8) : (b[p] << 8) | b[p + 1]);
          const rd32 = (p: number) =>
            le
              ? b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)
              : (b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3];
          const ifd = tiff + rd32(tiff + 4);
          const n = rd16(ifd);
          for (let i = 0; i < n; i++) {
            const e = ifd + 2 + i * 12;
            if (rd16(e) === 0x0112) return rd16(e + 8) || 1;
          }
        }
      }
      if (marker === 0xda) break; // start of scan
      o += 2 + size;
    }
  } catch {
    // fall through
  }
  return 1;
}

const dermHeaders = {
  "Content-Type": "application/json",
  "Content-Profile": "derm",
  apikey: SERVICE_KEY,
  Authorization: `Bearer ${SERVICE_KEY}`,
};

// ── THE COPY CHECK (2026-12-15, Fred: "go ahead with fixing the detector and checking each copy") ──────────────────
// Before a copy is saved, Claude reads it: only this client's rows may be readable. On 2026-12-15 15 published copies
// showed another client's name (row lines half a row low). Tested on those 15 and 25 known-good copies: claude-sonnet-5-5
// at default effort caught 15 of 15 with 0 false alarms (low effort: 4 false alarms; opus: same result, dearer).
// It FAILS CLOSED: no key, an API error or an unreadable answer = no copy, recorded in derm.redacted_manifest_errors
// (retried with backoff), so a person sees it. Test kit: workspace scratchpad checkopts.mjs, results in the vault changelog.
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY");
const CHECK_MODEL = "claude-sonnet-5-5";
// v2 (same day, Fred: "i want is a extreme testing, training and check on it now"): stress test of 411 copies (70 good,
// 341 wrong on purpose: half a row up or down, a neighbour's whole row, the 15 real ones). The first question let 56 of
// 70 "half a row up" copies through. Told every client printed on the sheet and asked whose each visible part is, it
// refused every wrong copy and passed every good one (2 first-row "misses" showed only the empty header: nothing leaked).
// v51: the first live run (112-YA) refused a good copy because an EMPTY printed row's labels showed: such a block is not
// listed. Re-run on 607 copies (the 411 + the 195 served + 112-YA): 287 of 287 copies that showed another client refused
// (4 shifted copies that still showed only their own row passed, rightly), 249 of 249 good copies passed (180 served, 68
// made, 112-YA). Test kit: scratchpad stress2.mjs, results in the vault changelog.
// v52 (same day, Fred: "yes fix 839776 and complete it"): 238-PV's correct copy of 839776 was refused. It has two
// locations and shares 6000 SW 74th Street with 308-LOU; the list gave 238-PV only its visit's address, so Claude gave the
// printed address to 308-LOU. Now each client is listed with EVERY live address it has, and a shared address belongs to
// the block whose first line (name, code, GDO number) it is printed under. The test also showed that the copies of a
// manifest with only a yellow ticket number were refused ("not found"): the sheet is now coalesce(white, yellow). And an
// address line ABOVE a client's name belongs to the block above (241: Davinci's address above KC Market's name passed).
// Exact code run on 611 copies: every copy showing another client refused (70 of 70 "half a row up" included), 180 of 180
// good served copies, 839776's 5 and 112-YA passed (the 2 refused "originals" are upside-down test pages that do show
// other clients); borderline handwriting cases passed 3 of 3 on repeat.
const REST = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` };
type SheetRow = { id: number; client_id: number; clients: { client_code: string; name: string } | null; manifest_visits: { visits: { properties: { address: string | null; city: string | null } | null } | null }[] };
async function checkCopy(jpeg: Uint8Array, manifestId: number): Promise<string | null> {
  if (!ANTHROPIC_API_KEY) return "copy check unavailable (no ANTHROPIC_API_KEY)";
  // the sheet = coalesce(white, yellow), as derm.fn_generated_completion_blocker reads it (v51 used the white number only and
  // refused every manifest that has only a yellow ticket: 289 live, 161 with a served copy; found 2026-12-15 in the v52 test)
  const m = await fetch(`${SUPABASE_URL}/rest/v1/derm_manifests?id=eq.${manifestId}&select=white_manifest_number,yellow_ticket_number`, { headers: REST });
  const mm = m.ok ? (await m.json())[0] : null;
  const ticket: string | null = mm?.white_manifest_number ?? mm?.yellow_ticket_number ?? null;
  if (!ticket) return `copy check: manifest ${manifestId} not found or has no ticket number`;
  const tk = encodeURIComponent(ticket);
  const s = await fetch(`${SUPABASE_URL}/rest/v1/derm_manifests?or=(white_manifest_number.eq.${tk},and(white_manifest_number.is.null,yellow_ticket_number.eq.${tk}))&deleted_at=is.null&select=id,client_id,clients(client_code,name),manifest_visits(visits(properties(address,city)))`, { headers: REST });
  if (!s.ok) return `copy check: the sheet's client list is unavailable (${s.status})`;
  const rows: SheetRow[] = await s.json();
  const ids = [...new Set(rows.map((r) => r.client_id).filter(Boolean))];
  const pr = ids.length ? await fetch(`${SUPABASE_URL}/rest/v1/properties?client_id=in.(${ids.join(",")})&deleted_at=is.null&select=client_id,address,city`, { headers: REST }) : null;
  if (pr && !pr.ok) return `copy check: the clients' addresses are unavailable (${pr.status})`;
  const all: Record<number, string[]> = {};
  for (const p of (pr ? await pr.json() : []) as { client_id: number; address: string | null; city: string | null }[]) {
    const a = p.address ? p.address + (p.city ? ", " + p.city : "") : "";
    if (a && !(all[p.client_id] ??= []).includes(a)) all[p.client_id].push(a);
  }
  const addr = (r: SheetRow) => {
    if (all[r.client_id]?.length) return [...all[r.client_id]].sort().join(" or ");
    const p = r.manifest_visits?.[0]?.visits?.properties; return p?.address ? p.address + (p.city ? ", " + p.city : "") : "";
  };
  const me = rows.find((r) => r.id === manifestId), code = me?.clients?.client_code;
  if (!me || !code) return `copy check: client of manifest ${manifestId} not found`;
  const others = rows.filter((r) => r.clients?.client_code && r.clients.client_code !== code);
  let bin = "";
  for (let i = 0; i < jpeg.length; i += 0x8000) bin += String.fromCharCode(...jpeg.subarray(i, i + 0x8000));
  const prompt = `This is one client's copy of a FOG waste manifest. In section "B: Origination of Waste" each facility is a block of two lines (facility name, then address). Only the block of ONE client may be readable: ${code} ${me.clients!.name}${addr(me) ? ", at " + addr(me) : ""}. ` +
    (others.length ? `These other clients are printed on the same sheet and their blocks must be completely blacked out: ${others.map((o) => o.clients!.client_code + " " + o.clients!.name + (addr(o) ? " (" + addr(o) + ")" : "")).join("; ")}. ` : "") +
    `Handwriting inside ${code}'s own block (a suite, a plaza, a note) is part of its block. Several clients can share an address: whose block it is is decided by the facility name, client code or GDO number on its first line, and the address printed under it belongs to that same block. On this form each block is its facility name line first and its address line directly below it: an address line that sits ABOVE a client's name line belongs to the block above, even when that block's name is blacked out, so list it as that block (client "unknown" if you cannot tell whose). Ignore marks you cannot actually read. A block with nothing filled in (only the printed form labels such as "GDO #", "Facility Name" or "Complete Facility Address") is not listed. Step 1: list every facility block of section B that is at least partly visible, with the words or numbers you can actually read in it and the client it belongs to (one of the codes above, or "unknown" if you can read text but cannot tie it to any). Step 2: say whether ${code}'s own name and own address are readable. Reply with JSON only: {"blocks": [{"text": "...", "client": "CODE or unknown"}], "own_name_visible": true|false, "own_address_visible": true|false}`;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
    body: JSON.stringify({ model: CHECK_MODEL, max_tokens: 4096, messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: btoa(bin) } },
      { type: "text", text: prompt },
    ] }] }),
  });
  if (!r.ok) return `copy check unavailable (anthropic ${r.status})`;
  const j = await r.json();
  const text = (j?.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("");
  let v: { own_name_visible?: boolean; own_address_visible?: boolean; blocks?: { text?: string; client?: string }[] };
  try { v = JSON.parse((text.match(/\{[\s\S]*\}/) ?? [""])[0]); } catch { return "copy check: unreadable answer"; }
  if (!Array.isArray(v.blocks)) return "copy check: unreadable answer (no blocks)";
  const foreign = v.blocks.filter((b) => String(b.client ?? "").trim().toUpperCase() !== code.toUpperCase());
  if (foreign.length) return `copy check refused: another client is readable (${foreign.slice(0, 3).map((b) => `${b.client}: ${b.text}`).join("; ").slice(0, 160)})`;
  if (!v.own_name_visible || !v.own_address_visible) return "copy check refused: the client's own name or address is not visible";
  return null;
}
async function recordError(manifestId: number, msg: string) {
  // read attempts -> backoff. A first failure is most often a passing fault (on 2026-11-04 two uploads answered 504 and,
  // with a first retry after 2 hours, two clients waited 2 hours for their copy): so the first retry is at the next
  // sweep and the second after 30 minutes. From the third on it is hours, doubling, capped at 48.
  let attempts = 1;
  try {
    const g = await fetch(
      `${SUPABASE_URL}/rest/v1/redacted_manifest_errors?manifest_id=eq.${manifestId}&select=attempts`,
      { headers: { ...dermHeaders, "Accept-Profile": "derm" } },
    );
    const rows = g.ok ? await g.json() : [];
    if (rows.length) attempts = Number(rows[0].attempts) + 1;
  } catch { /* best effort */ }
  const backoffMin = attempts === 1 ? 5 : attempts === 2 ? 30 : Math.min(Math.pow(2, attempts - 1), 48) * 60;
  await fetch(`${SUPABASE_URL}/rest/v1/redacted_manifest_errors?on_conflict=manifest_id`, {
    method: "POST",
    headers: { ...dermHeaders, Prefer: "resolution=merge-duplicates" },
    body: JSON.stringify({
      manifest_id: manifestId,
      attempts,
      last_error: msg.slice(0, 500),
      next_retry_at: new Date(Date.now() + backoffMin * 60_000).toISOString(),
    }),
  }).catch(() => {});
}

Deno.serve(async (req) => {
  if (bearerRole(req) !== "service_role") {
    return json({ error: "service_role required" }, 403);
  }

  let body: { limit?: number; chain?: number } = {};
  try {
    body = await req.json();
  } catch { /* defaults */ }
  const limit = Math.min(Math.max(Number(body.limit ?? 3), 1), 5);
  const chain = Math.min(Math.max(Math.trunc(Number(body.chain ?? 0)) || 0, 0), MAX_CHAIN);
  const t0 = Date.now();

  const tr = await fetch(`${SUPABASE_URL}/rest/v1/rpc/fn_blackout_targets`, {
    method: "POST",
    headers: dermHeaders,
    body: JSON.stringify({ p_limit: limit }),
  });
  if (!tr.ok) {
    return json({ error: "targets rpc failed", status: tr.status, detail: await tr.text() }, 500);
  }
  const targets: {
    manifest_id: number;
    client_id: number;
    ticket_key: string;
    source_url: string;
    effective_page: number;
    band_y0: number;
    band_y1: number;
    blocks_top: number | null;
    blocks_bottom: number | null;
    fingerprint: string;
    old_url: string | null;
  }[] = await tr.json();

  let generated = 0;
  const errors: { manifest_id: number; error: string }[] = [];

  for (const t of targets) {
    if (Date.now() - t0 > TIME_BUDGET_MS) break; // stay under the edge CPU/wall budget
    try {
      const src = await fetch(t.source_url);
      if (!src.ok) throw new Error(`source fetch ${src.status}`);
      const raw = new Uint8Array(await src.arrayBuffer());
      const ori = exifOrientation(raw);
      // orientation 3 = 180° (no axis swap, direction-unambiguous): rotate so the pixels match the
      // browser-displayed image the bands were placed on. Other non-1 orientations stay fail-safe.
      if (ori !== 1 && ori !== 3) throw new Error(`exif-orientation ${ori} (bands were placed on the browser-rotated image)`);
      let img = await decode(raw);
      if (!(img instanceof Image)) throw new Error("animated/unsupported image");
      if (ori === 3) img = img.rotate(180);
      const W = img.width, H = img.height;

      const y0 = Math.max(1, Math.round((H * Number(t.band_y0)) / 100));
      const y1 = Math.min(H, Math.round((H * Number(t.band_y1)) / 100));
      if (y1 <= y0) throw new Error(`degenerate band ${t.band_y0}..${t.band_y1}`);
      // v2 (Fred's manual examples): the WHOLE form stays visible (header, grid, certification,
      // disposal footer) — black ONLY the other clients' block region: [blocks_top..own_y0] and
      // [own_y1..blocks_bottom], full width (contiguous => no boundary slivers).
      const bTop = Math.max(0, Math.round((H * Number(t.blocks_top ?? t.band_y0)) / 100));
      // Clamp to H-1: these are 0-based ROW INDICES and the boxes below now write UP TO bBot
      // inclusive, so H would be one past the last row.
      const bBot = Math.min(H - 1, Math.round((H * Number(t.blocks_bottom ?? t.band_y1)) / 100));
      // 🛑 OFF-BY-ONE FIX (2026-08-03). ImageScript's drawBox does `y = ~~(y - 1)` and then fills
      // rows [y, y+h-1], i.e. its y argument is 1-BASED. The v2 code claimed "contiguous => no
      // boundary slivers" (comment above) but was off by one in BOTH boxes:
      //   upper covered [bTop, y0-2]  -> left row y0-1 VISIBLE = the bottom sliver of the PREVIOUS
      //                                  client's address line. This is a real, if thin, leak.
      //   lower covered [y1, bBot-1]  -> ate the last row of the client's OWN band, and left row
      //                                  bBot visible.
      // Measured on the live fleet BEFORE the fix, by per-row brightness on the actual JPEGs:
      // the visible window began 0.185% above band_y0 on m1637 (vision-measured extent) and 0.20%
      // on m1645 (synthetic extent) — i.e. pre-existing and fleet-wide, not introduced by the
      // generated-sheet extents in 2026-08-03_0046. Zoomed, the exposed sliver of
      // "9460 Harding Avenue, Surfside, Florida, 33154" was legible.
      // Correct target: black EXACTLY [bTop, y0-1] and [y1+1, bBot]; visible band = [y0, y1].
      if (bTop < y0) img.drawBox(1, bTop + 1, W, y0 - bTop, BLACK);
      if (y1 < bBot) img.drawBox(1, y1 + 2, W, bBot - y1, BLACK);

      const out = await img.encodeJPEG(80);
      // the copy check: nothing is saved unless Claude confirms only this client is readable
      const refused = await checkCopy(out, t.manifest_id);
      if (refused) throw new Error(refused);
      // 🛑 The page is in the NAME. Two pages of one manifest are now two documents, and the storage
      // POST carries x-upsert:true, so a name collision would silently overwrite one page with the
      // other. Their fingerprints already differ (each folds its own image etag), but the name is
      // where an overwrite would actually happen, so make it structurally impossible.
      const name = `redacted/m${t.manifest_id}p${t.effective_page}-${String(t.fingerprint).slice(0, 10)}.jpg`;
      const up = await fetch(`${SUPABASE_URL}/storage/v1/object/manifests/${name}`, {
        method: "POST",
        headers: {
          apikey: SERVICE_KEY,
          Authorization: `Bearer ${SERVICE_KEY}`,
          "Content-Type": "image/jpeg",
          "x-upsert": "true",
        },
        body: out,
      });
      if (!up.ok) throw new Error(`upload ${up.status} ${await up.text()}`);

      const url = `${SUPABASE_URL}/storage/v1/object/public/manifests/${name}`;
      const ins = await fetch(
        `${SUPABASE_URL}/rest/v1/redacted_manifest_docs?on_conflict=manifest_id,effective_page`,
        {
          method: "POST",
          headers: { ...dermHeaders, Prefer: "resolution=merge-duplicates" },
          body: JSON.stringify({
            manifest_id: t.manifest_id,
            client_id: t.client_id,
            url,
            fingerprint: t.fingerprint,
            band_y0: t.band_y0,
            band_y1: t.band_y1,
            header_y: t.blocks_top,
            blocks_bottom: t.blocks_bottom,
            effective_page: t.effective_page,
            source_url: t.source_url,
            generated_at: new Date().toISOString(),
          }),
        },
      );
      if (!ins.ok) throw new Error(`ledger upsert ${ins.status} ${await ins.text()}`);

      // delete the superseded public object (never leave a stale wider-band copy fetchable)
      if (t.old_url && t.old_url !== url) {
        const oldPath = t.old_url.split("/object/public/manifests/")[1];
        if (oldPath?.startsWith("redacted/")) {
          await fetch(`${SUPABASE_URL}/storage/v1/object/manifests/${oldPath}`, {
            method: "DELETE",
            headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
          }).catch(() => {});
        }
      }
      // clear any retry-ledger entry
      await fetch(`${SUPABASE_URL}/rest/v1/redacted_manifest_errors?manifest_id=eq.${t.manifest_id}`, {
        method: "DELETE",
        headers: dermHeaders,
      }).catch(() => {});
      generated++;
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      errors.push({ manifest_id: t.manifest_id, error: msg });
      await recordError(t.manifest_id, msg);
    }
  }

  // heartbeat (best effort)
  await fetch(`${SUPABASE_URL}/rest/v1/blackout_sweep_log`, {
    method: "POST",
    headers: dermHeaders,
    body: JSON.stringify({
      processed: targets.length,
      generated,
      error_count: errors.length,
      errors: errors.length ? errors : null,
    }),
  }).catch(() => {});

  // The next copy, now. Only after a run that made one, so a failing copy or an empty list ends the chain. The caller's own
  // credentials are passed on: they already passed the gateway and the role gate above.
  let chained = false;
  if (generated > 0 && chain < MAX_CHAIN) {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    for (const h of ["authorization", "apikey"]) { const v = req.headers.get(h); if (v) headers[h] = v; }
    const next = fetch(`${SUPABASE_URL}/functions/v1/redact-manifest-sheet`, {
      method: "POST",
      headers,
      body: JSON.stringify({ limit, chain: chain + 1 }),
    }).then((r) => r.body?.cancel()).catch(() => {});
    // @ts-ignore: EdgeRuntime is provided by the Supabase Edge runtime. It keeps the request alive after this response.
    EdgeRuntime.waitUntil(next);
    chained = true;
  }

  return json({ processed: targets.length, generated, errors: errors.map((e) => e.manifest_id), chain, chained });
});
