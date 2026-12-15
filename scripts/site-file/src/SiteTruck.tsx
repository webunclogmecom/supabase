// The 3D truck of the "Truck parks here" sign (Trello #284, Fred 2026-12-15: "go with the 3D truck"): a few solids turned any way and
// looked at from above at 34 degrees, drawn as flat svg shapes. No picture file, so it is sharp at any size on any screen.
// It wears our colours (Fred, 2026-12-15: "more aligned to our company? like making the truck have the logo"): white tank, the brand
// orange on its sides with the emblem and the name, and the emblem on the roof, the front and the back, so one shows from every way.
// The truck is 120 long and 38 wide; TRUCK_K times that at scale 1 on a photo 1000 wide.
export const TRUCK_K = 2.7;
/** The tool keeps the truck between these scales (a sign's icon has its own limits). */
export const TRUCK_MIN = 0.25, TRUCK_MAX = 2.6;
/** The brand orange, on the truck and on its words. */
export const TRUCK_ORANGE = "#f14714";
// The emblem (393 by 527, from logo-animation/brand/unclogme-emblem.svg) and the letters of the logo (666 by 100).
const EMBLEM = "M72 4L134 218L139 252L145 271L162 313L163 323C157 325 153 325 148 320C149 360 160 390 196 414L171 522C63 514 1 430 1 325L1 65L150 322L24 4L72 4ZM320 4L368 4L243 322L392 65L392 325C391 430 330 514 221 522L197 414C232 390 243 360 244 320C239 325 235 325 229 323L231 313L248 271L254 252L259 218L320 4ZM169 4L169 80L146 87L148 118L159 118L159 151L151 151L151 204L135 218L92 4L169 4ZM224 4L301 4L257 218L242 204L242 151L234 151L234 118L244 118L246 87L224 80L224 4Z";
const NAME = "M209 0L199 3L190 7L179 18L175 25L171 35L169 47L169 54L171 62L173 71L180 82L186 89L193 94L202 98L212 100L219 100L228 98L238 94L245 87L250 82L250 79L247 76L233 67L231 68L226 74L219 77L211 77L205 74L198 68L196 63L194 56L194 44L196 37L200 29L204 26L208 23L215 22L222 23L226 26L231 32L233 32L249 22L251 20L250 18L242 9L236 5L231 3L221 0ZM358 0L351 1L341 6L334 11L328 18L323 25L319 38L318 55L319 61L323 74L328 82L335 89L341 94L350 98L361 100L367 100L377 98L384 96L393 90L399 82L403 77L408 66L409 56L409 44L408 34L406 28L401 19L394 11L387 6L377 1L370 0ZM455 0L450 1L444 3L439 5L432 9L423 20L419 28L416 35L415 43L415 56L416 64L421 76L425 83L430 89L436 93L446 98L456 100L462 100L470 98L478 93L479 94L480 97L482 98L498 98L500 96L500 47L500 45L498 44L458 44L455 45L455 47L455 51L455 63L455 65L457 66L473 66L475 68L475 69L473 72L469 75L467 77L464 77L456 77L451 75L448 73L444 69L441 63L439 52L440 42L443 32L446 28L450 25L453 23L462 22L470 25L478 32L493 23L496 21L495 18L488 10L484 7L478 3L471 1ZM1 2L0 5L0 64L1 70L3 77L7 86L12 92L18 96L24 98L32 100L40 100L49 98L57 94L66 85L70 77L73 68L73 5L73 3L71 2L51 2L49 3L49 62L48 68L46 73L43 76L39 77L34 77L30 76L27 73L26 71L24 66L24 4L23 2ZM87 2L87 4L87 97L89 98L107 98L110 97L110 53L112 51L139 97L143 98L158 98L160 97L161 95L161 5L160 2L139 2L138 3L137 47L136 48L134 45L110 5L108 2ZM259 2L257 4L257 97L261 98L311 98L314 97L314 76L283 76L281 75L281 3L279 2ZM510 2L508 6L508 94L509 97L512 98L531 98L533 96L533 52L534 51L551 77L552 78L558 71L568 54L571 51L572 52L572 96L575 98L593 98L595 97L596 4L595 2L575 2L566 15L554 37L552 38L550 36L533 6L530 2ZM611 2L610 6L610 94L610 97L613 98L662 98L665 97L666 96L666 78L665 76L636 76L634 75L634 63L635 61L655 61L657 60L657 42L657 40L655 38L635 38L634 37L634 26L634 25L635 24L664 24L666 22L665 3L663 2ZM361 22L365 22L371 23L378 28L383 35L385 44L385 56L383 64L377 73L374 75L368 77L359 77L354 75L350 72L346 66L344 62L342 51L343 40L346 32L350 28L355 24Z";
const P = (34 * Math.PI) / 180, SP = Math.sin(P), CP = Math.cos(P);
const rad = (t: number) => (t * Math.PI) / 180;

type V = [number, number, number];
type F = { p: V[]; c: string; on?: { p: V[]; c: string }[] };
const turnV = ([x, y, z]: V, t: number): V => { const s = Math.sin(t), c = Math.cos(t); return [x * c + y * s, -x * s + y * c, z]; };
const onScreen = ([x, y, z]: V): [number, number] => [x, -(y * SP) - z * CP];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const normal = (p: V[]): V => { const a = sub(p[1], p[0]), b = sub(p[2], p[0]), n: V = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], l = Math.hypot(...n) || 1; return [n[0] / l, n[1] / l, n[2] / l]; };
const SUN: V = [-0.42, -0.4, 0.815];
const tint = (hex: string, k: number) => { const n = parseInt(hex.slice(1), 16); return `rgb(${[n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.round(Math.min(255, v * k))).join(",")})`; };

// ---------- solids: every face goes round so that its normal looks out ----------
const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, c: string): F[] => [
  { c, p: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]] }, { c, p: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]] },
  { c, p: [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]] }, { c, p: [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]] }, { c, p: [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]] },
];
const N = 18, ang = (i: number) => (i / N) * 2 * Math.PI;
const wheel = (x0: number, x1: number, y: number): F[] => {
  const r = 7, at = (x: number, i: number, q = r): V => [x, y + q * Math.cos(ang(i)), 7 + q * Math.sin(ang(i))], disc = (x: number, d: 1 | -1, q: number) => Array.from({ length: N }, (_, i) => at(x, d * i, q));
  return [...Array.from({ length: N }, (_, i): F => ({ c: "#27272a", p: [at(x0, i), at(x0, i + 1), at(x1, i + 1), at(x1, i)] })), { c: "#3f3f46", p: disc(x1, 1, r), on: [{ c: "#d4d4d8", p: disc(x1, 1, 3.6) }] }, { c: "#3f3f46", p: disc(x0, -1, r), on: [{ c: "#d4d4d8", p: disc(x0, -1, 3.6) }] }];
};
const TANK = "#f8f8f9", RIB = "#d4d4d8", ORANGE = TRUCK_ORANGE, DARK = "#3f3f46", GLASS = "#26364a";
const NT = 32, tank = (): F[] => {
  const r = 16, cz = 28, at = (y: number, i: number, q = r): V => [q * Math.sin((i / NT) * 2 * Math.PI), y, cz + q * Math.cos((i / NT) * 2 * Math.PI)];
  const cuts: [number, number, string][] = [[-52, -47, TANK], [-47, -45, RIB], [-45, -25, TANK], [-25, -23, RIB], [-23, -2, TANK], [-2, 0, RIB], [0, 18, TANK], [18, 20, RIB], [20, 25, TANK]];
  const onSide = (i: number) => (i % 16 >= 5 && i % 16 <= 10 ? ORANGE : null); // the six faces of each side, level with its middle
  const side = cuts.flatMap(([a, b, c], k) => Array.from({ length: NT }, (_, i): F => { const qa = k === 0 ? 12.5 : r, qb = k === cuts.length - 1 ? 12.5 : r; return { c: (k > 0 && k < cuts.length - 1 && onSide(i)) || c, p: [at(a, i, qa), at(a, i + 1, qa), at(b, i + 1, qb), at(b, i, qb)] }; }));
  const cap = (y: number, d: 1 | -1, q: number) => Array.from({ length: NT }, (_, i) => at(y, d * i, q));
  return [...side, { c: TANK, p: cap(-52, -1, 12.5) }, { c: TANK, p: cap(25, 1, 12.5) }];
};
const lid = (y: number): F[] => { const at = (i: number, z: number): V => [5.5 * Math.cos(ang(i)), y + 5.5 * Math.sin(ang(i)), z]; return [...Array.from({ length: N }, (_, i): F => ({ c: DARK, p: [at(i, 42), at(i + 1, 42), at(i + 1, 47), at(i, 47)] })), { c: "#71717a", p: Array.from({ length: N }, (_, i) => at(i, 47)) }]; };
const cab = (): F[] => {
  const pr: [number, number][] = [[29, 8], [55, 8], [56, 23], [51, 39], [47, 42], [29, 42]], x = 18;
  const seg = (i: number): V[] => { const [a, b] = [pr[i], pr[(i + 1) % pr.length]]; return [[x, a[0], a[1]], [-x, a[0], a[1]], [-x, b[0], b[1]], [x, b[0], b[1]]]; };
  const lie = (i: number, u0: number, u1: number, v0: number, v1: number): V[] => { const [a, b] = [pr[i], pr[(i + 1) % pr.length]], q = (u: number, v: number): V => [u * x, a[0] + (b[0] - a[0]) * v, a[1] + (b[1] - a[1]) * v]; return [q(u1, v0), q(u0, v0), q(u0, v1), q(u1, v1)]; };
  const pane = (s: 1 | -1): V[] => { const q: V[] = [[s * x, 35, 24], [s * x, 52.500, 24], [s * x, 48.800, 37], [s * x, 35, 37]]; return s > 0 ? q : q.reverse(); };
  const flank = (s: 1 | -1): F => { const q = pr.map(([y, z]): V => [s * x, y, z]); return { c: ORANGE, p: s > 0 ? q : q.reverse(), on: [{ c: GLASS, p: pane(s) }, ...([[8.600, "#7c2d12"], [7, "#27272a"], [3.600, "#d4d4d8"]] as const).map(([q, c]) => ({ c, p: Array.from({ length: N }, (_, i): V => [s * x, 41 + q * Math.cos(s * ang(i)), Math.max(q > 8 ? 8 : 0, 7 + q * Math.sin(s * ang(i)))]) }))] }; };
  return [
    { c: ORANGE, p: seg(1), on: [{ c: DARK, p: lie(1, -0.55, 0.55, 0.3, 0.75) }, { c: "#fef3c7", p: lie(1, -0.92, -0.64, 0.35, 0.7) }, { c: "#fef3c7", p: lie(1, 0.64, 0.92, 0.35, 0.7) }, { c: "#e4e4e7", p: lie(1, -1, 1, 0, 0.2) }] },
    { c: ORANGE, p: seg(2), on: [{ c: GLASS, p: lie(2, -0.88, 0.88, 0.06, 0.95) }, { c: "#5b7089", p: [[-6, 55.440, 24.800], [-11, 55.440, 24.800], [-5, 51.500, 37.400], [0, 51.500, 37.400]] }] },
    { c: ORANGE, p: seg(3) }, { c: ORANGE, p: seg(4) }, { c: ORANGE, p: seg(5) }, flank(1), flank(-1),
  ];
};
const back = (): F[] => { const b = box(-16, 16, -57, -53, 8, 15, DARK); b[1].on = [{ c: "#ef4444", p: [[-15, -57, 9.500], [-9, -57, 9.500], [-9, -57, 13.500], [-15, -57, 13.500]] }, { c: "#ef4444", p: [[9, -57, 9.500], [15, -57, 9.500], [15, -57, 13.500], [9, -57, 13.500]] }]; return b; };

type Art = { d: string; c: string; m?: string };
/** Flat art laid on a face that looks out along `n`: its top left corner at `o`, `u` and `v` the way and length of one unit across and
 *  down. Nothing when the face is turned away. */
function laid(art: string, c: string, n: V, o: V, u: V, v: V, t: number): Art[] {
  const q = turnV(n, t);
  if (q[1] * CP - q[2] * SP > -0.03) return [];
  return [{ d: art, c, m: `matrix(${[u, v, o].flatMap((x) => onScreen(turnV(x, t))).map((x) => x.toFixed(4)).join(" ")})` }];
}
const EH = 527, EW = 393;
/** The emblem `h` high with its middle at `mid`, `u` and `v` one unit across and down. */
const emblem = (c: string, h: number, n: V, mid: V, u: V, v: V, t: number) => {
  const k = h / EH, at = (i: 0 | 1 | 2) => mid[i] - u[i] * ((EW * k) / 2) - v[i] * (h / 2);
  return laid(EMBLEM, c, n, [at(0), at(1), at(2)], [u[0] * k, u[1] * k, u[2] * k], [v[0] * k, v[1] * k, v[2] * k], t);
};
/** A side of the tank: the emblem, then the name, read from the back to the front on the right side and the other way on the left. */
const sideArt = (q: 1 | -1, t: number): Art[] => {
  const from = q > 0 ? -42 : 15, k = 6.6 / 100;
  return [...emblem("#fff", 13, [q, 0, 0], [q * 16.2, from + q * 5, 28], [0, q, 0], [0, 0, -1], t), ...laid(NAME, "#fff", [q, 0, 0], [q * 16.2, from + q * 13, 31.3], [0, q * k, 0], [0, 0, -k], t)];
};

/** The solids in the order the eye meets them, far ones first. */
function solid(turn: number) {
  const t = rad(turn), far = (p: V) => turnV(p, t)[1], s: 1 | -1 = far([1, 0, 0]) > 0 ? 1 : -1; // s = the side turned away from you
  const wh = (q: 1 | -1, y: number) => (q > 0 ? wheel(12, 18, y) : wheel(-18, -12, y)), tray = (q: 1 | -1) => (q > 0 ? box(13.5, 18.5, -46, 22, 12, 18, "#52525b") : box(-18.5, -13.5, -46, 22, 12, 18, "#52525b"));
  const mirror = (q: 1 | -1) => (q > 0 ? box(18, 22.5, 50, 52, 24, 35, DARK) : box(-22.5, -18, 50, 52, 24, 35, DARK)), n: 1 | -1 = s > 0 ? -1 : 1;
  const tankPart = tank(), cabPart = cab();
  const ends = [{ y: 41, f: [wh(s, 41), wh(n, 41), mirror(s), cabPart, box(-9, 9, 44, 46.5, 42, 43.9, "#fbbf24"), mirror(n)] }, { y: -12, f: [tray(s), tankPart, lid(-32), lid(-8), tray(n)] }, { y: -60, f: [back()] }].sort((a, b) => far([0, b.y, 0]) - far([0, a.y, 0]));
  const order = [wh(s, -28), wh(s, -43), box(-12, 12, -54, 30, 7, 13, DARK), wh(n, -28), wh(n, -43), ...ends.flatMap((e) => e.f)], out: Art[] = [];
  const d = (p: V[]) => "M" + p.map((q) => onScreen(q).map((v) => v.toFixed(2)).join(" ")).join("L") + "Z";
  for (const part of order) {
    const seen = part.map((f) => ({ f, p: f.p.map((q) => turnV(q, t)) })).map((q) => ({ ...q, n: normal(q.p) })).filter((q) => q.n[1] * CP - q.n[2] * SP < -0.001);
    const depth = (p: V[]) => p.reduce((a, q) => a + q[1] * CP - q[2] * SP, 0) / p.length;
    const late = (c: string) => (part.length > 60 && c !== TANK ? 1 : 0); // the bands go over the tank, so their edges stay clean
    for (const q of seen.sort((a, b) => late(a.f.c) - late(b.f.c) || depth(b.p) - depth(a.p))) {
      const k = 0.66 + 0.44 * Math.max(0, q.n[0] * SUN[0] + q.n[1] * SUN[1] + q.n[2] * SUN[2]);
      out.push({ d: d(q.p), c: tint(q.f.c, k) });
      for (const e of q.f.on ?? []) out.push({ d: d(e.p.map((v) => turnV(v, t))), c: tint(e.c, Math.max(k, 0.85)) });
    }
    if (part === tankPart) out.push(...sideArt(1, t), ...sideArt(-1, t), ...emblem(ORANGE, 12, [0, -1, 0], [0, -52.1, 28], [1, 0, 0], [0, 0, -1], t));
    if (part === cabPart) {
      const up = turn > 90 && turn < 270 ? -1 : 1; // the roof's emblem always reads upright
      out.push(...emblem("#fff", 11, [0, 0, 1], [0, 35.4, 42.1], [up, 0, 0], [0, -up, 0], t), ...emblem("#fff", 9.5, [0, 1, 0], [0, 55.7, 15.6], [-1, 0, 0], [0, 0, -1], t));
    }
  }
  return out;
}
const made = new Map<number, Art[]>();
const solidOf = (turn: number) => { if (!made.has(turn)) made.set(turn, solid(turn)); return made.get(turn)!; };

/** The room the truck takes around its middle at scale 1: left, top, right, bottom, in svg units of a photo 1000 wide. */
export function truckRoom(turn: number): [number, number, number, number] {
  const pts = [[-19, -60], [19, -60], [19, 60], [-19, 60]].map(([x, y]) => turnV([x, y, 0], rad(turn)));
  const xs = pts.map((p) => p[0] * TRUCK_K), ys = pts.map((p) => -p[1] * SP * TRUCK_K);
  return [Math.min(...xs), Math.min(...ys) - 22 * TRUCK_K, Math.max(...xs), Math.max(...ys)];
}
/** The way a point lies from the truck's middle, on the ground: 0 = away from you, in steps of 5 with `step5`. */
export const wayOf = (dx: number, dy: number) => (Math.atan2(dx, -dy / SP) * 180) / Math.PI;
export const step5 = (a: number) => (((Math.round(a / 5) * 5) % 360) + 360) % 360;

/** The truck with its shadow and white edge, its middle at 0,0. */
export function Truck({ turn, scale }: { turn: number; scale: number }) {
  const art = solidOf(Math.round(turn));
  return (
    <g transform={`scale(${TRUCK_K * scale})`} data-truck="">
      <g transform={`scale(1 ${SP}) rotate(${turn})`}><rect x="-20" y="-58" width="46" height="122" rx="10" fill="#000" opacity=".28" /></g>
      <path d={art.map((a) => (a.m ? "" : a.d)).join("")} fill="#fff" stroke="#fff" strokeWidth="4" strokeLinejoin="round" />
      {art.map((a, i) => (a.m ? <path key={i} d={a.d} fill={a.c} fillRule="evenodd" transform={a.m} /> : <path key={i} d={a.d} fill={a.c} stroke={a.c} strokeWidth=".35" strokeLinejoin="round" />))}
    </g>
  );
}
