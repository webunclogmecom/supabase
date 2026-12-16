// site-file-link.ts: the line a live Site file puts in a Jobber job's Instructions (Trello #286).
// Fred, 2026-12-16 (voice note): "Once an intake form has been approved and it's live, it needs to have the link ... to be in
// the notes of the jobs, in all the jobs of that property." Used by site-file-link-to-jobber; tested by site-file-link.test.mjs.

/** The driver view of a location's Site file, the same address the Page Builder shows and copies. */
export const siteFileUrl = (publicId: string) => `https://planner.unclogme.app/driver#code=${publicId}`;

// any Site file link: a job belongs to one location, so an older link (before "Get a new link") or one pasted by hand is replaced
const ANY_LINK = /https?:\/\/planner\.unclogme\.app\/driver#code=[A-Za-z0-9_-]+/g;

/** Instructions with the location's current link: unchanged when it is there, an old link replaced, else one line added at the end. */
export function withSiteFileLink(instructions: string | null | undefined, url: string): string {
  const s = (instructions ?? "").replace(/\r\n/g, "\n");
  if (s.includes(url)) return s;
  if (s.match(ANY_LINK)) return s.replace(ANY_LINK, url);
  const line = `Site file: ${url}`;
  return s.trim() ? `${s.trimEnd()}\n\n${line}` : line;
}

/** Jobber trims and may change line ends: compare texts the way it stores them. */
export const sameText = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "").replace(/\r\n/g, "\n").trim() === (b ?? "").replace(/\r\n/g, "\n").trim();
