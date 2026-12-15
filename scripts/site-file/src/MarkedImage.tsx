import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { bendOf, frameOf, hexOf, knownMark, markScale, readEdit, SIGN_LABEL, signNumbers, truckTurn, type Annotation, type PhotoEdit, type SignAnn, type SignName } from "@/lib/access-pdf-types";
import { Truck, TRUCK_ORANGE, truckRoom } from "@/components/SiteTruck";

// ---------- the photo, with what a person changed on it ----------

/** Brightness, contrast, colour and sharpness as a look over the photo, and the svg filter sharpness needs. */
export function usePhotoLook(edit: PhotoEdit | null): { filter: string | undefined; defs: ReactNode } {
  const id = "sh" + useId().replace(/[^a-z0-9]/gi, "");
  if (!edit || (edit.b === 100 && edit.c === 100 && edit.s === 100 && !edit.sh)) return { filter: undefined, defs: null };
  const a = (edit.sh / 100) * 1.1;
  return {
    filter: `${edit.sh ? `url(#${id}) ` : ""}brightness(${edit.b / 100}) contrast(${edit.c / 100}) saturate(${edit.s / 100})`,
    defs: edit.sh ? (
      <svg width="0" height="0" className="absolute" aria-hidden="true">
        <filter id={id} colorInterpolationFilters="sRGB">
          <feConvolveMatrix order="3" preserveAlpha="true" kernelMatrix={`0 ${-a} 0 ${-a} ${1 + 4 * a} ${-a} 0 ${-a} 0`} />
        </filter>
      </svg>
    ) : null,
  };
}

/** The photo's own pixels, w by h; null until it has loaded. */
export type Nat = { w: number; h: number } | null;
/** The photo laid over its box, turned by quarter turns: the box already has the turned shape. */
export const overBox = (nat: Nat, rot: number): CSSProperties =>
  !nat || !(rot % 2)
    ? { position: "absolute", left: 0, top: 0, width: "100%", height: "100%", maxWidth: "none", transform: rot ? "rotate(180deg)" : undefined }
    : { position: "absolute", left: "50%", top: "50%", width: `${(nat.w / nat.h) * 100}%`, height: `${(nat.h / nat.w) * 100}%`, maxWidth: "none", transform: `translate(-50%, -50%) rotate(${rot * 90}deg)` };
const blank = (w: number, h: number) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"/>`)}`;

/** An element's width and height on the screen, kept current. */
function useRoom<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setRoom((r) => (r.w === el.clientWidth && r.h === el.clientHeight ? r : { w: el.clientWidth, h: el.clientHeight }));
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, room] as const;
}
/** Marks follow the photo's width, so on a small photo a sign would be too small to read: below `minR` pixels it is drawn bigger. */
export const boostFor = (width: number, minR: number) => (width > 0 ? Math.max(1, minR / ((26 * width) / 1000)) : 1);

function Marks({ marks, ratio, boost, mini }: { marks: readonly unknown[]; ratio: number; boost?: number; mini?: boolean }) {
  const H = 1000 * ratio, nums = signNumbers(marks);
  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 1000 ${H}`} preserveAspectRatio="none" aria-hidden="true">
      {marks.map((a, i) => (
        <MarkShape key={knownMark(a) ? a.id : `skip-${i}`} a={a} W={1000} H={H} n={knownMark(a) ? nums.get(a.id) : undefined} boost={boost} mini={mini} />
      ))}
    </svg>
  );
}

/**
 * Image at its natural aspect ratio (object-contain, never cropped) with the
 * marks drawn over the image box. Mark coordinates are fractions 0..1 of the
 * photo as it is shown (turned when `edit` turns it), so x=0.5, y=0.5 is always the centre.
 */
export function MarkedImage({
  src,
  alt,
  marks = [],
  edit,
  minR = 0,
  className,
  imgClassName,
  onError,
  loading,
}: {
  src: string;
  alt: string;
  marks?: Annotation[];
  edit?: PhotoEdit | null;
  /** the smallest half height of a sign, in pixels on the screen */
  minR?: number;
  className?: string;
  imgClassName?: string;
  onError?: () => void;
  loading?: "lazy" | "eager";
}) {
  const [nat, setNat] = useState<Nat>(null);
  const [box, room] = useRoom<HTMLSpanElement>();
  const e = readEdit(edit), rot = e?.rot ?? 0, { filter, defs } = usePhotoLook(e);
  const ratio = !nat ? 1 : rot % 2 ? nat.w / nat.h : nat.h / nat.w; // height / width, as shown
  const img = {
    src, alt, onError, loading,
    onLoad: (ev: React.SyntheticEvent<HTMLImageElement>) => {
      const i = ev.currentTarget;
      if (i.naturalWidth && i.naturalHeight) setNat({ w: i.naturalWidth, h: i.naturalHeight });
    },
  };
  return (
    <span ref={box} className={`relative inline-block max-w-full align-top ${className ?? ""}`}>
      {defs}
      {rot ? (
        <>
          {/* an empty picture of the turned shape takes the room, the photo lies over it */}
          <img src={nat ? blank(rot % 2 ? nat.h : nat.w, rot % 2 ? nat.w : nat.h) : blank(4, 3)} alt="" aria-hidden="true" className={`block h-auto max-w-full object-contain ${imgClassName ?? ""}`} />
          <img {...img} style={{ ...overBox(nat, rot), filter }} />
        </>
      ) : (
        <img {...img} style={filter ? { filter } : undefined} className={`block h-auto max-w-full object-contain ${imgClassName ?? ""}`} />
      )}
      {marks.length > 0 && <Marks marks={marks} ratio={ratio} boost={minR ? boostFor(room.w, minR) : 1} />}
    </span>
  );
}

/**
 * A small photo that shows everything (Fred, 2026-12-15: "the thumbnails do not show the `Mark up` or any other change"): it fills its
 * box with the WHOLE photo over a blurred copy of itself, so no sign is cut off. `mini` draws signs without their names.
 */
export function PhotoFrame({ src, alt = "", marks = [], edit, mini, minR = 12, blur = true, className, onError, onRatio, loading }: {
  src: string;
  alt?: string;
  marks?: Annotation[];
  edit?: PhotoEdit | null;
  mini?: boolean;
  minR?: number;
  blur?: boolean;
  className?: string;
  onError?: () => void;
  /** height / width of the photo as shown */
  onRatio?: (ratio: number) => void;
  loading?: "lazy" | "eager";
}) {
  const [nat, setNat] = useState<Nat>(null);
  const [box, room] = useRoom<HTMLSpanElement>();
  const e = readEdit(edit), rot = e?.rot ?? 0, { filter, defs } = usePhotoLook(e);
  const ratio = !nat ? null : rot % 2 ? nat.w / nat.h : nat.h / nat.w;
  useEffect(() => { if (ratio) onRatio?.(ratio); }, [ratio]); // eslint-disable-line react-hooks/exhaustive-deps
  const w = ratio && room.w ? Math.min(room.w, room.h / ratio) : 0;
  return (
    <span ref={box} className={`relative block overflow-hidden ${className ?? ""}`}>
      {defs}
      {blur && w > 0 && w < room.w - 1 && <img src={src} alt="" aria-hidden="true" className="absolute inset-0 h-full w-full scale-110 object-cover opacity-70 blur-md" />}
      <span className="absolute left-1/2 top-1/2 block -translate-x-1/2 -translate-y-1/2" style={w ? { width: w, height: w * ratio! } : { width: "100%", height: "100%" }}>
        <img
          src={src}
          alt={alt}
          loading={loading}
          draggable={false}
          onError={onError}
          onLoad={(ev) => {
            const i = ev.currentTarget;
            if (i.naturalWidth && i.naturalHeight) setNat({ w: i.naturalWidth, h: i.naturalHeight });
          }}
          style={{ ...overBox(nat, w ? rot : 0), filter, objectFit: w ? undefined : "contain" }}
        />
        {w > 0 && marks.length > 0 && <Marks marks={marks} ratio={ratio!} boost={boostFor(w, minR)} mini={mini} />}
      </span>
    </span>
  );
}

// ---------- the marks ----------

// The signs drawn as a picture (lucide icons, 24 x 24); the others carry letters (Sample port and Lift station since 2026-12-15).
const SIGN_LETTERS: Partial<Record<SignName, string>> = { grease_trap: "GT", manhole: "MH", cleanout: "CO", sample_port: "SP", lift_station: "LS" };
const SIGN_ICON: Partial<Record<SignName, ReactNode>> = {
  lock_box: (
    <>
      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </>
  ),
  truck: (
    <>
      <path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2" />
      <path d="M15 18H9" />
      <path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14" />
      <circle cx="17" cy="18" r="2" />
      <circle cx="7" cy="18" r="2" />
    </>
  ),
  key: (
    <>
      <path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" />
      <circle cx="16.5" cy="7.5" r=".5" fill="currentColor" />
    </>
  ),
  gate: (
    <>
      <path d="M11 20H2" />
      <path d="M11 4.562v16.157a1 1 0 0 0 1.242.97L19 20V5.562a2 2 0 0 0-1.515-1.94l-4-1A2 2 0 0 0 11 4.561z" />
      <path d="M11 4H8a2 2 0 0 0-2 2v14" />
      <path d="M14 12h.01" />
      <path d="M22 20h-3" />
    </>
  ),
  danger: (
    <>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </>
  ),
  no_entry: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M4.929 4.929 19.07 19.071" />
    </>
  ),
};

/** How light a colour is, 0 black to 1 white. */
function lightness(color: string): number {
  const n = parseInt(hexOf(color).slice(1), 16);
  const lin = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}
/** Ink on a filled mark: dark on a light colour (yellow, white), white on the rest. */
export const inkOn = (color: string) => (lightness(color) > 0.42 ? "#000" : "#fff");

// A name's bar is as wide as its words, so words are measured in the one font they are drawn with in every app.
const NAME_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
let pen: CanvasRenderingContext2D | null | undefined;
export function nameWidth(words: string, size: number): number {
  if (pen === undefined) {
    pen = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    if (pen) pen.font = `700 100px ${NAME_FONT}`;
  }
  return pen ? (pen.measureText(words).width * size) / 100 : words.length * size * 0.58;
}
const Name = ({ x, y, size, ink, children }: { x: number; y: number; size: number; ink: string; children: ReactNode }) => (
  <text x={x} y={y} textAnchor="middle" dominantBaseline="central" fontSize={size} fontWeight="bold" fill={ink} style={{ fontFamily: NAME_FONT }}>{children}</text>
);
const named = (m: SignAnn, n?: number) => SIGN_LABEL[m.sign] + (n ? ` ${n}` : "");

/** Where the truck's name goes: under it, or above it when the photo ends there. `u` is the svg unit of its size. */
export function truckName(m: SignAnn, turn: number, H: number, boost: number): { y: number; h: number; size: number; under: boolean } {
  const q = boost * Math.max(0.85, Math.min(1.3, markScale(m))), h = 34 * q, [, top, , low] = truckRoom(turn).map((v) => v * markScale(m));
  const y = m.y * H, b = y + low + 8 * q, t = y + top - 8 * q - h;
  return b + h < H - 2 ? { y: b, h, size: 22 * q, under: true } : t > 2 ? { y: t, h, size: 22 * q, under: false } : { y: H - h - 4, h, size: 22 * q, under: true };
}

/**
 * One mark, drawn in an svg whose box is W wide and H high (the photo's shape). Sizes follow the width (W / 1000), so a
 * mark made before sizes existed draws exactly as it did. A mark of a kind this code does not know draws nothing. `n` numbers a sign
 * whose kind is on the photo more than once (signNumbers): letters read "GT 1" in a wider badge, a picture gets its number on a corner,
 * a box, a circle and the truck carry it in their name. `boost` draws marks bigger on a small photo, `mini` leaves the names out.
 */
export function MarkShape({ a, W, H, n, boost = 1, mini }: { a: unknown; W: number; H: number; n?: number; boost?: number; mini?: boolean }) {
  if (!knownMark(a)) return null;
  const hex = hexOf(a.color);
  // stroke/size unit: a box 1, else the free scale, else S, M or L; lines and words grow less than signs on a small photo
  const u = (W / 1000) * markScale(a) * (a.kind === "sign" || a.kind === "circle" ? boost : Math.min(boost, 2.5));
  const turn = truckTurn(a);
  if (a.kind === "sign" && turn != null) {
    const at = truckName(a, turn, H, boost), label = named(a, n), w = nameWidth(label, at.size) + at.h * 0.7, x = a.x * W;
    const lx = Math.max(3, Math.min(W - w - 3, x - w / 2));
    return (
      <g>
        <g transform={`translate(${x} ${a.y * H})`}><Truck turn={turn} scale={markScale(a)} /></g>
        {!mini && (
          <g>
            <rect x={lx} y={at.y} width={w} height={at.h} rx={at.h * 0.26} fill={TRUCK_ORANGE} stroke="white" strokeWidth={at.h * 0.07} />
            <Name x={lx + w / 2} y={at.y + at.h / 2} size={at.size} ink="#fff">{label}</Name>
          </g>
        )}
      </g>
    );
  }
  const f = frameOf(a);
  if (a.kind === "sign" && f) {
    // the second design (pick L2): a rounded box or a circle around the real thing, a white line under the colour, the name as a tab
    const x = a.x * W, y = a.y * H, rw = (f.w * W) / 2, rh = (f.h * H) / 2, sw = (mini ? 7 : 5) * u;
    const line = (stroke: string, width: number, fill = "none") =>
      f.shape === "box"
        ? <rect x={x - rw} y={y - rh} width={2 * rw} height={2 * rh} rx={Math.min(14 * u, rw, rh)} fill={fill} fillOpacity={0.12} stroke={stroke} strokeWidth={width} />
        : <ellipse cx={x} cy={y} rx={rw} ry={rh} fill={fill} fillOpacity={0.12} stroke={stroke} strokeWidth={width} />;
    if (mini) return line(hex, sw, hex);
    const fs = 23 * u, lh = 36 * u, icon = SIGN_ICON[a.sign], ps = icon ? 26 * u : 0, label = named(a, n), ink = inkOn(a.color);
    const words = nameWidth(label, fs), lw = words + (icon ? ps + 6 * u : 0) + 24 * u;
    const lx = Math.max(3 * u, Math.min(W - lw - 3 * u, f.shape === "box" ? x - rw + 10 * u : x - lw / 2));
    const ly = Math.max(3 * u, y - rh - lh + Math.min(lh * 0.38, rh * 0.22)); // on the edge, and higher on a small frame so it never hides the thing
    return (
      <g>
        {line("white", sw + 4 * u)}
        {line(hex, sw)}
        <rect x={lx} y={ly} width={lw} height={lh} rx={9 * u} fill={hex} stroke="white" strokeWidth={2.5 * u} />
        {icon && <svg x={lx + 11 * u} y={ly + (lh - ps) / 2} width={ps} height={ps} viewBox="0 0 24 24" fill="none" stroke={ink} color={ink} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">{icon}</svg>}
        <Name x={lx + lw - 12 * u - words / 2} y={ly + lh / 2} size={fs} ink={ink}>{label}</Name>
      </g>
    );
  }
  if (a.kind === "circle" || a.kind === "sign") {
    const x = a.x * W, y = a.y * H, r = 26 * u, ink = inkOn(a.color);
    const letters = a.kind === "circle" ? String(a.number) : SIGN_LETTERS[a.sign];
    const icon = a.kind === "sign" ? SIGN_ICON[a.sign] : null;
    if (a.kind === "sign" && n && letters != null && !mini) {
      const label = `${letters} ${n}`, w = Math.max(2 * r, (label.length * 14 + 14) * u);
      return (
        <g>
          <rect x={x - w / 2} y={y - r} width={w} height={2 * r} rx={r} fill={hex} stroke="white" strokeWidth={3 * u} />
          <text x={x} y={y} textAnchor="middle" dominantBaseline="central" fontSize={22 * u} fontWeight="bold" fill={ink}>
            {label}
          </text>
        </g>
      );
    }
    return (
      <g>
        <circle cx={x} cy={y} r={r} fill={hex} stroke="white" strokeWidth={3 * u} />
        {letters != null ? (
          <text x={x} y={y} textAnchor="middle" dominantBaseline="central" fontSize={(a.kind === "circle" ? 28 : 22) * u} fontWeight="bold" fill={ink}>
            {letters}
          </text>
        ) : (
          <svg x={x - r * 0.62} y={y - r * 0.62} width={r * 1.24} height={r * 1.24} viewBox="0 0 24 24" fill="none" stroke={ink} color={ink} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            {icon}
          </svg>
        )}
        {a.kind === "sign" && n && letters == null && !mini ? (
          <g>
            <circle cx={x + r * 0.8} cy={y - r * 0.8} r={r * 0.5} fill="white" stroke={hex} strokeWidth={2.5 * u} />
            <text x={x + r * 0.8} y={y - r * 0.8} textAnchor="middle" dominantBaseline="central" fontSize={17 * u} fontWeight="bold" fill="#18181b">
              {n}
            </text>
          </g>
        ) : null}
      </g>
    );
  }
  if (a.kind === "arrow") {
    // a straight line, or a quadratic curve that passes through the bend point at its middle; the head points the way it arrives
    const c = bendOf(a), x1 = a.x1 * W, y1 = a.y1 * H, x2 = a.x2 * W, y2 = a.y2 * H;
    const qx = c ? 2 * c.x * W - (x1 + x2) / 2 : x1, qy = c ? 2 * c.y * H - (y1 + y2) / 2 : y1;
    const way = (Math.atan2(y2 - qy, x2 - qx) * 180) / Math.PI;
    return (
      <g>
        {c ? <path d={`M ${x1} ${y1} Q ${qx} ${qy} ${x2} ${y2}`} fill="none" stroke={hex} strokeWidth={6 * u} strokeLinecap="round" /> : <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={hex} strokeWidth={6 * u} />}
        <path d="M -8 -5 L 2 0 L -8 5 z" fill={hex} transform={`translate(${x2} ${y2}) rotate(${way}) scale(${3.6 * u})`} />
      </g>
    );
  }
  if (a.kind === "ring") {
    return <ellipse cx={(a.x + a.w / 2) * W} cy={(a.y + a.h / 2) * H} rx={(a.w / 2) * W} ry={(a.h / 2) * H} fill="none" stroke={hex} strokeWidth={6 * u} />;
  }
  if (a.kind === "rect") {
    return <rect x={a.x * W} y={a.y * H} width={a.w * W} height={a.h * H} fill="none" stroke={hex} strokeWidth={6 * u} />;
  }
  // words drawn bigger on a small photo are pushed back inside it
  const wide = (a.text.length * 13 + 8) * u, x = boost > 1 ? Math.max(4 * u, Math.min(a.x * W, W - wide + 4 * u)) : a.x * W;
  return (
    <g>
      <rect
        x={x - 4 * u}
        y={a.y * H - 22 * u}
        width={wide}
        height={28 * u}
        fill={lightness(a.color) < 0.18 ? "rgba(255,255,255,0.75)" : "rgba(0,0,0,0.55)"}
        rx={3 * u}
      />
      <text x={x} y={a.y * H} fontSize={22 * u} fontWeight="bold" fill={hex}>
        {a.text}
      </text>
    </g>
  );
}
