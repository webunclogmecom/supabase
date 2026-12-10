// Schedule intake's day and people (Trello #273): today ET plus N days, the day's label, and a list of names.

/** The ET calendar date N days from today, 'YYYY-MM-DD', computed when called (Building Apps rule 5b). */
export function etDayISO(plusDays: number, now: Date = new Date()): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + plusDays);
  return d.toISOString().slice(0, 10);
}

/** 'Tue, Dec 8' for a 'YYYY-MM-DD' date (a date only: no time zone shift). */
export function intakeDayLabel(day: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(
    new Date(`${day}T12:00:00Z`),
  );
}

/** "Diego", "Diego and Serena Natali", "A, B and C". */
export function namesList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
