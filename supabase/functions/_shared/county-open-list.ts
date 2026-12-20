// Miami-Dade's open-data list of DERM permits ("RER DERM Permit", ArcGIS): what gdo-lookup answers from while the county's
// document server refuses automated requests (Trello #279; since late November 2026 it answers 403 "Cf-Mitigated: challenge").
// The county publishes this list for automated use and it is not behind that check. We never try to get past the check.
//
// It holds, per permit: number, holder, street address (no ZIP, no city), parcel and a status code ("5" = current: 156 of
// our 158 with code 5 had an unexpired date, 2026-11-29). It does NOT hold dates, cleaning frequency, the PDF or its filings.
//
// openList().all(search) takes the same search fields as the county's document server and answers the same row shape, so
// gdo-lookup's search runs on either. The street rules are the Slack @GDO bot's (gdo_bot/county_open_data.py, measured there
// on our 138 active permits): change them in both. No Deno API here, so scripts/checks/gdo_lookup_open_list.mjs runs it in Node.

const LAYER = "https://services.arcgis.com/8Pc9XBTAsYuxx9Ny/arcgis/rest/services/DERMPermit_gdb/FeatureServer/0/query";
const MAX_ROWS = 500;

/** The county (or its open list) gave no usable answer. `blocked`: it refused us as automated traffic. */
export class CountyDown extends Error {
  blocked: boolean;
  constructor(message: string, blocked = false) {
    super(message);
    this.blocked = blocked;
  }
}

export type OpenRow = {
  caseNumber: string; facilityName: string; houseNumber: string; streetName: string; folio: string; current: boolean;
};

// ---------------------------------------------------------------------------------------------------- streets
const SUFFIX: Record<string, string> = {
  AVENUE: "AVE", STREET: "ST", ROAD: "RD", BOULEVARD: "BLVD", DRIVE: "DR", COURT: "CT", PLACE: "PL", TERRACE: "TER",
  HIGHWAY: "HWY", LANE: "LN", PARKWAY: "PKWY", CIRCLE: "CIR", NORTH: "N", SOUTH: "S", EAST: "E", WEST: "W",
  NORTHEAST: "NE", NORTHWEST: "NW", SOUTHEAST: "SE", SOUTHWEST: "SW",
};
const DIRS = new Set(["N", "S", "E", "W", "NE", "NW", "SE", "SW"]);
const TYPES = new Set(["AVE", "ST", "RD", "BLVD", "DR", "CT", "PL", "TER", "HWY", "LN", "PKWY", "CIR", "WAY"]);
const UNITS = new Set(["STE", "SUITE", "UNIT", "APT", "BLDG", "FL", "FLOOR", "FAC", "RM", "ROOM"]);
// Roads the county files under another name, each seen on our own clients.
const ALIASES: [RegExp, string][] = [
  [/\bSUNSET DR\b/g, "SW 72 ST"],
  [/\b(?:N )?KENDALL DR\b/g, "SW 88 ST"],
  [/\bMIRACLE MILE\b/g, "CORAL WAY"],
  [/\bSTATE (?:RD|ROAD) (\d+)\b/g, "SR $1"],
  [/\bU ?S (?:HWY )?(\d+)\b/g, "US $1"],
  [/\bCOUNTY (?:RD|ROAD) (\d+)\b/g, "CR $1"],
];

/** Upper case without accents: "Española" -> "ESPANOLA". */
const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toUpperCase();

/** "Northwest 36th Street" -> dirs NW, name "36", type ST. What follows the street type (city, unit) is dropped. */
export function streetKey(street: string): { dirs: string; name: string; type: string } {
  let s = fold(street).replace(/[^A-Z0-9# ]/g, " ").split(/\s+/).filter(Boolean).map((w) => SUFFIX[w] ?? w).join(" ");
  for (const [re, to] of ALIASES) s = s.replace(re, to);
  let words: string[] = [];
  for (const w of s.split(" ").filter(Boolean)) {
    if (UNITS.has(w) || w.startsWith("#")) break;
    words.push(w.replace(/^(\d+)(ST|ND|RD|TH)$/, "$1"));
  }
  const dirs = new Set<string>();
  while (words.length && DIRS.has(words[0])) dirs.add(words.shift()!);
  let type = "";
  for (let i = 1; i < words.length; i++) {
    if (!TYPES.has(words[i])) continue;
    type = words[i];
    const rest = words.slice(i + 1);
    if (rest.length && TYPES.has(rest[0])) type += " " + rest.shift();   // "NW 7 ST RD" is not "NW 7 ST"
    if (rest.length && DIRS.has(rest[0])) dirs.add(rest[0]);             // "BISCAYNE BLVD N"
    words = words.slice(0, i);
    break;
  }
  // A trailing direction ("BISCAYNE N"), unless it is the street's whole name ("AVENUE E" is street E).
  while (words.length > 1 && DIRS.has(words[words.length - 1]) && !(words.length === 2 && TYPES.has(words[0]))) {
    dirs.add(words.pop()!);
  }
  return { dirs: [...dirs].sort().join(" "), name: words.join(" "), type };
}

/** The same name, and the same direction and type wherever both sides give one. */
export function sameStreet(a: string, b: string): boolean {
  const x = streetKey(a), y = streetKey(b);
  return !!x.name && x.name === y.name && (!x.dirs || !y.dirs || x.dirs === y.dirs) && (!x.type || !y.type || x.type === y.type);
}

/** A house number against the list's, which is a range on about 440 of its 16,132 GDO permits: "6766-70" holds 6766 to 6770,
 *  "2501-2507" holds 2507, "8100-C" is 8100. */
export function houseFits(printed: string, house: string): boolean {
  const m = /^(\d+)(?:-(\w+))?$/.exec(printed), h = Number(house);
  if (!m) return false;
  const last = /^\d+$/.test(m[2] ?? "") ? Number(m[2].length < m[1].length ? m[1].slice(0, -m[2].length) + m[2] : m[2]) : Number(m[1]);
  return h === Number(m[1]) || (h > Number(m[1]) && h <= last);
}

// ---------------------------------------------------------------------------------------------------- the list
const squeeze = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();   // the county writes "9455  HARDING AVE  "

/** The ArcGIS filter of a search, or null when it names nothing to look for (never the whole list). Every value is reduced
 *  to letters, digits and spaces first, so nothing typed can change the filter. */
export function whereOf(over: Record<string, string>): string | null {
  const w: string[] = [];
  const number = (over.caseNumber ?? "").replace(/\D/g, "");
  if (number) w.push(`PERMITNUM='${Number(number)}'`);
  const folio = (over.folio ?? "").replace(/\D/g, "");
  if (folio) w.push(`FOLIO='${folio}'`);
  const house = (over.houseNumber ?? "").replace(/\D/g, "");
  if (house) {
    if (!streetKey(over.line ?? "").name) return null;   // the list has no ZIP: a house number alone is the whole county
    const h = String(Number(house));   // a range is asked by its first or last number; houseFits() then decides
    w.push(`(ADDRESS LIKE '${h} %' OR ADDRESS LIKE '${h}-%' OR ADDRESS LIKE '%-${h} %'${
      h.length > 2 ? ` OR ADDRESS LIKE '${h.slice(0, -2)}%-${h.slice(-2)} %'` : ""})`);
  }
  for (const t of fold(over.facilityName ?? "").replace(/[^A-Z0-9]+/g, " ").split(" ")) {
    if (t.length >= 2) w.push(`FACNAME LIKE '%${t}%'`);
  }
  if (!w.length) return null;
  // caseNumber "" asks for any county permit at the address (gdo-lookup reads only its parcel).
  return (over.caseNumber === "" ? [] : ["PERMITTYPE='GDO'"]).concat(w).join(" AND ");
}

export function openList() {
  let calls = 0;
  async function all(over: Record<string, string>): Promise<{ rows: OpenRow[]; total: number; cut: boolean }> {
    const where = whereOf(over);
    if (!where) return { rows: [], total: 0, cut: false };
    calls++;
    const p = new URLSearchParams({
      where, outFields: "PERMITNUM,PERMITSTAT,FACNAME,ADDRESS,FOLIO", returnGeometry: "false", orderByFields: "OBJECTID",
      resultRecordCount: String(MAX_ROWS), f: "json",
    });
    let j: { features?: { attributes: Record<string, unknown> }[]; exceededTransferLimit?: boolean; error?: { message?: string } };
    try {
      const r = await fetch(`${LAYER}?${p}`, { signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      j = await r.json();
    } catch (e) {
      throw new CountyDown(`open list: ${(e as Error).message}`);
    }
    // ArcGIS answers an error with HTTP 200: only a features list is an answer.
    if (j.error || !Array.isArray(j.features)) throw new CountyDown(`open list: ${j.error?.message ?? "no features list"}`);
    const rows: OpenRow[] = [];
    for (const { attributes: a } of j.features) {
      const n = squeeze(a.PERMITNUM), m = /^(\d\S*)\s+(.+)$/.exec(squeeze(a.ADDRESS));
      if (!/^\d+$/.test(n)) continue;
      if (over.houseNumber && !(m && houseFits(m[1], over.houseNumber) && sameStreet(over.line ?? "", m[2]))) continue;
      rows.push({
        caseNumber: "GDO-" + n.padStart(5, "0"), facilityName: squeeze(a.FACNAME), houseNumber: m?.[1] ?? "",
        streetName: m?.[2] ?? squeeze(a.ADDRESS), folio: squeeze(a.FOLIO), current: squeeze(a.PERMITSTAT) === "5",
      });
    }
    return { rows, total: rows.length, cut: j.exceededTransferLimit === true };
  }
  return { all, calls: () => calls, open: true };
}

/** The county's own search for one permit, which a person opens in a normal browser. */
export const countyLink = (countyNumber: string) =>
  `https://ecmrer.miamidade.gov/document-search?caseNumber=${encodeURIComponent(countyNumber)}&documentType=OPERATING%20PERMIT`;

/** The county's own search for every permit at an address ("2885 NW 36 ST"): its number search misses some older permits
 *  (the Slack bot's rule, gdo_bot/county_open_data.py derm_address_link). Null when there is no house number or street. */
export function countyAddressLink(address: string): string | null {
  const m = /^\s*(\d+)(?:-\w+)?\s+(.+)$/.exec(address), k = streetKey(m?.[2] ?? "");
  if (!m || !k.name) return null;
  const q = [`houseNumber=${m[1]}`, `streetName=${encodeURIComponent(k.name)}`];
  if (k.dirs && !k.dirs.includes(" ")) q.push(`streetDirection=${k.dirs}`);
  return `https://ecmrer.miamidade.gov/document-search?${q.join("&")}&documentType=OPERATING%20PERMIT`;
}
