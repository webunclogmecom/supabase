// @ts-expect-error bun test runner types are not installed
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { boostFor, MarkedImage, MarkShape } from "@/components/MarkedImage";
import { step5, truckRoom, wayOf } from "@/components/SiteTruck";
import { frameOf, hexOf, knownMark, readEdit, rotateAnnotations, signNumbers, SIGN_NAMES, type Annotation } from "@/lib/access-pdf-types";

// The drawing of marks (pick N, build order step a): the new kinds are drawn, a kind this code does not know is skipped,
// and a quarter turn of the photo turns the bend point of an arrow too.
const draw = (marks: unknown[]) => renderToStaticMarkup(createElement(MarkedImage, { src: "x.jpg", alt: "", marks: marks as Annotation[] }));
const OLD: Annotation[] = [
  { id: "o1", kind: "circle", x: 0.47, y: 0.8, number: 1, color: "green" },
  { id: "o2", kind: "ring", x: 0.61, y: 0.155, w: 0.185, h: 0.14, color: "red" },
  { id: "o3", kind: "rect", x: 0.02, y: 0.1, w: 0.29, h: 0.6, color: "blue" },
  { id: "o4", kind: "arrow", x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5, color: "red" },
  { id: "o5", kind: "text", x: 0.2, y: 0.3, text: "Lid", color: "yellow" },
];

describe("marks on a photo", () => {
  test("a mark made before sizes existed draws exactly as before (size m)", () => {
    const html = draw(OLD);
    expect(html).toContain('<circle cx="470" cy="800" r="26" fill="#22c55e" stroke="white" stroke-width="3"');
    expect(html).toContain('<line x1="100" y1="100" x2="500" y2="500" stroke="#ef4444" stroke-width="6"');
    // the head the svg marker used to draw: 10 x 10 at 3.6 units, its point 2 past the end, turned the way the arrow goes
    expect(html).toContain('<path d="M -8 -5 L 2 0 L -8 5 z" fill="#ef4444" transform="translate(500 500) rotate(45) scale(3.6)"');
    expect(html).toContain('<rect x="20" y="100" width="290" height="600" fill="none" stroke="#3b82f6" stroke-width="6"');
    expect(html).toContain('font-size="22" font-weight="bold" fill="#eab308">Lid</text>');
  });

  test("the eleven signs draw: five with letters, six with a picture (Key, Gate and Grease Trap only for marks saved before)", () => {
    const signs = SIGN_NAMES.map((sign, i) => ({ id: "s" + i, kind: "sign", sign, x: 0.5, y: 0.5, color: "red" }));
    const html = draw(signs);
    for (const t of [">GT<", ">MH<", ">CO<", ">SP<", ">LS<"]) expect(html).toContain(t);
    expect(html.match(/viewBox="0 0 24 24"/g)?.length).toBe(6);
    expect(html.match(/r="26" fill="#ef4444"/g)?.length).toBe(11);
  });

  test("a bent arrow is a curve through its bend point; a size scales the mark", () => {
    const html = draw([{ id: "a", kind: "arrow", x1: 0, y1: 0, x2: 1, y2: 0, cx: 0.5, cy: 0.5, color: "black", size: "l" }]);
    // the curve's control point is 2 x the bend minus the middle of the ends: (500, 1000), so it passes (500, 500)
    expect(html).toContain('d="M 0 0 Q 500 1000 1000 0"');
    expect(html).toContain('stroke="#18181b" stroke-width="8.7"');
    expect(html).toContain('fill="#18181b" transform="translate(1000 0) rotate(-63.43');
    expect(draw([{ id: "p", kind: "circle", x: 0.5, y: 0.5, number: 3, color: "white", size: "s" }])).toContain('r="18.2" fill="#ffffff"');
  });

  test("a kind it does not know is skipped, and so is a known kind without its numbers", () => {
    const strange = [{ id: "x", kind: "star", x: 0.5, y: 0.5, color: "red" }, { id: "y", kind: "text", x: 0.5, y: 0.5, color: "red" }, { id: "z", kind: "sign", sign: "unicorn", x: 0.5, y: 0.5, color: "red" }, null, "mark"];
    expect(() => draw([...strange, OLD[0]])).not.toThrow();
    const html = draw([...strange, OLD[0]]);
    expect(html.match(/<circle /g)?.length).toBe(1);
    expect(knownMark(OLD[3])).toBe(true);
    expect(knownMark({ id: "a", kind: "arrow", x1: 0, y1: 0, x2: "1", y2: 0, color: "red" })).toBe(false);
  });

  test("Sample port and Lift station carry letters; a kind on the photo twice is numbered, a kind alone is not (Fred, 2026-12-15)", () => {
    const s = (id: string, sign: string, x: number) => ({ id, kind: "sign", sign, x, y: 0.5, color: "red" });
    const html = draw([s("a", "grease_trap", 0.2), s("b", "grease_trap", 0.4), s("c", "sample_port", 0.6), s("d", "truck", 0.8), s("e", "truck", 0.9), s("f", "lift_station", 0.1)]);
    for (const t of [">GT 1<", ">GT 2<", ">SP<", ">LS<", ">1<", ">2<"]) expect(html).toContain(t);
    expect(html).not.toContain(">SP 1<");
    expect(html.match(/<rect /g)?.length).toBe(2); // the two numbered GT badges
    // marks saved with Key and Gate keep drawing; they number among themselves only
    expect(signNumbers([s("a", "gate", 0.1), s("b", "gate", 0.2), s("k", "key", 0.3)])).toEqual(new Map([["a", 1], ["b", 2]]));
    expect(SIGN_NAMES).toContain("sample_port");
    expect(SIGN_NAMES).toContain("lift_station");
  });

  test("a sign or point drawn at its free scale (0.25 to 4, over S M L), and brown is drawn (Fred, 2026-12-15)", () => {
    const sg = (scale: number | undefined, size?: string) => ({ id: "s", kind: "sign", sign: "lift_station", x: 0.5, y: 0.5, color: "brown", size, scale });
    expect(draw([sg(2)])).toContain('r="52" fill="#92400e"');
    expect(draw([sg(9)])).toContain('r="104"');
    expect(draw([sg(0.1)])).toContain('r="6.5"');
    expect(draw([sg(2, "s")])).toContain('r="52"');
    expect(draw([sg(undefined, "l")])).toContain('r="37.69');
  });

  test("a quarter turn moves every point, the bend point included; an unknown kind is kept as it is", () => {
    const bent = { id: "a", kind: "arrow", x1: 0.125, y1: 0.25, x2: 0.375, y2: 0.5, cx: 0.875, cy: 0.125, color: "red" } as Annotation; // shares a float holds exactly
    const sign = { id: "s", kind: "sign", sign: "key", x: 0.25, y: 0.75, color: "orange" } as Annotation;
    const odd = { id: "x", kind: "star", x: 0.1, y: 0.1 } as unknown as Annotation;
    const [a, s, x] = rotateAnnotations([bent, sign, odd], 90);
    expect(a).toEqual({ ...bent, x1: 0.75, y1: 0.125, x2: 0.5, y2: 0.375, cx: 0.875, cy: 0.875 });
    expect(s).toEqual({ ...sign, x: 0.25, y: 0.25 });
    expect(x).toBe(odd);
    // four quarter turns come back to the start; a straight arrow gains no bend
    expect(rotateAnnotations(rotateAnnotations([bent], 180), 180)[0]).toEqual(bent);
    expect("cx" in rotateAnnotations([OLD[3]], 270)[0]).toBe(false);
  });

  // ---- Trello #284 (Serena and Yannick through Fred, 2026-12-15) ----
  test("a sign as a box or a circle: the frame around the thing, its name once, numbered with its icons", () => {
    const m = (id: string, shape: string | undefined, x: number) => ({ id, kind: "sign", sign: "manhole", shape, x, y: 0.5, w: 0.2, h: 0.1, color: "green" });
    const html = draw([m("a", "round", 0.3), m("b", "box", 0.7), m("c", undefined, 0.5)]);
    expect(html).toContain('<ellipse cx="300" cy="500" rx="100" ry="50"');
    expect(html).toContain('<rect x="600" y="450" width="200" height="100"');
    for (const t of [">Manhole 1<", ">Manhole 2<", ">MH 3<"]) expect(html).toContain(t);
    // a frame without its size is not guessed: it falls back to the icon
    expect(frameOf({ id: "x", kind: "sign", sign: "manhole", shape: "box", x: 0.5, y: 0.5, color: "green" } as Annotation)).toBe(null);
    expect(draw([{ id: "x", kind: "sign", sign: "lock_box", shape: "box", x: 0.5, y: 0.5, color: "purple" }])).toContain('r="26" fill="#9333ea"');
  });

  test("the truck with a way is the 3D truck with its words; one saved before keeps its icon", () => {
    const t = (turn?: number) => ({ id: "t", kind: "sign", sign: "truck", x: 0.5, y: 0.5, color: "orange", turn });
    expect(draw([t(200)])).toContain("data-truck");
    expect(draw([t(200)])).toContain(">Truck parks here<");
    expect(draw([t()])).not.toContain("data-truck");
    expect(draw([t(0)])).not.toBe(draw([t(90)]));
    // a pull to the right of the middle is a quarter turn, towards you is a half
    expect([step5(wayOf(10, 0)), step5(wayOf(0, 10)), step5(wayOf(-10, 0)), step5(wayOf(0, -10))]).toEqual([90, 180, 270, 0]);
    const [l, , r] = truckRoom(90);
    expect(r - l).toBeCloseTo(2 * 60 * 2.7);
  });

  test("any colour as #rrggbb; a colour it does not know reads as red", () => {
    expect([hexOf("#12ab9f"), hexOf("purple"), hexOf("pink"), hexOf(undefined), hexOf("#12a")]).toEqual(["#12ab9f", "#9333ea", "#ef4444", "#ef4444", "#ef4444"]);
    expect(draw([{ id: "r", kind: "ring", x: 0.1, y: 0.1, w: 0.2, h: 0.2, color: "#12ab9f" }])).toContain('stroke="#12ab9f"');
  });

  test("small photos: signs are drawn bigger and without their names, large ones as they are", () => {
    const m = { id: "a", kind: "sign", sign: "manhole", shape: "round", x: 0.5, y: 0.5, w: 0.2, h: 0.2, color: "green" };
    const one = (props: object) => renderToStaticMarkup(createElement(MarkShape, { a: m, W: 1000, H: 1000, ...props }));
    expect(one({ mini: true })).not.toContain("Manhole");
    expect(one({})).toContain(">Manhole<");
    expect([boostFor(1000, 12), boostFor(100, 13), boostFor(0, 12)]).toEqual([1, 5, 1]);
  });

  test("an edit is kept inside its limits, and one that changes nothing is none", () => {
    expect(readEdit({ rot: 5, b: 900, c: 120, s: -4, sh: 30.4 })).toEqual({ rot: 1, b: 260, c: 120, s: 0, sh: 30 });
    expect([readEdit({ rot: 4, b: 100 }), readEdit(null), readEdit("x"), readEdit({})]).toEqual([null, null, null, null]);
    const html = renderToStaticMarkup(createElement(MarkedImage, { src: "x.jpg", alt: "", edit: { rot: 0, b: 150, c: 100, s: 100, sh: 0 } }));
    expect(html).toContain("filter:brightness(1.5) contrast(1) saturate(1)");
  });

  test("a quarter turn turns a frame's shape and the truck's way with the photo", () => {
    const f = { id: "f", kind: "sign", sign: "danger", shape: "box", x: 0.25, y: 0.5, w: 0.5, h: 0.125, color: "yellow" } as Annotation;
    const t = { id: "t", kind: "sign", sign: "truck", x: 0.25, y: 0.75, color: "orange", turn: 300 } as Annotation;
    const [a, b] = rotateAnnotations([f, t], 90);
    expect(a).toEqual({ ...f, x: 0.5, y: 0.25, w: 0.125, h: 0.5 });
    expect(b).toEqual({ ...t, x: 0.25, y: 0.25, turn: 30 });
    expect(rotateAnnotations(rotateAnnotations([f, t], 90), 270)).toEqual([f, t]);
  });
});
