import { useState, type ReactNode } from "react";
import { bendOf, COLOR_HEX, knownMark, MARK_SIZE, type Annotation, type SignName } from "@/lib/access-pdf-types";

/**
 * Image at its natural aspect ratio (object-contain, never cropped) with the
 * marks drawn over the image box. Mark coordinates are fractions 0..1 of the
 * photo, so x=0.5, y=0.5 is always the centre of the photo.
 */
export function MarkedImage({
  src,
  alt,
  marks = [],
  className,
  imgClassName,
  onError,
  loading,
}: {
  src: string;
  alt: string;
  marks?: Annotation[];
  className?: string;
  imgClassName?: string;
  onError?: () => void;
  loading?: "lazy" | "eager";
}) {
  const [ratio, setRatio] = useState(1); // height / width
  const W = 1000;
  const H = W * ratio;

  return (
    <span className={`relative inline-block max-w-full align-top ${className ?? ""}`}>
      <img
        src={src}
        alt={alt}
        onError={onError}
        loading={loading}
        onLoad={(e) => {
          const i = e.currentTarget;
          if (i.naturalWidth && i.naturalHeight) setRatio(i.naturalHeight / i.naturalWidth);
        }}
        className={`block h-auto max-w-full object-contain ${imgClassName ?? ""}`}
      />
      {marks.length > 0 && (
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <MarkDefs />
          {marks.map((a, i) => (
            <MarkShape key={knownMark(a) ? a.id : `skip-${i}`} a={a} W={W} H={H} />
          ))}
        </svg>
      )}
    </span>
  );
}

/** The arrow heads, one per colour. Every svg that draws arrows holds them. */
export function MarkDefs() {
  return (
    <defs>
      {Object.entries(COLOR_HEX).map(([name, hex]) => (
        <marker
          key={name}
          id={`mi-arrow-${name}`}
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill={hex} />
        </marker>
      ))}
    </defs>
  );
}

// The five signs drawn as a picture (lucide icons, 24 x 24); the other three carry letters.
const SIGN_LETTERS: Partial<Record<SignName, string>> = { grease_trap: "GT", manhole: "MH", cleanout: "CO" };
const SIGN_ICON: Partial<Record<SignName, ReactNode>> = {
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

/** Ink on a filled mark: dark on yellow and white, white on the rest. */
export const inkOn = (color: string) => (color === "yellow" || color === "white" ? "#000" : "#fff");

/**
 * One mark, drawn in an svg whose box is W wide and H high (the photo's shape). Sizes follow the width (W / 1000), so a
 * mark made before sizes existed draws exactly as it did. A mark of a kind this code does not know draws nothing.
 */
export function MarkShape({ a, W, H }: { a: unknown; W: number; H: number }) {
  if (!knownMark(a)) return null;
  const hex = COLOR_HEX[a.color] ?? COLOR_HEX.red;
  const u = (W / 1000) * (a.kind === "rect" ? 1 : MARK_SIZE[a.size ?? "m"] ?? 1); // stroke/size unit
  if (a.kind === "circle" || a.kind === "sign") {
    const x = a.x * W, y = a.y * H, r = 26 * u, ink = inkOn(a.color);
    const letters = a.kind === "circle" ? String(a.number) : SIGN_LETTERS[a.sign];
    const icon = a.kind === "sign" ? SIGN_ICON[a.sign] : null;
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
      </g>
    );
  }
  if (a.kind === "arrow") {
    const c = bendOf(a);
    const x1 = a.x1 * W, y1 = a.y1 * H, x2 = a.x2 * W, y2 = a.y2 * H;
    const marker = `url(#mi-arrow-${COLOR_HEX[a.color] ? a.color : "red"})`;
    if (!c) return <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={hex} strokeWidth={6 * u} markerEnd={marker} />;
    // a quadratic curve that passes through the bend point at its middle
    const qx = 2 * c.x * W - (x1 + x2) / 2, qy = 2 * c.y * H - (y1 + y2) / 2;
    return <path d={`M ${x1} ${y1} Q ${qx} ${qy} ${x2} ${y2}`} fill="none" stroke={hex} strokeWidth={6 * u} strokeLinecap="round" markerEnd={marker} />;
  }
  if (a.kind === "ring") {
    return <ellipse cx={(a.x + a.w / 2) * W} cy={(a.y + a.h / 2) * H} rx={(a.w / 2) * W} ry={(a.h / 2) * H} fill="none" stroke={hex} strokeWidth={6 * u} />;
  }
  if (a.kind === "rect") {
    return <rect x={a.x * W} y={a.y * H} width={a.w * W} height={a.h * H} fill="none" stroke={hex} strokeWidth={6 * u} />;
  }
  return (
    <g>
      <rect
        x={a.x * W - 4 * u}
        y={a.y * H - 22 * u}
        width={(a.text.length * 13 + 8) * u}
        height={28 * u}
        fill={a.color === "black" ? "rgba(255,255,255,0.75)" : "rgba(0,0,0,0.55)"}
        rx={3 * u}
      />
      <text x={a.x * W} y={a.y * H} fontSize={22 * u} fontWeight="bold" fill={hex}>
        {a.text}
      </text>
    </g>
  );
}
