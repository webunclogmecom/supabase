// What a person reads when something fails: a plain sentence, never a code or the raw text of a database, a server function
// or the browser (Fred, 2026-12-16: "check the other pages for raw error codes too", then his pick "Every spot, one rule").
// Rule: docs/06-rules.md, "Look and feel" ("A message a person reads is a plain sentence"). Check: src/shell/plain-errors.test.ts.
// No tech word in a sentence either (server, database, Gemini...): the office reads them (Fred, 2026-12-17: "the error messages
// can't be tech messages, make it simpler for the people who aren't tech savvy"). Check: src/shell/no-tech-words.test.ts.
// Our own server sentences ("No first visit was made on Dec 8, 2026: ...") pass through unchanged; a code in front of one
// ("visit_truck_clash: ...") is dropped. Every raw message below was really met, in the database log or the browsers.

const KNOWN: [RegExp, string][] = [
  [
    /\b(failed to fetch|load failed|networkerror|network request failed|network error|err_internet_disconnected|failed to send a request)\b/i,
    "The connection dropped. Check your internet, then try again.",
  ],
  [
    /\b(jwt expired|invalid jwt|jwt (is )?malformed|pgrst30[123]|not authenticated|auth session missing|refresh token)\b/i,
    "Your sign-in ended. Sign in again, then try once more.",
  ],
  [
    /\b(permission denied|row-level security|insufficient[_ ]privilege)\b|\b42501\b/i,
    "You don't have access to do that.",
  ],
  [
    /\b(duplicate key value|already exists)\b|\b23505\b/i,
    "That already exists, so nothing was added.",
  ],
  [
    /\b(statement timeout|canceling statement|57014)\b/i,
    "This took too long. Nothing changed. Try again.",
  ],
  [
    /\b(violates (foreign key|check|not-null) constraint|null value in column|invalid input syntax|value too long)\b/i,
    "Something in it isn't allowed here. Nothing was saved. Check it and try again.",
  ],
  [
    /\b(non-2xx|FunctionsHttpError|FunctionsFetchError|FunctionsRelayError|bad gateway|gateway time-?out|service unavailable)\b|<html|<!doctype|^\s*(502|503|504)\b/i,
    "That did not work this time. Try again in a minute.",
  ],
  [
    /\b(does not exist|schema cache|PGRST\d+|SQLSTATE|syntax error at|unexpected token|is not a function|cannot read propert)/i,
    "Something went wrong on our side. Try again.",
  ],
];

/** The name of an error's kind that a browser or a library puts in front: TypeError, AuthApiError, PostgrestError... */
const ERROR_KIND = /^[A-Za-z]*(Error|Exception)$/;
/** A leading machine marker a database function puts before its sentence, e.g. `visit_truck_clash: `. */
const MARKER = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+\s*:\s*/;
/** An internal name or a raw field leaking into prose: snake_case, SQLSTATE, null, startAt... */
const TECHNICAL =
  /(_[a-z0-9]+){1,}|\b(?:SQLSTATE|PGRST\d*|null|undefined|startAt|endAt|p_[a-z_]+)\b|\b[a-z]+[A-Z][a-zA-Z]*\b/;

/**
 * A sentence a person wrote for a person: a capital first, a full stop (or ? !) last, no internal name inside. Raw messages
 * of the database, the browser and the libraries never read like that ("permission denied for view ...", "Failed to fetch",
 * "JWT expired"), so a sentence always passes unchanged, even when it says "does not exist" or "already exists".
 */
export const isSentence = (t: string) =>
  /^["“(]?[A-Z0-9]/.test(t) &&
  /[.?!]$/.test(t) &&
  !/[a-z0-9]_[a-z0-9]/.test(t) &&
  !/\b(SQLSTATE|PGRST\d*|null|undefined|startAt|endAt)\b/.test(t);

/** The text an error carries: an Error, a `{ message }` from supabase-js, or a string. */
export function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string") {
    return (e as { message: string }).message;
  }
  return "";
}

/** The sentence to show for an error, or `fallback` when its text is raw and unknown. */
export function plainError(e: unknown, fallback: string): string {
  const raw = errorText(e).trim();
  if (!raw) return fallback;
  const text = raw.replace(MARKER, "").trim();
  if (isSentence(text)) return text;
  for (const [re, sentence] of KNOWN) if (re.test(text)) return sentence;
  if (!text || TECHNICAL.test(text)) return fallback;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * For a sentence already put together ("Update failed: TypeError: Failed to fetch"): a known raw message becomes its plain
 * sentence and keeps the words in front of it; a code in front of a sentence is dropped. Anything else is left as it is.
 * `toast.error` runs every message through this.
 */
export function plainText(text: string): string {
  const t = text.replace(MARKER, "");
  const cut0 = t.indexOf(": ");
  const tail = cut0 > 0 ? t.slice(cut0 + 2).replace(MARKER, "") : t;
  if (isSentence(t) && isSentence(tail)) return cut0 > 0 ? `${t.slice(0, cut0)}: ${tail}` : t;
  for (const [re, sentence] of KNOWN) {
    if (!re.test(t)) continue;
    const cut = t.indexOf(": ");
    const before = cut > 0 ? t.slice(0, cut).trim() : "";
    // "TypeError: Failed to fetch": the name of the error's kind is not words for a person.
    return before && !re.test(before) && !ERROR_KIND.test(before)
      ? `${before}: ${sentence}`
      : sentence;
  }
  const cut = t.indexOf(": ");
  if (cut > 0 && MARKER.test(t.slice(cut + 2)))
    return `${t.slice(0, cut)}: ${t.slice(cut + 2).replace(MARKER, "")}`;
  return t;
}

/**
 * No answer came back: the connection dropped, or the server did not answer (a gateway page, 502 to 504). The change may or
 * may not have gone through, so a sentence that says "nothing changed" would claim what nobody knows (Fred, 2026-12-16:
 * "Check all 63 now"). supabase-js puts the browser's words in the message ("TypeError: Failed to fetch").
 */
export function isNoAnswer(e: unknown): boolean {
  if (e instanceof TypeError) return true;
  const o = (e ?? {}) as { name?: unknown; status?: unknown; context?: { status?: unknown } };
  if (typeof o.name === "string" && /^(FunctionsFetchError|FunctionsRelayError)$/.test(o.name))
    return true;
  const status = typeof o.context?.status === "number" ? o.context.status : o.status;
  if (typeof status === "number" && status >= 502 && status <= 504) return true;
  return /\b(failed to fetch|load failed|networkerror|network request failed|err_internet_disconnected|err_network_changed|failed to send a request)\b|<html|<!doctype/i.test(
    errorText(e),
  );
}

export const NO_ANSWER =
  "We did not get an answer, so we don't know if it went through. Check before you try again.";

/** A sentence that says nothing changed is true only when the server answered and refused; after no answer, say so instead. */
export const whenRefused = (e: unknown, sentence: string): string =>
  isNoAnswer(e) ? NO_ANSWER : sentence;
