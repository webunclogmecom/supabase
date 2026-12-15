// Annotation coordinates are stored NORMALIZED (0..1) relative to photo box,
// so they scale correctly between the editor preview and the PDF output.

/** The photo tool offers red, orange, yellow, white and black; blue and green came from today's Annotate tool and, since 2026-12-15,
 *  with brown, are fixed sign colours (Fred: Grease Trap and Manhole green, Cleanout blue, Lift Station brown). A mark keeps its colour. */
export type AnnotationColor = "red" | "blue" | "green" | "yellow" | "orange" | "white" | "black" | "brown";

export const COLOR_HEX: Record<AnnotationColor, string> = {
  red: "#ef4444",
  blue: "#3b82f6",
  green: "#22c55e",
  yellow: "#eab308",
  orange: "#f97316",
  white: "#ffffff",
  black: "#18181b",
  brown: "#92400e",
};

/** A mark's size (pick N): s, m or l; absent = m, so every mark made before is m. */
export type MarkSize = "s" | "m" | "l";
export const MARK_SIZE: Record<MarkSize, number> = { s: 0.7, m: 1, l: 1.45 };

/** Fred, 2026-12-15: "make the icons be resizeable not just with the S|M|L sizes": a sign or a numbered point may carry `scale`, a
 *  factor of the m size from SCALE_MIN to SCALE_MAX, set by dragging its corner; it wins over `size`. A box from today's tool keeps 1. */
export const SCALE_MIN = 0.5;
export const SCALE_MAX = 3;
export function markScale(m: { kind: string; size?: MarkSize; scale?: number }): number {
  if (m.kind === "rect") return 1;
  if (typeof m.scale === "number" && Number.isFinite(m.scale)) return Math.min(SCALE_MAX, Math.max(SCALE_MIN, m.scale));
  return MARK_SIZE[m.size ?? "m"] ?? 1;
}

/** The signs a mark may name (a numbered point is a "circle"). Fred, 2026-12-15: "change Gate name for Sample Port, and Key for
 *  Lift Station": sample_port and lift_station join; key and gate stay so the marks saved with them still draw (the tool no
 *  longer offers them). public.fn_page_content_problem accepts the same list. */
export const SIGN_NAMES = ["grease_trap", "manhole", "cleanout", "sample_port", "lift_station", "truck", "danger", "no_entry", "key", "gate"] as const;
export type SignName = (typeof SIGN_NAMES)[number];

export type CircleAnn = {
  id: string;
  kind: "circle";
  x: number;
  y: number;
  number: number;
  color: AnnotationColor;
  size?: MarkSize;
  /** a free size, a factor of m (markScale) */
  scale?: number;
};

/** cx, cy: the bend point the curve passes through (both or neither); absent = a straight arrow. */
export type ArrowAnn = {
  id: string;
  kind: "arrow";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx?: number;
  cy?: number;
  color: AnnotationColor;
  size?: MarkSize;
};

export type TextAnn = {
  id: string;
  kind: "text";
  x: number;
  y: number;
  text: string;
  color: AnnotationColor;
  size?: MarkSize;
};

export type SignAnn = {
  id: string;
  kind: "sign";
  sign: SignName;
  x: number;
  y: number;
  color: AnnotationColor;
  size?: MarkSize;
  /** a free size, a factor of m (markScale) */
  scale?: number;
};

// Hollow outlined circle (no number, transparent middle) drawn from a bounding box.
export type RingAnn = {
  id: string;
  kind: "ring";
  x: number; // top-left of bbox, normalized
  y: number;
  w: number; // width, normalized
  h: number; // height, normalized
  color: AnnotationColor;
  size?: MarkSize;
};

// Hollow outlined rectangle (transparent middle). Today's Annotate tool made them; the photo tool reads and draws them, never makes one.
export type RectAnn = {
  id: string;
  kind: "rect";
  x: number;
  y: number;
  w: number;
  h: number;
  color: AnnotationColor;
};

export type Annotation = CircleAnn | ArrowAnn | TextAnn | SignAnn | RingAnn | RectAnn;

/** A mark this code can draw: a known kind with its numbers. Anything else (a kind from a newer tool) is skipped, never guessed. */
export function knownMark(a: unknown): a is Annotation {
  if (!a || typeof a !== "object") return false;
  const m = a as Record<string, unknown>;
  const n = (...keys: string[]) => keys.every((k) => typeof m[k] === "number" && Number.isFinite(m[k]));
  if (m.kind === "circle") return n("x", "y");
  if (m.kind === "sign") return n("x", "y") && (SIGN_NAMES as readonly unknown[]).includes(m.sign);
  if (m.kind === "text") return n("x", "y") && typeof m.text === "string";
  if (m.kind === "arrow") return n("x1", "y1", "x2", "y2");
  if (m.kind === "ring" || m.kind === "rect") return n("x", "y", "w", "h");
  return false;
}

/** Signs of one kind on one photo are numbered when there are two or more (Fred, 2026-12-15: "like (GT 1) (GT 2)"), in the
 *  order they were put on the photo. The number of each such sign, by its id; a sign alone of its kind has none. */
export function signNumbers(marks: readonly unknown[]): Map<string, number> {
  const byKind = new Map<string, string[]>();
  for (const m of marks) if (knownMark(m) && m.kind === "sign") byKind.set(m.sign, [...(byKind.get(m.sign) ?? []), m.id]);
  const out = new Map<string, number>();
  for (const ids of byKind.values()) if (ids.length > 1) ids.forEach((id, i) => out.set(id, i + 1));
  return out;
}

/** An arrow's bend point, or null for a straight arrow. */
export function bendOf(a: ArrowAnn): { x: number; y: number } | null {
  return typeof a.cx === "number" && Number.isFinite(a.cx) && typeof a.cy === "number" && Number.isFinite(a.cy) ? { x: a.cx, y: a.cy } : null;
}

// Page layout: US Letter portrait in PDF points (72pt = 1in). jsPDF default.
export const PAGE_W = 612;
export const PAGE_H = 792;
export const PAGE_MARGIN = 24;

export type MapPin = { lat: number; lng: number };

// Directional arrow drawn on the site map (e.g. "drive in this way").
// `points` holds 2+ vertices so an arrow can bend around corners.
// `from`/`to` are legacy two-point arrows kept for older saved data.
export type MapArrow = {
  id: string;
  points?: MapPin[];
  from?: MapPin;
  to?: MapPin;
};

export function arrowPath(a: MapArrow): MapPin[] {
  if (a.points && a.points.length >= 2) return a.points;
  if (a.from && a.to) return [a.from, a.to];
  return [];
}

export type PhotoCategory = "access" | "greaseTrap" | "liftStation" | "waterTank" | "job";

export const PHOTO_CATEGORIES: { key: PhotoCategory; title: string; hint: string }[] = [
  {
    key: "access",
    title: "Access photos",
    hint: "How to get in: entrances, gates, codes, where to park.",
  },
  {
    key: "greaseTrap",
    title: "Grease trap",
    hint: "The trap itself: lids, bolts, chambers, interior condition.",
  },
  {
    key: "liftStation",
    title: "Lift station",
    hint: "The lift station: its access, its control panel and the station itself.",
  },
  {
    key: "waterTank",
    title: "Water tank",
    hint: "The water tank: its capacity plate and the tank itself.",
  },
  {
    key: "job",
    title: "Job pictures & description",
    hint: "Work in progress, cleanouts, jetting, cleanup expectations.",
  },
];

export type SavedSection = "access" | "grease_trap" | "lift_station" | "water_tank" | "job";

/** The ONE place the builder section key maps to the saved section key. */
export function savedSectionKey(c: PhotoCategory): SavedSection {
  if (c === "greaseTrap") return "grease_trap";
  if (c === "liftStation") return "lift_station";
  if (c === "waterTank") return "water_tank";
  return c;
}
export function categoryFromSaved(s: unknown): PhotoCategory {
  return PHOTO_CATEGORIES.find((c) => savedSectionKey(c.key) === s)?.key ?? "access";
}

export type FactValue = string | number | boolean | null;
export type DayKey = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type BuilderHours = Partial<Record<DayKey, { open: string; close: string }>>;
export type BuilderContact = { name: string; phone: string; role: string };

export type BuilderState = {
  facts: Record<string, FactValue>;
  hours: BuilderHours;
  contacts: BuilderContact[];
  annotations: Record<string, Annotation[]>; // photoId (string) -> anns
  selections: Record<PhotoCategory, string[]>; // ordered photo ids (strings) per category
  photoNotes: Record<string, string>; // key: `${category}:${photoId}`
  sharedNotes: string;
  mapCenter: MapPin;
  mapZoom: number;
  mapPins: import("./site-map-pins").MapPins;
  mapArrows: MapArrow[];
  includeMap: boolean;
  /** Trello #244: a form answer the builder said No to, with the form's value and an optional reason (saved as `survey_no`). */
  surveyNo?: Record<string, SurveyNo>;
};

/** One form answer answered No: the value the form gave (a No counts only while the form still says it) and why. */
/** `intake`: the form the No was given against (Trello #244 part B, the record of who filled it); absent on older Nos. */
export type SurveyNo = { form: FactValue; note: string; intake?: number };

/** Rotate mark coordinates clockwise by `deg` (90-degree steps). A mark of a kind this code does not know is kept as it is. */
export function rotateAnnotations(marks: Annotation[], deg: number): Annotation[] {
  const turns = ((Math.round(deg / 90) % 4) + 4) % 4;
  if (!turns) return marks;
  const rp = (x: number, y: number): [number, number] => {
    let px = x, py = y;
    for (let i = 0; i < turns; i++) [px, py] = [1 - py, px];
    return [px, py];
  };
  return marks.map((m) => {
    if (!knownMark(m)) return m;
    if (m.kind === "arrow") {
      const [x1, y1] = rp(m.x1, m.y1);
      const [x2, y2] = rp(m.x2, m.y2);
      const c = bendOf(m);
      if (!c) return { ...m, x1, y1, x2, y2 };
      const [cx, cy] = rp(c.x, c.y);
      return { ...m, x1, y1, x2, y2, cx, cy };
    }
    if (m.kind === "ring" || m.kind === "rect") {
      const a = rp(m.x, m.y);
      const b = rp(m.x + m.w, m.y + m.h);
      return { ...m, x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
    }
    const [x, y] = rp(m.x, m.y);
    return { ...m, x, y };
  });
}
