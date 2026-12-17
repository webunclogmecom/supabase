// @ts-expect-error bun test runner types are not installed
import { expect, test } from "bun:test";
import { hold, MAX_ZOOM, zoomAt } from "./zoom";

const room = { w: 400, h: 600 }, photo = { w: 400, h: 300 }; // a wide photo on a phone: bars above and under it

test("the point under the finger stays under the finger", () => {
  const v = zoomAt({ s: 1, x: 0, y: 0 }, 4, 100, -50, room, photo);
  // the photo's point that was at (100, -50) is drawn at (100, -50) again
  expect([v.x + 100 * v.s, v.y + -50 * v.s]).toEqual([100, -50]);
});
test("no edge comes inside the box, and a photo smaller than the box stays in the middle", () => {
  expect(hold({ s: 2, x: 9999, y: 9999 }, room, photo)).toEqual({ s: 2, x: 200, y: 0 });
  expect(hold({ s: 4, x: -9999, y: -9999 }, room, photo)).toEqual({ s: 4, x: -600, y: -300 });
  expect(hold({ s: 1, x: 50, y: 50 }, room, photo)).toEqual({ s: 1, x: 0, y: 0 });
});
test("never smaller than whole, never closer than the most, and back to whole is exactly whole", () => {
  expect(zoomAt({ s: 1, x: 0, y: 0 }, 0.2, 10, 10, room, photo)).toEqual({ s: 1, x: 0, y: 0 });
  expect(zoomAt({ s: 4, x: -300, y: 100 }, 99, 0, 0, room, photo).s).toBe(MAX_ZOOM);
  expect(zoomAt({ s: 4, x: -300, y: 100 }, 1, 50, 50, room, photo)).toEqual({ s: 1, x: 0, y: 0 });
});
