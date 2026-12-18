// @ts-expect-error bun test runner types are not installed
import { afterEach, describe, expect, jest, setSystemTime, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DriverPage, type DriverPageData, type DriverPagePhoto } from "@/components/DriverPage";
import { todayHours, watchToday } from "@/lib/today";

// The driver view of the Site file (Trello #259 part 2, D3 and all defaults, Fred 2026-12-14): only today's access hours,
// worked out in Eastern time and kept current, and Equipment cut to what is on site.
const ET = (iso: string) => new Date(iso);
const MON_3PM = "2026-12-14T15:00:00-05:00";
const NIGHT = { open: "23:30", close: "09:00" };
// 001-VIN: 11:30 PM to 9:00 AM on five nights, no access Friday and Saturday (Thursday night runs into Friday morning).
const VIN = { mon: NIGHT, tue: NIGHT, wed: NIGHT, thu: NIGHT, sun: NIGHT };
const EARLY = { open: "00:00", close: "06:00" };
const DKC = { mon: EARLY, tue: EARLY, wed: EARLY, thu: EARLY, fri: EARLY, sat: EARLY, sun: EARLY };
const ALL = { open: "00:00", close: "00:00" };
const ANY = { mon: ALL, tue: ALL, wed: ALL, thu: ALL, fri: ALL, sat: ALL, sun: ALL };

afterEach(() => {
  jest.useRealTimers();
  setSystemTime();
});

describe("today's hours", () => {
  test("Monday: today's own window, the day named with its date, the week kept for See every day", () => {
    const t = todayHours(DKC, ET(MON_3PM))!;
    expect([t.dayName, t.dateLabel]).toEqual(["Monday", "Dec 14"]);
    expect(t.lines).toEqual([{ text: "12:00 AM to 6:00 AM" }]);
    expect(t.next).toBe(null);
    expect(t.week.map((d) => d.isToday)).toEqual([true, false, false, false, false, false, false]);
    expect(t.week[6]).toEqual({ day: "Sunday", text: "12:00 AM to 6:00 AM", isToday: false });
  });

  test("overnight keeps its word, and last night's window still open this morning shows too", () => {
    expect(todayHours(VIN, ET(MON_3PM))!.lines).toEqual([
      { text: "Until 9:00 AM this morning", sub: "Sunday night's window" },
      { text: "11:30 PM to 9:00 AM Tuesday", sub: "overnight" },
    ]);
  });

  test("Friday at 3 AM: no window of its own, but Thursday night's runs to 9:00 AM", () => {
    const t = todayHours(VIN, ET("2026-12-18T03:00:00-05:00"))!;
    expect(t.dayName).toBe("Friday");
    expect(t.lines).toEqual([{ text: "Until 9:00 AM this morning", sub: "Thursday night's window" }]);
    expect(t.next).toBe("Sunday, 11:30 PM to 9:00 AM");
  });

  test("a day with no access: nothing to show today, and the next day it opens", () => {
    const t = todayHours(VIN, ET("2026-12-19T15:00:00-05:00"))!;
    expect([t.dayName, t.dateLabel]).toEqual(["Saturday", "Dec 19"]);
    expect(t.lines).toEqual([]);
    expect(t.next).toBe("Sunday, 11:30 PM to 9:00 AM");
  });

  test("Any time keeps its words, even after an overnight window", () => {
    expect(todayHours(ANY, ET(MON_3PM))!.lines).toEqual([{ text: "Any time" }]);
    expect(todayHours({ ...ANY, sun: NIGHT }, ET(MON_3PM))!.lines).toEqual([{ text: "Any time" }]);
  });

  test("no hours on file: nothing", () => {
    expect(todayHours(null, ET(MON_3PM))).toBe(null);
    expect(todayHours({}, ET(MON_3PM))).toBe(null);
  });

  test("the day turns at midnight Eastern, not UTC, in winter and in summer", () => {
    expect(todayHours(VIN, ET("2026-12-15T04:59:59Z"))!.dayName).toBe("Monday");
    const tue = todayHours(VIN, ET("2026-12-15T05:00:00Z"))!;
    expect([tue.dayName, tue.dateLabel]).toEqual(["Tuesday", "Dec 15"]);
    expect(tue.lines[0]).toEqual({ text: "Until 9:00 AM this morning", sub: "Monday night's window" });
    expect(todayHours(VIN, ET("2027-07-06T03:59:59Z"))!.dayName).toBe("Monday");
    expect(todayHours(VIN, ET("2027-07-06T04:00:00Z"))!.dayName).toBe("Tuesday");
  });
});

describe("today stays today", () => {
  // The page listens on document; the test runner has none, so it gets a bare event target for the test.
  const withDocument = (run: (doc: EventTarget) => void) => {
    const doc = new EventTarget();
    (globalThis as { document?: unknown }).document = doc;
    try {
      run(doc);
    } finally {
      delete (globalThis as { document?: unknown }).document;
    }
  };

  test("the minute check turns the page at midnight Eastern, once", () => {
    withDocument(() => {
      jest.useFakeTimers();
      setSystemTime(ET("2026-12-14T23:59:30-05:00"));
      let turns = 0;
      const stop = watchToday(() => turns++);
      jest.advanceTimersByTime(60_000); // 12:00:30 AM Tuesday
      expect(turns).toBe(1);
      jest.advanceTimersByTime(10 * 60_000);
      expect(turns).toBe(1);
      stop();
    });
  });

  test("coming back to the front reads the day again (a page left open since yesterday)", () => {
    withDocument((doc) => {
      jest.useFakeTimers();
      setSystemTime(ET(MON_3PM));
      let turns = 0;
      const stop = watchToday(() => turns++);
      doc.dispatchEvent(new Event("visibilitychange"));
      expect(turns).toBe(0); // same day: nothing to redo
      setSystemTime(ET("2026-12-15T07:30:00-05:00")); // the phone slept: no minute check ran
      doc.dispatchEvent(new Event("visibilitychange"));
      expect(turns).toBe(1);
      stop();
      setSystemTime(ET("2026-12-16T07:30:00-05:00"));
      doc.dispatchEvent(new Event("visibilitychange"));
      expect(turns).toBe(1); // stopped: no listener left
    });
  });
});

describe("the page drivers open", () => {
  const photo = (id: number, section: DriverPagePhoto["section"]): DriverPagePhoto => ({ photo_id: id, section, note: null, marks: [], rot: 0, rot_now: 0, url: `${id}.jpg`, thumb: null });
  const draw = (facts: Record<string, unknown>, hours: unknown, photos: DriverPagePhoto[], at: string, traps?: DriverPageData["content"]["traps"]) => {
    setSystemTime(ET(at));
    const page: DriverPageData = {
      property: { name: null, address: "1 Test St", city: "Miami", lat: 25.8, lng: -80.2, client_code: "112-YA", client_name: "Test client" },
      version: 1,
      approved_at: null,
      approved_by: null,
      content: { facts, hours, notes: null, contacts: [], site_map: { pins: { truck: { lat: 25.8, lng: -80.2 } } }, include_map: true, traps },
    };
    return renderToStaticMarkup(createElement(DriverPage, { page, photos }));
  };

  test("today only: No access today in words, the next day it opens, the week folded", () => {
    const html = draw({}, VIN, [], "2026-12-19T15:00:00-05:00");
    expect(html).toContain("Today, Saturday Dec 19");
    expect(html).toContain(">No access today<");
    expect(html).toContain("Next: Sunday, 11:30 PM to 9:00 AM");
    expect(html).toContain("See every day");
    expect(html).not.toContain(">Wednesday<");
    expect(html).toContain('aria-label="Directions to the truck spot"');
  });

  test("equipment: a count above 0 is a chip, a 0 is named Not on site, an empty answer is hidden", () => {
    const facts = { gt_systems: 2, gallons: 1200, manholes: "4", cleanouts: 0, sample_ports: 0, lift_stations: 0, water_tanks: null, water_tank_capacity: "" };
    const html = draw(facts, DKC, [photo(1, "grease_trap")], MON_3PM);
    for (const chip of ["2 grease trap systems", "1,200 gal", "4 manholes"]) expect(html).toContain(`>${chip}<`);
    expect(html).toContain("Not on site: clean outs, sample ports, lift stations<");
    expect(html).not.toMatch(/>0</);
    expect(html).not.toMatch(/water tank/i);
  });

  test("a capacity of 0 says nothing; water tank capacity shows with the water tanks", () => {
    const html = draw({ gallons: 0, water_tanks: 1, water_tank_capacity: 500 }, DKC, [], MON_3PM);
    expect(html).toContain(">1 water tank<");
    expect(html).toContain(">500 gal water tank<");
    expect(html).not.toContain("0 gal<");
    expect(html).not.toContain("Not on site");
  });

  test("a photo section shows whenever it has photos, even when its count says 0", () => {
    const html = draw({ gt_systems: 0, lift_stations: 0 }, DKC, [photo(1, "grease_trap"), photo(2, "lift_station")], MON_3PM);
    expect(html).toContain('aria-label="Open Grease trap photo 1"');
    expect(html).toContain('aria-label="Open Lift station photo 1"');
    expect(html).toContain("Not on site: grease trap systems, lift stations<");
  });

  // Fred's pick D1 (2026-12-18): "grease trap one should have the picture for grease trap one, grease trap two ... for grease trap two"
  test("each grease trap has its title, its size and its own photos, the ones of all first, its plate last", () => {
    const at = (id: number, trap?: number, plate?: boolean) => ({ ...photo(id, "grease_trap"), trap, plate });
    const traps = [{ model: "SI-50", gallons: 65 }, { model: "GB-75", gallons: 1125, l: 48, w: 24, h: 36 }, {}];
    const html = draw({ gt_systems: 3, gallons: 1190 }, DKC, [at(1, 2, true), at(2, 2), at(3), at(4, 1)], MON_3PM, traps);
    expect(html).toContain(">SI-50 · 65 gal<");
    expect(html).toContain(">GB-75 · 1,125 gal · 48 x 24 x 36 in<");
    const order = [...html.matchAll(/aria-label="Open ([^"]+ photo \d)"/g)].map((m) => m[1]);
    expect(order).toEqual(["All the grease traps photo 1", "Grease trap 1 photo 1", "Grease trap 2 photo 1", "Grease trap 2 photo 2"]);
    expect(html.indexOf("2.jpg")).toBeLessThan(html.indexOf("1.jpg"));
    expect(html).not.toContain("GT3"); // nothing is known of it
  });
  test("with one grease trap: no second title, its model and size under the chips", () => {
    const html = draw({ gt_systems: 1, gallons: 65 }, DKC, [photo(1, "grease_trap")], MON_3PM, [{ model: "SI-50", gallons: 65, l: 48, w: 24, h: 36 }]);
    expect(html).toContain(">SI-50 · 48 x 24 x 36 in<");
    expect(html).not.toContain("GT1");
    expect(html).toContain('aria-label="Open Grease trap photo 1"');
  });
});
