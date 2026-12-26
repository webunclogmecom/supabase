// node scripts/lib/late_note_owner.test.js   Which visit a late note's pictures belong to (Trello #294). Real cases, no network.
const assert = require('assert');
const { lateNoteOwner, takenFarFrom, takenInFile, takenInName, dayInWords, easternMs } = require('./late_note_owner');
const v = (id, visit_date, completed_at) => ({ id, visit_date, completed_at });
const own = (visits, taken, postedAt, text) => lateNoteOwner({ visits, taken, postedAt, saidOn: dayInWords(text, postedAt) });

// 090-OAK: night of Dec 16, closed Dec 17 6:23 AM, posted Dec 23
const oak = [v(6250, '2026-12-16', '2026-12-17T11:23:44Z'), v(1, '2026-11-15', '2026-11-16T05:07:00Z')];
assert.equal(own(oak, ['2026-12-17T06:17', '2026-12-17T06:17'], '2026-12-23T14:51:36Z', 'Job complete'), 6250);
// 009-CN: posted Dec 14 about Dec 3, with a visit on Dec 13; only the words name the day
const cn = [v(12549, '2026-12-13', '2026-12-14T16:45:54Z'), v(12550, '2026-12-03', '2026-12-14T18:55:44Z'), v(11443, '2026-12-04', '2026-12-04T17:56:24Z')];
assert.equal(own(cn, [null, null], '2026-12-14T18:56:30Z', 'Job performer  Aaron on December 3 at 11:20 pm '), 12550);
// ... by the picture alone (Dec 3, 10:36 PM) the visits of Dec 3 and Dec 4 are too close to call; the words settle it
assert.equal(own(cn, ['2026-12-03T22:36'], '2026-12-14T18:56:30Z', ''), null);
assert.equal(own(cn, ['2026-12-03T22:36'], '2026-12-14T18:56:30Z', 'December 3'), 12550);
// a stop where nobody could get in is no visit: 140-TYO, Nov 13, next visit Nov 18
assert.equal(own([v(1, '2026-11-18', null), v(2, '2026-10-20', '2026-10-21T05:00:00Z')], ['2026-11-13T03:51'], '2026-11-13T08:54:43Z', 'No key in lockbox'), null);
// two visits of the job on one day: a tie, nobody guesses
assert.equal(own([v(1, '2026-11-24', '2026-11-24T20:31:00Z'), v(2, '2026-11-24', '2026-11-24T20:41:00Z')], ['2026-11-24T14:44'], '2026-12-01T12:00:00Z', ''), null);
// pictures of two nights in one note, words against pictures, no date at all, a date after the post: not sure
assert.equal(own(oak, ['2026-12-17T06:17', '2026-12-20T06:17'], '2026-12-23T14:51:36Z', ''), null);
assert.equal(own(oak, ['2026-12-17T06:17'], '2026-12-23T14:51:36Z', 'done December 21'), null);
assert.equal(own(oak, [null], '2026-12-23T14:51:36Z', 'Job complete'), null);
assert.equal(own(oak, ['2026-12-25T06:17'], '2026-12-23T14:51:36Z', ''), null);
assert.equal(own([], ['2026-12-17T06:17'], '2026-12-23T14:51:36Z', ''), null);

// never on a visit more than 3 days from every date we have; 052-PV, closed 2 days after its date, stays
const far = (visit_date, taken, saidOn = null) => takenFarFrom({ visit_date, taken, saidOn, postedAt: '2026-12-26T06:30:00Z' });
assert.equal(far('2026-12-25', ['2026-12-17T02:30'], '2026-12-20'), true);
assert.equal(far('2026-12-16', ['2026-12-18T03:51', null]), false);
assert.equal(far('2026-12-25', [null]), false);
assert.equal(far('2026-12-25', [], '2026-12-20'), true);

assert.equal(dayInWords('Friday Aug 21  service ', '2026-08-24T17:56:00Z'), '2026-08-21');
assert.equal(dayInWords('Grecia job on dec 11', '2026-12-17T16:02:53Z'), '2026-12-11');
assert.equal(dayInWords('service December 30th', '2027-01-04T15:00:00Z'), '2026-12-30');
assert.equal(dayInWords('come back January 5', '2026-12-26T15:00:00Z'), null);
assert.equal(dayInWords('Dec 3, next service Jan 15', '2026-12-04T15:00:00Z'), '2026-12-03');
assert.equal(dayInWords('Dec 3 and Dec 5', '2026-12-14T15:00:00Z'), null);
assert.equal(dayInWords('Marked 3 manholes, May 45', '2026-12-14T15:00:00Z'), null);
assert.equal(dayInWords('Feb 30', '2026-12-14T15:00:00Z'), null);
assert.equal(dayInWords('Mark 5 minutes, Separated 2 lines', '2026-12-14T15:00:00Z'), null);
assert.equal(dayInWords('September 9th', '2026-12-14T15:00:00Z'), '2026-09-09');
assert.equal(dayInWords('Sample 22, Grease 1, Water 14 Sludge 7', '2026-12-03T09:32:02Z'), null);

assert.equal(takenInName('photo_1797551565785.heic'), '2026-12-17T18:52');
assert.equal(takenInName('20261220_105553.MOV'), '2026-12-20T10:55');
assert.equal(takenInName('TC_01077.jpg'), null);
assert.equal(new Date(easternMs('2026-07-01T00:30')).toISOString(), '2026-07-01T04:30:00.000Z');
assert.equal(new Date(easternMs('2026-12-17T06:17')).toISOString(), '2026-12-17T11:17:00.000Z');
assert.ok(Number.isNaN(easternMs('x')) && Number.isNaN(easternMs(null)));

// the smallest file with a date inside, in both byte orders; and files without one
for (const le of [true, false]) {
  const b = Buffer.alloc(80), w16 = (n, o) => le ? b.writeUInt16LE(n, o) : b.writeUInt16BE(n, o), w32 = (n, o) => le ? b.writeUInt32LE(n, o) : b.writeUInt32BE(n, o);
  b.write('Exif\0\0', 0, 'latin1'); b.write(le ? 'II' : 'MM', 6, 'latin1'); w16(42, 8); w32(8, 10);
  w16(1, 14); w16(0x8769, 16); w16(4, 18); w32(1, 20); w32(26, 24); w16(1, 32); w16(0x9003, 34); w16(2, 36); w32(20, 38); w32(44, 42);
  b.write('2026:12:17 06:17:58\0', 50, 'latin1');
  assert.equal(takenInFile(b), '2026-12-17T06:17');
  assert.equal(takenInFile(b.subarray(0, 55)), null);
}
assert.equal(takenInFile(Buffer.from('no date here')), null);
console.log('late_note_owner: all cases pass');
