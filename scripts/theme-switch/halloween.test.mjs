// Checks the Thanksgiving and Christmas windows of the shared holiday file.
//   node --experimental-strip-types scripts/theme-switch/halloween.test.mjs [git ref of the file before the change]
// With a ref (default HEAD~1 is NOT assumed: pass one), the file at that ref is the control: it must FAIL at least one
// window case (the cases its change moved), or this test proves nothing. Since 2026-11-22 (the start moved to Monday
// 9:00 AM ET) a file from before that day fails the Monday and Tuesday cases. Since 2026-12-20 (the Christmas look,
// Trello #292) a file from before that day fails every Christmas case.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const et = (ms) => new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York" });
const FROM = Date.UTC(2026, 10, 22, 23, 0, 0); // Sunday 6:00 PM ET (Fred, 2026-11-22: turn it on now)
const UNTIL = Date.UTC(2026, 10, 28, 5, 0, 0);
const CASES = [
  ["one second before it starts", FROM - 1000, false],
  ["its first second", FROM, true],
  ["Sunday Nov 22 at 8:00 PM ET", Date.UTC(2026, 10, 23, 1, 0, 0), true],
  ["Monday Nov 23 at 8:59 AM ET", Date.UTC(2026, 10, 23, 13, 59, 0), true],
  ["Monday Nov 23 at noon ET", Date.UTC(2026, 10, 23, 17, 0, 0), true],
  ["Tuesday Nov 24 at noon ET", Date.UTC(2026, 10, 24, 17, 0, 0), true],
  ["Sunday Nov 22 at 5:00 PM ET", Date.UTC(2026, 10, 22, 22, 0, 0), false],
  ["Thanksgiving Day at noon ET", Date.UTC(2026, 10, 26, 17, 0, 0), true],
  ["its last second", UNTIL - 1000, true],
  ["the second it ends", UNTIL, false],
  ["today, 2026-11-20", Date.UTC(2026, 10, 21, 3, 0, 0), false],
];

// Christmas (Fred, 2026-12-20: D2, through New Year's Day; "Happy holidays" from Dec 26). ET is UTC-5.
const XM_FROM = Date.UTC(2026, 11, 20, 5, 0, 0), XM_WORDS = Date.UTC(2026, 11, 26, 5, 0, 0), XM_UNTIL = Date.UTC(2027, 0, 2, 5, 0, 0);
const XM_CASES = [
  ["Christmas: Saturday Dec 19 at 11:59 PM ET", XM_FROM - 60000, false],
  ["Christmas: its first second", XM_FROM, true],
  ["Christmas: Christmas Day at noon ET", Date.UTC(2026, 11, 25, 17, 0, 0), true],
  ["Christmas: New Year's Day at 11:59 PM ET", XM_UNTIL - 60000, true],
  ["Christmas: the second it ends, Saturday Jan 2", XM_UNTIL, false],
  ["Christmas: Thanksgiving Day", Date.UTC(2026, 10, 26, 17, 0, 0), false],
];
const XM_WORD_CASES = [
  ["Christmas Day at 11:59 PM ET", XM_WORDS - 60000, "christmas"],
  ["Saturday Dec 26 at 12:00 AM ET", XM_WORDS, "holidays"],
  ["New Year's Day", Date.UTC(2027, 0, 1, 17, 0, 0), "holidays"],
];

// The file is copied to a temp .mts first: a bare .ts beside no package.json loads as CommonJS and cannot be imported.
async function run(source) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hw-")), "halloween.mts");
  fs.writeFileSync(file, source);
  const m = await import(pathToFileURL(file).href);
  const out = [];
  out.push(["the start is 6:00 PM ET on Sunday Nov 22", et(FROM) === "11/22/2026, 6:00:00 PM"]);
  out.push(["the end is 12:00 AM ET on Saturday Nov 28", et(UNTIL) === "11/28/2026, 12:00:00 AM"]);
  for (const [name, at, want] of CASES) {
    out.push([name + " -> " + (want ? "on" : "off"), typeof m.isThanksgiving === "function" && m.isThanksgiving(at) === want]);
  }
  out.push(["Christmas ends at 12:00 AM ET on Saturday Jan 2", et(XM_UNTIL) === "1/2/2027, 12:00:00 AM"]);
  out.push(["the words change at 12:00 AM ET on Saturday Dec 26", et(XM_WORDS) === "12/26/2026, 12:00:00 AM"]);
  for (const [name, at, want] of XM_CASES) {
    out.push([name + " -> " + (want ? "on" : "off"), typeof m.isChristmas === "function" && m.isChristmas(at) === want]);
    // the two looks never run together
    out.push([name + ": never with Thanksgiving", !(m.isThanksgiving(at) && m.isChristmas?.(at))]);
  }
  for (const [name, at, want] of XM_WORD_CASES) {
    out.push(["the words on " + name + " are '" + want + "'", typeof m.christmasWords === "function" && m.christmasWords(at) === want]);
  }
  // outside a browser the file must do nothing and must not throw
  let quiet = true;
  try { m.startHalloween("hub"); m.startThanksgiving?.("portal"); } catch { quiet = false; }
  out.push(["startHalloween and startThanksgiving do nothing outside a browser", quiet]);
  out.push(["the light / dark exports are still there", ["getThemeMode", "setThemeMode", "isHalloween", "startHalloween"].every((k) => typeof m[k] === "function")]);
  return out;
}

const now = await run(fs.readFileSync(path.join(here, "halloween.ts"), "utf8"));
let failed = 0;
for (const [name, ok] of now) { console.log((ok ? "PASS " : "FAIL ") + name); if (!ok) failed++; }

const ref = process.argv[2];
if (ref) {
  const old = execFileSync("git", ["show", ref + ":scripts/theme-switch/halloween.ts"], { cwd: path.join(here, "..", ".."), encoding: "utf8" });
  const before = await run(old);
  const windowCases = before.filter(([name]) => / -> (on|off)$/.test(name));
  const failedNames = windowCases.filter(([, ok]) => !ok).map(([name]) => name);
  const ok = failedNames.length > 0;
  console.log((ok ? "PASS " : "FAIL ") + "CONTROL: the file at " + ref + " fails " + failedNames.length + " of " + windowCases.length + " window cases" + (failedNames.length ? ": " + failedNames.join("; ") : " (it must fail at least one)"));
  if (!ok) failed++;
}
console.log(failed ? "FAILED " + failed : "ALL PASS");
process.exit(failed ? 1 : 0);
