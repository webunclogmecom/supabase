import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { arrowPath, rotateAnnotations, type Annotation, type MapArrow, type MapPin, type PhotoEdit } from "@/lib/access-pdf-types";
import { formatDateET } from "@/lib/format";
import { loadGoogleMaps } from "@/lib/google-maps";
import { normalizePins, pinEntries, pinLabel, type MapPins } from "@/lib/site-map-pins";
import { todayHours, watchToday } from "@/lib/today";
import { PhotoFrame } from "@/components/MarkedImage";
import { ZoomStage } from "@/components/ZoomStage";
import { useSharper, type Sharper } from "@/lib/zoom";

const TITLE_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI Variable Display", "Segoe UI", Roboto, sans-serif';
const TEXT_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", Roboto, sans-serif';

// ---------- Props ----------

export type DriverPageSection = "access" | "grease_trap" | "lift_station" | "water_tank" | "job";

export type DriverPagePhoto = {
  photo_id: string | number;
  section: DriverPageSection;
  note: string | null;
  marks: Annotation[] | null;
  /** turned, brighter, sharper: kept with the page, the photo itself is not changed (Trello #284) */
  edit?: PhotoEdit | null;
  rot: number | null;
  rot_now: number | null;
  url: string;
  thumb: string | null;
  /** A sharper copy, for when the photo is brought close (Trello #287); without it the photo is the same, only bigger. */
  sharp?: Sharper;
  /** Which grease trap it shows (none = all of them), and whether it is that trap's plate (Fred, 2026-12-18). */
  trap?: number | null;
  plate?: boolean | null;
};

/** One grease trap: what its plate says and its size (Fred, 2026-12-18: "that information I also want to be shown there"). */
export type DriverPageTrap = { model?: string | null; l?: number | null; w?: number | null; h?: number | null; gallons?: number | null };

type Val = string | number | boolean | null | undefined;

/** Access + equipment facts. Every key is optional; a missing key is not shown. */
export type DriverPageFacts = {
  key_tag?: Val;
  gt_systems?: Val;
  gallons?: Val;
  manholes?: Val;
  cleanouts?: Val;
  sample_ports?: Val;
  lift_stations?: Val;
  water_tanks?: Val;
  water_tank_capacity?: Val;
  gate?: Val;
  gate_code?: Val;
  how_access?: Val;
  lock_box_code?: Val;
  key_instruction?: Val;
  alarm?: Val;
  alarm_instruction?: Val;
  equipment_where?: Val;
  access_point?: Val;
  light_switches?: Val;
  obstacles?: Val;
  [k: string]: unknown;
};

export type DriverPageContact = { name?: string | null; role?: string | null; phone?: string | null };

export type DriverPageSiteMap = {
  pins?: MapPins | null;
  arrows?: MapArrow[] | null;
};

export type DriverPageData = {
  property: {
    name: string | null;
    address: string | null;
    city: string | null;
    lat: number | null;
    lng: number | null;
    client_code: string | null;
    client_name: string | null;
  };
  version: number | null;
  approved_at: string | null;
  approved_by: string | null;
  content: {
    facts?: DriverPageFacts | null;
    hours?: unknown;
    notes?: string | null;
    contacts?: DriverPageContact[] | null;
    site_map?: DriverPageSiteMap | null;
    include_map?: boolean | null;
    traps?: DriverPageTrap[] | null;
  };
};

const SECTIONS: { key: DriverPageSection; title: string }[] = [
  { key: "access", title: "Access photos" },
  { key: "grease_trap", title: "Grease trap" },
  { key: "lift_station", title: "Lift station" },
  { key: "water_tank", title: "Water tank" },
  { key: "job", title: "Job pictures" },
];

// ---------- helpers ----------

const has = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== "";
const text = (v: unknown) => String(v);
function yesNo(v: unknown): string {
  if (typeof v === "boolean") return v ? "Yes" : "No";
  const s = String(v).trim().toLowerCase();
  if (["yes", "true", "y", "1"].includes(s)) return "Yes";
  if (["no", "false", "n", "0"].includes(s)) return "No";
  return String(v);
}
const dirHref = (p: MapPin) => `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`;
const validPin = (p: unknown): p is MapPin =>
  !!p && typeof (p as MapPin).lat === "number" && typeof (p as MapPin).lng === "number";

// Equipment shows only what is on site (Serena, Trello #259): a count above 0 is a short chip in today's words, a 0 is named
// in one grey "Not on site" line, an empty answer is not known and stays hidden, as before.
const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const EQUIP: { key: string; label: string; chip: (n: number) => string; zero?: string }[] = [
  { key: "gt_systems", label: "Grease trap systems", chip: (n) => plural(n, "grease trap system", "grease trap systems"), zero: "grease trap systems" },
  { key: "gallons", label: "Total capacity", chip: (n) => `${n.toLocaleString("en-US")} gal` },
  { key: "manholes", label: "Manholes", chip: (n) => plural(n, "manhole", "manholes"), zero: "manholes" },
  { key: "cleanouts", label: "Clean outs", chip: (n) => plural(n, "clean out", "clean outs"), zero: "clean outs" },
  { key: "sample_ports", label: "Sample ports", chip: (n) => plural(n, "sample port", "sample ports"), zero: "sample ports" },
  { key: "lift_stations", label: "Lift stations", chip: (n) => plural(n, "lift station", "lift stations"), zero: "lift stations" },
  { key: "water_tanks", label: "Water tanks", chip: (n) => plural(n, "water tank", "water tanks"), zero: "water tanks" },
  { key: "water_tank_capacity", label: "Water tank capacity", chip: (n) => `${n.toLocaleString("en-US")} gal water tank` },
];
const count = (v: unknown): number | null => {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim().replace(/,/g, "") : "";
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : null;
};

/** "GB-75 · 125 gal · 48 x 24 x 36 in": what is known of one grease trap, "" when nothing is. */
const trapLine = (t: DriverPageTrap, gallons = true) =>
  [has(t.model) && text(t.model), gallons && t.gallons && `${t.gallons.toLocaleString("en-US")} gal`, t.l && t.w && t.h && `${t.l} x ${t.w} x ${t.h} in`].filter(Boolean).join(" · ");
/** The photos by part, in the order the page shows them. With two or more grease traps (Fred's pick D1, 2026-12-18) the photos of all
 *  of them come first, then each trap's own, under its title. A plate comes last: the lids are what a driver looks for. */
type PhotoPart = { key: string; title: string; trap?: number; photos: DriverPagePhoto[] };
function partsOf(photos: DriverPagePhoto[], traps: number): PhotoPart[] {
  const plateLast = (list: DriverPagePhoto[]) => [...list.filter((p) => !p.plate), ...list.filter((p) => p.plate)];
  return SECTIONS.flatMap<PhotoPart>((s) => {
    const own = photos.filter((p) => p.section === s.key);
    if (s.key !== "grease_trap") return [{ ...s, photos: own }];
    if (traps < 2) return [{ ...s, photos: plateLast(own) }];
    const trapOf = (p: DriverPagePhoto) => (p.trap && p.trap <= traps ? p.trap : 0);
    return [
      { key: s.key, title: "All the grease traps", photos: own.filter((p) => !trapOf(p)) },
      ...Array.from({ length: traps }, (_, i) => ({ key: `grease_trap_${i + 1}`, title: `Grease trap ${i + 1}`, trap: i + 1, photos: plateLast(own.filter((p) => trapOf(p) === i + 1)) })),
    ];
  });
}

// ---------- Page ----------

type Item = { id: string; title: string; at: number; of: number; url: string; thumb: string; sharp?: Sharper; note: string; marks: Annotation[]; edit: PhotoEdit | null };

export function DriverPage({
  page,
  photos,
  signFailures = 0,
  onPhotoError,
}: {
  page: DriverPageData;
  photos: DriverPagePhoto[];
  signFailures?: number;
  onPhotoError?: () => void;
}) {
  const { property, content } = page;
  const facts = content.facts ?? {};
  const pins = normalizePins(content.site_map?.pins);
  const gt = pins.gt ?? null;
  const truck = pins.truck ?? null;
  const arrows = (content.site_map?.arrows ?? []).filter((a) => arrowPath(a).length >= 2);
  const showMap = content.include_map !== false && (pinEntries(pins).length > 0 || arrows.length > 0);
  // Today's hours only (Fred and Serena, Dec 1): the phone's date in Eastern time, worked out again when it turns.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => watchToday(() => setNow(new Date())), []);
  const today = todayHours(content.hours, now);
  const [weekOpen, setWeekOpen] = useState(false);
  const contacts = (content.contacts ?? []).filter((c) => c && (has(c.name) || has(c.phone)));
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  const traps = content.traps ?? [];
  const sections = useMemo(
    () =>
      partsOf(photos, traps.length).map((s) => ({
        ...s,
        items: s.photos
          .map<Item>((p, i, all) => {
            const marks = p.marks ?? [];
            const diff = (p.rot_now ?? 0) - (p.rot ?? 0);
            return {
              id: String(p.photo_id),
              title: s.title,
              at: i + 1,
              of: all.length,
              url: p.url,
              thumb: p.thumb || p.url,
          sharp: p.sharp,
              note: p.note ?? "",
              marks: diff ? rotateAnnotations(marks, diff) : marks,
              edit: p.edit ?? null,
            };
          }),
      })).filter((s) => s.items.length > 0),
    [photos, traps.length],
  );
  const allItems = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const openPhoto = (it: Item) => setOpenIndex(allItems.indexOf(it));
  const accessPhotos = sections.find((s) => s.key === "access");
  const gtPhotos = sections.find((s) => s.key === "grease_trap");
  // a grease trap nothing is known of is not shown; with only one, its gallons are already the chip above
  const oneTrap = traps.length === 1 ? trapLine(traps[0], false) : "";
  const trapParts = traps.length < 2 ? [] : traps.map((t, i) => ({ n: i + 1, line: trapLine(t), photos: sections.find((s) => s.trap === i + 1) })).filter((t) => t.line || t.photos);

  const addressLine = (() => {
    const a = has(property.address) ? String(property.address) : "";
    if (!has(property.city)) return a;
    const c = String(property.city).trim();
    return a.toLowerCase().includes(c.toLowerCase()) ? a : a ? `${a}, ${c}` : c;
  })();
  const heading = [property.client_code, property.client_name].filter(has).join(" · ");
  const addressHref = addressLine
    ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addressLine)}`
    : null;
  const directionsTarget = truck
    ? { kind: "truck" as const, href: dirHref(truck), name: "Directions to the truck spot" }
    : gt
      ? { kind: "gt" as const, href: dirHref(gt), name: "Directions to the grease trap" }
      : addressHref
        ? { kind: "address" as const, href: addressHref, name: "Directions to the address" }
        : null;

  const accessRows: [string, ReactNode][] = [];
  if (has(facts.key_tag)) accessRows.push(["Key tag", <Code key="kt">{text(facts.key_tag)}</Code>]);
  if (has(facts.gate)) accessRows.push(["Gate", yesNo(facts.gate)]);
  if (has(facts.gate_code)) accessRows.push(["Gate code", <Code key="g">{text(facts.gate_code)}</Code>]);
  if (has(facts.how_access)) accessRows.push(["How we get in", text(facts.how_access)]);
  if (has(facts.lock_box_code)) accessRows.push(["Lock box code", <Code key="l">{text(facts.lock_box_code)}</Code>]);
  if (has(facts.key_instruction)) accessRows.push(["Key instructions", text(facts.key_instruction)]);
  if (has(facts.alarm)) accessRows.push(["Alarm", yesNo(facts.alarm)]);
  if (has(facts.alarm_instruction)) accessRows.push(["Alarm instructions", text(facts.alarm_instruction)]);
  if (has(facts.equipment_where)) accessRows.push(["Where the equipment is", text(facts.equipment_where)]);
  if (has(facts.access_point)) accessRows.push(["Best way in", text(facts.access_point)]);
  if (has(facts.light_switches)) accessRows.push(["Light switches", text(facts.light_switches)]);
  if (has(facts.obstacles)) accessRows.push(["Obstacles", text(facts.obstacles)]);

  const onSite: { key: string; text: string }[] = [];
  const notOnSite: string[] = [];
  for (const e of EQUIP) {
    const v = facts[e.key];
    if (!has(v)) continue;
    const n = count(v);
    if (n === null) onSite.push({ key: e.key, text: `${e.label}: ${text(v)}` }); // not a count: shown as written, as before
    else if (n > 0) onSite.push({ key: e.key, text: e.chip(n) });
    else if (e.zero) notOnSite.push(e.zero);
  }

  return (
    <div data-site-file className="@container min-h-screen overflow-x-clip bg-dp-bg text-dp-ink" style={{ fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif" }}>
      <div
        data-sf-column
        className={showMap
          ? "mx-auto w-full max-w-[680px] space-y-3 px-3 pb-10 pt-4 @min-[640px]:px-4 @min-[1024px]:grid @min-[1024px]:max-w-[1100px] @min-[1024px]:grid-cols-[460px_minmax(0,1fr)] @min-[1024px]:items-start @min-[1024px]:gap-x-5 @min-[1024px]:gap-y-3 @min-[1024px]:space-y-0"
          : "mx-auto w-full max-w-[680px] space-y-3 px-3 pb-10 pt-4 @min-[640px]:px-4"}
      >
        <header className="px-1 pb-1 @min-[1024px]:col-span-2">
          <div className="text-[11px] font-bold uppercase tracking-[0.14em] text-dp-orange" style={{ fontFamily: TEXT_FONT }}>UnclogMe · Site file</div>
          {heading && <h1 className="mt-1 break-words text-2xl font-semibold leading-tight pointer-fine:@min-[900px]:text-xl" style={{ fontFamily: TITLE_FONT }}>{heading}</h1>}
          {has(property.name) && property.name !== property.client_name && (
            <div className="mt-0.5 break-words text-base font-semibold">{property.name}</div>
          )}
          {addressLine && <div className="mt-0.5 break-words text-[15px] text-dp-muted">{addressLine}</div>}
          {page.approved_at === null ? (
            <div className="mt-2 text-[13px] font-semibold text-dp-muted">Not approved yet</div>
          ) : has(page.approved_by) ? (
            <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-dp-green-pale px-3 py-1 text-[13px] font-semibold text-dp-green">
              <span aria-hidden>✓</span>
              Checked by {page.approved_by}
              {` on ${formatDateET(page.approved_at)}`}
            </div>
          ) : null}
        </header>

        {/* The Today strip (D3): today's window and Directions together. Under the title on a phone; on a laptop it opens
            the right column, the map held at the left. */}
        {(today || directionsTarget) && (
          <section data-sf-today className="rounded-2xl border border-dp-line bg-dp-card p-4 shadow-[0_1px_2px_rgba(24,24,27,0.05)] @min-[1024px]:col-start-2 @min-[1024px]:row-start-2">
            {today && (
              <>
                <div className="flex items-center gap-2 text-[13px] font-semibold text-dp-muted">
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-dp-orange" />
                  Today, {today.dayName} {today.dateLabel}
                </div>
                {today.lines.length === 0 ? (
                  <div className="mt-1">
                    <div className="text-[24px] font-bold leading-tight text-dp-reject" style={{ fontFamily: TITLE_FONT }}>No access today</div>
                    {today.next && <div className="mt-0.5 text-[15px] text-dp-muted">Next: {today.next}</div>}
                  </div>
                ) : (
                  <div className="mt-1 space-y-1">
                    {today.lines.map((l) => (
                      <div key={l.text}>
                        <div className="text-[24px] font-bold leading-tight" style={{ fontFamily: TITLE_FONT }}>{l.text}</div>
                        {l.sub && <div className="text-[14px] text-dp-muted">{l.sub}</div>}
                      </div>
                    ))}
                    {today.next && <div className="pt-1 text-[14px] text-dp-muted">No access tonight. Next: {today.next}</div>}
                  </div>
                )}
              </>
            )}
            {directionsTarget && (
              <div className={today ? "mt-3 flex" : "flex"}>
                <DirectionsButton target={directionsTarget} />
              </div>
            )}
            {today && (
              <>
                <div className="mt-1">
                  <button type="button" onClick={() => setWeekOpen((o) => !o)} aria-expanded={weekOpen} className="mt-1 inline-flex min-h-11 items-center gap-1.5 text-[15px] font-semibold text-dp-link">
                    {weekOpen ? "Hide the week" : "See every day"}
                    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={weekOpen ? "rotate-180" : ""}><path d="m6 9 6 6 6-6" /></svg>
                  </button>
                </div>
                {weekOpen && (
                  <dl className="mt-2 divide-y divide-dp-line border-t border-dp-line">
                    {today.week.map((h) => (
                      <Row key={h.day} label={h.day}>
                        <span className="inline-flex items-center gap-2">
                          <span className={h.text === "No access" ? "text-dp-muted" : ""}>{h.text}</span>
                          {h.isToday && (
                            <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-dp-orange-dark">
                              <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-dp-orange" />
                              today
                            </span>
                          )}
                        </span>
                      </Row>
                    ))}
                  </dl>
                )}
              </>
            )}
          </section>
        )}

        {showMap && (
          <div data-sf-left className="@min-[1024px]:sticky @min-[1024px]:top-4 @min-[1024px]:col-start-1 @min-[1024px]:row-span-2 @min-[1024px]:row-start-2">
            <div data-sf-map className="relative isolate">
              <DriverMap
                center={property.lat != null && property.lng != null ? { lat: property.lat, lng: property.lng } : (gt ?? truck ?? arrowPath(arrows[0])[0])}
                pins={pins}
                arrows={arrows}
              />
            </div>
          </div>
        )}

        <div data-sf-cards className="space-y-3 @min-[1024px]:col-start-2 @min-[1024px]:row-start-3">
          {(accessPhotos || accessRows.length > 0 || has(content.notes)) && (
          <Card title="Access">
            {accessPhotos && <LeadPhotos section={accessPhotos} onOpen={openPhoto} onPhotoError={onPhotoError} />}
            {accessRows.length > 0 && (
              <dl className={accessPhotos ? "mt-2 divide-y divide-dp-line" : "divide-y divide-dp-line"}>
                {accessRows.map(([k, v]) => (
                  <Row key={k} label={k}>
                    {v}
                  </Row>
                ))}
              </dl>
            )}
            {has(content.notes) && (
              <div className={accessPhotos || accessRows.length > 0 ? "mt-3 border-t border-dp-line pt-3" : ""}>
                <div className="text-[13px] font-semibold text-dp-muted">Notes</div>
                <p className="mt-1 whitespace-pre-line break-words text-[15px] leading-relaxed">{text(content.notes)}</p>
              </div>
            )}
          </Card>
          )}

          {(gtPhotos || trapParts.length > 0 || oneTrap || onSite.length > 0 || notOnSite.length > 0) && (
          <Card title="Grease trap">
            {/* the chips first, right under the title (Fred, 2026-12-15: "move those chips to be below the Grease Trap title") */}
            {onSite.length > 0 && (
              <ul className={gtPhotos || oneTrap ? "mb-3 flex flex-wrap gap-2" : "flex flex-wrap gap-2"}>
                {onSite.map((e) => (
                  <li key={e.key} className="rounded-full border border-dp-line bg-dp-bg px-3 py-1.5 text-[15px] font-semibold">{e.text}</li>
                ))}
              </ul>
            )}
            {oneTrap && <p data-sf-trap-line className={`-mt-0.5 break-words text-[15px] text-dp-muted ${gtPhotos ? "mb-2.5" : ""}`}>{oneTrap}</p>}
            {gtPhotos && <LeadPhotos section={gtPhotos} onOpen={openPhoto} onPhotoError={onPhotoError} />}
            {trapParts.map((t, i) => (
              <div key={t.n} data-sf-trap={t.n} className={i || gtPhotos || onSite.length ? "mt-4 border-t border-dp-line pt-3.5" : ""}>
                <h3 className="flex items-center gap-2 text-[16px] font-semibold" style={{ fontFamily: TITLE_FONT }}>
                  <span aria-hidden="true" className="rounded-full bg-dp-ink px-2 py-0.5 text-[12px] font-bold text-white">GT{t.n}</span>
                  Grease trap {t.n}
                </h3>
                {t.line && <p data-sf-trap-line className="mt-1 break-words text-[15px] text-dp-muted">{t.line}</p>}
                {t.photos && <div className="mt-2.5"><LeadPhotos section={t.photos} onOpen={openPhoto} onPhotoError={onPhotoError} /></div>}
              </div>
            ))}
            {notOnSite.length > 0 && <p className="mt-2 text-[13px] leading-snug text-dp-muted">Not on site: {notOnSite.join(", ")}</p>}
          </Card>
          )}

          {contacts.length > 0 && (
          <Card title="Contacts">
            <ul className="divide-y divide-dp-line">
              {contacts.map((c, i) => {
                const tel = has(c.phone) ? String(c.phone).replace(/[^\d+ ]/g, "").trim() : "";
                const contactName = has(c.name) ? String(c.name).trim() : "";
                const callLabel = contactName ? `Call ${contactName}` : "Call";
                return (
                  <li key={i} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      {has(c.name) && <div className="break-words font-semibold">{c.name}</div>}
                      {has(c.role) && <div className="break-words text-[13px] text-dp-muted">{c.role}</div>}
                    </div>
                    {tel && (
                      <a
                        href={`tel:${tel}`}
                        aria-label={callLabel}
                        title={callLabel}
                        data-sf-call
                        className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#1A73E8] text-white hover:bg-[#1967D2]"
                      >
                        <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M20.01 15.38c-1.23 0-2.42-.2-3.53-.56a.98.98 0 0 0-1.01.24l-1.57 1.97c-2.83-1.35-5.48-3.9-6.89-6.83l1.95-1.66c.27-.28.35-.67.24-1.02-.37-1.11-.56-2.3-.56-3.53 0-.54-.45-.99-.99-.99H4.19C3.65 3 3 3.24 3 3.99 3 13.28 10.73 21 20.01 21c.71 0 .99-.63.99-1.18v-3.45c0-.54-.45-.99-.99-.99z" /></svg>
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
          )}

          {signFailures > 0 && (
          <div className="rounded-2xl border border-dp-line bg-dp-orange-pale px-4 py-3 text-[14px] text-dp-ink">
            {signFailures === 1 ? "1 photo could not load right now." : `${signFailures} photos could not load right now.`}
          </div>
          )}

          {sections.filter((s) => s !== accessPhotos && s !== gtPhotos && !s.trap).map((s) => (
          <Card key={s.key} title={s.title}>
            <ol className="grid grid-cols-2 gap-2.5">
              {s.items.map((it, i) => (
                <li key={it.id} className="min-w-0">
                  <button
                    type="button"
                    onClick={() => openPhoto(it)}
                    aria-label={`Open ${s.title} photo ${i + 1}`}
                    className="relative block aspect-[4/3] w-full overflow-hidden rounded-xl bg-dp-bg"
                  >
                    <PhotoFrame src={it.thumb} marks={it.marks} edit={it.edit} loading="lazy" onError={onPhotoError} className="h-full w-full" />
                    <PhotoNumber n={i + 1} />
                  </button>
                  {it.note && (
                    <p className="mt-1.5 whitespace-pre-line break-words text-[13px] leading-snug text-dp-muted">{it.note}</p>
                  )}
                </li>
              ))}
            </ol>
          </Card>
          ))}
        </div>

        <p data-sf-footer className="pt-2 text-center text-[12px] text-dp-muted @min-[1024px]:col-span-2">
          UnclogMe · Site file.
        </p>
      </div>

      {openIndex !== null && allItems[openIndex] && (
        <PhotoLightbox
          items={allItems}
          index={openIndex}
          onIndexChange={setOpenIndex}
          onClose={() => setOpenIndex(null)}
          onPhotoError={onPhotoError}
        />
      )}
    </div>
  );
}

// ---------- small pieces ----------

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-dp-line bg-dp-card p-4">
      <h2 className="mb-2 text-[17px] font-semibold pointer-fine:@min-[900px]:text-[15px]" style={{ fontFamily: TITLE_FONT }}>{title}</h2>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 py-2.5 @min-[640px]:flex-row @min-[640px]:items-baseline @min-[640px]:gap-4">
      <dt className="shrink-0 text-[13px] font-semibold text-dp-muted @min-[640px]:w-44">{label}</dt>
      <dd className="min-w-0 whitespace-pre-line break-words text-[15px]">{children}</dd>
    </div>
  );
}

function Code({ children }: { children: ReactNode }) {
  return <span className="break-all font-mono text-[26px] font-bold tracking-wider pointer-fine:@min-[900px]:text-lg pointer-fine:@min-[900px]:font-semibold pointer-fine:@min-[900px]:tracking-wide">{children}</span>;
}

// The first photo large with its note under it, the others small and numbered on; a small photo's note shows in the viewer.
/** A small dark square: with the marks in sight, an orange number in a circle reads as a numbered point. */
function PhotoNumber({ n, small }: { n: number; small?: boolean }) {
  return <span className={small ? "absolute left-1 top-1 rounded bg-black/75 px-1 text-[11px] font-bold leading-4 text-white" : "absolute left-2 top-2 rounded bg-black/75 px-1.5 py-0.5 text-[12px] font-bold text-white"}>{n}</span>;
}

function LeadPhotos({ section, onOpen, onPhotoError }: { section: { title: string; items: Item[] }; onOpen: (it: Item) => void; onPhotoError?: () => void }) {
  const [first, ...rest] = section.items;
  return (
    <div>
      <button type="button" onClick={() => onOpen(first)} aria-label={`Open ${section.title} photo 1`} className="relative block aspect-[4/3] w-full overflow-hidden rounded-xl bg-dp-bg">
        <PhotoFrame src={first.thumb} marks={first.marks} edit={first.edit} loading="lazy" onError={onPhotoError} className="h-full w-full" />
        <PhotoNumber n={1} />
        {rest.length > 0 && <span className="absolute bottom-2 right-2 rounded-full bg-black/65 px-2.5 py-1 text-[12px] font-semibold text-white">1 of {section.items.length}</span>}
      </button>
      {first.note && <p className="mt-1.5 whitespace-pre-line break-words text-[13px] leading-snug text-dp-muted">{first.note}</p>}
      {rest.length > 0 && (
        <ol className="mt-2 grid grid-cols-4 gap-1.5">
          {rest.map((it, i) => (
            <li key={it.id} className="min-w-0">
              <button type="button" onClick={() => onOpen(it)} aria-label={`Open ${section.title} photo ${i + 2}`} className="relative block aspect-square w-full overflow-hidden rounded-lg bg-dp-bg">
                <PhotoFrame src={it.thumb} marks={it.marks} edit={it.edit} mini minR={9} loading="lazy" onError={onPhotoError} className="h-full w-full" />
                <PhotoNumber n={i + 2} small />
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function DirectionsButton({ target }: { target: { kind: "truck" | "gt" | "address"; href: string; name: string } }) {
  return (
    <a
      href={target.href}
      target="_blank"
      rel="noreferrer"
      aria-label={target.name}
      title={target.name}
      data-sf-directions={target.kind}
      style={{ fontFamily: TEXT_FONT }}
      className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-full bg-[#1A73E8] pl-[22px] pr-[22px] text-[16px] font-semibold text-white hover:bg-[#1967D2] @min-[768px]:min-h-12 @min-[768px]:w-auto @min-[768px]:pl-[18px] @min-[768px]:pr-6 pointer-fine:@min-[900px]:min-h-11 pointer-fine:@min-[900px]:text-sm"
    >
      <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="22" height="22" className="shrink-0"><path fill="currentColor" fillRule="evenodd" d="M21.71 11.29l-9-9c-.39-.39-1.02-.39-1.41 0l-9 9c-.39.39-.39 1.02 0 1.41l9 9c.39.39 1.02.39 1.41 0l9-9c.39-.38.39-1.01 0-1.41zM14 14.5V12h-4v3H8v-4c0-.55.45-1 1-1h5V7.5l3.5 3.5-3.5 3.5z" /></svg>
      <span>Directions</span>
    </a>
  );
}

// ---------- Lightbox ----------

/** One photo, large (Trello #284, pick V1): the part of the Site file big on top, the note and the arrows under the photo so nothing
 *  covers a sign, and every photo small at the bottom, a line between the parts. A swipe goes on; two fingers or a double tap go closer
 *  (ZoomStage, Trello #287). */
function PhotoLightbox({
  items,
  index,
  onIndexChange,
  onClose,
  onPhotoError,
}: {
  items: Item[];
  index: number;
  onIndexChange: (i: number) => void;
  onClose: () => void;
  onPhotoError?: () => void;
}) {
  const go = (delta: number) => onIndexChange((index + delta + items.length) % items.length);
  const closeRef = useRef<HTMLButtonElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [shape, setShape] = useState<{ id: string; ratio: number } | null>(null);
  const item = items[index];
  const ratio = shape?.id === item?.id ? shape.ratio : null;
  const [sharp, closer] = useSharper(item.id, item.sharp);

  const view = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Tab" && view.current) {
        const all = [...view.current.querySelectorAll<HTMLElement>("button:not([disabled])")].filter((b) => !b.classList.contains("invisible"));
        if (all.length) {
          const i = all.indexOf(document.activeElement as HTMLElement), next = e.shiftKey ? (i <= 0 ? all.length - 1 : i - 1) : i === all.length - 1 ? 0 : i + 1;
          e.preventDefault();
          all[next].focus();
        }
      }
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") go(1);
      if (e.key === "ArrowLeft") go(-1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  useEffect(() => {
    // the page behind stays still, and a swipe is never the browser's own Back
    const root = document.documentElement.style, body = document.body.style, was = [body.overflow, root.overscrollBehavior], opener = document.activeElement as HTMLElement | null;
    body.overflow = "hidden";
    root.overscrollBehavior = "none";
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      [body.overflow, root.overscrollBehavior] = was;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    strip.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [index]);
  if (typeof document === "undefined") return null;
  const round = "grid h-12 w-12 shrink-0 place-items-center rounded-full bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white";
  const arrow = (d: 1 | -1) => (
    <button type="button" aria-label={d < 0 ? "Previous photo" : "Next photo"} onClick={() => go(d)} className={`${round} ${items.length > 1 ? "" : "invisible"}`}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d={d < 0 ? "m15 18-6-6 6-6" : "m9 18 6-6-6-6"} /></svg>
    </button>
  );

  return createPortal(
    <div ref={view} className="fixed inset-0 z-50 flex flex-col bg-black text-white" role="dialog" aria-modal="true" aria-label={`${item.title}, photo ${item.at} of ${item.of}`} data-lightbox style={{ fontFamily: TEXT_FONT }}>
      <div className="mx-auto flex w-full max-w-3xl shrink-0 items-start justify-between gap-3 px-4 pb-2 pt-3">
        <div className="min-w-0">
          <h2 className="text-[26px] font-bold leading-tight" style={{ fontFamily: TITLE_FONT }}>{item.title}</h2>
          <p className="text-[16px] font-medium text-white/75">Photo {item.at} of {item.of}</p>
        </div>
        <button ref={closeRef} type="button" onClick={onClose} aria-label="Close" className={round}>
          <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
        </button>
      </div>
      <ZoomStage ratio={ratio} photoKey={item.id} onSwipe={items.length > 1 ? go : undefined} onCloser={closer} className="min-h-0 flex-1">
        <PhotoFrame key={item.id + item.url} src={sharp ?? item.url} alt={`${item.title}, photo ${item.at}`} marks={item.marks} edit={item.edit} blur={false} minR={13} onError={onPhotoError} onRatio={(r) => setShape({ id: item.id, ratio: r })} className="h-full w-full" />
      </ZoomStage>
      <div className="mx-auto flex w-full max-w-3xl shrink-0 items-center gap-2 px-3 pt-2.5">
        {arrow(-1)}
        <p className="max-h-[22vh] min-w-0 flex-1 overflow-y-auto whitespace-pre-line break-words text-center text-[16px] leading-snug text-white/90">{item.note}</p>
        {arrow(1)}
      </div>
      <div ref={strip} className="mx-auto flex w-full max-w-3xl shrink-0 gap-1.5 overflow-x-auto px-3 pb-4 pt-2.5">
        {items.length > 1 && items.map((x, i) => (
          <span key={x.id} className="flex shrink-0 items-center gap-1.5">
            {i > 0 && items[i - 1].title !== x.title && <span aria-hidden="true" className="mx-0.5 h-9 w-px bg-white/30" />}
            <button type="button" aria-label={`${x.title}, photo ${x.at}`} aria-current={i === index ? "true" : undefined} onClick={() => onIndexChange(i)} className={`block h-[54px] w-[54px] overflow-hidden rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-white ${i === index ? "border-[3px] border-dp-orange" : "opacity-65"}`}>
              <PhotoFrame src={x.thumb} marks={x.marks} edit={x.edit} mini minR={7} loading="lazy" onError={onPhotoError} className="h-full w-full" />
            </button>
          </span>
        ))}
      </div>
    </div>,
    document.body,
  );
}

// ---------- Map ----------

const TRUCK_PATH =
  "M2 4h12v11H2z M14 8h5.2l2.8 3.6V15h-8z M4 16a2 2 0 1 0 4 0a2 2 0 1 0-4 0z M15 16a2 2 0 1 0 4 0a2 2 0 1 0-4 0z";

function DriverMap({
  center,
  pins,
  arrows,
}: {
  center: MapPin;
  pins: MapPins;
  arrows: MapArrow[];
}) {
  const divRef = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Google calls this when the key is refused (e.g. wrong domain).
    (window as any).gm_authFailure = () => {
      if (!cancelled) setFailed(true);
    };
    loadGoogleMaps()
      .then(() => {
        if (cancelled || !divRef.current) return;
        const g = window.google.maps;
        const map = new g.Map(divRef.current, {
          center,
          zoom: 19,
          maxZoom: 21,
          mapTypeId: "satellite",
          tilt: 0,
          streetViewControl: false,
          fullscreenControl: true,
          mapTypeControl: false,
          gestureHandling: "greedy",
        });
        const pts: MapPin[] = [];
        for (const [key, point] of pinEntries(pins)) {
          pts.push(point);
          new g.Marker({
            map, position: point, title: pinLabel(key),
            label: { text: pinLabel(key), color: "white", fontWeight: "bold", fontSize: "11px" },
            icon: key.startsWith("gt")
              ? { path: g.SymbolPath.CIRCLE, scale: 14, fillColor: "#ef4444", fillOpacity: 1, strokeColor: "white", strokeWeight: 2 }
              : { path: TRUCK_PATH, scale: 1.6, fillColor: "#ff6a00", fillOpacity: 1, strokeColor: "white", strokeWeight: 1.5, anchor: new g.Point(12, 18), labelOrigin: new g.Point(8, 9.6) },
          });
        }
        for (const a of arrows) {
          const path = arrowPath(a);
          if (path.length < 2) continue;
          pts.push(...path);
          new g.Polyline({
            map,
            path,
            strokeColor: "#ff6a00",
            strokeOpacity: 1,
            strokeWeight: 5,
            icons: [
              {
                icon: { path: g.SymbolPath.FORWARD_CLOSED_ARROW, scale: 4, fillColor: "#ff6a00", fillOpacity: 1, strokeColor: "#ffffff", strokeWeight: 1 },
                offset: "100%",
              },
            ],
          });
        }
        if (pts.length >= 1) {
          const b = new g.LatLngBounds();
          pts.forEach((p) => b.extend(p));
          g.event.addListenerOnce(map, "bounds_changed", () => {
            if (map.getZoom() > 20) map.setZoom(20);
          });
          map.fitBounds(b, 40);
        }
      })
      .catch(() => setFailed(true));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (failed) {
    return (
      <div className="grid h-[280px] place-items-center rounded-2xl border border-dp-line bg-dp-card text-sm text-dp-muted">
        Map unavailable
      </div>
    );
  }
  return <div ref={divRef} className="h-[300px] w-full overflow-hidden rounded-2xl border border-dp-line bg-dp-line @min-[640px]:h-[380px] @min-[1024px]:h-[480px]" />;
}
