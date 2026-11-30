// copy-list.ts: the CC and BCC fields of the Monthly Report's send window (Trello #238, A4). Downloaded byte-identical
// beside MonthlyReportPage.tsx: change it here, never in an app. Check: node --experimental-strip-types copy-list.check.mjs
//
// Fred, 2026-11-29: "any email can get a copy if it's typed out, but put a message warning-like about sending something
// outside the @ayache or @unclogme, BCC empty", then, with Google's own warning as the picture: "the warning is too long
// tho, let's copy Google with it". The server (lwt-monthly send_email) checks the lists again; it blocks no outside address.

// The same shape the server accepts (lwt-monthly COPY_RE): something@something.something, no spaces, commas or brackets.
export const COPY_RE = /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/
export const MAX_COPIES = 10
// Where an address GOES, not who signs in (root CLAUDE.md: the two domain checks that stay on purpose are of this kind).
const OURS = ['unclogme.com', 'ayache.com']

export const isOurs = (a: string): boolean => OURS.includes((a.split('@')[1] || '').toLowerCase())

// What a person typed or pasted, cut at commas, semicolons, spaces and line ends; "Name <a@b.com>" keeps the address.
export function splitTyped(text: string): string[] {
  return text.replace(/[^,;<>\n]*<([^<>]+)>/g, ' $1 ').split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)
}

// Adds what was typed to a list: each real address once, never one already in the list, in `other` (the other field) or
// the county's own address. Returns the new list, what could not be read, and whether the list was full.
export function addCopies(list: string[], text: string, other: string[], county: string | null | undefined):
  { list: string[]; bad: string[]; full: boolean } {
  const out = [...list], bad: string[] = []
  let full = false
  for (const a of splitTyped(text)) {
    if (!COPY_RE.test(a)) { bad.push(a); continue }
    if (out.includes(a) || other.includes(a) || a === (county || '').toLowerCase()) continue
    if (out.length >= MAX_COPIES) { full = true; continue }
    out.push(a)
  }
  return { list: out, bad, full }
}

// The copy setting (public.app_config lwt_county_cc, sent as county_cc): the CC the window opens with.
export const settingCopies = (v: string | null | undefined): string[] => addCopies([], v || '', [], null).list

// The addresses that get the warning, in the order they show.
export const outsideOf = (...lists: string[][]): string[] => lists.flat().filter((a) => !isOurs(a))

// The warning, Google's shape: a bold line, then who.
export function warningWords(outside: string[]): { lead: string; rest: string } | null {
  if (!outside.length) return null
  const names = outside.length === 1 ? outside[0]
    : `${outside.slice(0, -1).join(', ')} and ${outside[outside.length - 1]}`
  return { lead: 'Make sure this is someone you trust.', rest: `${names} ${outside.length === 1 ? 'does' : 'do'} not belong to UnclogMe.` }
}
