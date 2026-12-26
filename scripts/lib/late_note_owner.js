// Which visit do a job note's pictures belong to? The date the pictures were TAKEN decides, never the date they were posted.
// Trello #294, Fred 2026-12-26: "the issue is knowing how pictures that late can know which visit they belong to".
// Used by scripts/sync/sync_jobber_note_photos.js. Fails closed: null = not certain, so no visit takes them.
const H = 3600000;
const MAX_FROM_VISIT = 36 * H; // a night visit ends the next morning, and may have been closed days later
const MIN_LEAD = 6 * H;        // the next best visit must be this much further away, else it is a tie
const WALL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const p2 = n => String(n).padStart(2, '0');

const easternWall = (ms) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};
// Eastern wall time 'YYYY-MM-DDTHH:MM' -> ms, NaN when it is not a real date
function easternMs(wall) {
  const asUtc = WALL.test(wall) ? Date.parse(`${wall}:00Z`) : NaN;
  if (!Number.isFinite(asUtc) || new Date(asUtc).toISOString().slice(0, 16) !== wall) return NaN; // Feb 30 rolls over in JS
  const guess = asUtc + 5 * H; // read the offset near that same Eastern moment
  return asUtc + (guess - Date.parse(`${easternWall(guess)}:00Z`));
}

// The date taken that the camera wrote inside the file (EXIF DateTimeOriginal), 'YYYY-MM-DDTHH:MM' or null. JPEG and HEIC:
// both hold the same small TIFF block, so it is looked for, not reached through the container. Jobber keeps it in the ORIGINAL
// (NoteFile.downloadUrl); its converted copy (NoteFile.url) of a HEIC has none.
function takenInFile(buf) {
  for (let at = buf.indexOf('Exif\0\0', 0, 'latin1'); at >= 0; at = buf.indexOf('Exif\0\0', at + 6, 'latin1')) {
    try {
      const base = at + 6, le = buf.toString('latin1', base, base + 2) === 'II';
      const u16 = o => le ? buf.readUInt16LE(base + o) : buf.readUInt16BE(base + o);
      const u32 = o => le ? buf.readUInt32LE(base + o) : buf.readUInt32BE(base + o);
      if (u16(2) !== 42) continue;
      const tag = (ifd, want) => { for (let i = 0; i < u16(ifd); i++) { const e = ifd + 2 + i * 12; if (u16(e) === want) return u32(e + 8); } return null; };
      const sub = tag(u32(4), 0x8769), off = sub && tag(sub, 0x9003);
      const m = off && buf.toString('latin1', base + off, base + off + 19).match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2})/);
      if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;
    } catch { /* cut-off or damaged block: not a date */ }
  }
  return null;
}
// The date taken in the file's own name: photo_<ms> (the Jobber app's camera) or 20261220_105603 (Android).
function takenInName(name) {
  const ms = /^photo_(1\d{12})\b/.exec(name || ''), d = /(?:^|_)(20\d{2})(\d{2})(\d{2})_(\d{2})(\d{2})\d{2}/.exec(name || '');
  return ms ? easternWall(Number(ms[1])) : d ? `${d[1]}-${d[2]}-${d[3]}T${d[4]}:${d[5]}` : null;
}
// The day the note itself names: "service May 29", "Job performer Aaron on December 3 at 11:20 pm". 'YYYY-MM-DD' or null;
// two different days = null. The year is the one nearest to the post, and a day still to come is not the day of the work.
function dayInWords(text, postedAt) {
  const posted = easternWall(Date.parse(postedAt)).slice(0, 10), days = new Set();
  const M = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  for (const m of String(text || '').matchAll(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?!\s*:)/gi)) {
    const y = Number(posted.slice(0, 4)), md = `-${p2(M.indexOf(m[1].slice(0, 3).toLowerCase()) + 1)}-${p2(m[2])}`;
    const off = d => Math.abs(easternMs(`${d}T12:00`) - Date.parse(postedAt));
    const day = [y - 1 + md, y + md, y + 1 + md].filter(d => Number.isFinite(off(d))).sort((a, b) => off(a) - off(b))[0];
    if (day && day <= posted) days.add(day); // "come back January 5" names no day of the work
  }
  return days.size === 1 ? [...days][0] : null;
}

// visits: [{ id, visit_date, completed_at }] of the note's job. taken: ['YYYY-MM-DDTHH:MM' | null], Eastern. saidOn: dayInWords.
function lateNoteOwner({ visits, taken, saidOn, postedAt }) {
  const noon = v => easternMs(`${String(v.visit_date).slice(0, 10)}T12:00`);
  const t = (taken || []).map(easternMs).filter(ms => ms <= Date.parse(postedAt) + H).sort((a, b) => a - b); // NaN and the future drop out
  if (t.length) {
    if (t[t.length - 1] - t[0] > MAX_FROM_VISIT) return null; // pictures of different nights in one note
    if (saidOn && Math.abs(easternMs(`${saidOn}T12:00`) - t[0]) > MAX_FROM_VISIT) return null; // the words name another day
    const at = t[t.length >> 1];
    const far = v => {
      const c = Date.parse(v.completed_at), n = noon(v); // completed_at is when it was closed, trusted only near the day
      return Math.abs(at - (Math.abs(c - n) <= 30 * H ? c : n));
    };
    const near = visits.map(v => ({ id: v.id, day: String(v.visit_date).slice(0, 10), d: far(v) })).filter(x => Number.isFinite(x.d)).sort((x, y) => x.d - y.d);
    const named = near.filter(x => x.day === saidOn && x.d <= MAX_FROM_VISIT);
    if (named.length === 1) return named[0].id; // the pictures and the words agree
    const [a, b] = near;
    return a && a.d <= MAX_FROM_VISIT && (!b || b.d - a.d >= MIN_LEAD) ? a.id : null;
  }
  const same = saidOn ? visits.filter(v => String(v.visit_date).slice(0, 10) === saidOn) : [];
  return same.length === 1 ? same[0].id : null;
}
// Not certain whose they are, but certainly not this visit's: every date we have is more than 3 days from it.
function takenFarFrom({ visit_date, taken, saidOn, postedAt }) {
  const noon = easternMs(`${String(visit_date).slice(0, 10)}T12:00`);
  const t = [...(taken || []), saidOn && `${saidOn}T12:00`].map(easternMs).filter(ms => ms <= Date.parse(postedAt) + H);
  return t.length > 0 && t.every(ms => Math.abs(ms - noon) > 72 * H);
}
module.exports = { lateNoteOwner, takenFarFrom, takenInFile, takenInName, dayInWords, easternMs, easternWall };
