// repeat-send.ts: the ONE rule of D1 and Q4 (Fred, 2026-12-13: before a second send of the same email inside 10 minutes,
// the system asks first, "<Name> sent this to the city 3 minutes ago. Send it again?", and a person can still send again on
// purpose; the same evening, "go with Q4 yes" for Admin Review's city emails). send-derm-email (the DERM emails, to the
// city and to clients) and send-visit-photos-email (the Job Completion Report to the city) ask it BEFORE anything is
// rendered or mailed. A call made by a person, without confirm_repeat: true, that repeats a 'sent' row of the same email
// less than 10 minutes old gets HTTP 409 with repeatAnswer() and nothing is sent. The apps show `message` in their own
// dialog and repeat the same call with confirm_repeat: true. Import-free, so repeat-send.test.mjs runs it under plain
// Node: no function is called and nothing is sent.

export const REPEAT_WINDOW_MINUTES = 10

export type SentRow = { sent_at: string; sent_by_email: string | null }
export type Employee = { id: number; full_name: string | null; email: string | null }

/** The rows sent less than 10 minutes before `now`, newest first. A row a little ahead of `now` (two clocks) counts as
 *  just sent; an unreadable time never counts. */
export function recentSends<T extends SentRow>(rows: T[], now: number): T[] {
  return rows
    .filter((r) => now - Date.parse(r.sent_at) < REPEAT_WINDOW_MINUTES * 60_000)
    .sort((a, b) => Date.parse(b.sent_at) - Date.parse(a.sent_at))
}

/** Who sent it, as the apps name a sender (derm.visits): no sender is the hourly automatic email, the shared office login
 *  is the office account, else the employee's full name. Never an address: "Someone" when nobody matches. */
export function senderName(email: string | null, employees: Employee[]): string {
  const e = (email ?? '').trim().toLowerCase()
  if (!e) return 'The system'
  if (e === 'contact@unclogme.com') return 'The office account'
  const named = employees
    .filter((x) => (x.email ?? '').trim().toLowerCase() === e && (x.full_name ?? '').trim())
    .sort((a, b) => a.id - b.id)[0]
  return named?.full_name?.trim() || 'Someone'
}

/** The 409 body. `newest` is recentSends()[0]; `count` how many recipients of the call repeat a send. */
export function repeatAnswer(newest: SentRow, count: number, to: 'city' | 'client', employees: Employee[], now: number) {
  const who = senderName(newest.sent_by_email, employees)
  const minutes = Math.max(0, Math.floor((now - Date.parse(newest.sent_at)) / 60_000))
  const ago = minutes < 1 ? 'less than a minute ago' : minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`
  const place = to === 'city' ? 'the city' : count > 1 ? 'the clients' : 'the client'
  const message = count > 1
    ? `${who} sent ${count} of these to ${place} ${ago}. Send them again?`
    : `${who} sent this to ${place} ${ago}. Send it again?`
  return {
    error: 'sent_recently', message, who, minutes,
    detail: `blocker=sent_recently count=${count} window=${REPEAT_WINDOW_MINUTES}m; the same call with confirm_repeat: true sends`,
  }
}
