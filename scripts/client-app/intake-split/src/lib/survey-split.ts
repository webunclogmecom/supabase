// Trello #278 (Fred, for Serena: "select which questions goes to whom when scheduling the intake form"): one survey made of
// parts. A question belongs to one part only, and its follow-ups go with it. The database checks the same rules again.
import { namesList } from "./intake-day";

export type SurveyPart = { id: number; people: string[]; day: string };
/** A top-level question and the part that collects it. Not in here: left out. */
export type Owners = Record<string, number>;
type Question = { question_key: string; show_if: string | null; optional?: boolean | null };

/** The database takes 2 to 6 parts. */
export const MAX_PARTS = 6;

/** Single home for the show_if parent-key rule: key before the first "=" or ">", trimmed. */
export const intakeShowIf = {
  intakeParentKey(showIf: string | null): string | null {
    if (!showIf) return null;
    const eq = showIf.indexOf("=");
    const gt = showIf.indexOf(">");
    let cut: number;
    if (eq < 0 && gt < 0) cut = showIf.length;
    else if (eq < 0) cut = gt;
    else if (gt < 0) cut = eq;
    else cut = Math.min(eq, gt);
    const left = showIf.slice(0, cut).trim();
    return left || null;
  },
};

/** The picked questions with every follow-up that hangs from them, in the form's order. */
export function withFollowUps(questions: Question[], picked: Set<string>): string[] {
  const include = new Set(picked);
  let grew = true;
  while (grew) {
    grew = false;
    for (const question of questions) {
      if (question.show_if == null || include.has(question.question_key)) continue;
      const parent = intakeShowIf.intakeParentKey(question.show_if);
      if (!parent || !include.has(parent)) continue;
      include.add(question.question_key);
      grew = true;
    }
  }
  return questions.map((question) => question.question_key).filter((key) => include.has(key));
}

export const keysOf = (owners: Owners, partId: number) => Object.keys(owners).filter((key) => owners[key] === partId);

/** Takes a row away. Its questions go to the first row that stays, so none is dropped without a word. */
export function removePart(parts: SurveyPart[], owners: Owners, partId: number): { parts: SurveyPart[]; owners: Owners } {
  const rest = parts.filter((part) => part.id !== partId);
  return { parts: rest, owners: Object.fromEntries(Object.entries(owners).map(([key, id]) => [key, id === partId ? rest[0].id : id])) };
}

/** "Diego", or "Michael E." when two of the people picked share a first name. */
export function shortNames(people: string[], everyone: string[]): string[] {
  const firsts = everyone.map((name) => name.trim().split(/\s+/)[0]);
  return people.map((name) => {
    const [first, last] = name.trim().split(/\s+/);
    return last && firsts.filter((x) => x === first).length > 1 ? `${first} ${last[0]}.` : first;
  });
}

/** Why the links cannot be made yet, or null. `names` are the short names of each part's people. */
export function splitBlocker(parts: { id: number; names: string[] }[], owners: Owners, questions: Question[]): string | null {
  const nobody = parts.findIndex((part) => part.names.length === 0);
  if (nobody >= 0) return `Pick who collects part ${nobody + 1}.`;
  for (const part of parts) {
    const keys = keysOf(owners, part.id);
    const who = `${namesList(part.names)} ${part.names.length > 1 ? "have" : "has"}`;
    if (keys.length === 0) return `${who} no question yet. Give them one, or remove their row.`;
    if (keys.every((key) => questions.find((question) => question.question_key === key)?.optional))
      return `${who} only optional questions. Give them one that is needed, or remove their row.`;
  }
  return null;
}
