// @ts-expect-error bun test runner types are not installed
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkedImage } from "@/components/MarkedImage";
import { knownMark, rotateAnnotations, SIGN_NAMES, type Annotation } from "@/lib/access-pdf-types";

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
    expect(html).toContain('<line x1="100" y1="100" x2="500" y2="500" stroke="#ef4444" stroke-width="6" marker-end="url(#mi-arrow-red)"');
    expect(html).toContain('<rect x="20" y="100" width="290" height="600" fill="none" stroke="#3b82f6" stroke-width="6"');
    expect(html).toContain('font-size="22" font-weight="bold" fill="#eab308">Lid</text>');
  });

  test("the eight signs draw: three with letters, five with a picture", () => {
    const signs = SIGN_NAMES.map((sign, i) => ({ id: "s" + i, kind: "sign", sign, x: 0.5, y: 0.5, color: "red" }));
    const html = draw(signs);
    for (const t of [">GT<", ">MH<", ">CO<"]) expect(html).toContain(t);
    expect(html.match(/viewBox="0 0 24 24"/g)?.length).toBe(5);
    expect(html.match(/r="26" fill="#ef4444"/g)?.length).toBe(8);
  });

  test("a bent arrow is a curve through its bend point; a size scales the mark", () => {
    const html = draw([{ id: "a", kind: "arrow", x1: 0, y1: 0, x2: 1, y2: 0, cx: 0.5, cy: 0.5, color: "black", size: "l" }]);
    // the curve's control point is 2 x the bend minus the middle of the ends: (500, 1000), so it passes (500, 500)
    expect(html).toContain('d="M 0 0 Q 500 1000 1000 0"');
    expect(html).toContain('stroke="#18181b" stroke-width="8.7"');
    expect(html).toContain('url(#mi-arrow-black)');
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
});
