// Today's access hours on the Site file drivers open (Trello #259 part 2, D3, Fred 2026-12-14), from the same seven rows
// as the week (driverHoursRows), so the words stay the same. "Today" is the phone's date in Eastern time, never a visit's:
// the page is per location. A window that started last night and runs past midnight is open this morning too (001-VIN:
// Thursday 11:30 PM to Friday 9:00 AM), so a day with no hours of its own can still be open.
import { driverHoursRows } from "@/lib/format";

export type TodayLine = { text: string; sub?: string };
export type TodayHours = {
  dayName: string; // "Monday"
  dateLabel: string; // "Dec 14"
  lines: TodayLine[]; // empty: no access today
  next: string | null; // today has no window of its own: the next day that opens, "Sunday, 11:30 PM to 9:00 AM"
  week: { day: string; text: string; isToday: boolean }[];
};

const NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const OVERNIGHT = /^(.+?) to (.+?) \(overnight\)$/;
const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "long" });
const monthDay = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });

export function todayHours(value: unknown, now: Date): TodayHours | null {
  const rows = driverHoursRows(value);
  if (rows.length === 0) return null;
  const idx = NAMES.indexOf(weekday.format(now));
  const own = rows[idx], yesterday = rows[(idx + 6) % 7];
  const lines: TodayLine[] = [];
  if (own.text === "Any time") lines.push({ text: "Any time" });
  else {
    const carry = OVERNIGHT.exec(yesterday.text);
    if (carry) lines.push({ text: `Until ${carry[2]} this morning`, sub: `${yesterday.day} night's window` });
    const night = OVERNIGHT.exec(own.text);
    if (night) lines.push({ text: `${night[1]} to ${night[2]} ${NAMES[(idx + 1) % 7]}`, sub: "overnight" });
    else if (own.text !== "No access") lines.push({ text: own.text });
  }
  let next: string | null = null;
  if (own.text === "No access")
    for (let k = 1; k < 7 && !next; k++) {
      const r = rows[(idx + k) % 7];
      if (r.text !== "No access") next = `${r.day}, ${r.text.replace(" (overnight)", "")}`;
    }
  return { dayName: NAMES[idx], dateLabel: monthDay.format(now), lines, next, week: rows.map((r, i) => ({ ...r, isToday: i === idx })) };
}

/**
 * Calls back when the Eastern date has turned, so a page left open shows the new day's hours: checked each minute (so at
 * midnight Eastern) and when the page comes back to the front, since a sleeping phone skips the minute checks.
 * Returns the stop function.
 */
export function watchToday(onNewDay: () => void): () => void {
  let day = monthDay.format(new Date());
  const check = () => {
    const d = monthDay.format(new Date());
    if (d !== day) {
      day = d;
      onNewDay();
    }
  };
  const minute = setInterval(check, 60_000);
  document.addEventListener("visibilitychange", check);
  return () => {
    clearInterval(minute);
    document.removeEventListener("visibilitychange", check);
  };
}
